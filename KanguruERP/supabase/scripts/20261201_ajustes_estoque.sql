-- Ajustes de estoque pedidos pelo usuário em 01/12/2026:
--   1) HEADSET GAMER REDRAGON PELOPS PRO PRETO S/F (código H818): fica com 1 unidade
--   2) HEADSET GAMER REDRAGON LUNA PRO PRETO S/F (código H540-PRO): fica com 1 unidade
--   3) TECLADO REDRAGON FIZZ RGB MAGNETICO (código 6950376733580): estoque zerado e cadastro apagado
-- Cada saída grava um movimento AJUSTE com o motivo (o custo médio da loja não muda).
-- Teclado: se nunca apareceu em venda, reserva ou devolução, o cadastro é APAGADO de vez (com os
-- movimentos e custos dele). Se já apareceu, não dá para apagar (as vendas antigas precisam dele):
-- o estoque é zerado e o cadastro fica ARQUIVADO (some do catálogo, do PDV e da busca).
-- Tudo ou nada: se algo não bater com o esperado, nada é gravado. Rodar uma vez só.

DO $$
DECLARE
  v_admin UUID;
  v_tenant UUID;
  v_operator TEXT;
  v_count INTEGER;
  v_product RECORD;
  v_quantities JSONB;
  v_unit TEXT;
  v_qty INTEGER;
  v_total INTEGER;
  v_remove INTEGER;
  v_target RECORD;
  v_reason TEXT;
BEGIN
  SELECT COUNT(*) INTO v_count FROM public.app_users WHERE role = 'ADMIN';
  IF v_count <> 1 THEN RAISE EXCEPTION 'Esperava 1 usuário ADMIN, achei %. Nada foi gravado.', v_count; END IF;
  SELECT auth_uid, tenant_id, COALESCE(NULLIF(BTRIM(display_name), ''), 'Dono') INTO v_admin, v_tenant, v_operator
  FROM public.app_users WHERE role = 'ADMIN';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::TEXT, true);

  -- Código, nome esperado (início), quantidade final.
  FOR v_target IN
    SELECT * FROM (VALUES
      ('H818', 'HEADSET GAMER REDRAGON PELOPS PRO%', 1),
      ('H540-PRO', 'HEADSET GAMER REDRAGON LUNA PRO%', 1),
      ('6950376733580', 'TECLADO REDRAGON FIZZ%', 0)
    ) AS t(sku, name_like, final_qty)
  LOOP
    SELECT COUNT(*) INTO v_count FROM public.products
    WHERE tenant_id = v_tenant AND sku = v_target.sku AND name ILIKE v_target.name_like;
    IF v_count <> 1 THEN RAISE EXCEPTION 'Esperava 1 produto com código % (%), achei %. Nada foi gravado.', v_target.sku, v_target.name_like, v_count; END IF;
    SELECT id, name, COALESCE(is_serialized, false) AS serialized INTO v_product FROM public.products
    WHERE tenant_id = v_tenant AND sku = v_target.sku AND name ILIKE v_target.name_like;
    IF v_product.serialized THEN RAISE EXCEPTION '% tem número de série: ajuste pelo ERP. Nada foi gravado.', v_product.name; END IF;

    SELECT quantities INTO v_quantities FROM public.inventory
    WHERE tenant_id = v_tenant AND product_id = v_product.id FOR UPDATE;
    IF v_quantities IS NULL THEN RAISE EXCEPTION 'Estoque de % não encontrado. Nada foi gravado.', v_product.name; END IF;

    SELECT COALESCE(SUM(GREATEST(COALESCE((value ->> 'qty')::INTEGER, 0), 0)), 0) INTO v_total
    FROM jsonb_each(v_quantities);
    IF v_total <= v_target.final_qty THEN
      RAISE EXCEPTION '% já está com % unidade(s) (pedido: %). Nada foi gravado.', v_product.name, v_total, v_target.final_qty;
    END IF;
    IF v_target.final_qty > 0 AND (SELECT COUNT(*) FROM jsonb_each(v_quantities) WHERE COALESCE((value ->> 'qty')::INTEGER, 0) > 0) <> 1 THEN
      RAISE EXCEPTION '% tem estoque em mais de uma loja: ajuste pelo ERP. Nada foi gravado.', v_product.name;
    END IF;

    v_reason := CASE WHEN v_target.final_qty = 0
      THEN 'Correção 01/12/2026: estoque zerado e cadastro apagado a pedido do dono'
      ELSE 'Correção 01/12/2026: estoque ajustado para ' || v_target.final_qty || ' unidade(s) a pedido do dono' END;

    FOR v_unit IN SELECT jsonb_object_keys(v_quantities) LOOP
      v_qty := COALESCE((v_quantities -> v_unit ->> 'qty')::INTEGER, 0);
      CONTINUE WHEN v_qty <= 0;
      v_remove := v_qty - v_target.final_qty;
      CONTINUE WHEN v_remove <= 0;
      v_quantities := jsonb_set(v_quantities, ARRAY[v_unit, 'qty'], to_jsonb(v_target.final_qty), true);
      INSERT INTO public.movements (
        id, tenant_id, product_id, variation_id, from_unit_id, to_unit_id, type, quantity,
        serials, card_condition, operator_id, operator_name, timestamp, reason, unit_cost
      ) VALUES (
        gen_random_uuid()::TEXT, v_tenant, v_product.id, NULL, v_unit, 'AJUSTE', 'AJUSTE', v_remove,
        NULL, NULL, v_admin::TEXT, v_operator, NOW(), v_reason,
        ROUND(public.get_store_avg_cost(v_tenant, v_product.id, v_unit), 4)
      );
      RAISE NOTICE '%: % unidade(s) retirada(s) na loja %.', v_product.name, v_remove, v_unit;
    END LOOP;

    UPDATE public.inventory SET quantities = v_quantities, updated_at = NOW()
    WHERE tenant_id = v_tenant AND product_id = v_product.id;

    -- Teclado: apagar o cadastro (ou arquivar, se já tem história de venda).
    IF v_target.final_qty = 0 THEN
      IF EXISTS (SELECT 1 FROM public.sales
                 WHERE tenant_id = v_tenant AND items @> jsonb_build_array(jsonb_build_object('productId', v_product.id))) THEN
        UPDATE public.products SET archived_at = NOW() WHERE tenant_id = v_tenant AND id = v_product.id;
        RAISE NOTICE '%: já aparece em venda, cadastro ARQUIVADO (não apagado).', v_product.name;
      ELSE
        BEGIN
          UPDATE public.supplier_catalog_items item SET product_id = NULL
          FROM public.supplier_catalogs catalog
          WHERE catalog.id = item.catalog_id AND catalog.tenant_id = v_tenant AND item.product_id = v_product.id;
          DELETE FROM public.product_store_costs WHERE tenant_id = v_tenant AND product_id = v_product.id;
          DELETE FROM public.movements WHERE tenant_id = v_tenant AND product_id = v_product.id;
          DELETE FROM public.inventory WHERE tenant_id = v_tenant AND product_id = v_product.id;
          DELETE FROM public.products WHERE tenant_id = v_tenant AND id = v_product.id;
          RAISE NOTICE '%: cadastro APAGADO.', v_product.name;
        EXCEPTION WHEN foreign_key_violation THEN
          -- Ainda ligado a reserva, devolução, balanço etc.: arquiva.
          UPDATE public.products SET archived_at = NOW() WHERE tenant_id = v_tenant AND id = v_product.id;
          RAISE NOTICE '%: ligado a outro registro (%), cadastro ARQUIVADO (não apagado).', v_product.name, SQLERRM;
        END;
      END IF;
    END IF;
  END LOOP;
END $$;

-- Conferência: os dois headsets com 1 unidade; o teclado não aparece (apagado) ou aparece com
-- qty 0 e "arquivado" preenchido.
select p.sku, p.name, p.archived_at as arquivado, inv.quantities
from public.products p
left join public.inventory inv on inv.tenant_id = p.tenant_id and inv.product_id = p.id
where p.sku in ('H818', 'H540-PRO', '6950376733580');
