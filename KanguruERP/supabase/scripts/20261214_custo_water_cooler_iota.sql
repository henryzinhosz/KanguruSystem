-- Corrige o custo do "WATER COOLER KALKAN IOTA V2 360MM RGB PRETO" (código 970598): estava R$ 3,00, o certo é
-- R$ 198,00 (pedido do usuário em 14/12/2026). Corrige o cadastro, o custo médio da loja e o custo gravado na
-- entrada de estoque. Recusa tudo se o produto já tiver venda (aí o custo congelado na venda também precisaria mudar).
-- Rodar uma vez só.

DO $$
DECLARE
  v_count INTEGER;
  v_tenant UUID;
  v_product TEXT;
  v_rows INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_count FROM public.products
  WHERE sku = '970598' AND name ILIKE 'WATER COOLER KALKAN IOTA%';
  IF v_count <> 1 THEN RAISE EXCEPTION 'Esperava 1 produto (código 970598), achei %. Nada foi gravado.', v_count; END IF;
  SELECT tenant_id, id INTO v_tenant, v_product FROM public.products
  WHERE sku = '970598' AND name ILIKE 'WATER COOLER KALKAN IOTA%';

  IF EXISTS (
    SELECT 1 FROM public.sales s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.items, '[]'::JSONB)) i
    WHERE s.tenant_id = v_tenant AND i->>'productId' = v_product
  ) THEN RAISE EXCEPTION 'Este produto já tem venda. Nada foi gravado: me avise para corrigir a venda junto.'; END IF;

  UPDATE public.products SET cost_price = 198 WHERE tenant_id = v_tenant AND id = v_product AND cost_price = 3;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'O custo do cadastro não é mais R$ 3,00. Nada foi gravado.'; END IF;

  UPDATE public.product_store_costs SET avg_cost = 198, updated_at = NOW()
  WHERE tenant_id = v_tenant AND product_id = v_product AND avg_cost = 3;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RAISE NOTICE 'Custo médio corrigido em % loja(s).', v_rows;

  UPDATE public.movements SET unit_cost = 198
  WHERE tenant_id = v_tenant AND product_id = v_product AND type = 'ENTRADA' AND unit_cost = 3;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RAISE NOTICE 'Entrada(s) de estoque corrigida(s): %.', v_rows;
END $$;

-- Conferência (deve mostrar 198 nas três colunas):
select p.name, p.cost_price as cadastro,
  (select string_agg(c.avg_cost::text, ', ') from public.product_store_costs c where c.tenant_id = p.tenant_id and c.product_id = p.id) as custo_medio_loja,
  (select string_agg(m.unit_cost::text, ', ') from public.movements m where m.tenant_id = p.tenant_id and m.product_id = p.id and m.type = 'ENTRADA') as entradas
from public.products p where p.sku = '970598';
