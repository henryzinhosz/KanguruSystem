-- =========================================================================
-- CRM, etapa 1 (base): desenho aprovado em 2026-12-14.
-- Contatos (nome + WhatsApp, ligados ao cadastro de clientes quando compram), funis com etapas
-- editaveis, cards (oportunidades), tarefas, anotacoes e ganho automatico quando o cliente compra
-- no PDV. Atendentes (vendedores) com login proprio de usuario e senha que so abre o CRM.
--
-- SEGURANCA: o atendente NAO entra em app_users. Assim current_user_tenant_id() devolve NULL para
-- ele e o banco continua negando tudo do ERP (custos, financeiro, clientes com CPF...). As tabelas do
-- CRM tem funcoes de acesso proprias (crm_can_store). Escrita so por RPC.
--
-- Aditiva: tabelas e funcoes novas + 1 gatilho novo em sales (AFTER INSERT, so le a venda e nunca a
-- recusa). Nenhuma funcao de venda, caixa ou estoque muda.
-- =========================================================================

-- ---------------- Tabelas ----------------

-- Atendente do CRM: login proprio (usuario e senha), uma loja, ligado ao vendedor do PDV.
CREATE TABLE IF NOT EXISTS public.crm_attendants (
  auth_uid UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,29}$'),
  display_name TEXT NOT NULL CHECK (NULLIF(BTRIM(display_name), '') IS NOT NULL),
  pdv_operator_id UUID REFERENCES public.pdv_operators(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT crm_attendants_store_fk FOREIGN KEY (tenant_id, unit_id)
    REFERENCES public.store_configs(tenant_id, unit_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS crm_attendants_tenant_idx ON public.crm_attendants (tenant_id, unit_id);

CREATE TABLE IF NOT EXISTS public.crm_pipelines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (NULLIF(BTRIM(name), '') IS NOT NULL),
  position INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS crm_pipelines_tenant_idx ON public.crm_pipelines (tenant_id, position);

-- stage_type: OPEN (etapa comum), QUEUE ("Oportunidade pro vendedor": esperando alguem da loja),
-- WON (Ganho) e LOST (Perdido). Cada funil tem exatamente um WON e um LOST.
CREATE TABLE IF NOT EXISTS public.crm_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  pipeline_id UUID NOT NULL REFERENCES public.crm_pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (NULLIF(BTRIM(name), '') IS NOT NULL),
  color TEXT NOT NULL DEFAULT '#64748b' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  stage_type TEXT NOT NULL CHECK (stage_type IN ('OPEN', 'QUEUE', 'WON', 'LOST')),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS crm_stages_pipeline_idx ON public.crm_stages (pipeline_id, position);

-- Contato: comeca so com nome + WhatsApp. customer_id liga ao cadastro de clientes (com CPF)
-- quando o telefone bate ou quando ele compra no PDV.
CREATE TABLE IF NOT EXISTS public.crm_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (NULLIF(BTRIM(name), '') IS NOT NULL),
  phone TEXT NOT NULL CHECK (phone ~ '^[0-9]{12,13}$'),
  customer_id UUID,
  origin TEXT NOT NULL DEFAULT 'OUTRO' CHECK (origin IN ('TRAFEGO', 'PORTA', 'INDICACAO', 'INSTAGRAM', 'RETORNO', 'OUTRO')),
  tags TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT,
  do_not_contact BOOLEAN NOT NULL DEFAULT false,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT crm_contacts_phone_key UNIQUE (tenant_id, phone),
  CONSTRAINT crm_contacts_store_fk FOREIGN KEY (tenant_id, unit_id)
    REFERENCES public.store_configs(tenant_id, unit_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS crm_contacts_customer_idx ON public.crm_contacts (tenant_id, customer_id);
CREATE INDEX IF NOT EXISTS crm_contacts_store_idx ON public.crm_contacts (tenant_id, unit_id);

-- Card (oportunidade). owner = quem atende (atendente do CRM ou usuario do ERP).
CREATE TABLE IF NOT EXISTS public.crm_deals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  pipeline_id UUID NOT NULL REFERENCES public.crm_pipelines(id) ON DELETE CASCADE,
  stage_id UUID NOT NULL REFERENCES public.crm_stages(id),
  contact_id UUID NOT NULL REFERENCES public.crm_contacts(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (NULLIF(BTRIM(title), '') IS NOT NULL),
  deal_type TEXT NOT NULL DEFAULT 'LOJA' CHECK (deal_type IN ('LOJA', 'ASSISTENCIA', 'TROCA', 'OUTRO')),
  product_id TEXT,
  product_name TEXT,
  value NUMERIC(12, 2) CHECK (value IS NULL OR value >= 0),
  owner_auth_uid UUID,
  owner_name TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'WON', 'LOST')),
  won_amount NUMERIC(12, 2),
  won_sale_id TEXT,
  won_by TEXT CHECK (won_by IS NULL OR won_by IN ('PDV', 'MANUAL')),
  lost_reason TEXT,
  stage_entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT crm_deals_store_fk FOREIGN KEY (tenant_id, unit_id)
    REFERENCES public.store_configs(tenant_id, unit_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS crm_deals_board_idx ON public.crm_deals (tenant_id, pipeline_id, status);
CREATE INDEX IF NOT EXISTS crm_deals_contact_idx ON public.crm_deals (contact_id);

-- Linha do tempo (anotacao, mudanca de etapa, ganho, perda, venda no PDV, tarefa).
CREATE TABLE IF NOT EXISTS public.crm_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  contact_id UUID NOT NULL REFERENCES public.crm_contacts(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES public.crm_deals(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('NOTE', 'CREATED', 'STAGE', 'WON', 'LOST', 'REOPENED', 'SALE', 'TASK')),
  text TEXT NOT NULL,
  actor_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS crm_activities_contact_idx ON public.crm_activities (contact_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.crm_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  contact_id UUID NOT NULL REFERENCES public.crm_contacts(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES public.crm_deals(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (NULLIF(BTRIM(title), '') IS NOT NULL),
  due_at TIMESTAMPTZ NOT NULL,
  done_at TIMESTAMPTZ,
  assignee_auth_uid UUID,
  assignee_name TEXT,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS crm_tasks_open_idx ON public.crm_tasks (tenant_id, done_at, due_at);

-- ---------------- Funcoes de acesso (internas) ----------------

-- Empresa ativa (bloqueada/cancelada nao entra no CRM, nem atendente).
CREATE OR REPLACE FUNCTION public.crm_tenant_active(p_tenant_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.tenants
    WHERE id = p_tenant_id AND COALESCE(subscription_status, 'ATIVO') NOT IN ('BLOQUEADO', 'CANCELADO'));
$$;

-- Quem esta logado no CRM: dono (ADMIN), gerente com a area "crm" ou atendente.
CREATE OR REPLACE FUNCTION public.crm_me()
RETURNS TABLE (auth_uid UUID, tenant_id UUID, kind TEXT, display_name TEXT, unit_ids TEXT[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user public.app_users%ROWTYPE;
  v_attendant public.crm_attendants%ROWTYPE;
BEGIN
  SELECT * INTO v_user FROM public.app_users AS app_user WHERE app_user.auth_uid = auth.uid();
  IF FOUND THEN
    IF v_user.tenant_id IS NULL OR NOT COALESCE(v_user.is_active, true) OR NOT public.crm_tenant_active(v_user.tenant_id) THEN
      RETURN;
    END IF;
    IF v_user.role = 'ADMIN' THEN
      RETURN QUERY SELECT v_user.auth_uid, v_user.tenant_id, 'OWNER'::TEXT, v_user.display_name, NULL::TEXT[];
    ELSIF v_user.role = 'MANAGER' AND COALESCE(v_user.permissions->>'crm', 'false') = 'true' THEN
      RETURN QUERY SELECT v_user.auth_uid, v_user.tenant_id, 'MANAGER'::TEXT, v_user.display_name,
        (SELECT array_agg(DISTINCT unit_id) FROM (
           SELECT v_user.unit_id AS unit_id WHERE v_user.unit_id IS NOT NULL
           UNION SELECT access.unit_id FROM public.user_store_access AS access
           WHERE access.auth_uid = v_user.auth_uid AND access.tenant_id = v_user.tenant_id) AS stores);
    END IF;
    RETURN;
  END IF;
  SELECT * INTO v_attendant FROM public.crm_attendants AS attendant WHERE attendant.auth_uid = auth.uid();
  IF FOUND AND v_attendant.is_active AND public.crm_tenant_active(v_attendant.tenant_id) THEN
    RETURN QUERY SELECT v_attendant.auth_uid, v_attendant.tenant_id, 'ATTENDANT'::TEXT, v_attendant.display_name,
      ARRAY[v_attendant.unit_id];
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_can_store(p_tenant_id UUID, p_unit_id TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.crm_me() AS me
    WHERE me.tenant_id = p_tenant_id AND (me.unit_ids IS NULL OR p_unit_id = ANY (me.unit_ids)));
$$;

-- Telefone so com numeros, com 55 na frente (Brasil): "(21) 99999-0000" -> 5521999990000.
CREATE OR REPLACE FUNCTION public.crm_normalize_phone(p_phone TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_digits TEXT := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
BEGIN
  v_digits := regexp_replace(v_digits, '^0+', '');
  IF length(v_digits) IN (10, 11) THEN v_digits := '55' || v_digits; END IF;
  IF v_digits !~ '^55[0-9]{10,11}$' THEN RETURN NULL; END IF;
  RETURN v_digits;
END;
$$;

-- Garante o funil padrao da empresa (igual ao do video de referencia).
CREATE OR REPLACE FUNCTION public.crm_ensure_defaults(p_tenant_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_pipeline UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_pipelines WHERE tenant_id = p_tenant_id) THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('crm_defaults:' || p_tenant_id::TEXT));
  IF EXISTS (SELECT 1 FROM public.crm_pipelines WHERE tenant_id = p_tenant_id) THEN RETURN; END IF;
  INSERT INTO public.crm_pipelines (tenant_id, name, position) VALUES (p_tenant_id, 'Vendas', 0) RETURNING id INTO v_pipeline;
  INSERT INTO public.crm_stages (tenant_id, pipeline_id, name, color, stage_type, position) VALUES
    (p_tenant_id, v_pipeline, 'Novo contato', '#38bdf8', 'OPEN', 0),
    (p_tenant_id, v_pipeline, 'Oportunidade pro vendedor', '#f97316', 'QUEUE', 1),
    (p_tenant_id, v_pipeline, 'Em atendimento', '#eab308', 'OPEN', 2),
    (p_tenant_id, v_pipeline, 'Negociando', '#db2777', 'OPEN', 3),
    (p_tenant_id, v_pipeline, 'Ganho', '#16a34a', 'WON', 4),
    (p_tenant_id, v_pipeline, 'Perdido', '#64748b', 'LOST', 5);
END;
$$;

REVOKE ALL ON FUNCTION public.crm_tenant_active(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_me() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_can_store(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.crm_ensure_defaults(UUID) FROM PUBLIC, anon, authenticated;
-- As politicas de leitura chamam crm_can_store com o papel de quem consulta.
GRANT EXECUTE ON FUNCTION public.crm_can_store(UUID, TEXT) TO authenticated;

-- ---------------- RLS: so leitura; escrita so pelas RPCs abaixo ----------------
ALTER TABLE public.crm_attendants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_contacts_read ON public.crm_contacts;
CREATE POLICY crm_contacts_read ON public.crm_contacts FOR SELECT USING (public.crm_can_store(tenant_id, unit_id));
DROP POLICY IF EXISTS crm_deals_read ON public.crm_deals;
CREATE POLICY crm_deals_read ON public.crm_deals FOR SELECT USING (public.crm_can_store(tenant_id, unit_id));
DROP POLICY IF EXISTS crm_activities_read ON public.crm_activities;
CREATE POLICY crm_activities_read ON public.crm_activities FOR SELECT USING (public.crm_can_store(tenant_id, unit_id));
DROP POLICY IF EXISTS crm_tasks_read ON public.crm_tasks;
CREATE POLICY crm_tasks_read ON public.crm_tasks FOR SELECT USING (public.crm_can_store(tenant_id, unit_id));
-- Funis e atendentes: lidos pelas RPCs (sem politica = ninguem le direto).

REVOKE ALL ON public.crm_attendants, public.crm_pipelines, public.crm_stages, public.crm_contacts,
  public.crm_deals, public.crm_activities, public.crm_tasks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.crm_contacts, public.crm_deals, public.crm_activities, public.crm_tasks TO authenticated;

-- ---------------- Leitura: estado inicial do CRM ----------------
-- Quem sou, lojas, funis com etapas e a equipe (para escolher o responsavel do card).
CREATE OR REPLACE FUNCTION public.get_crm_bootstrap()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM public.crm_ensure_defaults(v_me.tenant_id);
  RETURN jsonb_build_object(
    'me', jsonb_build_object('authUid', v_me.auth_uid, 'kind', v_me.kind, 'name', v_me.display_name,
      'tenantId', v_me.tenant_id, 'canManage', v_me.kind = 'OWNER', 'unitIds', to_jsonb(v_me.unit_ids)),
    'stores', COALESCE((SELECT jsonb_agg(jsonb_build_object('unitId', store.unit_id,
        'name', COALESCE(NULLIF(store.trade_name, ''), store.legal_name, store.unit_id)) ORDER BY store.trade_name)
      FROM public.store_configs AS store
      WHERE store.tenant_id = v_me.tenant_id AND store.unit_id <> 'central'
        AND (v_me.unit_ids IS NULL OR store.unit_id = ANY (v_me.unit_ids))), '[]'::JSONB),
    'pipelines', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', pipeline.id, 'name', pipeline.name,
        'position', pipeline.position, 'isActive', pipeline.is_active,
        'stages', (SELECT jsonb_agg(jsonb_build_object('id', stage.id, 'name', stage.name, 'color', stage.color,
            'type', stage.stage_type, 'position', stage.position) ORDER BY stage.position)
          FROM public.crm_stages AS stage WHERE stage.pipeline_id = pipeline.id)) ORDER BY pipeline.position, pipeline.created_at)
      FROM public.crm_pipelines AS pipeline WHERE pipeline.tenant_id = v_me.tenant_id), '[]'::JSONB),
    'team', COALESCE((SELECT jsonb_agg(member ORDER BY member->>'name') FROM (
        SELECT jsonb_build_object('authUid', attendant.auth_uid, 'name', attendant.display_name, 'kind', 'ATTENDANT',
          'unitIds', jsonb_build_array(attendant.unit_id)) AS member
        FROM public.crm_attendants AS attendant
        WHERE attendant.tenant_id = v_me.tenant_id AND attendant.is_active
        UNION ALL
        SELECT jsonb_build_object('authUid', app_user.auth_uid, 'name', app_user.display_name,
          'kind', CASE WHEN app_user.role = 'ADMIN' THEN 'OWNER' ELSE 'MANAGER' END, 'unitIds', NULL)
        FROM public.app_users AS app_user
        WHERE app_user.tenant_id = v_me.tenant_id AND COALESCE(app_user.is_active, true)
          AND (app_user.role = 'ADMIN' OR (app_user.role = 'MANAGER' AND COALESCE(app_user.permissions->>'crm', 'false') = 'true'))
      ) AS team), '[]'::JSONB)
  );
END;
$$;

-- Contatos com resumo de compras (JSONB: nao sofre o corte de 1.000 linhas).
CREATE OR REPLACE FUNCTION public.list_crm_contacts()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', contact.id, 'unitId', contact.unit_id, 'name', contact.name, 'phone', contact.phone,
      'customerId', contact.customer_id, 'origin', contact.origin, 'tags', to_jsonb(contact.tags),
      'notes', contact.notes, 'doNotContact', contact.do_not_contact, 'createdByName', contact.created_by_name,
      'createdAt', contact.created_at, 'lastActivityAt', contact.last_activity_at,
      'purchases', COALESCE(purchase.total_count, 0), 'purchasesAmount', COALESCE(purchase.total_amount, 0),
      'lastPurchaseAt', purchase.last_at
    ) ORDER BY contact.last_activity_at DESC)
    FROM public.crm_contacts AS contact
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS total_count, SUM(sale.gross_amount) AS total_amount, MAX(sale."timestamp") AS last_at
      FROM public.sales AS sale
      WHERE contact.customer_id IS NOT NULL AND sale.tenant_id = contact.tenant_id
        AND sale.customer_id = contact.customer_id AND sale.status = 'CONCLUIDA'
    ) AS purchase ON true
    WHERE contact.tenant_id = v_me.tenant_id AND (v_me.unit_ids IS NULL OR contact.unit_id = ANY (v_me.unit_ids))
  ), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_crm_deals(p_closed_days INTEGER DEFAULT 60)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', deal.id, 'unitId', deal.unit_id, 'pipelineId', deal.pipeline_id, 'stageId', deal.stage_id,
      'contactId', deal.contact_id, 'title', deal.title, 'dealType', deal.deal_type, 'productId', deal.product_id,
      'productName', deal.product_name, 'value', deal.value, 'ownerAuthUid', deal.owner_auth_uid,
      'ownerName', deal.owner_name, 'status', deal.status, 'wonAmount', deal.won_amount, 'wonSaleId', deal.won_sale_id,
      'wonBy', deal.won_by, 'lostReason', deal.lost_reason, 'stageEnteredAt', deal.stage_entered_at,
      'closedAt', deal.closed_at, 'createdAt', deal.created_at, 'updatedAt', deal.updated_at
    ) ORDER BY deal.stage_entered_at DESC)
    FROM public.crm_deals AS deal
    WHERE deal.tenant_id = v_me.tenant_id AND (v_me.unit_ids IS NULL OR deal.unit_id = ANY (v_me.unit_ids))
      AND (deal.status = 'OPEN' OR deal.closed_at >= NOW() - make_interval(days => GREATEST(COALESCE(p_closed_days, 60), 1)))
  ), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_crm_tasks()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', task.id, 'unitId', task.unit_id, 'contactId', task.contact_id, 'dealId', task.deal_id, 'title', task.title,
      'dueAt', task.due_at, 'doneAt', task.done_at, 'assigneeAuthUid', task.assignee_auth_uid,
      'assigneeName', task.assignee_name, 'createdByName', task.created_by_name, 'createdAt', task.created_at
    ) ORDER BY task.due_at)
    FROM public.crm_tasks AS task
    WHERE task.tenant_id = v_me.tenant_id AND (v_me.unit_ids IS NULL OR task.unit_id = ANY (v_me.unit_ids))
      AND (task.done_at IS NULL OR task.done_at >= NOW() - INTERVAL '30 days')
  ), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_crm_activities(p_contact_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_contact public.crm_contacts%ROWTYPE;
BEGIN
  SELECT * INTO v_contact FROM public.crm_contacts WHERE id = p_contact_id;
  IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', activity.id, 'dealId', activity.deal_id, 'kind', activity.kind,
      'text', activity.text, 'actorName', activity.actor_name, 'createdAt', activity.created_at) ORDER BY activity.created_at DESC)
    FROM (SELECT * FROM public.crm_activities WHERE contact_id = p_contact_id ORDER BY created_at DESC LIMIT 300) AS activity
  ), '[]'::JSONB);
END;
$$;

-- Compras do contato (pelo cadastro de clientes ligado). Sem custo, sem CPF.
CREATE OR REPLACE FUNCTION public.get_crm_contact_purchases(p_contact_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_contact public.crm_contacts%ROWTYPE;
BEGIN
  SELECT * INTO v_contact FROM public.crm_contacts WHERE id = p_contact_id;
  IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
  IF v_contact.customer_id IS NULL THEN RETURN '[]'::JSONB; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'saleId', sale.id, 'date', sale."timestamp", 'unitId', sale.unit_id, 'total', sale.gross_amount,
      'sellerName', sale.seller_name,
      'items', (SELECT jsonb_agg(jsonb_build_object('name', item->>'itemName',
          'quantity', COALESCE(NULLIF(item->>'quantity', '')::NUMERIC, 0)))
        FROM jsonb_array_elements(COALESCE(sale.items, '[]'::JSONB)) AS item)
    ) ORDER BY sale."timestamp" DESC)
    FROM (SELECT * FROM public.sales
      WHERE tenant_id = v_contact.tenant_id AND customer_id = v_contact.customer_id AND status = 'CONCLUIDA'
      ORDER BY "timestamp" DESC LIMIT 100) AS sale
  ), '[]'::JSONB);
END;
$$;

-- Produtos para o card (sem custo): nome, codigo, preco e estoque nas lojas que o login enxerga.
CREATE OR REPLACE FUNCTION public.search_crm_products(p_query TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_query TEXT := NULLIF(BTRIM(COALESCE(p_query, '')), '');
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  IF v_query IS NULL OR length(v_query) < 2 THEN RETURN '[]'::JSONB; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(row_data) FROM (
      SELECT jsonb_build_object('id', product.id, 'sku', product.sku, 'name', product.name,
        'price', product.sell_price, 'category', product.category,
        'stock', COALESCE((SELECT SUM(GREATEST(COALESCE((quantity.value->>'qty')::NUMERIC, 0), 0))
          FROM jsonb_each(COALESCE(inventory.quantities, '{}'::JSONB)) AS quantity
          WHERE v_me.unit_ids IS NULL OR quantity.key = ANY (v_me.unit_ids)), 0)) AS row_data
      FROM public.products AS product
      LEFT JOIN public.inventory AS inventory ON inventory.tenant_id = product.tenant_id AND inventory.product_id = product.id
      WHERE product.tenant_id = v_me.tenant_id AND product.archived_at IS NULL AND NOT COALESCE(product.loose_part, false)
        AND product.quote_id IS NULL
        AND (product.name ILIKE '%' || v_query || '%' OR product.sku ILIKE v_query || '%')
      ORDER BY product.name
      LIMIT 20
    ) AS rows_list
  ), '[]'::JSONB);
END;
$$;

-- ---------------- Escrita ----------------

-- Registra uma linha na linha do tempo (interna).
CREATE OR REPLACE FUNCTION public.crm_log(p_contact UUID, p_deal UUID, p_kind TEXT, p_text TEXT, p_actor TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.crm_activities (tenant_id, unit_id, contact_id, deal_id, kind, text, actor_name)
  SELECT contact.tenant_id, contact.unit_id, contact.id, p_deal, p_kind, p_text, p_actor
  FROM public.crm_contacts AS contact WHERE contact.id = p_contact;
  UPDATE public.crm_contacts SET last_activity_at = NOW() WHERE id = p_contact;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_log(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- Cria ou altera um contato. p_data: unitId, name, phone, origin, tags, notes, doNotContact.
CREATE OR REPLACE FUNCTION public.save_crm_contact(p_id UUID, p_data JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_contact public.crm_contacts%ROWTYPE;
  v_unit TEXT := NULLIF(BTRIM(p_data->>'unitId'), '');
  v_name TEXT := NULLIF(BTRIM(p_data->>'name'), '');
  v_phone TEXT := public.crm_normalize_phone(p_data->>'phone');
  v_origin TEXT := COALESCE(NULLIF(p_data->>'origin', ''), 'OUTRO');
  v_tags TEXT[];
  v_customer UUID;
  v_id UUID;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  IF v_name IS NULL THEN RAISE EXCEPTION 'Informe o nome do contato'; END IF;
  IF v_phone IS NULL THEN RAISE EXCEPTION 'WhatsApp inválido: use DDD + número'; END IF;
  SELECT COALESCE(array_agg(DISTINCT lower(BTRIM(tag))) FILTER (WHERE NULLIF(BTRIM(tag), '') IS NOT NULL), '{}')
  INTO v_tags FROM jsonb_array_elements_text(COALESCE(p_data->'tags', '[]'::JSONB)) AS tag;

  IF p_id IS NULL THEN
    IF v_unit IS NULL OR NOT public.crm_can_store(v_me.tenant_id, v_unit) THEN RAISE EXCEPTION 'Escolha uma loja que você acessa'; END IF;
    SELECT * INTO v_contact FROM public.crm_contacts WHERE tenant_id = v_me.tenant_id AND phone = v_phone;
    IF FOUND THEN RAISE EXCEPTION 'Já existe um contato com este WhatsApp: %', v_contact.name; END IF;
    -- Liga ao cadastro de clientes quando um (e so um) cliente tem este telefone.
    SELECT (array_agg(customer.id))[1] INTO v_customer FROM public.customers AS customer
    WHERE customer.tenant_id = v_me.tenant_id AND public.crm_normalize_phone(customer.phone) = v_phone
    HAVING COUNT(*) = 1;
    INSERT INTO public.crm_contacts (tenant_id, unit_id, name, phone, customer_id, origin, tags, notes, do_not_contact, created_by_name)
    VALUES (v_me.tenant_id, v_unit, v_name, v_phone, v_customer, v_origin, v_tags, NULLIF(BTRIM(p_data->>'notes'), ''),
      COALESCE((p_data->>'doNotContact')::BOOLEAN, false), v_me.display_name)
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  SELECT * INTO v_contact FROM public.crm_contacts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
  IF v_phone <> v_contact.phone AND EXISTS (SELECT 1 FROM public.crm_contacts WHERE tenant_id = v_contact.tenant_id AND phone = v_phone AND id <> p_id) THEN
    RAISE EXCEPTION 'Já existe outro contato com este WhatsApp';
  END IF;
  IF v_unit IS NOT NULL AND v_unit <> v_contact.unit_id AND NOT public.crm_can_store(v_contact.tenant_id, v_unit) THEN
    RAISE EXCEPTION 'Escolha uma loja que você acessa';
  END IF;
  UPDATE public.crm_contacts SET
    unit_id = COALESCE(v_unit, unit_id), name = v_name, phone = v_phone, origin = v_origin, tags = v_tags,
    notes = NULLIF(BTRIM(p_data->>'notes'), ''), do_not_contact = COALESCE((p_data->>'doNotContact')::BOOLEAN, do_not_contact),
    updated_at = NOW()
  WHERE id = p_id;
  RETURN p_id;
END;
$$;

-- So o dono apaga contato (leva cards, anotacoes e tarefas junto).
CREATE OR REPLACE FUNCTION public.delete_crm_contact(p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND OR v_me.kind <> 'OWNER' THEN RAISE EXCEPTION 'Só o dono pode apagar contatos'; END IF;
  DELETE FROM public.crm_contacts WHERE id = p_id AND tenant_id = v_me.tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
END;
$$;

-- Responsavel do card: alguem da equipe da empresa (atendente ativo ou usuario do ERP com CRM).
CREATE OR REPLACE FUNCTION public.crm_member_name(p_tenant_id UUID, p_auth_uid UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT display_name FROM public.crm_attendants WHERE auth_uid = p_auth_uid AND tenant_id = p_tenant_id AND is_active),
    (SELECT display_name FROM public.app_users WHERE auth_uid = p_auth_uid AND tenant_id = p_tenant_id AND COALESCE(is_active, true)
       AND (role = 'ADMIN' OR (role = 'MANAGER' AND COALESCE(permissions->>'crm', 'false') = 'true'))));
$$;
REVOKE ALL ON FUNCTION public.crm_member_name(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- Cria ou altera um card. p_data: contactId, pipelineId, stageId, title, dealType, productId,
-- productName, value, ownerAuthUid. Mudar etapa/ganho/perda e pelas funcoes proprias.
CREATE OR REPLACE FUNCTION public.save_crm_deal(p_id UUID, p_data JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_contact public.crm_contacts%ROWTYPE;
  v_deal public.crm_deals%ROWTYPE;
  v_stage public.crm_stages%ROWTYPE;
  v_owner UUID := NULLIF(p_data->>'ownerAuthUid', '')::UUID;
  v_owner_name TEXT;
  v_title TEXT := NULLIF(BTRIM(p_data->>'title'), '');
  v_value NUMERIC := NULLIF(p_data->>'value', '')::NUMERIC;
  v_type TEXT := COALESCE(NULLIF(p_data->>'dealType', ''), 'LOJA');
  v_id UUID;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  IF v_title IS NULL THEN RAISE EXCEPTION 'Informe o título do card'; END IF;
  IF v_value IS NOT NULL AND v_value < 0 THEN RAISE EXCEPTION 'Valor inválido'; END IF;
  IF v_owner IS NOT NULL THEN
    v_owner_name := public.crm_member_name(v_me.tenant_id, v_owner);
    IF v_owner_name IS NULL THEN RAISE EXCEPTION 'Responsável não encontrado na equipe'; END IF;
  END IF;

  IF p_id IS NULL THEN
    SELECT * INTO v_contact FROM public.crm_contacts WHERE id = NULLIF(p_data->>'contactId', '')::UUID;
    IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
    SELECT stage.* INTO v_stage FROM public.crm_stages AS stage
    JOIN public.crm_pipelines AS pipeline ON pipeline.id = stage.pipeline_id
    WHERE stage.id = NULLIF(p_data->>'stageId', '')::UUID AND pipeline.tenant_id = v_contact.tenant_id AND pipeline.is_active;
    IF NOT FOUND THEN
      -- Sem etapa: primeira etapa aberta do funil escolhido.
      SELECT stage.* INTO v_stage FROM public.crm_stages AS stage
      JOIN public.crm_pipelines AS pipeline ON pipeline.id = stage.pipeline_id
      WHERE pipeline.id = NULLIF(p_data->>'pipelineId', '')::UUID AND pipeline.tenant_id = v_contact.tenant_id
        AND pipeline.is_active AND stage.stage_type IN ('OPEN', 'QUEUE')
      ORDER BY stage.position LIMIT 1;
      IF NOT FOUND THEN RAISE EXCEPTION 'Escolha o funil do card'; END IF;
    END IF;
    IF v_stage.stage_type NOT IN ('OPEN', 'QUEUE') THEN RAISE EXCEPTION 'Card novo começa numa etapa aberta'; END IF;
    INSERT INTO public.crm_deals (tenant_id, unit_id, pipeline_id, stage_id, contact_id, title, deal_type, product_id,
      product_name, value, owner_auth_uid, owner_name, created_by_name)
    VALUES (v_contact.tenant_id, v_contact.unit_id, v_stage.pipeline_id, v_stage.id, v_contact.id, v_title, v_type,
      NULLIF(p_data->>'productId', ''), NULLIF(BTRIM(p_data->>'productName'), ''), v_value, v_owner, v_owner_name, v_me.display_name)
    RETURNING id INTO v_id;
    PERFORM public.crm_log(v_contact.id, v_id, 'CREATED', 'Card criado em "' || v_stage.name || '": ' || v_title, v_me.display_name);
    RETURN v_id;
  END IF;

  SELECT * INTO v_deal FROM public.crm_deals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_can_store(v_deal.tenant_id, v_deal.unit_id) THEN RAISE EXCEPTION 'Card não encontrado'; END IF;
  UPDATE public.crm_deals SET title = v_title, deal_type = v_type, product_id = NULLIF(p_data->>'productId', ''),
    product_name = NULLIF(BTRIM(p_data->>'productName'), ''), value = v_value,
    owner_auth_uid = v_owner, owner_name = v_owner_name, updated_at = NOW()
  WHERE id = p_id;
  IF v_deal.owner_auth_uid IS DISTINCT FROM v_owner THEN
    PERFORM public.crm_log(v_deal.contact_id, p_id, 'STAGE',
      CASE WHEN v_owner IS NULL THEN 'Card sem responsável' ELSE 'Responsável: ' || v_owner_name END, v_me.display_name);
  END IF;
  RETURN p_id;
END;
$$;

-- Arrasta o card para outra etapa aberta do mesmo funil (Ganho/Perdido usam close_crm_deal).
CREATE OR REPLACE FUNCTION public.move_crm_deal(p_id UUID, p_stage_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_deal public.crm_deals%ROWTYPE;
  v_stage public.crm_stages%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  SELECT * INTO v_deal FROM public.crm_deals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_can_store(v_deal.tenant_id, v_deal.unit_id) THEN RAISE EXCEPTION 'Card não encontrado'; END IF;
  SELECT * INTO v_stage FROM public.crm_stages WHERE id = p_stage_id AND pipeline_id = v_deal.pipeline_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Etapa não encontrada neste funil'; END IF;
  IF v_stage.stage_type NOT IN ('OPEN', 'QUEUE') THEN RAISE EXCEPTION 'Para Ganho ou Perdido use os botões do card'; END IF;
  IF v_deal.status <> 'OPEN' THEN RAISE EXCEPTION 'Card fechado: reabra antes de mover'; END IF;
  IF v_deal.stage_id = p_stage_id THEN RETURN; END IF;
  UPDATE public.crm_deals SET stage_id = p_stage_id, stage_entered_at = NOW(), updated_at = NOW() WHERE id = p_id;
  PERFORM public.crm_log(v_deal.contact_id, p_id, 'STAGE',
    'Movido para "' || v_stage.name || '"', v_me.display_name);
END;
$$;

-- Ganho / Perdido / Reabrir manual. Ganho manual e so registro (nao gera cashback).
CREATE OR REPLACE FUNCTION public.close_crm_deal(p_id UUID, p_status TEXT, p_amount NUMERIC DEFAULT NULL, p_reason TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_deal public.crm_deals%ROWTYPE;
  v_stage UUID;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  SELECT * INTO v_deal FROM public.crm_deals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_can_store(v_deal.tenant_id, v_deal.unit_id) THEN RAISE EXCEPTION 'Card não encontrado'; END IF;

  IF p_status = 'WON' THEN
    IF v_deal.status = 'WON' THEN RETURN; END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Informe o valor da venda'; END IF;
    SELECT id INTO v_stage FROM public.crm_stages WHERE pipeline_id = v_deal.pipeline_id AND stage_type = 'WON' ORDER BY position LIMIT 1;
    UPDATE public.crm_deals SET status = 'WON', stage_id = COALESCE(v_stage, stage_id), won_amount = ROUND(p_amount, 2),
      won_by = 'MANUAL', won_sale_id = NULL, lost_reason = NULL, closed_at = NOW(), stage_entered_at = NOW(), updated_at = NOW()
    WHERE id = p_id;
    PERFORM public.crm_log(v_deal.contact_id, p_id, 'WON', 'Marcado como ganho (manual): ' || public.format_brl(ROUND(p_amount, 2)), v_me.display_name);
  ELSIF p_status = 'LOST' THEN
    IF v_deal.status = 'LOST' THEN RETURN; END IF;
    IF NULLIF(BTRIM(COALESCE(p_reason, '')), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo da perda'; END IF;
    SELECT id INTO v_stage FROM public.crm_stages WHERE pipeline_id = v_deal.pipeline_id AND stage_type = 'LOST' ORDER BY position LIMIT 1;
    UPDATE public.crm_deals SET status = 'LOST', stage_id = COALESCE(v_stage, stage_id), lost_reason = BTRIM(p_reason),
      won_amount = NULL, won_by = NULL, won_sale_id = NULL, closed_at = NOW(), stage_entered_at = NOW(), updated_at = NOW()
    WHERE id = p_id;
    PERFORM public.crm_log(v_deal.contact_id, p_id, 'LOST', 'Perdido: ' || BTRIM(p_reason), v_me.display_name);
  ELSIF p_status = 'OPEN' THEN
    IF v_deal.status = 'OPEN' THEN RETURN; END IF;
    SELECT id INTO v_stage FROM public.crm_stages WHERE pipeline_id = v_deal.pipeline_id AND stage_type IN ('OPEN', 'QUEUE')
    ORDER BY CASE WHEN stage_type = 'OPEN' THEN 0 ELSE 1 END, position DESC LIMIT 1;
    UPDATE public.crm_deals SET status = 'OPEN', stage_id = COALESCE(v_stage, stage_id), won_amount = NULL, won_by = NULL,
      won_sale_id = NULL, lost_reason = NULL, closed_at = NULL, stage_entered_at = NOW(), updated_at = NOW()
    WHERE id = p_id;
    PERFORM public.crm_log(v_deal.contact_id, p_id, 'REOPENED', 'Card reaberto', v_me.display_name);
  ELSE
    RAISE EXCEPTION 'Situação inválida';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_crm_note(p_contact_id UUID, p_deal_id UUID, p_text TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_contact public.crm_contacts%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  SELECT * INTO v_contact FROM public.crm_contacts WHERE id = p_contact_id;
  IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
  IF NULLIF(BTRIM(COALESCE(p_text, '')), '') IS NULL THEN RAISE EXCEPTION 'Escreva a anotação'; END IF;
  IF p_deal_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_deals WHERE id = p_deal_id AND contact_id = p_contact_id) THEN
    RAISE EXCEPTION 'Card não encontrado';
  END IF;
  PERFORM public.crm_log(p_contact_id, p_deal_id, 'NOTE', left(BTRIM(p_text), 4000), v_me.display_name);
END;
$$;

-- Tarefa (retorno, ligar, mandar foto...). p_data: contactId, dealId, title, dueAt, assigneeAuthUid.
CREATE OR REPLACE FUNCTION public.save_crm_task(p_id UUID, p_data JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_contact public.crm_contacts%ROWTYPE;
  v_task public.crm_tasks%ROWTYPE;
  v_assignee UUID := NULLIF(p_data->>'assigneeAuthUid', '')::UUID;
  v_assignee_name TEXT;
  v_title TEXT := NULLIF(BTRIM(p_data->>'title'), '');
  v_due TIMESTAMPTZ := NULLIF(p_data->>'dueAt', '')::TIMESTAMPTZ;
  v_deal UUID := NULLIF(p_data->>'dealId', '')::UUID;
  v_id UUID;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  IF v_title IS NULL OR v_due IS NULL THEN RAISE EXCEPTION 'Informe a tarefa e o dia'; END IF;
  IF v_assignee IS NOT NULL THEN
    v_assignee_name := public.crm_member_name(v_me.tenant_id, v_assignee);
    IF v_assignee_name IS NULL THEN RAISE EXCEPTION 'Responsável não encontrado na equipe'; END IF;
  END IF;
  IF p_id IS NULL THEN
    SELECT * INTO v_contact FROM public.crm_contacts WHERE id = NULLIF(p_data->>'contactId', '')::UUID;
    IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN RAISE EXCEPTION 'Contato não encontrado'; END IF;
    IF v_deal IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.crm_deals WHERE id = v_deal AND contact_id = v_contact.id) THEN
      RAISE EXCEPTION 'Card não encontrado';
    END IF;
    INSERT INTO public.crm_tasks (tenant_id, unit_id, contact_id, deal_id, title, due_at, assignee_auth_uid, assignee_name, created_by_name)
    VALUES (v_contact.tenant_id, v_contact.unit_id, v_contact.id, v_deal, v_title, v_due, v_assignee, v_assignee_name, v_me.display_name)
    RETURNING id INTO v_id;
    PERFORM public.crm_log(v_contact.id, v_deal, 'TASK', 'Tarefa: ' || v_title || ' (' || to_char(v_due AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') || ')', v_me.display_name);
    RETURN v_id;
  END IF;
  SELECT * INTO v_task FROM public.crm_tasks WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_can_store(v_task.tenant_id, v_task.unit_id) THEN RAISE EXCEPTION 'Tarefa não encontrada'; END IF;
  UPDATE public.crm_tasks SET title = v_title, due_at = v_due, assignee_auth_uid = v_assignee, assignee_name = v_assignee_name WHERE id = p_id;
  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_crm_task_done(p_id UUID, p_done BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_task public.crm_tasks%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  SELECT * INTO v_task FROM public.crm_tasks WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.crm_can_store(v_task.tenant_id, v_task.unit_id) THEN RAISE EXCEPTION 'Tarefa não encontrada'; END IF;
  UPDATE public.crm_tasks SET done_at = CASE WHEN p_done THEN NOW() END WHERE id = p_id;
  IF p_done AND v_task.done_at IS NULL THEN
    PERFORM public.crm_log(v_task.contact_id, v_task.deal_id, 'TASK', 'Tarefa feita: ' || v_task.title, v_me.display_name);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_crm_task(p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_task public.crm_tasks%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.crm_me()) THEN RAISE EXCEPTION 'Sem acesso ao CRM'; END IF;
  SELECT * INTO v_task FROM public.crm_tasks WHERE id = p_id;
  IF NOT FOUND OR NOT public.crm_can_store(v_task.tenant_id, v_task.unit_id) THEN RAISE EXCEPTION 'Tarefa não encontrada'; END IF;
  DELETE FROM public.crm_tasks WHERE id = p_id;
END;
$$;

-- Funil e etapas (so o dono). p_stages: [{id?, name, color, type}] na ordem da tela.
-- Etapa removida so se nao tiver card. Exige uma etapa Ganho, uma Perdido e ao menos uma aberta.
CREATE OR REPLACE FUNCTION public.save_crm_pipeline(p_id UUID, p_name TEXT, p_active BOOLEAN, p_stages JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
  v_id UUID := p_id;
  v_stage JSONB;
  v_position INTEGER := 0;
  v_keep UUID[] := '{}';
  v_stage_id UUID;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND OR v_me.kind <> 'OWNER' THEN RAISE EXCEPTION 'Só o dono altera os funis'; END IF;
  IF NULLIF(BTRIM(COALESCE(p_name, '')), '') IS NULL THEN RAISE EXCEPTION 'Informe o nome do funil'; END IF;
  IF jsonb_typeof(p_stages) <> 'array' THEN RAISE EXCEPTION 'Etapas inválidas'; END IF;
  IF (SELECT COUNT(*) FROM jsonb_array_elements(p_stages) AS item WHERE item->>'type' = 'WON') <> 1
    OR (SELECT COUNT(*) FROM jsonb_array_elements(p_stages) AS item WHERE item->>'type' = 'LOST') <> 1
    OR (SELECT COUNT(*) FROM jsonb_array_elements(p_stages) AS item WHERE item->>'type' IN ('OPEN', 'QUEUE')) < 1 THEN
    RAISE EXCEPTION 'O funil precisa de uma etapa Ganho, uma Perdido e ao menos uma etapa aberta';
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.crm_pipelines (tenant_id, name, position, is_active)
    VALUES (v_me.tenant_id, BTRIM(p_name), COALESCE((SELECT MAX(position) + 1 FROM public.crm_pipelines WHERE tenant_id = v_me.tenant_id), 0), COALESCE(p_active, true))
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.crm_pipelines SET name = BTRIM(p_name), is_active = COALESCE(p_active, is_active)
    WHERE id = v_id AND tenant_id = v_me.tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Funil não encontrado'; END IF;
  END IF;

  FOR v_stage IN SELECT value FROM jsonb_array_elements(p_stages) LOOP
    IF NULLIF(BTRIM(COALESCE(v_stage->>'name', '')), '') IS NULL THEN RAISE EXCEPTION 'Toda etapa precisa de nome'; END IF;
    v_stage_id := NULLIF(v_stage->>'id', '')::UUID;
    IF v_stage_id IS NOT NULL THEN
      UPDATE public.crm_stages SET name = BTRIM(v_stage->>'name'), color = COALESCE(NULLIF(v_stage->>'color', ''), color),
        stage_type = v_stage->>'type', position = v_position
      WHERE id = v_stage_id AND pipeline_id = v_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Etapa não encontrada'; END IF;
    ELSE
      INSERT INTO public.crm_stages (tenant_id, pipeline_id, name, color, stage_type, position)
      VALUES (v_me.tenant_id, v_id, BTRIM(v_stage->>'name'), COALESCE(NULLIF(v_stage->>'color', ''), '#64748b'), v_stage->>'type', v_position)
      RETURNING id INTO v_stage_id;
    END IF;
    v_keep := v_keep || v_stage_id;
    v_position := v_position + 1;
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.crm_deals WHERE pipeline_id = v_id AND NOT (stage_id = ANY (v_keep))) THEN
    RAISE EXCEPTION 'Há cards numa etapa que você tirou: mova os cards antes';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_deals AS deal JOIN public.crm_stages AS stage ON stage.id = deal.stage_id
    WHERE deal.pipeline_id = v_id AND ((deal.status = 'OPEN' AND stage.stage_type NOT IN ('OPEN', 'QUEUE'))
      OR (deal.status = 'WON' AND stage.stage_type <> 'WON') OR (deal.status = 'LOST' AND stage.stage_type <> 'LOST'))) THEN
    RAISE EXCEPTION 'Uma etapa com cards mudou de tipo (aberta, ganho ou perdido): mova os cards antes';
  END IF;
  DELETE FROM public.crm_stages WHERE pipeline_id = v_id AND NOT (id = ANY (v_keep));
  RETURN v_id;
END;
$$;

-- ---------------- Atendentes (login proprio) ----------------

-- Login do atendente: o ERP chama ao entrar (sem app_users).
CREATE OR REPLACE FUNCTION public.get_my_crm_attendant()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('tenantId', attendant.tenant_id, 'unitId', attendant.unit_id, 'name', attendant.display_name,
    'username', attendant.username, 'isActive', attendant.is_active,
    'tenantActive', public.crm_tenant_active(attendant.tenant_id))
  FROM public.crm_attendants AS attendant WHERE attendant.auth_uid = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.list_crm_attendants()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND OR v_me.kind <> 'OWNER' THEN RAISE EXCEPTION 'Só o dono vê a equipe do CRM'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('authUid', attendant.auth_uid, 'username', attendant.username,
      'name', attendant.display_name, 'unitId', attendant.unit_id, 'pdvOperatorId', attendant.pdv_operator_id,
      'sellerCode', operator.code, 'sellerName', operator.name, 'isActive', attendant.is_active,
      'lastSignInAt', auth_user.last_sign_in_at) ORDER BY attendant.display_name)
    FROM public.crm_attendants AS attendant
    LEFT JOIN public.pdv_operators AS operator ON operator.id = attendant.pdv_operator_id
    LEFT JOIN auth.users AS auth_user ON auth_user.id = attendant.auth_uid
    WHERE attendant.tenant_id = v_me.tenant_id
  ), '[]'::JSONB);
END;
$$;

-- Vendedores do PDV para ligar ao atendente (so o dono).
CREATE OR REPLACE FUNCTION public.list_crm_pdv_sellers()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND OR v_me.kind <> 'OWNER' THEN RAISE EXCEPTION 'Só o dono vê os vendedores'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', operator.id, 'name', operator.name, 'code', operator.code,
      'unitId', operator.unit_id) ORDER BY operator.name)
    FROM public.pdv_operators AS operator
    WHERE operator.tenant_id = v_me.tenant_id AND operator.is_active AND operator.code IS NOT NULL), '[]'::JSONB);
END;
$$;

-- Cria (so a Edge Function manage-crm-users, com a chave de servico) ou altera (dono pelo ERP).
CREATE OR REPLACE FUNCTION public.save_crm_attendant(
  p_caller UUID, p_auth_uid UUID, p_username TEXT, p_name TEXT, p_unit_id TEXT, p_pdv_operator_id UUID, p_create BOOLEAN DEFAULT false
)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_caller public.app_users%ROWTYPE;
BEGIN
  IF auth.role() <> 'service_role' THEN p_caller := auth.uid(); END IF;
  SELECT * INTO v_caller FROM public.app_users WHERE auth_uid = p_caller;
  IF NOT FOUND OR v_caller.role <> 'ADMIN' OR v_caller.tenant_id IS NULL OR NOT COALESCE(v_caller.is_active, true) THEN
    RAISE EXCEPTION 'Só o dono da empresa gerencia os atendentes';
  END IF;
  IF NULLIF(BTRIM(COALESCE(p_name, '')), '') IS NULL THEN RAISE EXCEPTION 'Informe o nome do atendente'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_configs WHERE tenant_id = v_caller.tenant_id AND unit_id = p_unit_id AND unit_id <> 'central') THEN
    RAISE EXCEPTION 'Escolha a loja do atendente';
  END IF;
  IF p_pdv_operator_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.pdv_operators WHERE id = p_pdv_operator_id AND tenant_id = v_caller.tenant_id AND unit_id = p_unit_id) THEN
    RAISE EXCEPTION 'O vendedor do PDV precisa ser da mesma loja';
  END IF;
  IF p_pdv_operator_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.crm_attendants WHERE pdv_operator_id = p_pdv_operator_id AND auth_uid <> p_auth_uid) THEN
    RAISE EXCEPTION 'Este vendedor do PDV já está ligado a outro atendente';
  END IF;
  IF p_create THEN
    IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'Atendente novo é criado pelo serviço de usuários'; END IF;
    INSERT INTO public.crm_attendants (auth_uid, tenant_id, unit_id, username, display_name, pdv_operator_id)
    VALUES (p_auth_uid, v_caller.tenant_id, p_unit_id, lower(BTRIM(p_username)), BTRIM(p_name), p_pdv_operator_id);
  ELSE
    UPDATE public.crm_attendants SET display_name = BTRIM(p_name), unit_id = p_unit_id, pdv_operator_id = p_pdv_operator_id
    WHERE auth_uid = p_auth_uid AND tenant_id = v_caller.tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Atendente não encontrado'; END IF;
  END IF;
END;
$$;

-- Ativar/desativar (a Edge Function tambem bloqueia o login). So pela chave de servico.
CREATE OR REPLACE FUNCTION public.set_crm_attendant_active(p_caller UUID, p_auth_uid UUID, p_active BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_caller public.app_users%ROWTYPE;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'Função restrita ao serviço de usuários'; END IF;
  SELECT * INTO v_caller FROM public.app_users WHERE auth_uid = p_caller;
  IF NOT FOUND OR v_caller.role <> 'ADMIN' OR v_caller.tenant_id IS NULL THEN RAISE EXCEPTION 'Só o dono da empresa gerencia os atendentes'; END IF;
  UPDATE public.crm_attendants SET is_active = p_active WHERE auth_uid = p_auth_uid AND tenant_id = v_caller.tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Atendente não encontrado'; END IF;
END;
$$;

-- ---------------- Ganho automatico pela venda do PDV ----------------
-- Venda concluida com cliente (CPF): liga o contato do CRM com o mesmo telefone ao cadastro e
-- fecha como Ganho o card aberto mais recente desse contato, com o valor real da venda.
-- Nunca recusa a venda: qualquer erro aqui so vira aviso no log do banco.
CREATE OR REPLACE FUNCTION public.crm_link_sale()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_phone TEXT;
  v_contact public.crm_contacts%ROWTYPE;
  v_deal public.crm_deals%ROWTYPE;
  v_stage UUID;
  v_label TEXT;
BEGIN
  IF NEW.status <> 'CONCLUIDA' OR NEW.customer_id IS NULL THEN RETURN NULL; END IF;
  BEGIN
    SELECT public.crm_normalize_phone(customer.phone) INTO v_phone
    FROM public.customers AS customer WHERE customer.tenant_id = NEW.tenant_id AND customer.id = NEW.customer_id;
    IF v_phone IS NOT NULL THEN
      UPDATE public.crm_contacts SET customer_id = NEW.customer_id, updated_at = NOW()
      WHERE tenant_id = NEW.tenant_id AND customer_id IS NULL AND phone = v_phone;
    END IF;

    SELECT * INTO v_contact FROM public.crm_contacts
    WHERE tenant_id = NEW.tenant_id AND customer_id = NEW.customer_id
    ORDER BY (unit_id = NEW.unit_id) DESC, last_activity_at DESC LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;

    v_label := 'Venda ' || COALESCE(NULLIF(NEW.invoice_number, ''), NEW.id) || ' no PDV: ' || public.format_brl(NEW.gross_amount);
    SELECT deal.* INTO v_deal FROM public.crm_deals AS deal
    JOIN public.crm_contacts AS contact ON contact.id = deal.contact_id
    WHERE deal.tenant_id = NEW.tenant_id AND deal.status = 'OPEN' AND contact.customer_id = NEW.customer_id
    ORDER BY (deal.unit_id = NEW.unit_id) DESC, deal.updated_at DESC LIMIT 1
    FOR UPDATE OF deal;
    IF FOUND THEN
      SELECT id INTO v_stage FROM public.crm_stages WHERE pipeline_id = v_deal.pipeline_id AND stage_type = 'WON' ORDER BY position LIMIT 1;
      UPDATE public.crm_deals SET status = 'WON', stage_id = COALESCE(v_stage, stage_id), won_amount = NEW.gross_amount,
        won_sale_id = NEW.id, won_by = 'PDV', lost_reason = NULL, closed_at = NOW(), stage_entered_at = NOW(), updated_at = NOW()
      WHERE id = v_deal.id;
      PERFORM public.crm_log(v_deal.contact_id, v_deal.id, 'WON', v_label, COALESCE(NEW.seller_name, 'PDV'));
    ELSE
      PERFORM public.crm_log(v_contact.id, NULL, 'SALE', v_label, COALESCE(NEW.seller_name, 'PDV'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'CRM: venda % não foi ligada ao CRM (%).', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_link_sale() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_sale_crm_link ON public.sales;
CREATE TRIGGER zz_sale_crm_link
  AFTER INSERT ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.crm_link_sale();

-- ---------------- Permissoes das RPCs ----------------
REVOKE ALL ON FUNCTION public.get_crm_bootstrap() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_crm_contacts() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_crm_deals(INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_crm_tasks() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_crm_activities(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_crm_contact_purchases(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.search_crm_products(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_crm_contact(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_crm_contact(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_crm_deal(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.move_crm_deal(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_crm_deal(UUID, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.add_crm_note(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_crm_task(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_crm_task_done(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_crm_task(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_crm_pipeline(UUID, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_crm_attendant() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_crm_attendants() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_crm_pdv_sellers() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_crm_attendant(UUID, UUID, TEXT, TEXT, TEXT, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_crm_attendant_active(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_crm_bootstrap() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_crm_contacts() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_crm_deals(INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_crm_tasks() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_crm_activities(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_crm_contact_purchases(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_crm_products(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_crm_contact(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_crm_contact(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_crm_deal(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.move_crm_deal(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_crm_deal(UUID, TEXT, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_crm_note(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_crm_task(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_crm_task_done(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_crm_task(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_crm_pipeline(UUID, TEXT, BOOLEAN, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_crm_attendant() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_crm_attendants() TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_crm_pdv_sellers() TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_crm_attendant(UUID, UUID, TEXT, TEXT, TEXT, UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_crm_attendant_active(UUID, UUID, BOOLEAN) TO service_role;
