-- Cliente pode ser empresa: cadastro aceita CPF (11 numeros) ou CNPJ (14 numeros, so numerico).
-- Pedido urgente do usuario em 2026-12-18 (etapa 1 aprovada). A coluna continua se chamando "cpf"
-- (customers.cpf, sales.client_cpf): so passa a aceitar 14 digitos. Nenhuma funcao de venda muda.
--  * is_valid_cnpj / is_valid_cpf_cnpj (novas).
--  * customers_cpf_check: 11 ou 14 digitos.
--  * enforce_customer_fields (gatilho do cadastro): copia da 20261024 trocando so a validacao.
--  * find_pos_warranty (garantia no PDV): copia da 20261024; busca por CPF ou CNPJ.
--  * get_pos_customer_history (historico no PDV): copia da 20261118; aceita 14 digitos.
-- Fica para a etapa 2: reserva (reserve_pos_cart) e devolucao/vale-troca (customer_credits) seguem so com CPF.
--
-- Antes de aplicar, conferir que as 3 funcoes vivas sao as copiadas:
--   select proname, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('enforce_customer_fields','find_pos_warranty','get_pos_customer_history');
--   enforce_customer_fields   d2bbe7765407813fdf7f122ef99a45b6 (LF) ou cdd62303ae03cc799e8011617b1e6e8c (CRLF)
--   find_pos_warranty         c10589cddf26cd3a256ac90ab53063e5 (LF) ou ac40e9689543735cac14b2eba2a532b4 (CRLF)
--   get_pos_customer_history  2d0234172d31871e7912384c6ab61265 (LF) ou 02eb1b5580c6f6ffae1271a274578c82 (CRLF)
BEGIN;

-- ---- CNPJ valido (14 digitos + digitos verificadores) ----
CREATE OR REPLACE FUNCTION public.is_valid_cnpj(p_cnpj TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_digits TEXT := regexp_replace(COALESCE(p_cnpj, ''), '[^0-9]', '', 'g');
  v_weights1 INTEGER[] := ARRAY[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  v_weights2 INTEGER[] := ARRAY[6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  v_sum INTEGER;
  v_check INTEGER;
  i INTEGER;
BEGIN
  IF length(v_digits) <> 14 OR v_digits ~ '^(\d)\1{13}$' THEN
    RETURN false;
  END IF;
  v_sum := 0;
  FOR i IN 1..12 LOOP
    v_sum := v_sum + substr(v_digits, i, 1)::INTEGER * v_weights1[i];
  END LOOP;
  v_check := CASE WHEN v_sum % 11 < 2 THEN 0 ELSE 11 - v_sum % 11 END;
  IF v_check <> substr(v_digits, 13, 1)::INTEGER THEN RETURN false; END IF;
  v_sum := 0;
  FOR i IN 1..13 LOOP
    v_sum := v_sum + substr(v_digits, i, 1)::INTEGER * v_weights2[i];
  END LOOP;
  v_check := CASE WHEN v_sum % 11 < 2 THEN 0 ELSE 11 - v_sum % 11 END;
  RETURN v_check = substr(v_digits, 14, 1)::INTEGER;
END;
$$;

-- CPF (11) ou CNPJ (14).
CREATE OR REPLACE FUNCTION public.is_valid_cpf_cnpj(p_document TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE length(regexp_replace(COALESCE(p_document, ''), '[^0-9]', '', 'g'))
    WHEN 11 THEN public.is_valid_cpf(p_document)
    WHEN 14 THEN public.is_valid_cnpj(p_document)
    ELSE false
  END;
$$;

-- ---- Cadastro: 11 ou 14 digitos ----
ALTER TABLE public.customers DROP CONSTRAINT IF EXISTS customers_cpf_check;
ALTER TABLE public.customers ADD CONSTRAINT customers_cpf_check CHECK (cpf ~ '^([0-9]{11}|[0-9]{14})$');

CREATE OR REPLACE FUNCTION public.enforce_customer_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN
    RAISE EXCEPTION 'Selecione um tenant para esta operação';
  END IF;
  NEW.cpf := regexp_replace(COALESCE(NEW.cpf, ''), '[^0-9]', '', 'g');
  IF TG_OP = 'INSERT' OR NEW.cpf IS DISTINCT FROM OLD.cpf THEN
    IF NOT public.is_valid_cpf_cnpj(NEW.cpf) THEN
      RAISE EXCEPTION 'CPF ou CNPJ do cliente inválido.' USING ERRCODE = '22023';
    END IF;
  END IF;
  NEW.name := BTRIM(NEW.name);
  NEW.phone := BTRIM(NEW.phone);
  NEW.email := NULLIF(BTRIM(COALESCE(NEW.email, '')), '');
  NEW.cep := NULLIF(regexp_replace(COALESCE(NEW.cep, ''), '[^0-9]', '', 'g'), '');
  NEW.state := NULLIF(UPPER(BTRIM(COALESCE(NEW.state, ''))), '');
  IF NEW.lgpd_consent AND (TG_OP = 'INSERT' OR NOT OLD.lgpd_consent OR NEW.lgpd_consent_at IS NULL) THEN
    NEW.lgpd_consent_at := NOW();
  ELSIF NOT NEW.lgpd_consent THEN
    NEW.lgpd_consent_at := NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Codigo sequencial por tenant (1, 2, 3...), um cadastro por vez.
    PERFORM pg_advisory_xact_lock(hashtext('customer_code:' || NEW.tenant_id::TEXT));
    SELECT COALESCE(MAX(customer.code), 0) + 1 INTO NEW.code
    FROM public.customers AS customer WHERE customer.tenant_id = NEW.tenant_id;
  ELSE
    NEW.code := OLD.code;
    NEW.updated_at := NOW();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_customer_fields() FROM PUBLIC, anon, authenticated;

-- ---- PDV: garantia e historico por CPF ou CNPJ ----
CREATE OR REPLACE FUNCTION public.find_pos_warranty(p_query TEXT)
RETURNS TABLE (
  sale_id TEXT,
  sale_date TIMESTAMPTZ,
  invoice_number TEXT,
  store_name TEXT,
  seller_name TEXT,
  customer_name TEXT,
  customer_cpf TEXT,
  item_name TEXT,
  item_sku TEXT,
  quantity INTEGER,
  serial_number TEXT,
  warranty_months INTEGER,
  sale_status TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
  v_lower TEXT := LOWER(BTRIM(COALESCE(p_query, '')));
  v_digits TEXT := regexp_replace(COALESCE(p_query, ''), '[^0-9]', '', 'g');
  v_is_cpf BOOLEAN;
BEGIN
  SELECT * INTO v_terminal FROM public.pos_terminals
  WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active terminal session required'; END IF;
  IF v_lower = '' THEN RETURN; END IF;
  v_is_cpf := public.is_valid_cpf_cnpj(v_digits);

  RETURN QUERY
  WITH matched AS (
    SELECT sale.*
    FROM public.sales AS sale
    WHERE sale.tenant_id = v_terminal.tenant_id
      AND (
        (v_is_cpf AND sale.client_cpf = v_digits)
        OR sale.id IN (
          SELECT unit.sale_id FROM public.product_serial_units AS unit
          WHERE unit.tenant_id = v_terminal.tenant_id AND unit.sale_id IS NOT NULL
            AND (LOWER(unit.serial_number) = v_lower OR LOWER(unit.imei) = v_lower)
        )
      )
  ),
  lines AS (
    SELECT matched.id AS line_sale_id, matched."timestamp" AS line_date, matched.invoice_number AS line_invoice,
      matched.unit_id AS line_unit, COALESCE(matched.seller_name, matched.operator_name) AS line_seller,
      matched.client_name AS line_customer, matched.client_cpf AS line_cpf, matched.status AS line_status,
      entry.value AS line_item
    FROM matched
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(matched.items, '[]'::JSONB)) AS entry(value)
    WHERE UPPER(COALESCE(entry.value->>'itemType', 'PRODUCT')) = 'PRODUCT'
  ),
  expanded AS (
    SELECT lines.*, serial.value AS line_serial
    FROM lines
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(lines.line_item->'serials') = 'array' AND jsonb_array_length(lines.line_item->'serials') > 0
        THEN lines.line_item->'serials' ELSE '[null]'::JSONB END
    ) AS serial(value)
  )
  SELECT expanded.line_sale_id, expanded.line_date, expanded.line_invoice,
    COALESCE(NULLIF(BTRIM(store.trade_name), ''), expanded.line_unit),
    expanded.line_seller, expanded.line_customer, expanded.line_cpf,
    expanded.line_item->>'itemName', expanded.line_item->>'itemSku',
    CASE WHEN expanded.line_serial IS NULL THEN COALESCE(NULLIF(expanded.line_item->>'quantity', '')::INTEGER, 1) ELSE 1 END,
    expanded.line_serial,
    COALESCE(unit.warranty_months, product.warranty_months, 0),
    expanded.line_status
  FROM expanded
  LEFT JOIN public.store_configs AS store
    ON store.tenant_id = v_terminal.tenant_id AND store.unit_id = expanded.line_unit
  LEFT JOIN public.products AS product
    ON product.tenant_id = v_terminal.tenant_id AND product.id = expanded.line_item->>'productId'
  LEFT JOIN public.product_serial_units AS unit
    ON unit.tenant_id = v_terminal.tenant_id AND expanded.line_serial IS NOT NULL
    AND LOWER(unit.serial_number) = LOWER(expanded.line_serial)
  -- Busca por serial/IMEI: so a unidade procurada (a venda pode ter outros itens).
  WHERE v_is_cpf OR LOWER(expanded.line_serial) = v_lower OR LOWER(unit.imei) = v_lower
  ORDER BY expanded.line_date DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.find_pos_warranty(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_pos_warranty(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_pos_customer_history(p_cpf TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
  v_cpf TEXT := regexp_replace(COALESCE(p_cpf, ''), '\D', '', 'g');
  v_customer_id UUID;
BEGIN
  SELECT * INTO v_terminal FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active terminal session required'; END IF;
  IF length(v_cpf) NOT IN (11, 14) THEN RAISE EXCEPTION 'CPF ou CNPJ inválido'; END IF;
  SELECT id INTO v_customer_id FROM public.customers WHERE tenant_id = v_terminal.tenant_id AND cpf = v_cpf;
  RETURN public.customer_history_payload(v_terminal.tenant_id, v_customer_id, v_cpf, NULL, 10);
END;
$$;

REVOKE ALL ON FUNCTION public.get_pos_customer_history(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_customer_history(TEXT) TO authenticated;

COMMIT;
