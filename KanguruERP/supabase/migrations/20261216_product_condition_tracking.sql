-- 20261216 - Estado do produto (Novo / Seminovo / Recondicionado) + Rastreio de encomendas
-- Desenho aprovado em 2026-12-02. ADITIVA: so colunas, tabelas e funcoes novas; nenhuma funcao
-- existente muda. Pre-requisito do agendador: pg_cron e pg_net (ja ligados na 20261212).
--
-- 1) products.condition: NOVO (padrao) / SEMINOVO / RECONDICIONADO. Quem hoje e is_used vira
--    SEMINOVO. Gatilho zz_product_condition mantem is_used em sincronia (is_used = estado <> NOVO),
--    entao Troca Gamer, importacoes e alertas que usam is_used continuam iguais.
--    PDV: get_pos_product_conditions() (sessao de terminal) devolve os que nao sao novos.
-- 2) shipment_trackings: rastreios por loja (compra de fornecedor / envio para cliente / outro),
--    leitura pela RLS de loja; escrita so por RPC (save/archive/delete). A situacao e atualizada
--    pela Edge Function shipment-tracking (API PacoteVicio, chave PACOTE_VICIO_API_KEY so no
--    servidor), chamada pelo pg_cron a cada 20 minutos (ate 8 rastreios por rodada, cada um
--    consultado no maximo a cada 8 horas = ~3 vezes por dia) e pelo botao "Atualizar agora".

-- ======================= 1. Estado do produto =======================
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS condition TEXT NOT NULL DEFAULT 'NOVO';

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_condition_check;
ALTER TABLE public.products ADD CONSTRAINT products_condition_check
  CHECK (condition IN ('NOVO', 'SEMINOVO', 'RECONDICIONADO'));

UPDATE public.products SET condition = 'SEMINOVO' WHERE COALESCE(is_used, false) AND condition = 'NOVO';

CREATE OR REPLACE FUNCTION public.sync_product_condition()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.condition, 'NOVO') = 'NOVO' AND COALESCE(NEW.is_used, false) THEN
      NEW.condition := 'SEMINOVO';
    END IF;
  ELSIF NEW.condition IS DISTINCT FROM OLD.condition THEN
    NULL; -- o estado mudou: ele manda
  ELSIF COALESCE(NEW.is_used, false) IS DISTINCT FROM COALESCE(OLD.is_used, false) THEN
    NEW.condition := CASE WHEN NEW.is_used THEN 'SEMINOVO' ELSE 'NOVO' END;
  END IF;
  NEW.condition := COALESCE(NEW.condition, 'NOVO');
  NEW.is_used := NEW.condition <> 'NOVO';
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zz_product_condition ON public.products;
CREATE TRIGGER zz_product_condition
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.sync_product_condition();

-- PDV (sessao de terminal): produtos que NAO sao novos (selo na busca/carrinho e linha no cupom).
CREATE OR REPLACE FUNCTION public.get_pos_product_conditions()
RETURNS TABLE (product_id TEXT, sku TEXT, condition TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
BEGIN
  SELECT * INTO v_terminal FROM public.pos_terminals
  WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active terminal session required'; END IF;

  RETURN QUERY
  SELECT product.id::TEXT, product.sku::TEXT, product.condition
  FROM public.products AS product
  WHERE product.tenant_id = v_terminal.tenant_id AND product.condition <> 'NOVO';
END;
$$;

REVOKE ALL ON FUNCTION public.get_pos_product_conditions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_product_conditions() TO authenticated;

-- ======================= 2. Rastreio de encomendas =======================
CREATE TABLE IF NOT EXISTS public.shipment_trackings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9-]{4,40}$'),
  courier TEXT,                       -- slug da transportadora (correios, jadlog...) ou NULL = detectar
  kind TEXT NOT NULL DEFAULT 'COMPRA' CHECK (kind IN ('COMPRA', 'ENVIO', 'OUTRO')),
  counterpart TEXT NOT NULL DEFAULT '', -- fornecedor ou cliente (texto livre)
  purchase_order_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'AGUARDANDO_CONSULTA',
  service TEXT,
  estimated_delivery JSONB,
  delivered_at TIMESTAMPTZ,
  events JSONB NOT NULL DEFAULT '[]'::JSONB,
  last_event_at TIMESTAMPTZ,
  last_checked_at TIMESTAMPTZ,
  last_error TEXT,
  archived_at TIMESTAMPTZ,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS shipment_trackings_code_key
  ON public.shipment_trackings (tenant_id, code) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS shipment_trackings_due_idx
  ON public.shipment_trackings (last_checked_at NULLS FIRST)
  WHERE archived_at IS NULL AND delivered_at IS NULL;

ALTER TABLE public.shipment_trackings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS shipment_trackings_read ON public.shipment_trackings;
CREATE POLICY shipment_trackings_read ON public.shipment_trackings FOR SELECT TO authenticated
  USING (public.current_user_has_store_access(tenant_id, unit_id));
REVOKE ALL ON public.shipment_trackings FROM PUBLIC, anon;
GRANT SELECT ON public.shipment_trackings TO authenticated;

-- Segredo que o agendador manda para a Edge Function (gerado aqui; ninguem precisa digitar).
CREATE TABLE IF NOT EXISTS public.shipment_tracking_cron (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secret TEXT NOT NULL
);
INSERT INTO public.shipment_tracking_cron (id, secret)
VALUES (1, replace(gen_random_uuid()::TEXT, '-', '') || replace(gen_random_uuid()::TEXT, '-', ''))
ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.shipment_tracking_cron ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shipment_tracking_cron FROM PUBLIC, anon, authenticated;

-- Cria ou altera um rastreio (usuario do ERP com acesso a loja).
CREATE OR REPLACE FUNCTION public.save_shipment_tracking(p_id UUID, p_data JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.current_user_tenant_id();
  v_unit TEXT := NULLIF(BTRIM(p_data->>'unitId'), '');
  v_code TEXT := upper(regexp_replace(COALESCE(p_data->>'code', ''), '[^A-Za-z0-9-]', '', 'g'));
  v_kind TEXT := COALESCE(NULLIF(p_data->>'kind', ''), 'COMPRA');
  v_courier TEXT := NULLIF(lower(BTRIM(COALESCE(p_data->>'courier', ''))), '');
  v_order UUID := NULLIF(p_data->>'purchaseOrderId', '')::UUID;
  v_name TEXT;
  v_row public.shipment_trackings%ROWTYPE;
  v_id UUID;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Sessão do ERP necessária'; END IF;
  IF v_unit IS NULL OR NOT public.current_user_has_store_access(v_tenant, v_unit) THEN
    RAISE EXCEPTION 'Sem acesso a esta loja';
  END IF;
  IF length(v_code) < 4 OR length(v_code) > 40 THEN RAISE EXCEPTION 'Código de rastreio inválido'; END IF;
  IF v_kind NOT IN ('COMPRA', 'ENVIO', 'OUTRO') THEN RAISE EXCEPTION 'Tipo inválido'; END IF;
  IF v_courier IS NOT NULL AND v_courier !~ '^[a-z0-9_-]{2,30}$' THEN RAISE EXCEPTION 'Transportadora inválida'; END IF;
  IF v_order IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.purchase_orders WHERE id = v_order AND tenant_id = v_tenant
  ) THEN
    RAISE EXCEPTION 'Pedido de compra não encontrado';
  END IF;
  SELECT display_name INTO v_name FROM public.app_users WHERE auth_uid = auth.uid() AND tenant_id = v_tenant;

  IF p_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.shipment_trackings WHERE tenant_id = v_tenant AND code = v_code AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'Este código já está na lista de rastreios';
    END IF;
    INSERT INTO public.shipment_trackings (tenant_id, unit_id, code, courier, kind, counterpart, purchase_order_id, notes, created_by_name)
    VALUES (v_tenant, v_unit, v_code, v_courier, v_kind, left(BTRIM(COALESCE(p_data->>'counterpart', '')), 120),
            v_order, NULLIF(left(BTRIM(COALESCE(p_data->>'notes', '')), 500), ''), COALESCE(NULLIF(BTRIM(v_name), ''), 'Usuário do ERP'))
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  SELECT * INTO v_row FROM public.shipment_trackings WHERE id = p_id AND tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND OR NOT public.current_user_has_store_access(v_tenant, v_row.unit_id) THEN
    RAISE EXCEPTION 'Rastreio não encontrado';
  END IF;
  IF v_code <> v_row.code AND EXISTS (
    SELECT 1 FROM public.shipment_trackings WHERE tenant_id = v_tenant AND code = v_code AND archived_at IS NULL AND id <> p_id
  ) THEN
    RAISE EXCEPTION 'Este código já está na lista de rastreios';
  END IF;
  UPDATE public.shipment_trackings SET
    unit_id = v_unit,
    code = v_code,
    courier = v_courier,
    kind = v_kind,
    counterpart = left(BTRIM(COALESCE(p_data->>'counterpart', '')), 120),
    purchase_order_id = v_order,
    notes = NULLIF(left(BTRIM(COALESCE(p_data->>'notes', '')), 500), ''),
    -- trocou o codigo ou a transportadora: consulta de novo do zero
    status = CASE WHEN v_code <> v_row.code OR v_courier IS DISTINCT FROM v_row.courier THEN 'AGUARDANDO_CONSULTA' ELSE status END,
    events = CASE WHEN v_code <> v_row.code OR v_courier IS DISTINCT FROM v_row.courier THEN '[]'::JSONB ELSE events END,
    delivered_at = CASE WHEN v_code <> v_row.code OR v_courier IS DISTINCT FROM v_row.courier THEN NULL ELSE delivered_at END,
    last_checked_at = CASE WHEN v_code <> v_row.code OR v_courier IS DISTINCT FROM v_row.courier THEN NULL ELSE last_checked_at END,
    updated_at = now()
  WHERE id = p_id;
  RETURN p_id;
END;
$$;

-- Arquivar / desarquivar (some da lista principal; arquivado nao e mais consultado).
CREATE OR REPLACE FUNCTION public.set_shipment_tracking_archived(p_id UUID, p_archived BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.current_user_tenant_id();
  v_row public.shipment_trackings%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.shipment_trackings WHERE id = p_id AND tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND OR NOT public.current_user_has_store_access(v_tenant, v_row.unit_id) THEN
    RAISE EXCEPTION 'Rastreio não encontrado';
  END IF;
  IF NOT p_archived AND EXISTS (
    SELECT 1 FROM public.shipment_trackings WHERE tenant_id = v_tenant AND code = v_row.code AND archived_at IS NULL AND id <> p_id
  ) THEN
    RAISE EXCEPTION 'Já existe um rastreio ativo com este código';
  END IF;
  UPDATE public.shipment_trackings
  SET archived_at = CASE WHEN p_archived THEN now() ELSE NULL END, updated_at = now()
  WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_shipment_tracking(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.current_user_tenant_id();
  v_row public.shipment_trackings%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.shipment_trackings WHERE id = p_id AND tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND OR NOT public.current_user_has_store_access(v_tenant, v_row.unit_id) THEN
    RAISE EXCEPTION 'Rastreio não encontrado';
  END IF;
  DELETE FROM public.shipment_trackings WHERE id = p_id;
END;
$$;

-- Servidor (service role): proximos rastreios a consultar na rodada do agendador.
CREATE OR REPLACE FUNCTION public.shipment_tracking_claim_due(p_limit INTEGER)
RETURNS SETOF public.shipment_trackings
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT * FROM public.shipment_trackings
  WHERE archived_at IS NULL AND delivered_at IS NULL
    AND (last_checked_at IS NULL OR last_checked_at < now() - interval '8 hours')
    AND created_at > now() - interval '120 days'
  ORDER BY last_checked_at NULLS FIRST
  LIMIT LEAST(GREATEST(p_limit, 1), 20);
$$;

REVOKE ALL ON FUNCTION public.save_shipment_tracking(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_shipment_tracking_archived(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_shipment_tracking(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.shipment_tracking_claim_due(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_shipment_tracking(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_shipment_tracking_archived(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_shipment_tracking(UUID) TO authenticated;

-- Agendador: a cada 20 minutos (a funcao escolhe ate 8 rastreios vencidos; sem nada, nao consulta).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'shipment-tracking') THEN
    PERFORM cron.unschedule('shipment-tracking');
  END IF;
END $$;

SELECT cron.schedule(
  'shipment-tracking',
  '*/20 * * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://qnxmboxwluuyjvgiqlbm.supabase.co/functions/v1/shipment-tracking',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-tracking-cron', (SELECT secret FROM public.shipment_tracking_cron WHERE id = 1)
    ),
    body := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 60000
  );
  $cron$
);

-- Conferencia depois de aplicar:
-- select column_name from information_schema.columns where table_name = 'products' and column_name = 'condition';
-- select condition, count(*) from public.products group by 1;
-- select jobname, schedule from cron.job where jobname = 'shipment-tracking';
