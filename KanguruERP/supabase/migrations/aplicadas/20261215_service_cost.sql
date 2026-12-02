-- 20261215 - Custo do servico (R$ fixo por servico)
-- Desenho aprovado em 2026-12-02: campo "Custo (R$)" no cadastro do servico (so o ERP ve);
-- o custo vigente fica congelado no item da venda; vendas antigas continuam com custo zero.
-- ADITIVA: nenhuma funcao existente muda. As funcoes de venda (process_pos_terminal_sale e
-- import_pos_offline_sale) gravam o item de servico com costTotal 0; este gatilho troca pelo
-- custo do cadastro no momento em que a venda e gravada.
--
-- Como as duas funcoes gravam a venda: INSERT com os itens "crus" (sem costTotal) e depois
-- UPDATE com os itens normalizados (com costTotal). O gatilho so preenche quando o item ainda
-- nao tinha custo calculado antes (INSERT, ou UPDATE vindo de itens sem costTotal). Venda
-- antiga, ja normalizada, nunca e alterada (ex.: set_loose_part_cost regravando sales.items).
-- Erro no gatilho nunca recusa a venda.

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.services DROP CONSTRAINT IF EXISTS services_cost_price_check;
ALTER TABLE public.services ADD CONSTRAINT services_cost_price_check CHECK (cost_price >= 0);

CREATE OR REPLACE FUNCTION public.apply_sale_service_cost()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_items JSONB := '[]'::JSONB;
  v_item JSONB;
  v_changed BOOLEAN := false;
  v_cost NUMERIC;
  v_qty NUMERIC;
  v_total NUMERIC;
BEGIN
  IF NEW.items IS NULL OR jsonb_typeof(NEW.items) <> 'array' THEN
    RETURN NEW;
  END IF;

  -- UPDATE: so quando os itens anteriores ainda nao tinham custo calculado (venda sendo criada).
  IF TG_OP = 'UPDATE' THEN
    IF NEW.items IS NOT DISTINCT FROM OLD.items THEN
      RETURN NEW;
    END IF;
    IF OLD.items IS NOT NULL AND jsonb_typeof(OLD.items) = 'array' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(OLD.items) AS entries(value)
      WHERE jsonb_typeof(entries.value) = 'object' AND entries.value ? 'costTotal'
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  BEGIN
    FOR v_item IN SELECT entries.value FROM jsonb_array_elements(NEW.items) AS entries(value) LOOP
      IF jsonb_typeof(v_item) = 'object'
         AND UPPER(COALESCE(v_item->>'itemType', '')) = 'SERVICE'
         AND v_item ? 'costTotal'
         AND COALESCE(NULLIF(v_item->>'costTotal', '')::NUMERIC, 0) = 0
         AND NULLIF(v_item->>'serviceId', '') IS NOT NULL THEN
        SELECT GREATEST(COALESCE(service.cost_price, 0), 0) INTO v_cost
        FROM public.services AS service
        WHERE service.tenant_id = NEW.tenant_id AND service.id = v_item->>'serviceId';
        v_qty := COALESCE(NULLIF(v_item->>'quantity', '')::NUMERIC, 0);
        IF COALESCE(v_cost, 0) > 0 AND v_qty > 0 THEN
          v_total := ROUND(v_cost * v_qty, 2);
          v_item := v_item || jsonb_build_object('unitCost', ROUND(v_total / v_qty, 4), 'costTotal', v_total);
          v_changed := true;
        END IF;
      END IF;
      v_items := v_items || jsonb_build_array(v_item);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RETURN NEW;
  END;

  IF v_changed THEN
    NEW.items := v_items;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_sale_service_cost() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_sale_service_cost ON public.sales;
CREATE TRIGGER zz_sale_service_cost
  BEFORE INSERT OR UPDATE OF items ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.apply_sale_service_cost();

-- Painel da Rede: network_store_metrics (copia da 20261115) passa a somar o custo dos servicos
-- tambem. Unica troca: o custo soma todos os itens (antes so PRODUCT). Vendas antigas tem
-- servico com custo 0, entao os numeros antigos nao mudam.
-- md5 vivo esperado antes de aplicar (versao da 20261115):
--   select md5(prosrc) from pg_proc where proname='network_store_metrics';
--   597448e47205743e6612f480b43353c1 (LF) ou cd8eff1377b8249eadd0dc6336a9d320 (CRLF). Se nao bater, PARAR.
CREATE OR REPLACE FUNCTION public.network_store_metrics(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.network_users%ROWTYPE := public.current_network_user();
BEGIN
  RETURN COALESCE((
    WITH stores AS (
      SELECT store.tenant_id, store.unit_id, store.trade_name
      FROM public.store_configs AS store
      JOIN public.tenants AS tenant ON tenant.id = store.tenant_id
      WHERE tenant.network_id = v_me.network_id AND store.unit_id <> 'central'
    ), period_sales AS (
      SELECT sale.*
      FROM public.sales AS sale
      JOIN stores ON stores.tenant_id = sale.tenant_id AND stores.unit_id = sale.unit_id
      WHERE sale.status = 'CONCLUIDA' AND sale."timestamp" >= p_from AND sale."timestamp" < p_to
    ), sale_totals AS (
      SELECT sale.tenant_id, sale.unit_id,
        COUNT(*) AS sales_count,
        COALESCE(SUM(sale.gross_amount), 0) AS gross,
        COALESCE(SUM(sale.fee_amount), 0) AS fees,
        COALESCE(SUM((
          SELECT SUM(COALESCE(NULLIF(item->>'costTotal', '')::NUMERIC, 0))
          FROM jsonb_array_elements(COALESCE(sale.items, '[]'::JSONB)) AS item
        )), 0) AS cost,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(sale.items, '[]'::JSONB)) AS item
          WHERE UPPER(COALESCE(item->>'itemType', 'PRODUCT')) = 'PRODUCT' AND NULLIF(item->>'costTotal', '') IS NULL
        )) AS missing_cost,
        COALESCE(SUM((
          SELECT SUM(COALESCE(NULLIF(item->>'lineTotal', '')::NUMERIC, 0))
          FROM jsonb_array_elements(COALESCE(sale.items, '[]'::JSONB)) AS item
          WHERE UPPER(COALESCE(item->>'itemType', '')) = 'SERVICE'
        )), 0) AS services
      FROM period_sales AS sale
      GROUP BY sale.tenant_id, sale.unit_id
    ), return_totals AS (
      SELECT sale.tenant_id, sale.unit_id,
        COALESCE(SUM(sale_return.total_amount), 0) AS returned,
        COALESCE(SUM((
          SELECT SUM(COALESCE(return_item.unit_cost, 0) * return_item.quantity)
          FROM public.sale_return_items AS return_item WHERE return_item.return_id = sale_return.id
        )), 0) AS cost_back
      FROM period_sales AS sale
      JOIN public.sale_returns AS sale_return ON sale_return.tenant_id = sale.tenant_id AND sale_return.sale_id = sale.id
      GROUP BY sale.tenant_id, sale.unit_id
    ), expense_totals AS (
      SELECT expense.tenant_id, expense.unit_id, COALESCE(SUM(expense.amount), 0) AS expenses
      FROM public.expenses AS expense
      JOIN stores ON stores.tenant_id = expense.tenant_id AND stores.unit_id = expense.unit_id
      WHERE expense."timestamp" >= p_from AND expense."timestamp" < p_to
      GROUP BY expense.tenant_id, expense.unit_id
    )
    SELECT jsonb_agg(jsonb_build_object(
      'tenantId', stores.tenant_id, 'unitId', stores.unit_id, 'storeName', stores.trade_name,
      'salesCount', COALESCE(sale_totals.sales_count, 0),
      'gross', ROUND(COALESCE(sale_totals.gross, 0), 2),
      'returned', ROUND(COALESCE(return_totals.returned, 0), 2),
      'cost', ROUND(COALESCE(sale_totals.cost, 0) - COALESCE(return_totals.cost_back, 0), 2),
      'fees', ROUND(COALESCE(sale_totals.fees, 0), 2),
      'expenses', ROUND(COALESCE(expense_totals.expenses, 0), 2),
      'services', ROUND(COALESCE(sale_totals.services, 0), 2),
      'salesMissingCost', COALESCE(sale_totals.missing_cost, 0)
    ) ORDER BY stores.trade_name)
    FROM stores
    LEFT JOIN sale_totals ON sale_totals.tenant_id = stores.tenant_id AND sale_totals.unit_id = stores.unit_id
    LEFT JOIN return_totals ON return_totals.tenant_id = stores.tenant_id AND return_totals.unit_id = stores.unit_id
    LEFT JOIN expense_totals ON expense_totals.tenant_id = stores.tenant_id AND expense_totals.unit_id = stores.unit_id
  ), '[]'::JSONB);
END;
$$;

REVOKE ALL ON FUNCTION public.network_store_metrics(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.network_store_metrics(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

-- Conferencia depois de aplicar:
-- select column_name, data_type, column_default from information_schema.columns
--  where table_schema='public' and table_name='services' and column_name='cost_price';
-- select tgname from pg_trigger where tgrelid='public.sales'::regclass and tgname='zz_sale_service_cost';
