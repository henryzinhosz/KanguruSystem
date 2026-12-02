-- Excluir produto pelo ERP (desenho aprovado em 2026-12-01). Aditiva: só funções novas.
--
-- Só o dono (ADMIN). Antes de confirmar, o ERP pergunta o que vai acontecer (get_product_delete_preview):
-- - APAGAR: produto sem nenhuma história (nunca vendido, reservado, devolvido, avariado, contado em
--   balanço, com serial, em conta a receber, orçamento ou junção) → apagado de vez, com o estoque,
--   o custo médio e as entradas/ajustes dele.
-- - ARQUIVAR: produto com história → não dá para apagar (vendas antigas, notas e garantias apontam
--   para ele): o estoque sem serial é zerado (movimento AJUSTE com o motivo) e o cadastro some do
--   catálogo, do PDV, da busca e dos alertas (continua nas vendas antigas e em "Mostrar arquivados").
-- - BLOQUEADO: reserva ativa com o produto ou unidade com número de série ainda em estoque/reservada.
-- Tudo fica no Registro de ações (gatilho de products) e nos movimentos de estoque.

CREATE OR REPLACE FUNCTION public.product_delete_check(p_tenant_id UUID, p_product_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product public.products%ROWTYPE;
  v_history TEXT[] := ARRAY[]::TEXT[];
  v_blockers TEXT[] := ARRAY[]::TEXT[];
  v_stock INTEGER := 0;
  v_serial_in_stock INTEGER := 0;
  v_ref JSONB := jsonb_build_array(jsonb_build_object('productId', p_product_id));
BEGIN
  SELECT * INTO v_product FROM public.products WHERE tenant_id = p_tenant_id AND id = p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado'; END IF;

  SELECT COALESCE(SUM(GREATEST(COALESCE((value ->> 'qty')::INTEGER, 0), 0)), 0) INTO v_stock
  FROM public.inventory inv, jsonb_each(COALESCE(inv.quantities, '{}'::JSONB))
  WHERE inv.tenant_id = p_tenant_id AND inv.product_id = p_product_id;

  -- Impedimentos
  IF EXISTS (SELECT 1 FROM public.product_reservation_items item
             JOIN public.product_reservations reservation ON reservation.id = item.reservation_id
             WHERE item.tenant_id = p_tenant_id AND item.product_id = p_product_id AND reservation.status = 'ATIVA') THEN
    v_blockers := v_blockers || 'Tem reserva ativa com este produto: converta ou cancele a reserva antes.';
  END IF;
  SELECT COUNT(*) INTO v_serial_in_stock FROM public.product_serial_units
  WHERE tenant_id = p_tenant_id AND product_id = p_product_id AND status IN ('DISPONIVEL', 'RESERVADO');
  IF v_serial_in_stock > 0 THEN
    v_blockers := v_blockers || (v_serial_in_stock || ' unidade(s) com número de série ainda em estoque: venda, transfira ou dê baixa pelo Balanço antes.');
  END IF;

  -- História (impede apagar de vez)
  IF EXISTS (SELECT 1 FROM public.sales WHERE tenant_id = p_tenant_id AND items @> v_ref) THEN v_history := v_history || 'vendas'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.product_reservation_items WHERE tenant_id = p_tenant_id AND product_id = p_product_id) THEN v_history := v_history || 'reservas'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.sale_return_items WHERE tenant_id = p_tenant_id AND product_id = p_product_id) THEN v_history := v_history || 'devoluções'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.product_damaged_stock WHERE tenant_id = p_tenant_id AND product_id = p_product_id) THEN v_history := v_history || 'avariados'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.product_serial_units WHERE tenant_id = p_tenant_id AND product_id = p_product_id) THEN v_history := v_history || 'unidades com número de série'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.stock_count_items WHERE tenant_id = p_tenant_id AND product_id = p_product_id) THEN v_history := v_history || 'balanços'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.receivable_titles WHERE tenant_id = p_tenant_id AND items @> v_ref) THEN v_history := v_history || 'contas a receber'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.pos_quotes WHERE tenant_id = p_tenant_id AND items @> v_ref) OR v_product.quote_id IS NOT NULL THEN v_history := v_history || 'orçamentos de PC'::TEXT; END IF;
  IF EXISTS (SELECT 1 FROM public.products WHERE tenant_id = p_tenant_id AND archived_into = p_product_id) THEN v_history := v_history || 'produtos juntados a ele'::TEXT; END IF;

  RETURN jsonb_build_object(
    'mode', CASE WHEN array_length(v_blockers, 1) > 0 THEN 'BLOQUEADO'
                 WHEN array_length(v_history, 1) > 0 THEN 'ARQUIVAR'
                 ELSE 'APAGAR' END,
    'name', v_product.name,
    'sku', v_product.sku,
    'stock', v_stock,
    'archived', v_product.archived_at IS NOT NULL,
    'history', to_jsonb(v_history),
    'blockers', to_jsonb(v_blockers)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.product_delete_check(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- ERP: o que vai acontecer (só o dono).
CREATE OR REPLACE FUNCTION public.get_product_delete_preview(p_product_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant_id UUID := public.current_user_tenant_id();
BEGIN
  IF v_tenant_id IS NULL OR NOT public.current_user_is_admin() THEN
    RAISE EXCEPTION 'Só o dono da empresa exclui produtos';
  END IF;
  RETURN public.product_delete_check(v_tenant_id, p_product_id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_product_delete_preview(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_delete_preview(TEXT) TO authenticated;

-- ERP: exclui (APAGAR) ou arquiva (ARQUIVAR). Devolve { mode }.
CREATE OR REPLACE FUNCTION public.delete_product(p_product_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant_id UUID := public.current_user_tenant_id();
  v_check JSONB;
  v_mode TEXT;
  v_operator TEXT;
  v_quantities JSONB;
  v_unit TEXT;
  v_qty INTEGER;
BEGIN
  IF v_tenant_id IS NULL OR NOT public.current_user_is_admin() THEN
    RAISE EXCEPTION 'Só o dono da empresa exclui produtos';
  END IF;
  PERFORM 1 FROM public.products WHERE tenant_id = v_tenant_id AND id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produto não encontrado'; END IF;

  v_check := public.product_delete_check(v_tenant_id, p_product_id);
  v_mode := v_check ->> 'mode';
  IF v_mode = 'BLOQUEADO' THEN
    RAISE EXCEPTION '%', v_check -> 'blockers' ->> 0;
  END IF;

  SELECT COALESCE(NULLIF(BTRIM(display_name), ''), 'Usuário do ERP') INTO v_operator
  FROM public.app_users WHERE auth_uid = auth.uid() LIMIT 1;

  IF v_mode = 'APAGAR' THEN
    BEGIN
      UPDATE public.supplier_catalog_items item SET product_id = NULL
      FROM public.supplier_catalogs catalog
      WHERE catalog.id = item.catalog_id AND catalog.tenant_id = v_tenant_id AND item.product_id = p_product_id;
      DELETE FROM public.product_store_costs WHERE tenant_id = v_tenant_id AND product_id = p_product_id;
      DELETE FROM public.movements WHERE tenant_id = v_tenant_id AND product_id = p_product_id;
      DELETE FROM public.inventory WHERE tenant_id = v_tenant_id AND product_id = p_product_id;
      DELETE FROM public.products WHERE tenant_id = v_tenant_id AND id = p_product_id;
      RETURN jsonb_build_object('mode', 'APAGAR');
    EXCEPTION WHEN foreign_key_violation THEN
      -- Ligado a algum registro que a verificação não conhece: arquiva em vez de apagar.
      v_mode := 'ARQUIVAR';
    END;
  END IF;

  -- ARQUIVAR: zera o estoque sem serial (com movimento) e esconde o cadastro.
  SELECT quantities INTO v_quantities FROM public.inventory
  WHERE tenant_id = v_tenant_id AND product_id = p_product_id FOR UPDATE;
  IF v_quantities IS NOT NULL THEN
    FOR v_unit IN SELECT jsonb_object_keys(v_quantities) LOOP
      v_qty := COALESCE((v_quantities -> v_unit ->> 'qty')::INTEGER, 0);
      CONTINUE WHEN v_qty <= 0;
      v_quantities := jsonb_set(v_quantities, ARRAY[v_unit, 'qty'], to_jsonb(0), true);
      INSERT INTO public.movements (
        id, tenant_id, product_id, variation_id, from_unit_id, to_unit_id, type, quantity,
        serials, card_condition, operator_id, operator_name, timestamp, reason, unit_cost
      ) VALUES (
        gen_random_uuid()::TEXT, v_tenant_id, p_product_id, NULL, v_unit, 'AJUSTE', 'AJUSTE', v_qty,
        NULL, NULL, auth.uid()::TEXT, v_operator, NOW(), 'Produto excluído pelo dono (estoque zerado e cadastro arquivado)',
        ROUND(public.get_store_avg_cost(v_tenant_id, p_product_id, v_unit), 4)
      );
    END LOOP;
    UPDATE public.inventory SET quantities = v_quantities, updated_at = NOW()
    WHERE tenant_id = v_tenant_id AND product_id = p_product_id;
  END IF;
  UPDATE public.products SET archived_at = COALESCE(archived_at, NOW())
  WHERE tenant_id = v_tenant_id AND id = p_product_id;
  RETURN jsonb_build_object('mode', 'ARQUIVAR');
END;
$$;

REVOKE ALL ON FUNCTION public.delete_product(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_product(TEXT) TO authenticated;
