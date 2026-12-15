-- =========================================================================
-- Painel da Rede: "Outras receitas" no lucro (pedido do usuario em 2026-12-14).
-- O ERP do franqueado soma no Lucro Real a parte de cada recebimento de Contas a Receber que e lucro
-- (receivable_payments.revenue_amount); o Painel da Rede nao somava, entao a rede via um lucro menor.
-- Unica troca em network_store_metrics (copia da 20261215, mesma assinatura e retorno): CTE other_income
-- e o campo novo 'otherIncome'. O repasse NAO muda (continua calculado so sobre vendas).
-- O ERP novo funciona antes e depois desta migration (sem o campo, conta 0).
--
-- md5 vivo esperado ANTES de aplicar (versao da 20261215):
--   select md5(prosrc) from pg_proc where proname = 'network_store_metrics';
--   631606619bf6dd87b82e92d28f7ad44f (LF) ou 535fefa9ff99ac76bfdf1a20926b1c48 (CRLF). Se nao bater, PARAR.
-- =========================================================================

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
    ), other_income AS (
      -- Contas a receber: so a parte de cada recebimento que e lucro (mesma regra do ERP:
      -- data do recebimento ao meio-dia no horario de Brasilia).
      SELECT payment.tenant_id, payment.unit_id, COALESCE(SUM(payment.revenue_amount), 0) AS amount
      FROM public.receivable_payments AS payment
      JOIN stores ON stores.tenant_id = payment.tenant_id AND stores.unit_id = payment.unit_id
      WHERE ((payment.paid_at + TIME '12:00') AT TIME ZONE 'America/Sao_Paulo') >= p_from
        AND ((payment.paid_at + TIME '12:00') AT TIME ZONE 'America/Sao_Paulo') < p_to
      GROUP BY payment.tenant_id, payment.unit_id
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
      'otherIncome', ROUND(COALESCE(other_income.amount, 0), 2),
      'salesMissingCost', COALESCE(sale_totals.missing_cost, 0)
    ) ORDER BY stores.trade_name)
    FROM stores
    LEFT JOIN sale_totals ON sale_totals.tenant_id = stores.tenant_id AND sale_totals.unit_id = stores.unit_id
    LEFT JOIN return_totals ON return_totals.tenant_id = stores.tenant_id AND return_totals.unit_id = stores.unit_id
    LEFT JOIN expense_totals ON expense_totals.tenant_id = stores.tenant_id AND expense_totals.unit_id = stores.unit_id
    LEFT JOIN other_income ON other_income.tenant_id = stores.tenant_id AND other_income.unit_id = stores.unit_id
  ), '[]'::JSONB);
END;
$$;

REVOKE ALL ON FUNCTION public.network_store_metrics(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.network_store_metrics(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

-- Conferencia depois de aplicar (deve mostrar 1 linha com otherIncome = true):
--   select position('otherIncome' in prosrc) > 0 as "otherIncome" from pg_proc where proname = 'network_store_metrics';
