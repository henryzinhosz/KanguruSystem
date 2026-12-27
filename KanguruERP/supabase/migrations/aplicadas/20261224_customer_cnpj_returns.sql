-- Cliente com CNPJ, etapa 2 (desenho aprovado em 2026-12-25): reserva, vale-troca e
-- troca/devolucao aceitam o CNPJ da empresa (14 numeros), alem do CPF.
--  * customer_credits (vale-troca): CHECK passa a aceitar 11 ou 14 digitos.
--  * reserve_pos_cart: copia da 20261026 trocando so a checagem do documento (agora CPF ou CNPJ
--    validos; antes so conferia 11 digitos).
--  * process_pos_sale_return: copia da 20261111 trocando so is_valid_cpf -> is_valid_cpf_cnpj.
-- A funcao de venda nao muda (o debito do vale ja procura pelo documento da venda, qualquer tamanho).
-- Troca Gamer / Troca Phone continuam so com CPF (quem vende o aparelho e uma pessoa).
-- Depende da 20261222 (is_valid_cpf_cnpj), ja aplicada.
--
-- Antes de aplicar, conferir (uma consulta por vez):
-- 1) As 2 funcoes vivas sao as copiadas:
--   select proname, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('reserve_pos_cart','process_pos_sale_return');
--   (valores esperados abaixo; se nao bater, PARAR)
--   reserve_pos_cart         2a020bc852cd38d5105049fcc0e02864 (LF) ou 6441faa72a351680e8f63d79fbaab9d9 (CRLF)
--   process_pos_sale_return  d4bbf0163744a30a0029751eaa21eda3 (LF) ou 0b4c92bf27046b67b64f6dff4e652d4d (CRLF)
-- 2) Nome da regra do vale-troca (esperado customer_credits_customer_cpf_check):
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.customer_credits'::regclass and contype = 'c';
BEGIN;

ALTER TABLE public.customer_credits DROP CONSTRAINT IF EXISTS customer_credits_customer_cpf_check;
ALTER TABLE public.customer_credits ADD CONSTRAINT customer_credits_customer_cpf_check
  CHECK (customer_cpf ~ '^([0-9]{11}|[0-9]{14})$');

CREATE OR REPLACE FUNCTION public.reserve_pos_cart(
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_expires_at TIMESTAMPTZ,
  p_deposit_amount NUMERIC,
  p_deposit_payment_method TEXT,
  p_items JSONB,
  p_seller_code TEXT DEFAULT NULL,
  p_customer_cpf TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
  v_cash public.cash_register_sessions%ROWTYPE;
  v_config public.store_configs%ROWTYPE;
  v_reservation_id UUID := gen_random_uuid();
  item JSONB;
  v_product_id TEXT;
  v_quantity INTEGER;
  v_discount NUMERIC;
  v_unit_price NUMERIC;
  v_line_total NUMERIC;
  v_serialized BOOLEAN;
  v_sku TEXT;
  v_name TEXT;
  v_serial_unit_id UUID;
  v_serial_number TEXT;
  v_inventory public.inventory%ROWTYPE;
  v_available_quantity INTEGER;
  v_total NUMERIC := 0;
  v_seller public.pdv_operators%ROWTYPE;
  v_backorder BOOLEAN;
  v_customer_cpf TEXT := regexp_replace(COALESCE(p_customer_cpf, ''), '[^0-9]', '', 'g');
BEGIN
  SELECT * INTO v_terminal
  FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active terminal session required'; END IF;

  SELECT * INTO v_cash
  FROM public.cash_register_sessions
  WHERE terminal_id = v_terminal.id AND status = 'ABERTO'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Open cash register required before reserving'; END IF;

  SELECT * INTO v_config
  FROM public.store_configs
  WHERE tenant_id = v_terminal.tenant_id AND unit_id = v_terminal.unit_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store configuration not found'; END IF;

  -- Vendedor obrigatorio: e ele quem fica com a venda quando a reserva for convertida.
  v_seller := public.resolve_pos_seller(v_terminal.tenant_id, v_terminal.unit_id, p_seller_code);
  IF v_seller.id IS NULL THEN
    RAISE EXCEPTION 'Código de vendedor inválido para esta loja';
  END IF;

  IF NULLIF(BTRIM(p_customer_name), '') IS NULL THEN RAISE EXCEPTION 'Customer name is required'; END IF;
  -- CPF obrigatorio: o voucher e o documento de garantia da reserva.
  IF NOT public.is_valid_cpf_cnpj(v_customer_cpf) THEN RAISE EXCEPTION 'Customer CPF is required'; END IF;
  IF p_expires_at IS NULL OR p_expires_at <= NOW() THEN RAISE EXCEPTION 'Reservation deadline must be in the future'; END IF;
  IF p_deposit_amount IS NULL OR p_deposit_amount < 0 THEN RAISE EXCEPTION 'Deposit must be zero or greater'; END IF;
  IF p_deposit_amount > 0 AND p_deposit_payment_method NOT IN ('DINHEIRO', 'PIX', 'CREDITO', 'DEBITO') THEN
    RAISE EXCEPTION 'Select a valid payment method for the deposit';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Reservation items must be a JSON array';
  END IF;
  IF jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Reservation must contain at least one product';
  END IF;

  INSERT INTO public.product_reservations (
    id, tenant_id, unit_id, terminal_id, customer_name, customer_phone, expires_at,
    deposit_amount, deposit_payment_method, created_by, created_by_name,
    seller_id, seller_code, seller_name, customer_cpf
  ) VALUES (
    v_reservation_id, v_terminal.tenant_id, v_terminal.unit_id, v_terminal.id,
    BTRIM(p_customer_name), NULLIF(BTRIM(p_customer_phone), ''), p_expires_at,
    p_deposit_amount, CASE WHEN p_deposit_amount > 0 THEN p_deposit_payment_method ELSE NULL END,
    auth.uid()::TEXT, v_terminal.display_name,
    v_seller.id, v_seller.code, v_seller.name, v_customer_cpf
  );

  FOR item IN SELECT entries.value FROM jsonb_array_elements(p_items) AS entries(value) LOOP
    IF UPPER(COALESCE(item->>'itemType', 'PRODUCT')) <> 'PRODUCT' THEN
      RAISE EXCEPTION 'Only products can be reserved';
    END IF;
    v_product_id := item->>'productId';
    v_quantity := (item->>'quantity')::INTEGER;
    v_discount := COALESCE(NULLIF(item->>'discountPercent', '')::NUMERIC, 0);
    -- Encomenda: produto sem estoque agora, reservado para quando chegar.
    v_backorder := COALESCE(NULLIF(item->>'backorder', '')::BOOLEAN, false);
    IF v_quantity IS NULL OR v_quantity <= 0 THEN RAISE EXCEPTION 'Item quantity must be greater than zero'; END IF;
    -- Limite do produto; sem limite proprio, o padrao da loja.
    IF v_discount < 0 OR v_discount > public.pos_item_discount_limit(v_terminal.tenant_id, item, COALESCE(v_config.max_item_discount_percent, 0)) THEN
      RAISE EXCEPTION 'Discount exceeds the store limit of % percent',
        public.pos_item_discount_limit(v_terminal.tenant_id, item, COALESCE(v_config.max_item_discount_percent, 0));
    END IF;

    SELECT product.sell_price, COALESCE(product.is_serialized, false), product.sku, product.name
    INTO v_unit_price, v_serialized, v_sku, v_name
    FROM public.products AS product
    WHERE product.tenant_id = v_terminal.tenant_id AND product.id = v_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product % not found', v_product_id; END IF;
    v_line_total := ROUND(v_unit_price * v_quantity * (100 - v_discount) / 100, 2);

    IF v_serialized AND v_backorder THEN
      -- A unidade ainda nao existe: o serial e escolhido na entrega.
      IF v_quantity <> 1 OR NULLIF(item->>'serialUnitId', '') IS NOT NULL THEN
        RAISE EXCEPTION 'Backorder lines of serialized products must have quantity 1 and no unit';
      END IF;
      v_serial_unit_id := NULL;
      v_serial_number := NULL;
    ELSIF v_serialized THEN
      IF v_quantity <> 1 OR NULLIF(item->>'serialUnitId', '') IS NULL THEN
        RAISE EXCEPTION 'Select one available serialized unit for each reservation line';
      END IF;
      v_serial_unit_id := (item->>'serialUnitId')::UUID;
      UPDATE public.product_serial_units
      SET status = 'RESERVADO'
      WHERE id = v_serial_unit_id AND tenant_id = v_terminal.tenant_id
        AND product_id = v_product_id AND unit_id = v_terminal.unit_id
        AND status = 'DISPONIVEL'
      RETURNING serial_number INTO v_serial_number;
      IF NOT FOUND THEN RAISE EXCEPTION 'Serialized unit is no longer available'; END IF;
    ELSIF v_backorder THEN
      -- Encomenda sem serial: nao confere estoque agora. Quando a mercadoria
      -- chegar, a quantidade fica segurada (conta como reservada).
      IF NULLIF(item->>'serialUnitId', '') IS NOT NULL THEN RAISE EXCEPTION 'Non-serialized product cannot select a serial unit'; END IF;
      v_serial_unit_id := NULL;
      v_serial_number := NULL;
    ELSE
      IF NULLIF(item->>'serialUnitId', '') IS NOT NULL THEN RAISE EXCEPTION 'Non-serialized product cannot select a serial unit'; END IF;
      SELECT * INTO v_inventory
      FROM public.inventory
      WHERE tenant_id = v_terminal.tenant_id AND product_id = v_product_id
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Product % was not found in inventory', v_product_id; END IF;
      SELECT COALESCE((v_inventory.quantities -> v_terminal.unit_id ->> 'qty')::INTEGER, 0)
        - COALESCE(SUM(reservation_item.quantity), 0)::INTEGER
      INTO v_available_quantity
      FROM public.product_reservation_items AS reservation_item
      JOIN public.product_reservations AS reservation
        ON reservation.tenant_id = reservation_item.tenant_id AND reservation.id = reservation_item.reservation_id
      WHERE reservation_item.tenant_id = v_terminal.tenant_id
        AND reservation_item.product_id = v_product_id
        AND reservation.unit_id = v_terminal.unit_id
        AND reservation.status = 'ATIVA'
        AND reservation_item.serial_unit_id IS NULL;
      IF v_available_quantity < v_quantity THEN RAISE EXCEPTION 'Insufficient available stock to reserve product %', v_product_id; END IF;
      v_serial_unit_id := NULL;
      v_serial_number := NULL;
    END IF;

    INSERT INTO public.product_reservation_items (
      tenant_id, reservation_id, product_id, quantity, serial_unit_id, serial_number,
      item_sku, item_name, unit_price, discount_percent, line_total, is_backorder
    ) VALUES (
      v_terminal.tenant_id, v_reservation_id, v_product_id, v_quantity, v_serial_unit_id, v_serial_number,
      v_sku, v_name, v_unit_price, v_discount, v_line_total, v_backorder
    );
    v_total := v_total + v_line_total;
  END LOOP;

  IF p_deposit_amount > v_total THEN RAISE EXCEPTION 'Deposit cannot exceed the reserved total'; END IF;
  IF p_deposit_amount > 0 THEN
    INSERT INTO public.pos_reservation_payments (
      tenant_id, unit_id, terminal_id, cash_session_id, reservation_id,
      event_type, payment_method, amount, operator_name
    ) VALUES (
      v_terminal.tenant_id, v_terminal.unit_id, v_terminal.id, v_cash.id, v_reservation_id,
      'DEPOSITO', p_deposit_payment_method, p_deposit_amount, v_terminal.display_name
    );
  END IF;
  RETURN v_reservation_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.process_pos_sale_return(
    p_sale_id TEXT,
    p_items JSONB,
    p_reason TEXT,
    p_refund_method TEXT,
    p_customer_cpf TEXT DEFAULT NULL,
    p_admin_password TEXT DEFAULT NULL
  )
  RETURNS JSONB
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
  AS $$
  DECLARE
    v_terminal public.pos_terminals%ROWTYPE;
    v_cash public.cash_register_sessions%ROWTYPE;
    v_sale public.sales%ROWTYPE;
    v_days INTEGER;
    v_out_of_period BOOLEAN;
    v_method TEXT := UPPER(COALESCE(p_refund_method, ''));
    v_needs_password BOOLEAN;
    v_password_check JSONB;
    v_cpf TEXT;
    v_customer public.customers%ROWTYPE;
    v_return_id UUID := gen_random_uuid();
    v_return_number INTEGER;
    v_total NUMERIC(12, 2) := 0;
    v_credit_id UUID;
    v_entry JSONB;
    v_item JSONB;
    v_index INTEGER;
    v_quantity INTEGER;
    v_destination TEXT;
    v_serials JSONB;
    v_sold_serials JSONB;
    v_already INTEGER;
    v_product_id TEXT;
    v_is_serialized BOOLEAN;
    v_unit_amount NUMERIC;
    v_line_amount NUMERIC(12, 2);
    v_unit_cost NUMERIC;
    v_updated INTEGER;
    v_inv public.inventory%ROWTYPE;
    v_current_qty INTEGER;
    v_serial TEXT;
  BEGIN
    SELECT * INTO v_terminal FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Active terminal session required';
    END IF;
    SELECT * INTO v_cash FROM public.cash_register_sessions
    WHERE terminal_id = v_terminal.id AND status = 'ABERTO'
    ORDER BY opened_at DESC LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Abra o caixa para registrar a devolução';
    END IF;
    IF v_method NOT IN ('TROCA', 'VALE', 'DINHEIRO', 'PIX', 'CREDITO', 'DEBITO') THEN
      RAISE EXCEPTION 'Forma de devolução inválida';
    END IF;
    IF NULLIF(BTRIM(COALESCE(p_reason, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Informe o motivo da troca/devolução';
    END IF;
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'Selecione os itens devolvidos';
    END IF;

    -- Troca so na loja da venda.
    SELECT * INTO v_sale FROM public.sales
    WHERE tenant_id = v_terminal.tenant_id AND unit_id = v_terminal.unit_id AND id = p_sale_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Venda não encontrada nesta loja';
    END IF;
    IF v_sale.status <> 'CONCLUIDA' THEN
      RAISE EXCEPTION 'Só vendas concluídas podem ter troca/devolução';
    END IF;

    SELECT exchange_days INTO v_days FROM public.store_configs
    WHERE tenant_id = v_terminal.tenant_id AND unit_id = v_terminal.unit_id;
    v_out_of_period := NOW() > v_sale."timestamp" + make_interval(days => COALESCE(v_days, 7));

    -- Cliente: obrigatorio no vale/troca e quando a venda teve NFC-e (a NF-e de devolucao
    -- precisa do CPF e do endereco completo do consumidor).
    v_cpf := NULLIF(regexp_replace(COALESCE(p_customer_cpf, v_sale.client_cpf, ''), '\D', '', 'g'), '');
    IF v_cpf IS NOT NULL THEN
      SELECT * INTO v_customer FROM public.customers WHERE tenant_id = v_terminal.tenant_id AND cpf = v_cpf;
    END IF;
    IF (v_method IN ('TROCA', 'VALE') OR v_sale.fiscal_status = 'AUTORIZADA')
      AND (v_cpf IS NULL OR NOT public.is_valid_cpf_cnpj(v_cpf)) THEN
      RETURN jsonb_build_object('status', 'CUSTOMER_REQUIRED');
    END IF;
    IF v_sale.fiscal_status = 'AUTORIZADA' AND (
      v_customer.id IS NULL OR NULLIF(BTRIM(v_customer.address), '') IS NULL OR NULLIF(BTRIM(v_customer.address_number), '') IS NULL
      OR NULLIF(BTRIM(v_customer.district), '') IS NULL OR NULLIF(BTRIM(v_customer.city), '') IS NULL
      OR NULLIF(BTRIM(v_customer.state), '') IS NULL OR NULLIF(BTRIM(v_customer.cep), '') IS NULL
    ) THEN
      RETURN jsonb_build_object('status', 'CUSTOMER_ADDRESS_REQUIRED');
    END IF;

    -- Senha: dinheiro saindo (dinheiro, PIX, cartao) ou fora do prazo.
    v_needs_password := v_method IN ('DINHEIRO', 'PIX', 'CREDITO', 'DEBITO') OR v_out_of_period;
    IF v_needs_password THEN
      IF p_admin_password IS NULL OR p_admin_password = '' THEN
        RETURN jsonb_build_object('status', 'PASSWORD_REQUIRED', 'outOfPeriod', v_out_of_period);
      END IF;
      v_password_check := public.check_pos_admin_password(v_terminal.id, p_admin_password, 'SALE_RETURN');
      IF v_password_check->>'status' = 'LOCKED' THEN
        RETURN jsonb_build_object('status', 'LOCKED', 'lockedUntil', v_password_check->'lockedUntil');
      ELSIF v_password_check->>'status' <> 'OK' THEN
        RETURN jsonb_build_object('status', 'INVALID_PASSWORD', 'remainingAttempts', v_password_check->'remainingAttempts');
      END IF;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('sale_return:' || v_terminal.tenant_id::TEXT || ':' || v_terminal.unit_id));
    SELECT COALESCE(MAX(return_number), 0) + 1 INTO v_return_number
    FROM public.sale_returns WHERE tenant_id = v_terminal.tenant_id AND unit_id = v_terminal.unit_id;

    INSERT INTO public.sale_returns (
      id, tenant_id, unit_id, terminal_id, cash_session_id, sale_id, return_number, reason, refund_method,
      total_amount, customer_cpf, customer_name, out_of_period, password_approved, operator_name, fiscal_status
    ) VALUES (
      v_return_id, v_terminal.tenant_id, v_terminal.unit_id, v_terminal.id, v_cash.id, v_sale.id, v_return_number,
      BTRIM(p_reason), v_method, 0.01, v_cpf, COALESCE(v_customer.name, v_sale.client_name), v_out_of_period,
      v_needs_password, v_terminal.display_name,
      CASE WHEN v_sale.fiscal_status = 'AUTORIZADA' THEN 'PENDENTE' ELSE NULL END
    );

    FOR v_entry IN SELECT value FROM jsonb_array_elements(p_items) LOOP
      v_index := (v_entry->>'index')::INTEGER;
      v_quantity := (v_entry->>'quantity')::INTEGER;
      v_destination := UPPER(COALESCE(v_entry->>'destination', 'ESTOQUE'));
      v_serials := COALESCE(v_entry->'serials', '[]'::JSONB);
      IF v_destination NOT IN ('ESTOQUE', 'AVARIADO') THEN
        RAISE EXCEPTION 'Destino inválido para o item devolvido';
      END IF;
      IF v_index IS NULL OR v_index < 0 OR v_index >= jsonb_array_length(COALESCE(v_sale.items, '[]'::JSONB)) THEN
        RAISE EXCEPTION 'Item inválido na devolução';
      END IF;
      IF v_quantity IS NULL OR v_quantity <= 0 THEN
        RAISE EXCEPTION 'Quantidade inválida na devolução';
      END IF;
      v_item := v_sale.items -> v_index;
      IF UPPER(COALESCE(v_item->>'itemType', 'PRODUCT')) <> 'PRODUCT' THEN
        RAISE EXCEPTION 'Serviços não podem ser devolvidos';
      END IF;
      v_product_id := v_item->>'productId';
      SELECT COALESCE(SUM(quantity), 0) INTO v_already FROM public.sale_return_items
      WHERE tenant_id = v_sale.tenant_id AND sale_id = v_sale.id AND item_index = v_index;
      IF v_already + v_quantity > COALESCE((v_item->>'quantity')::INTEGER, 0) THEN
        RAISE EXCEPTION 'Quantidade devolvida maior que a vendida (%)', v_item->>'itemName';
      END IF;

      SELECT COALESCE(product.is_serialized, false) INTO v_is_serialized
      FROM public.products AS product WHERE product.tenant_id = v_sale.tenant_id AND product.id = v_product_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Produto % não encontrado', v_product_id;
      END IF;

      -- Juros do cartao repassados (20261111) nao voltam ao cliente: devolve o preco sem juros.
      v_unit_amount := (COALESCE((v_item->>'lineTotal')::NUMERIC, 0) - COALESCE(NULLIF(v_item->>'cardSurcharge', '')::NUMERIC, 0)) / NULLIF((v_item->>'quantity')::NUMERIC, 0);
      v_line_amount := ROUND(v_unit_amount * v_quantity, 2);
      -- Custo congelado na venda (o mesmo do estorno); venda antiga sem custo usa a media atual.
      v_unit_cost := COALESCE(
        NULLIF(v_item->>'costTotal', '')::NUMERIC / NULLIF((v_item->>'quantity')::NUMERIC, 0),
        public.get_store_avg_cost(v_sale.tenant_id, v_product_id, v_sale.unit_id)
      );

      IF v_is_serialized THEN
        IF jsonb_typeof(v_serials) <> 'array' OR jsonb_array_length(v_serials) <> v_quantity THEN
          RAISE EXCEPTION 'Informe o serial de cada unidade devolvida (%)', v_item->>'itemName';
        END IF;
        v_sold_serials := COALESCE(v_item->'serials', '[]'::JSONB);
        FOR v_serial IN SELECT value FROM jsonb_array_elements_text(v_serials) LOOP
          IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_sold_serials) AS sold WHERE LOWER(sold) = LOWER(v_serial)) THEN
            RAISE EXCEPTION 'Serial % não pertence a esta venda', v_serial;
          END IF;
        END LOOP;
        UPDATE public.product_serial_units
        SET status = CASE WHEN v_destination = 'AVARIADO' THEN 'AVARIADO' ELSE 'DISPONIVEL' END,
            sale_id = NULL, updated_at = NOW()
        WHERE tenant_id = v_sale.tenant_id AND product_id = v_product_id AND sale_id = v_sale.id
          AND status = 'VENDIDO'
          AND LOWER(serial_number) IN (SELECT LOWER(value) FROM jsonb_array_elements_text(v_serials));
        GET DIAGNOSTICS v_updated = ROW_COUNT;
        IF v_updated <> v_quantity THEN
          RAISE EXCEPTION 'Uma ou mais unidades já foram devolvidas (%)', v_item->>'itemName';
        END IF;
      ELSIF v_destination = 'ESTOQUE' THEN
        SELECT * INTO v_inv FROM public.inventory
        WHERE tenant_id = v_sale.tenant_id AND product_id = v_product_id FOR UPDATE;
        IF NOT FOUND THEN
          INSERT INTO public.inventory (tenant_id, product_id, quantities, updated_at)
          VALUES (v_sale.tenant_id, v_product_id, '{}'::JSONB, NOW());
          SELECT * INTO v_inv FROM public.inventory
          WHERE tenant_id = v_sale.tenant_id AND product_id = v_product_id FOR UPDATE;
        END IF;
        v_inv.quantities := public.inventory_with_unit(v_inv.quantities, v_sale.unit_id);
        v_current_qty := COALESCE((v_inv.quantities -> v_sale.unit_id ->> 'qty')::INTEGER, 0);
        PERFORM public.apply_store_cost_entry(v_sale.tenant_id, v_product_id, v_sale.unit_id, v_current_qty, v_quantity, v_unit_cost);
        UPDATE public.inventory
        SET quantities = jsonb_set(v_inv.quantities, ARRAY[v_sale.unit_id, 'qty'], to_jsonb(v_current_qty + v_quantity), true),
            updated_at = NOW()
        WHERE tenant_id = v_sale.tenant_id AND product_id = v_product_id;
      ELSE
        INSERT INTO public.product_damaged_stock (tenant_id, unit_id, product_id, quantity)
        VALUES (v_sale.tenant_id, v_sale.unit_id, v_product_id, v_quantity)
        ON CONFLICT (tenant_id, unit_id, product_id)
        DO UPDATE SET quantity = public.product_damaged_stock.quantity + EXCLUDED.quantity, updated_at = NOW();
      END IF;

      INSERT INTO public.movements (
        id, tenant_id, product_id, variation_id, from_unit_id, to_unit_id, type, quantity,
        serials, card_condition, operator_id, operator_name, timestamp, reason, unit_cost
      ) VALUES (
        gen_random_uuid()::TEXT, v_sale.tenant_id, v_product_id, NULL, 'CLIENTE',
        CASE WHEN v_destination = 'AVARIADO' THEN 'AVARIADOS' ELSE v_sale.unit_id END,
        'ENTRADA', v_quantity, CASE WHEN jsonb_array_length(v_serials) > 0 THEN v_serials ELSE NULL END, NULL,
        v_terminal.id::TEXT, v_terminal.display_name, NOW(),
        'Devolução nº ' || v_return_number || ' da venda (cupom ' || COALESCE(v_sale.receipt_number::TEXT, v_sale.id) || ')'
          || CASE WHEN v_destination = 'AVARIADO' THEN ' - avariado' ELSE '' END,
        ROUND(v_unit_cost, 4)
      );

      INSERT INTO public.sale_return_items (
        tenant_id, return_id, sale_id, item_index, product_id, item_name, item_sku, quantity, serials,
        unit_amount, line_amount, unit_cost, destination
      ) VALUES (
        v_sale.tenant_id, v_return_id, v_sale.id, v_index, v_product_id, COALESCE(v_item->>'itemName', ''),
        v_item->>'itemSku', v_quantity, v_serials, ROUND(v_unit_amount, 4), v_line_amount, ROUND(v_unit_cost, 4), v_destination
      );
      v_total := v_total + v_line_amount;
    END LOOP;

    IF v_total <= 0 THEN
      RAISE EXCEPTION 'Valor da devolução inválido';
    END IF;
    UPDATE public.sale_returns SET total_amount = v_total WHERE id = v_return_id;

    IF v_method IN ('TROCA', 'VALE') THEN
      INSERT INTO public.customer_credits (tenant_id, unit_id, customer_cpf, amount, balance, origin_return_id)
      VALUES (v_terminal.tenant_id, v_terminal.unit_id, v_cpf, v_total, v_total, v_return_id)
      RETURNING id INTO v_credit_id;
      INSERT INTO public.customer_credit_movements (tenant_id, credit_id, kind, amount, return_id)
      VALUES (v_terminal.tenant_id, v_credit_id, 'EMISSAO', v_total, v_return_id);
      UPDATE public.sale_returns SET customer_credit_id = v_credit_id WHERE id = v_return_id;
    END IF;

    RETURN jsonb_build_object(
      'status', 'OK', 'returnId', v_return_id, 'returnNumber', v_return_number,
      'totalAmount', v_total, 'creditId', v_credit_id, 'outOfPeriod', v_out_of_period,
      'needsFiscalNote', v_sale.fiscal_status = 'AUTORIZADA'
    );
  END;
  $$;

REVOKE ALL ON FUNCTION public.reserve_pos_cart(TEXT, TEXT, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.process_pos_sale_return(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_pos_cart(TEXT, TEXT, TIMESTAMPTZ, NUMERIC, TEXT, JSONB, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_pos_sale_return(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) TO authenticated;

COMMIT;
