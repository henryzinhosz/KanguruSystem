-- 20261225 - Cashback do CRM, etapa 2 (desenho aprovado em 2026-12-25).
-- Regras do usuario:
--  * % de cashback POR PRODUTO (products.cashback_percent, no cadastro, como o desconto maximo);
--    produto sem % nao gera. So produtos (servicos nao geram). Sem compra minima.
--  * O cliente (CPF ou CNPJ na venda) ganha o % sobre o valor pago no produto (sem os juros do
--    cartao); a parte da venda paga com cashback ou vale-troca nao gera cashback.
--  * Libera depois do prazo de troca da loja da venda (store_configs.exchange_days, padrao 7)
--    e vale 90 dias depois de liberado.
--  * Usado no PDV como forma de pagamento "CASHBACK", ate o limite da loja (% da compra),
--    configurado no CRM (store_configs.cashback_settings.maxUsePercent; padrao 50, maximo 90).
--  * Vale em todas as lojas do franqueado (igual ao vale-troca).
-- Como funciona:
--  * Gatilho zz_sale_cashback_percent (BEFORE INSERT OR UPDATE OF items em sales) grava o % de
--    cada produto no item da venda (cashbackPercent), congelado; nunca recusa a venda.
--  * O credito so e criado quando libera (cashback_release_due, chamada ao consultar o saldo ou
--    ao usar): ja desconta o que foi devolvido no prazo. Lotes em cashback_lots, extrato em
--    cashback_movements (tabelas fechadas; leitura so pelas funcoes).
--  * Pagamento CASHBACK: gatilho zz_sale_payment_cashback (AFTER INSERT em sale_payments) confere
--    o limite da loja e debita os lotes (vence primeiro, sai primeiro).
--  * Estorno: devolve o cashback usado e tira o que a venda gerou (gatilho zz_sale_cancellation_cashback).
--  * Troca/devolucao (process_pos_sale_return): a parte da venda paga com cashback volta como
--    cashback (nao em dinheiro/vale); cashback ja liberado dos itens devolvidos sai do saldo.
--    sale_returns.cashback_amount guarda quanto voltou como cashback.
-- Muda (copias com md5 conferido):
--  * process_pos_terminal_sale (copia da 20261111): so aceita 'CASHBACK' na lista de formas.
--  * process_pos_sale_return (copia da 20261224): so o bloco do cashback depois do total.
--  * sale_payments: regra das formas de pagamento ganha 'CASHBACK'.
-- Nao muda: fechamento de caixa (cashback nao e dinheiro da gaveta), venda offline (o PDV nao
-- deixa usar cashback sem internet), vale-troca.
-- Depende da 20261224 (aplicar antes).
--
-- ANTES DE APLICAR (uma consulta por vez):
-- 1) Funcoes vivas iguais as copiadas:
--   select proname, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('process_pos_terminal_sale','process_pos_sale_return');
--   process_pos_terminal_sale  83192b99c4a9dcae53d146a336b5905c (CRLF) ou 57644bbff15e9f48fd1eccb470f4a203 (LF)
--   process_pos_sale_return    89a907c3c633c0accf1638259082c094 (CRLF) ou 179b661728e27f664d1bd28a635d276a (LF) (a da 20261224)
-- 2) Nome da regra das formas de pagamento (esperado sale_payments_payment_method_check):
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.sale_payments'::regclass and contype = 'c';
-- 3) Tabela de vendas sem regra de forma de pagamento (esperado: nenhuma linha com payment_method):
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.sales'::regclass and contype = 'c';
BEGIN;

-- ---------------- Colunas ----------------
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cashback_percent NUMERIC(5, 2)
  CHECK (cashback_percent IS NULL OR (cashback_percent >= 0 AND cashback_percent <= 100));
ALTER TABLE public.store_configs ADD COLUMN IF NOT EXISTS cashback_settings JSONB;
ALTER TABLE public.sale_returns ADD COLUMN IF NOT EXISTS cashback_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.sale_payments DROP CONSTRAINT IF EXISTS sale_payments_payment_method_check;
ALTER TABLE public.sale_payments ADD CONSTRAINT sale_payments_payment_method_check
  CHECK (payment_method IN ('DINHEIRO', 'PIX', 'CREDITO', 'DEBITO', 'VOUCHER', 'CREDIARIO', 'CASHBACK'));

-- Busca das vendas do cliente pelo documento (CPF ou CNPJ, so numeros).
CREATE INDEX IF NOT EXISTS sales_client_doc_idx
  ON public.sales (tenant_id, (regexp_replace(COALESCE(client_cpf, ''), '\D', '', 'g')));

-- ---------------- Tabelas (fechadas: so as funcoes leem e gravam) ----------------
CREATE TABLE IF NOT EXISTS public.cashback_lots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL,
  customer_doc TEXT NOT NULL CHECK (customer_doc ~ '^([0-9]{11}|[0-9]{14})$'),
  origin TEXT NOT NULL CHECK (origin IN ('VENDA', 'DEVOLUCAO')),
  sale_id TEXT NOT NULL,
  return_id UUID,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  balance NUMERIC(12, 2) NOT NULL CHECK (balance >= 0),
  available_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS cashback_lots_sale_uidx ON public.cashback_lots (tenant_id, sale_id) WHERE origin = 'VENDA';
CREATE INDEX IF NOT EXISTS cashback_lots_doc_idx ON public.cashback_lots (tenant_id, customer_doc, expires_at);

CREATE TABLE IF NOT EXISTS public.cashback_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  lot_id UUID NOT NULL REFERENCES public.cashback_lots(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('GANHO', 'USO', 'ESTORNO_USO', 'DEVOLUCAO', 'ESTORNO_GANHO', 'VENCIDO')),
  amount NUMERIC(12, 2) NOT NULL,
  sale_id TEXT,
  return_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cashback_movements_lot_idx ON public.cashback_movements (lot_id);
CREATE INDEX IF NOT EXISTS cashback_movements_sale_idx ON public.cashback_movements (tenant_id, sale_id);

ALTER TABLE public.cashback_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashback_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashback_lots, public.cashback_movements FROM PUBLIC, anon, authenticated;

-- ---------------- Funcoes internas ----------------
-- Limite de uso da loja (% da compra): padrao 50, entre 0 e 90.
CREATE OR REPLACE FUNCTION public.cashback_max_use_percent(p_tenant_id UUID, p_unit_id TEXT)
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT LEAST(90, GREATEST(0, COALESCE(
    (SELECT NULLIF(store.cashback_settings->>'maxUsePercent', '')::NUMERIC FROM public.store_configs AS store
     WHERE store.tenant_id = p_tenant_id AND store.unit_id = p_unit_id), 50)));
$$;

-- Grava o % de cashback de cada produto no item da venda (congelado). Na reescrita dos itens
-- pela propria funcao de venda, mantem o % ja gravado. Nunca recusa a venda.
CREATE OR REPLACE FUNCTION public.freeze_sale_cashback_percent()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_items JSONB := '[]'::JSONB;
  v_item JSONB;
  v_old JSONB;
  v_index INTEGER := -1;
  v_pct NUMERIC;
  v_changed BOOLEAN := false;
  v_creating BOOLEAN;
BEGIN
  IF NEW.items IS NULL OR jsonb_typeof(NEW.items) <> 'array' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.items IS NOT DISTINCT FROM OLD.items THEN
    RETURN NEW;
  END IF;
  -- Venda sendo criada: INSERT, ou a reescrita logo depois (itens antigos ainda sem custo).
  v_creating := TG_OP = 'INSERT' OR OLD.items IS NULL OR jsonb_typeof(OLD.items) <> 'array' OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(OLD.items) AS entries(value)
    WHERE jsonb_typeof(entries.value) = 'object' AND entries.value ? 'costTotal');
  BEGIN
    FOR v_item IN SELECT entries.value FROM jsonb_array_elements(NEW.items) AS entries(value) LOOP
      v_index := v_index + 1;
      IF jsonb_typeof(v_item) = 'object'
         AND UPPER(COALESCE(v_item->>'itemType', 'PRODUCT')) = 'PRODUCT'
         AND NULLIF(v_item->>'productId', '') IS NOT NULL
         AND NOT (v_item ? 'cashbackPercent') THEN
        v_pct := NULL;
        IF TG_OP = 'UPDATE' AND jsonb_typeof(OLD.items) = 'array' THEN
          v_old := OLD.items -> v_index;
          IF v_old IS NOT NULL AND v_old ? 'cashbackPercent' AND v_old->>'productId' = v_item->>'productId' THEN
            v_pct := NULLIF(v_old->>'cashbackPercent', '')::NUMERIC;
          END IF;
        END IF;
        IF v_pct IS NULL AND v_creating THEN
          SELECT product.cashback_percent INTO v_pct FROM public.products AS product
          WHERE product.tenant_id = NEW.tenant_id AND product.id = v_item->>'productId';
        END IF;
        IF COALESCE(v_pct, 0) > 0 THEN
          v_item := v_item || jsonb_build_object('cashbackPercent', v_pct);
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
DROP TRIGGER IF EXISTS zz_sale_cashback_percent ON public.sales;
CREATE TRIGGER zz_sale_cashback_percent
  BEFORE INSERT OR UPDATE OF items ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.freeze_sale_cashback_percent();

-- Cashback que a venda gera hoje: % congelado x valor pago nos produtos que nao foram
-- devolvidos (sem juros do cartao), menos a parte paga com cashback ou vale-troca.
CREATE OR REPLACE FUNCTION public.cashback_sale_amount(p_tenant_id UUID, p_sale_id TEXT)
RETURNS NUMERIC LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_item JSONB;
  v_index INTEGER := -1;
  v_qty NUMERIC;
  v_returned NUMERIC;
  v_total NUMERIC := 0;
  v_paid_credit NUMERIC;
BEGIN
  SELECT * INTO v_sale FROM public.sales WHERE tenant_id = p_tenant_id AND id = p_sale_id;
  IF NOT FOUND OR v_sale.status <> 'CONCLUIDA' OR COALESCE(v_sale.gross_amount, 0) <= 0
     OR v_sale.items IS NULL OR jsonb_typeof(v_sale.items) <> 'array' THEN
    RETURN 0;
  END IF;
  FOR v_item IN SELECT entries.value FROM jsonb_array_elements(v_sale.items) AS entries(value) LOOP
    v_index := v_index + 1;
    IF COALESCE(NULLIF(v_item->>'cashbackPercent', '')::NUMERIC, 0) <= 0 THEN
      CONTINUE;
    END IF;
    v_qty := NULLIF(NULLIF(v_item->>'quantity', '')::NUMERIC, 0);
    IF v_qty IS NULL THEN
      CONTINUE;
    END IF;
    SELECT COALESCE(SUM(item.quantity), 0) INTO v_returned FROM public.sale_return_items AS item
    WHERE item.tenant_id = p_tenant_id AND item.sale_id = p_sale_id AND item.item_index = v_index;
    v_total := v_total
      + (COALESCE(NULLIF(v_item->>'lineTotal', '')::NUMERIC, 0) - COALESCE(NULLIF(v_item->>'cardSurcharge', '')::NUMERIC, 0))
        / v_qty * GREATEST(v_qty - v_returned, 0)
        * (v_item->>'cashbackPercent')::NUMERIC / 100;
  END LOOP;
  IF v_total <= 0 THEN
    RETURN 0;
  END IF;
  SELECT COALESCE(SUM(payment.amount), 0) INTO v_paid_credit FROM public.sale_payments AS payment
  WHERE payment.tenant_id = p_tenant_id AND payment.sale_id = p_sale_id
    AND payment.payment_method IN ('CASHBACK', 'VOUCHER');
  RETURN GREATEST(0, ROUND(v_total * GREATEST(0, 1 - v_paid_credit / v_sale.gross_amount), 2));
END;
$$;

-- Libera o cashback das vendas que passaram do prazo de troca e vence o que passou de 90 dias.
CREATE OR REPLACE FUNCTION public.cashback_release_due(p_tenant_id UUID, p_doc TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sale RECORD;
  v_amount NUMERIC;
  v_lot_id UUID;
  v_lot RECORD;
BEGIN
  IF p_tenant_id IS NULL OR length(COALESCE(p_doc, '')) NOT IN (11, 14) THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cashback:' || p_tenant_id::TEXT || ':' || p_doc, 0));
  FOR v_sale IN
    SELECT sale.id, sale.unit_id,
      sale."timestamp" + make_interval(days => COALESCE(store.exchange_days, 7)) AS release_at
    FROM public.sales AS sale
    LEFT JOIN public.store_configs AS store ON store.tenant_id = sale.tenant_id AND store.unit_id = sale.unit_id
    WHERE sale.tenant_id = p_tenant_id
      AND regexp_replace(COALESCE(sale.client_cpf, ''), '\D', '', 'g') = p_doc
      AND sale.status = 'CONCLUIDA'
      AND jsonb_typeof(sale.items) = 'array'
      AND jsonb_path_exists(sale.items, '$[*].cashbackPercent')
      AND sale."timestamp" + make_interval(days => COALESCE(store.exchange_days, 7)) <= NOW()
      AND NOT EXISTS (SELECT 1 FROM public.cashback_lots AS lot
        WHERE lot.tenant_id = p_tenant_id AND lot.origin = 'VENDA' AND lot.sale_id = sale.id)
  LOOP
    v_amount := public.cashback_sale_amount(p_tenant_id, v_sale.id);
    -- Lote com valor 0 tambem fica gravado: marca a venda como ja calculada.
    INSERT INTO public.cashback_lots (tenant_id, unit_id, customer_doc, origin, sale_id, amount, balance, available_at, expires_at)
    VALUES (p_tenant_id, v_sale.unit_id, p_doc, 'VENDA', v_sale.id, v_amount, v_amount, v_sale.release_at, v_sale.release_at + INTERVAL '90 days')
    RETURNING id INTO v_lot_id;
    IF v_amount > 0 THEN
      INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, sale_id, created_at)
      VALUES (p_tenant_id, v_lot_id, 'GANHO', v_amount, v_sale.id, v_sale.release_at);
    END IF;
  END LOOP;

  FOR v_lot IN
    SELECT lot.id, lot.balance, lot.expires_at FROM public.cashback_lots AS lot
    WHERE lot.tenant_id = p_tenant_id AND lot.customer_doc = p_doc AND lot.balance > 0 AND lot.expires_at <= NOW()
    FOR UPDATE
  LOOP
    UPDATE public.cashback_lots SET balance = 0 WHERE id = v_lot.id;
    INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, created_at)
    VALUES (p_tenant_id, v_lot.id, 'VENCIDO', -v_lot.balance, v_lot.expires_at);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.cashback_balance(p_tenant_id UUID, p_doc TEXT)
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(SUM(lot.balance), 0) FROM public.cashback_lots AS lot
  WHERE lot.tenant_id = p_tenant_id AND lot.customer_doc = p_doc
    AND lot.balance > 0 AND lot.available_at <= NOW() AND lot.expires_at > NOW();
$$;

-- Resumo do cliente (ERP, CRM e PDV): saldo, a liberar, vencendo e extrato.
CREATE OR REPLACE FUNCTION public.cashback_summary(p_tenant_id UUID, p_doc TEXT, p_with_history BOOLEAN DEFAULT true)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_pending NUMERIC := 0;
  v_next TIMESTAMPTZ;
  v_sale RECORD;
  v_amount NUMERIC;
BEGIN
  IF length(COALESCE(p_doc, '')) NOT IN (11, 14) THEN
    RETURN jsonb_build_object('balance', 0, 'pending', 0, 'expiringSoon', 0, 'movements', '[]'::JSONB);
  END IF;
  PERFORM public.cashback_release_due(p_tenant_id, p_doc);
  -- A liberar: vendas ainda dentro do prazo de troca (as 30 mais recentes).
  FOR v_sale IN
    SELECT sale.id, sale."timestamp" + make_interval(days => COALESCE(store.exchange_days, 7)) AS release_at
    FROM public.sales AS sale
    LEFT JOIN public.store_configs AS store ON store.tenant_id = sale.tenant_id AND store.unit_id = sale.unit_id
    WHERE sale.tenant_id = p_tenant_id
      AND regexp_replace(COALESCE(sale.client_cpf, ''), '\D', '', 'g') = p_doc
      AND sale.status = 'CONCLUIDA'
      AND jsonb_typeof(sale.items) = 'array'
      AND jsonb_path_exists(sale.items, '$[*].cashbackPercent')
      AND sale."timestamp" + make_interval(days => COALESCE(store.exchange_days, 7)) > NOW()
    ORDER BY sale."timestamp" DESC
    LIMIT 30
  LOOP
    v_amount := public.cashback_sale_amount(p_tenant_id, v_sale.id);
    IF v_amount > 0 THEN
      v_pending := v_pending + v_amount;
      v_next := LEAST(COALESCE(v_next, v_sale.release_at), v_sale.release_at);
    END IF;
  END LOOP;
  RETURN jsonb_build_object(
    'balance', public.cashback_balance(p_tenant_id, p_doc),
    'pending', v_pending,
    'nextReleaseAt', v_next,
    'expiringSoon', COALESCE((SELECT SUM(lot.balance) FROM public.cashback_lots AS lot
      WHERE lot.tenant_id = p_tenant_id AND lot.customer_doc = p_doc AND lot.balance > 0
        AND lot.available_at <= NOW() AND lot.expires_at > NOW() AND lot.expires_at <= NOW() + INTERVAL '15 days'), 0),
    'nextExpiresAt', (SELECT MIN(lot.expires_at) FROM public.cashback_lots AS lot
      WHERE lot.tenant_id = p_tenant_id AND lot.customer_doc = p_doc AND lot.balance > 0
        AND lot.available_at <= NOW() AND lot.expires_at > NOW()),
    'movements', CASE WHEN p_with_history THEN COALESCE((
      SELECT jsonb_agg(jsonb_build_object('kind', movement.kind, 'amount', movement.amount, 'at', movement.created_at,
        'saleId', movement.sale_id, 'receiptNumber', sale.receipt_number, 'expiresAt', lot.expires_at)
        ORDER BY movement.created_at DESC)
      FROM (SELECT * FROM public.cashback_movements AS item
            WHERE item.tenant_id = p_tenant_id
              AND item.lot_id IN (SELECT id FROM public.cashback_lots WHERE tenant_id = p_tenant_id AND customer_doc = p_doc)
            ORDER BY item.created_at DESC LIMIT 60) AS movement
      JOIN public.cashback_lots AS lot ON lot.id = movement.lot_id
      LEFT JOIN public.sales AS sale ON sale.tenant_id = movement.tenant_id AND sale.id = movement.sale_id
    ), '[]'::JSONB) ELSE '[]'::JSONB END
  );
END;
$$;

-- ---------------- Pagamento com cashback ----------------
CREATE OR REPLACE FUNCTION public.redeem_sale_cashback_payment()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_doc TEXT;
  v_pct NUMERIC;
  v_used NUMERIC;
  v_remaining NUMERIC(12, 2) := NEW.amount;
  v_lot RECORD;
  v_take NUMERIC(12, 2);
BEGIN
  IF NEW.payment_method <> 'CASHBACK' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_sale FROM public.sales WHERE tenant_id = NEW.tenant_id AND id = NEW.sale_id;
  v_doc := regexp_replace(COALESCE(v_sale.client_cpf, ''), '\D', '', 'g');
  IF length(v_doc) NOT IN (11, 14) THEN
    RAISE EXCEPTION 'Cashback exige o CPF ou CNPJ do cliente na venda';
  END IF;
  v_pct := public.cashback_max_use_percent(NEW.tenant_id, v_sale.unit_id);
  SELECT COALESCE(SUM(payment.amount), 0) INTO v_used FROM public.sale_payments AS payment
  WHERE payment.tenant_id = NEW.tenant_id AND payment.sale_id = NEW.sale_id AND payment.payment_method = 'CASHBACK';
  IF v_used > ROUND(COALESCE(v_sale.gross_amount, 0) * v_pct / 100, 2) THEN
    RAISE EXCEPTION 'Cashback acima do limite da loja (% %% da compra)', v_pct;
  END IF;
  PERFORM public.cashback_release_due(NEW.tenant_id, v_doc);
  FOR v_lot IN
    SELECT lot.id, lot.balance FROM public.cashback_lots AS lot
    WHERE lot.tenant_id = NEW.tenant_id AND lot.customer_doc = v_doc AND lot.balance > 0
      AND lot.available_at <= NOW() AND lot.expires_at > NOW()
    ORDER BY lot.expires_at, lot.created_at
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_lot.balance, v_remaining);
    UPDATE public.cashback_lots SET balance = balance - v_take WHERE id = v_lot.id;
    INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, sale_id)
    VALUES (NEW.tenant_id, v_lot.id, 'USO', -v_take, NEW.sale_id);
    v_remaining := v_remaining - v_take;
  END LOOP;
  IF v_remaining > 0 THEN
    RAISE EXCEPTION 'Saldo de cashback insuficiente para este cliente';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS zz_sale_payment_cashback ON public.sale_payments;
CREATE TRIGGER zz_sale_payment_cashback
  AFTER INSERT ON public.sale_payments
  FOR EACH ROW EXECUTE FUNCTION public.redeem_sale_cashback_payment();

-- ---------------- Estorno ----------------
CREATE OR REPLACE FUNCTION public.cancel_sale_cashback()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_use RECORD;
  v_lot public.cashback_lots%ROWTYPE;
BEGIN
  IF NEW.status = 'CANCELADA' AND OLD.status IS DISTINCT FROM 'CANCELADA' THEN
    FOR v_use IN
      SELECT movement.lot_id, -SUM(movement.amount) AS used
      FROM public.cashback_movements AS movement
      WHERE movement.tenant_id = NEW.tenant_id AND movement.sale_id = NEW.id AND movement.kind IN ('USO', 'ESTORNO_USO')
      GROUP BY movement.lot_id
      HAVING -SUM(movement.amount) > 0
    LOOP
      UPDATE public.cashback_lots SET balance = balance + v_use.used WHERE id = v_use.lot_id;
      INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, sale_id)
      VALUES (NEW.tenant_id, v_use.lot_id, 'ESTORNO_USO', v_use.used, NEW.id);
    END LOOP;
    SELECT * INTO v_lot FROM public.cashback_lots
    WHERE tenant_id = NEW.tenant_id AND origin = 'VENDA' AND sale_id = NEW.id FOR UPDATE;
    IF FOUND AND v_lot.balance > 0 THEN
      UPDATE public.cashback_lots SET balance = 0 WHERE id = v_lot.id;
      INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, sale_id)
      VALUES (NEW.tenant_id, v_lot.id, 'ESTORNO_GANHO', -v_lot.balance, NEW.id);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS zz_sale_cancellation_cashback ON public.sales;
CREATE TRIGGER zz_sale_cancellation_cashback
  BEFORE UPDATE OF status ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.cancel_sale_cashback();

-- ---------------- Troca/devolucao ----------------
-- Chamada por process_pos_sale_return depois de somar o valor devolvido (p_total):
--  * a parte da venda paga com cashback volta como cashback (lote novo, 90 dias) e sai do
--    valor devolvido em dinheiro/vale; devolve quanto voltou como cashback;
--  * cashback ja liberado dos itens devolvidos sai do saldo (ate o que sobrou no lote).
CREATE OR REPLACE FUNCTION public.cashback_apply_return(p_tenant_id UUID, p_sale_id TEXT, p_return_id UUID, p_total NUMERIC)
RETURNS NUMERIC LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_doc TEXT;
  v_paid NUMERIC;
  v_restored NUMERIC;
  v_share NUMERIC := 0;
  v_lot public.cashback_lots%ROWTYPE;
  v_new_lot UUID;
  v_clawed NUMERIC;
  v_back NUMERIC;
BEGIN
  SELECT * INTO v_sale FROM public.sales WHERE tenant_id = p_tenant_id AND id = p_sale_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_doc := regexp_replace(COALESCE(v_sale.client_cpf, ''), '\D', '', 'g');

  SELECT COALESCE(SUM(payment.amount), 0) INTO v_paid FROM public.sale_payments AS payment
  WHERE payment.tenant_id = p_tenant_id AND payment.sale_id = p_sale_id AND payment.payment_method = 'CASHBACK';
  IF v_paid > 0 AND length(v_doc) IN (11, 14) AND COALESCE(v_sale.gross_amount, 0) > 0 THEN
    SELECT COALESCE(SUM(movement.amount), 0) INTO v_restored FROM public.cashback_movements AS movement
    WHERE movement.tenant_id = p_tenant_id AND movement.sale_id = p_sale_id AND movement.kind = 'DEVOLUCAO';
    v_share := LEAST(ROUND(p_total * v_paid / v_sale.gross_amount, 2), v_paid - v_restored, p_total - 0.01);
    IF v_share > 0 THEN
      INSERT INTO public.cashback_lots (tenant_id, unit_id, customer_doc, origin, sale_id, return_id, amount, balance, available_at, expires_at)
      VALUES (p_tenant_id, v_sale.unit_id, v_doc, 'DEVOLUCAO', p_sale_id, p_return_id, v_share, v_share, NOW(), NOW() + INTERVAL '90 days')
      RETURNING id INTO v_new_lot;
      INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, sale_id, return_id)
      VALUES (p_tenant_id, v_new_lot, 'DEVOLUCAO', v_share, p_sale_id, p_return_id);
    ELSE
      v_share := 0;
    END IF;
  END IF;

  SELECT * INTO v_lot FROM public.cashback_lots
  WHERE tenant_id = p_tenant_id AND origin = 'VENDA' AND sale_id = p_sale_id FOR UPDATE;
  IF FOUND AND v_lot.amount > 0 THEN
    SELECT COALESCE(-SUM(movement.amount), 0) INTO v_clawed FROM public.cashback_movements AS movement
    WHERE movement.lot_id = v_lot.id AND movement.kind = 'ESTORNO_GANHO';
    v_back := LEAST(v_lot.balance, v_lot.amount - public.cashback_sale_amount(p_tenant_id, p_sale_id) - v_clawed);
    IF v_back > 0 THEN
      UPDATE public.cashback_lots SET balance = balance - v_back WHERE id = v_lot.id;
      INSERT INTO public.cashback_movements (tenant_id, lot_id, kind, amount, sale_id, return_id)
      VALUES (p_tenant_id, v_lot.id, 'ESTORNO_GANHO', -v_back, p_sale_id, p_return_id);
    END IF;
  END IF;

  UPDATE public.sale_returns SET cashback_amount = v_share WHERE id = p_return_id;
  RETURN v_share;
END;
$$;

REVOKE ALL ON FUNCTION public.cashback_max_use_percent(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.freeze_sale_cashback_percent() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cashback_sale_amount(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cashback_release_due(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cashback_balance(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cashback_summary(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.redeem_sale_cashback_payment() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_sale_cashback() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cashback_apply_return(UUID, TEXT, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;

-- ---------------- RPCs do PDV (sessao de terminal) ----------------
-- Saldo do cliente da venda + limite de uso desta loja.
CREATE OR REPLACE FUNCTION public.get_pos_cashback(p_doc TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
  v_doc TEXT := regexp_replace(COALESCE(p_doc, ''), '\D', '', 'g');
BEGIN
  SELECT * INTO v_terminal FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active terminal session required';
  END IF;
  RETURN public.cashback_summary(v_terminal.tenant_id, v_doc, false)
    || jsonb_build_object('maxUsePercent', public.cashback_max_use_percent(v_terminal.tenant_id, v_terminal.unit_id));
END;
$$;

-- Cashback que a venda gerou (para o cupom): valor, quando libera e ate quando vale.
CREATE OR REPLACE FUNCTION public.get_pos_sale_cashback(p_sale_id TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_release TIMESTAMPTZ;
  v_amount NUMERIC;
BEGIN
  SELECT * INTO v_terminal FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active terminal session required';
  END IF;
  SELECT * INTO v_sale FROM public.sales WHERE tenant_id = v_terminal.tenant_id AND id = p_sale_id;
  IF NOT FOUND OR length(regexp_replace(COALESCE(v_sale.client_cpf, ''), '\D', '', 'g')) NOT IN (11, 14) THEN
    RETURN jsonb_build_object('amount', 0);
  END IF;
  v_amount := public.cashback_sale_amount(v_terminal.tenant_id, p_sale_id);
  SELECT v_sale."timestamp" + make_interval(days => COALESCE(store.exchange_days, 7)) INTO v_release
  FROM public.store_configs AS store WHERE store.tenant_id = v_sale.tenant_id AND store.unit_id = v_sale.unit_id;
  v_release := COALESCE(v_release, v_sale."timestamp" + INTERVAL '7 days');
  RETURN jsonb_build_object('amount', v_amount, 'releaseAt', v_release, 'expiresAt', v_release + INTERVAL '90 days');
END;
$$;

-- Quanto da venda foi pago com cashback (aviso na tela de troca/devolucao).
CREATE OR REPLACE FUNCTION public.get_pos_sale_cashback_paid(p_sale_id TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
BEGIN
  SELECT * INTO v_terminal FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active terminal session required';
  END IF;
  RETURN jsonb_build_object(
    'paid', COALESCE((SELECT SUM(payment.amount) FROM public.sale_payments AS payment
      WHERE payment.tenant_id = v_terminal.tenant_id AND payment.sale_id = p_sale_id AND payment.payment_method = 'CASHBACK'), 0),
    'gross', COALESCE((SELECT sale.gross_amount FROM public.sales AS sale
      WHERE sale.tenant_id = v_terminal.tenant_id AND sale.id = p_sale_id), 0));
END;
$$;

-- ---------------- RPCs do ERP e do CRM ----------------
-- Ficha do cliente no ERP.
CREATE OR REPLACE FUNCTION public.get_customer_cashback(p_customer_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tenant UUID := public.current_user_tenant_id();
  v_doc TEXT;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Sem acesso';
  END IF;
  SELECT customer.cpf INTO v_doc FROM public.customers AS customer
  WHERE customer.tenant_id = v_tenant AND customer.id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cliente não encontrado';
  END IF;
  RETURN public.cashback_summary(v_tenant, v_doc, true);
END;
$$;

-- Ficha do contato no CRM (contato ligado ao cadastro de clientes).
CREATE OR REPLACE FUNCTION public.get_crm_contact_cashback(p_contact_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_contact public.crm_contacts%ROWTYPE;
  v_doc TEXT;
BEGIN
  SELECT * INTO v_contact FROM public.crm_contacts WHERE id = p_contact_id;
  IF NOT FOUND OR NOT public.crm_can_store(v_contact.tenant_id, v_contact.unit_id) THEN
    RAISE EXCEPTION 'Contato não encontrado';
  END IF;
  IF v_contact.customer_id IS NULL THEN
    RETURN jsonb_build_object('linked', false);
  END IF;
  SELECT customer.cpf INTO v_doc FROM public.customers AS customer
  WHERE customer.tenant_id = v_contact.tenant_id AND customer.id = v_contact.customer_id;
  IF v_doc IS NULL THEN
    RETURN jsonb_build_object('linked', false);
  END IF;
  RETURN public.cashback_summary(v_contact.tenant_id, v_doc, true) || jsonb_build_object('linked', true);
END;
$$;

-- Limite de uso por loja (CRM > Configuracoes). Todos do CRM leem; so o dono altera.
CREATE OR REPLACE FUNCTION public.get_cashback_settings()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sem acesso ao CRM';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('unitId', store.unit_id,
      'name', COALESCE(NULLIF(store.trade_name, ''), store.legal_name, store.unit_id),
      'maxUsePercent', public.cashback_max_use_percent(store.tenant_id, store.unit_id),
      'exchangeDays', COALESCE(store.exchange_days, 7)) ORDER BY store.trade_name)
    FROM public.store_configs AS store
    WHERE store.tenant_id = v_me.tenant_id AND store.unit_id <> 'central'
      AND (v_me.unit_ids IS NULL OR store.unit_id = ANY (v_me.unit_ids))
  ), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_cashback_settings(p_unit_id TEXT, p_max_use_percent NUMERIC)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me RECORD;
BEGIN
  SELECT * INTO v_me FROM public.crm_me();
  IF NOT FOUND OR v_me.kind <> 'OWNER' THEN
    RAISE EXCEPTION 'Só o dono altera o cashback';
  END IF;
  IF p_max_use_percent IS NULL OR p_max_use_percent < 0 OR p_max_use_percent > 90 THEN
    RAISE EXCEPTION 'Limite de uso entre 0%% e 90%%';
  END IF;
  UPDATE public.store_configs
  SET cashback_settings = COALESCE(cashback_settings, '{}'::JSONB) || jsonb_build_object('maxUsePercent', ROUND(p_max_use_percent, 2))
  WHERE tenant_id = v_me.tenant_id AND unit_id = p_unit_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loja não encontrada';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pos_cashback(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_pos_sale_cashback(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_pos_sale_cashback_paid(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_customer_cashback(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_crm_contact_cashback(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_cashback_settings() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_cashback_settings(TEXT, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_cashback(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_pos_sale_cashback(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_pos_sale_cashback_paid(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_cashback(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_crm_contact_cashback(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_cashback_settings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_cashback_settings(TEXT, NUMERIC) TO authenticated;

-- ---------------- Funcao de venda: aceita CASHBACK (copia da 20261111, so a lista de formas) ----------------
CREATE OR REPLACE FUNCTION public.process_pos_terminal_sale(
    p_sale_id TEXT,
    p_invoice_number TEXT,
    p_items JSONB,
    p_payment_method TEXT,
    p_gross_amount NUMERIC,
    p_fee_amount NUMERIC,
    p_net_amount NUMERIC,
    p_client_cpf TEXT,
    p_client_name TEXT,
    p_timestamp TIMESTAMPTZ,
    p_status TEXT,
    p_requires_approval BOOLEAN,
    p_reservation_id UUID DEFAULT NULL,
    p_payments JSONB DEFAULT NULL,
    p_admin_password TEXT DEFAULT NULL,
    p_seller_code TEXT DEFAULT NULL
  )
  RETURNS JSONB
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, extensions
  AS $$
  DECLARE
    v_terminal public.pos_terminals%ROWTYPE;
    v_cash public.cash_register_sessions%ROWTYPE;
    v_config public.store_configs%ROWTYPE;
    v_reservation public.product_reservations%ROWTYPE;
    v_reservation_item public.product_reservation_items%ROWTYPE;
    v_backorder_unit_id UUID;
    v_backorder_serial TEXT;
    item JSONB;
    payment JSONB;
    item_type TEXT;
    item_product_id TEXT;
    item_service_id TEXT;
    item_quantity INTEGER;
    current_qty INTEGER;
    reserved_qty INTEGER;
    item_discount NUMERIC;
    item_price NUMERIC;
    item_sku TEXT;
    item_name TEXT;
    item_default_cost NUMERIC;
    item_cost_total NUMERIC;
    item_unit_cost NUMERIC;
    line_total NUMERIC;
    calculated_gross NUMERIC := 0;
    normalized_items JSONB := '[]'::JSONB;
    item_serials JSONB;
    is_serialized_product BOOLEAN;
    inv_row public.inventory%ROWTYPE;
    updated_units INTEGER;
    submitted_item_count INTEGER;
    distinct_reservation_items INTEGER;
    v_max_discount NUMERIC(5, 2);
    v_has_over_limit BOOLEAN := FALSE;
    v_password_check JSONB;
    v_payment_method TEXT;
    v_payment_total NUMERIC := 0;
    v_expected_payment_total NUMERIC;
    v_payment_count INTEGER := 0;
    v_payment_method_input TEXT;
    v_payment_amount_input NUMERIC;
    v_installments_input INTEGER;
    v_card_rate NUMERIC;
    v_line_surcharge NUMERIC;
    v_surcharge_total NUMERIC := 0;
    v_share_sum NUMERIC;
    v_main_line BIGINT;
    v_share NUMERIC;
    v_entry RECORD;
    v_surcharged_items JSONB;
    v_finalizer public.pdv_operators%ROWTYPE;
    v_seller_id UUID;
    v_seller_code TEXT;
    v_seller_name TEXT;
  BEGIN
    SELECT * INTO v_terminal FROM public.pos_terminals
    WHERE device_auth_uid = auth.uid() AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Active terminal session required'; END IF;

    SELECT * INTO v_cash FROM public.cash_register_sessions
    WHERE terminal_id = v_terminal.id AND status = 'ABERTO' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Open cash register required before selling'; END IF;

    SELECT * INTO v_config FROM public.store_configs
    WHERE tenant_id = v_terminal.tenant_id AND unit_id = v_terminal.unit_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Store configuration not found'; END IF;
    v_max_discount := COALESCE(v_config.max_item_discount_percent, 0);

    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Sale items must be a JSON array';
    END IF;
    IF jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'Sale must contain at least one item';
    END IF;

    -- ---- Validacao das linhas de pagamento (se informadas) ----
    IF p_payments IS NOT NULL THEN
      IF jsonb_typeof(p_payments) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Sale payments must be a JSON array';
      END IF;
      v_payment_count := jsonb_array_length(p_payments);
      IF v_payment_count = 0 THEN
        RAISE EXCEPTION 'Sale payments array cannot be empty';
      END IF;
      FOR payment IN SELECT entries.value FROM jsonb_array_elements(p_payments) AS entries(value) LOOP
        v_payment_method_input := UPPER(COALESCE(payment->>'paymentMethod', ''));
        v_payment_amount_input := NULLIF(payment->>'amount', '')::NUMERIC;
        v_installments_input := COALESCE(NULLIF(payment->>'installments', '')::INTEGER, 1);
        IF v_payment_method_input NOT IN ('DINHEIRO', 'PIX', 'CREDITO', 'DEBITO', 'VOUCHER', 'CREDIARIO', 'CASHBACK') THEN
          RAISE EXCEPTION 'Invalid payment method: %', v_payment_method_input;
        END IF;
        IF v_payment_amount_input IS NULL OR v_payment_amount_input <= 0 THEN
          RAISE EXCEPTION 'Payment amount must be greater than zero';
        END IF;
        IF v_payment_amount_input <> ROUND(v_payment_amount_input, 2) THEN
          RAISE EXCEPTION 'Payment amount must have at most two decimal places';
        END IF;
        IF v_installments_input < 1 THEN
          RAISE EXCEPTION 'Installments must be at least one';
        END IF;
        -- Taxa do cartao repassada ao cliente: o servidor calcula pela tabela da loja
        -- (a loja recebe o valor cheio) e confere com o que o PDV mostrou.
        IF COALESCE((payment->>'passFee')::BOOLEAN, FALSE) THEN
          IF v_payment_method_input NOT IN ('CREDITO', 'DEBITO') THEN
            RAISE EXCEPTION 'Card fee can only be passed on for credit or debit';
          END IF;
          v_card_rate := public.pos_card_fee_rate(v_config.card_fee_table, v_payment_method_input, v_installments_input);
          IF v_card_rate <= 0 THEN
            RAISE EXCEPTION 'A taxa deste cartão não está configurada no ERP';
          END IF;
          v_line_surcharge := public.pos_card_surcharge(v_payment_amount_input, v_card_rate);
          IF NULLIF(payment->>'surcharge', '') IS NOT NULL
            AND ABS((payment->>'surcharge')::NUMERIC - v_line_surcharge) > 0.01 THEN
            RAISE EXCEPTION 'A taxa do cartão mudou. Confira o valor e finalize de novo.';
          END IF;
          v_surcharge_total := v_surcharge_total + v_line_surcharge;
        END IF;
        v_payment_total := v_payment_total + v_payment_amount_input;
      END LOOP;
    ELSIF UPPER(COALESCE(p_payment_method, '')) = 'DIVIDIDO' THEN
      RAISE EXCEPTION 'Split payment requires payment lines';
    END IF;

    -- ---- Vendedor que esta finalizando (obrigatorio, antes de qualquer escrita) ----
    -- Codigo invalido nao gera excecao: devolve o status para o PDV pedir de novo.
    v_finalizer := public.resolve_pos_seller(v_terminal.tenant_id, v_terminal.unit_id, p_seller_code);
    IF v_finalizer.id IS NULL THEN
      RETURN jsonb_build_object('status', 'INVALID_SELLER');
    END IF;

    -- ---- Aprovacao de desconto (antes de qualquer escrita da venda) ----
    -- O servidor decide sozinho se ha item acima do limite. Em conversao de
    -- reserva o desconto vem congelado e nunca exige senha.
    IF p_reservation_id IS NULL THEN
      FOR item IN SELECT entries.value FROM jsonb_array_elements(p_items) AS entries(value) LOOP
        item_discount := COALESCE(NULLIF(item->>'discountPercent', '')::NUMERIC, 0);
        -- Limite do produto; sem limite proprio (e servicos), o padrao da loja.
        IF item_discount > public.pos_item_discount_limit(v_terminal.tenant_id, item, v_max_discount) THEN
          v_has_over_limit := TRUE;
        END IF;
      END LOOP;
    END IF;

    IF v_has_over_limit THEN
      IF p_admin_password IS NULL OR p_admin_password = '' THEN
        RAISE EXCEPTION 'Administrative password required to approve discounts above the store limit';
      END IF;
      v_password_check := public.check_pos_admin_password(v_terminal.id, p_admin_password, 'DISCOUNT_APPROVAL');
      IF v_password_check->>'status' = 'LOCKED' THEN
        RETURN jsonb_build_object('status', 'LOCKED', 'lockedUntil', v_password_check->'lockedUntil');
      END IF;
      IF v_password_check->>'status' <> 'OK' THEN
        -- Retorna sem excecao: a tentativa errada fica registrada e nada da
        -- venda foi gravado ate aqui.
        RETURN jsonb_build_object(
          'status', 'INVALID_PASSWORD',
          'remainingAttempts', v_password_check->'remainingAttempts'
        );
      END IF;
    END IF;

    IF p_reservation_id IS NOT NULL THEN
      SELECT * INTO v_reservation
      FROM public.product_reservations
      WHERE id = p_reservation_id AND tenant_id = v_terminal.tenant_id
        AND unit_id = v_terminal.unit_id AND status = 'ATIVA'
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Active reservation not found for this terminal store'; END IF;

      SELECT COUNT(*), COUNT(DISTINCT entries.value->>'reservationItemId')
      INTO submitted_item_count, distinct_reservation_items
      FROM jsonb_array_elements(p_items) AS entries(value);
      IF submitted_item_count <> distinct_reservation_items THEN
        RAISE EXCEPTION 'Reservation contains duplicate sale lines';
      END IF;
      IF submitted_item_count <> (
        SELECT COUNT(*) FROM public.product_reservation_items
        WHERE tenant_id = v_terminal.tenant_id AND reservation_id = p_reservation_id
      ) THEN
        RAISE EXCEPTION 'Sale lines do not match the reservation';
      END IF;
    END IF;

    -- Venda de reserva fica com quem iniciou a reserva (comissao de quem atendeu o
    -- cliente); quem finaliza fica registrado a parte. Reserva antiga sem vendedor:
    -- a venda fica com quem finaliza.
    IF p_reservation_id IS NOT NULL AND v_reservation.seller_id IS NOT NULL THEN
      v_seller_id := v_reservation.seller_id;
      v_seller_code := v_reservation.seller_code;
      v_seller_name := v_reservation.seller_name;
    ELSE
      v_seller_id := v_finalizer.id;
      v_seller_code := v_finalizer.code;
      v_seller_name := v_finalizer.name;
    END IF;

    INSERT INTO public.sales (
      id, tenant_id, cash_session_id, invoice_number, unit_id, items, payment_method, gross_amount, fee_amount,
      net_amount, operator_id, operator_name, client_cpf, client_name, timestamp, status, requires_approval,
      reservation_deposit_applied,
      seller_id, seller_code, seller_name, finalized_by_id, finalized_by_code, finalized_by_name
    ) VALUES (
      p_sale_id, v_terminal.tenant_id, v_cash.id, p_invoice_number, v_terminal.unit_id, p_items, p_payment_method,
      p_gross_amount, p_fee_amount, p_net_amount, v_terminal.id::TEXT, v_terminal.display_name,
      p_client_cpf, p_client_name, p_timestamp, p_status, p_requires_approval, 0,
      v_seller_id, v_seller_code, v_seller_name, v_finalizer.id, v_finalizer.code, v_finalizer.name
    );

    FOR item IN SELECT entries.value FROM jsonb_array_elements(p_items) AS entries(value) LOOP
      item_type := UPPER(COALESCE(item->>'itemType', 'PRODUCT'));
      item_quantity := (item->>'quantity')::INTEGER;
      item_discount := COALESCE(NULLIF(item->>'discountPercent', '')::NUMERIC, 0);
      IF item_quantity IS NULL OR item_quantity <= 0 THEN RAISE EXCEPTION 'Item quantity must be greater than zero'; END IF;
      IF item_discount < 0 THEN RAISE EXCEPTION 'Discount cannot be negative'; END IF;
      IF item_discount > 100 THEN RAISE EXCEPTION 'Discount cannot exceed 100 percent'; END IF;

      IF item_type = 'SERVICE' THEN
        IF p_reservation_id IS NOT NULL THEN RAISE EXCEPTION 'Services cannot be included in product reservations'; END IF;
        item_product_id := NULL;
        item_service_id := item->>'serviceId';
        SELECT service.sell_price, service.sku, service.name INTO item_price, item_sku, item_name
        FROM public.services AS service
        WHERE service.tenant_id = v_terminal.tenant_id AND service.id = item_service_id AND service.is_active;
        IF NOT FOUND THEN RAISE EXCEPTION 'Service % not found or inactive', item_service_id; END IF;
        item_serials := NULL;
        -- Servico nao tem mercadoria: custo zero.
        item_cost_total := 0;
      ELSIF item_type = 'PRODUCT' THEN
        item_service_id := NULL;
        item_product_id := item->>'productId';
        SELECT product.sell_price, COALESCE(product.is_serialized, false), product.sku, product.name,
              GREATEST(COALESCE(product.cost_price, 0), 0)
        INTO item_price, is_serialized_product, item_sku, item_name, item_default_cost
        FROM public.products AS product
        WHERE product.tenant_id = v_terminal.tenant_id AND product.id = item_product_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'Product % not found', item_product_id; END IF;
        item_serials := item->'serials';

        IF p_reservation_id IS NOT NULL THEN
          SELECT * INTO v_reservation_item
          FROM public.product_reservation_items
          WHERE id = (item->>'reservationItemId')::UUID
            AND tenant_id = v_terminal.tenant_id AND reservation_id = p_reservation_id
            AND product_id = item_product_id AND quantity = item_quantity
          FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Sale item does not match the reservation'; END IF;
          IF item_discount <> v_reservation_item.discount_percent THEN RAISE EXCEPTION 'Reservation discount has changed'; END IF;
          item_price := v_reservation_item.unit_price;
          item_discount := v_reservation_item.discount_percent;
          item_sku := v_reservation_item.item_sku;
          item_name := v_reservation_item.item_name;

          IF is_serialized_product AND v_reservation_item.serial_unit_id IS NULL
            AND v_reservation_item.is_backorder THEN
            -- Encomenda com serial: na entrega o vendedor escolhe uma unidade que chegou.
            IF item_quantity <> 1 THEN RAISE EXCEPTION 'Serialized reservation line is invalid'; END IF;
            v_backorder_unit_id := NULLIF(item->>'serialUnitId', '')::UUID;
            IF v_backorder_unit_id IS NULL THEN
              RAISE EXCEPTION 'Select the arrived unit for the backorder line';
            END IF;
            UPDATE public.product_serial_units
            SET status = 'VENDIDO', sale_id = p_sale_id
            WHERE id = v_backorder_unit_id
              AND tenant_id = v_terminal.tenant_id AND product_id = item_product_id
              AND unit_id = v_terminal.unit_id AND status = 'DISPONIVEL'
            RETURNING serial_number INTO v_backorder_serial;
            IF NOT FOUND THEN RAISE EXCEPTION 'Selected serialized unit is not available'; END IF;
            -- Guarda na reserva qual unidade foi entregue.
            UPDATE public.product_reservation_items
            SET serial_unit_id = v_backorder_unit_id, serial_number = v_backorder_serial
            WHERE id = v_reservation_item.id AND tenant_id = v_terminal.tenant_id;
            item_serials := jsonb_build_array(v_backorder_serial);
            SELECT COALESCE(unit.unit_cost, item_default_cost) INTO item_cost_total
            FROM public.product_serial_units AS unit
            WHERE unit.id = v_backorder_unit_id AND unit.tenant_id = v_terminal.tenant_id;
          ELSIF is_serialized_product THEN
            IF v_reservation_item.serial_unit_id IS NULL OR item_quantity <> 1 THEN
              RAISE EXCEPTION 'Serialized reservation line is invalid';
            END IF;
            UPDATE public.product_serial_units
            SET status = 'VENDIDO', sale_id = p_sale_id
            WHERE id = v_reservation_item.serial_unit_id
              AND tenant_id = v_terminal.tenant_id AND product_id = item_product_id
              AND unit_id = v_terminal.unit_id AND status = 'RESERVADO';
            GET DIAGNOSTICS updated_units = ROW_COUNT;
            IF updated_units <> 1 THEN RAISE EXCEPTION 'Reserved serialized unit is no longer available'; END IF;
            item_serials := jsonb_build_array(v_reservation_item.serial_number);
            SELECT COALESCE(unit.unit_cost, item_default_cost) INTO item_cost_total
            FROM public.product_serial_units AS unit
            WHERE unit.id = v_reservation_item.serial_unit_id AND unit.tenant_id = v_terminal.tenant_id;
          ELSE
            IF v_reservation_item.serial_unit_id IS NOT NULL THEN RAISE EXCEPTION 'Non-serialized reservation line contains a serial'; END IF;
          END IF;
        ELSIF is_serialized_product THEN
          PERFORM public.mark_serial_units_sold(
            v_terminal.tenant_id, item_product_id, v_terminal.unit_id, p_sale_id, item_serials, item_quantity
          );
          SELECT COALESCE(SUM(COALESCE(unit.unit_cost, item_default_cost)), 0) INTO item_cost_total
          FROM public.product_serial_units AS unit
          WHERE unit.tenant_id = v_terminal.tenant_id AND unit.product_id = item_product_id
            AND unit.sale_id = p_sale_id AND unit.status = 'VENDIDO'
            AND LOWER(unit.serial_number) IN (
              SELECT LOWER(BTRIM(value)) FROM jsonb_array_elements_text(item_serials) AS value
            );
        END IF;

        IF NOT is_serialized_product THEN
          IF jsonb_typeof(item_serials) = 'array' AND jsonb_array_length(item_serials) > 0 THEN
            RAISE EXCEPTION 'Non-serialized products cannot include serial units';
          END IF;
          SELECT * INTO inv_row FROM public.inventory
          WHERE tenant_id = v_terminal.tenant_id AND product_id = item_product_id FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Product % was not found in inventory', item_product_id; END IF;
          current_qty := COALESCE((inv_row.quantities -> v_terminal.unit_id ->> 'qty')::INTEGER, 0);
          IF p_reservation_id IS NULL THEN
            SELECT COALESCE(SUM(reservation_item.quantity), 0)::INTEGER INTO reserved_qty
            FROM public.product_reservation_items AS reservation_item
            JOIN public.product_reservations AS reservation
              ON reservation.tenant_id = reservation_item.tenant_id AND reservation.id = reservation_item.reservation_id
            WHERE reservation_item.tenant_id = v_terminal.tenant_id AND reservation_item.product_id = item_product_id
              AND reservation.unit_id = v_terminal.unit_id AND reservation.status = 'ATIVA'
              AND reservation_item.serial_unit_id IS NULL;
            IF current_qty - reserved_qty < item_quantity THEN
              RAISE EXCEPTION 'Insufficient unreserved stock for product % in store %', item_product_id, v_terminal.unit_id;
            END IF;
          ELSIF current_qty < item_quantity THEN
            RAISE EXCEPTION 'Insufficient physical stock for reserved product %', item_product_id;
          END IF;
          -- Custo medio da loja no momento da venda (inventario ja travado acima).
          item_cost_total := public.get_store_avg_cost(v_terminal.tenant_id, item_product_id, v_terminal.unit_id) * item_quantity;
          UPDATE public.inventory
          SET quantities = jsonb_set(inv_row.quantities, ARRAY[v_terminal.unit_id, 'qty'], to_jsonb(current_qty - item_quantity), true), updated_at = NOW()
          WHERE tenant_id = v_terminal.tenant_id AND product_id = item_product_id;
        END IF;

        INSERT INTO public.movements (
          id, tenant_id, product_id, variation_id, from_unit_id, to_unit_id, type, quantity,
          serials, card_condition, operator_id, operator_name, timestamp, reason, unit_cost
        ) VALUES (
          gen_random_uuid()::TEXT, v_terminal.tenant_id, item_product_id, item->>'variationId',
          v_terminal.unit_id, 'CLIENTE', 'SAIDA', item_quantity, item_serials, item->>'cardCondition',
          v_terminal.id::TEXT, v_terminal.display_name, p_timestamp,
          CASE WHEN p_reservation_id IS NULL THEN 'Venda registrada no PDV' ELSE 'Reserva convertida em venda' END,
          ROUND(item_cost_total / item_quantity, 4)
        );
      ELSE
        RAISE EXCEPTION 'Unsupported sale item type: %', item_type;
      END IF;

      -- Auditoria da liberacao (senha ja validada acima).
      IF p_reservation_id IS NULL AND item_discount > public.pos_item_discount_limit(v_terminal.tenant_id, item, v_max_discount) THEN
        INSERT INTO public.sale_discount_approvals (
          tenant_id, unit_id, terminal_id, cash_session_id, sale_id, item_type,
          product_id, service_id, item_sku, item_name, discount_percent, store_limit_percent
        ) VALUES (
          v_terminal.tenant_id, v_terminal.unit_id, v_terminal.id, v_cash.id, p_sale_id, item_type,
          item_product_id, item_service_id, item_sku, item_name, item_discount,
          public.pos_item_discount_limit(v_terminal.tenant_id, item, v_max_discount)
        );
      END IF;

      item_cost_total := ROUND(item_cost_total, 2);
      item_unit_cost := ROUND(item_cost_total / item_quantity, 4);
      line_total := ROUND(item_price * item_quantity * (100 - item_discount) / 100, 2);
      calculated_gross := calculated_gross + line_total;
      normalized_items := normalized_items || jsonb_build_array(
        item || jsonb_build_object(
          'itemType', item_type, 'unitPrice', item_price, 'itemSku', item_sku,
          'itemName', item_name, 'discountPercent', item_discount,
          'lineTotal', line_total, 'serials', item_serials,
          'unitCost', item_unit_cost, 'costTotal', item_cost_total
        )
      );
    END LOOP;

    IF ABS(COALESCE(p_gross_amount, 0) - calculated_gross) > 0.01 THEN
      RAISE EXCEPTION 'Sale total does not match item prices and discounts';
    END IF;
    IF COALESCE(p_fee_amount, 0) < 0 OR ABS(COALESCE(p_net_amount, 0) - (p_gross_amount - p_fee_amount)) > 0.01 THEN
      RAISE EXCEPTION 'Invalid sale net amount or fee';
    END IF;
    IF p_reservation_id IS NOT NULL AND v_reservation.deposit_amount > calculated_gross THEN
      RAISE EXCEPTION 'Reservation deposit exceeds the sale total';
    END IF;

    -- ---- Juros do cartao repassados: entram no preco dos itens ----
    -- Divididos proporcionalmente ao valor de cada linha (o centavo que sobra vai
    -- para a maior linha). O item passa a valer o preco com juros: cupom, NFC-e e
    -- relatorios mostram so o novo valor, sem linha de juros.
    IF v_surcharge_total > 0 THEN
      IF calculated_gross <= 0 THEN
        RAISE EXCEPTION 'Card fee cannot be passed on a zero total sale';
      END IF;
      SELECT entries.ordinality INTO v_main_line
      FROM jsonb_array_elements(normalized_items) WITH ORDINALITY AS entries(value, ordinality)
      ORDER BY (entries.value->>'lineTotal')::NUMERIC DESC, entries.ordinality
      LIMIT 1;
      SELECT COALESCE(SUM(ROUND(v_surcharge_total * (entries.value->>'lineTotal')::NUMERIC / calculated_gross, 2)), 0)
      INTO v_share_sum
      FROM jsonb_array_elements(normalized_items) AS entries(value);
      v_surcharged_items := '[]'::JSONB;
      FOR v_entry IN
        SELECT entries.value, entries.ordinality
        FROM jsonb_array_elements(normalized_items) WITH ORDINALITY AS entries(value, ordinality)
        ORDER BY entries.ordinality
      LOOP
        v_share := ROUND(v_surcharge_total * (v_entry.value->>'lineTotal')::NUMERIC / calculated_gross, 2)
          + CASE WHEN v_entry.ordinality = v_main_line THEN v_surcharge_total - v_share_sum ELSE 0 END;
        line_total := (v_entry.value->>'lineTotal')::NUMERIC + v_share;
        item_discount := (v_entry.value->>'discountPercent')::NUMERIC;
        item_quantity := (v_entry.value->>'quantity')::INTEGER;
        v_surcharged_items := v_surcharged_items || jsonb_build_array(
          v_entry.value || jsonb_build_object(
            'unitPrice', CASE WHEN item_discount < 100
              THEN ROUND(line_total * 100 / (item_quantity * (100 - item_discount)), 10)
              ELSE (v_entry.value->>'unitPrice')::NUMERIC END,
            'lineTotal', line_total,
            'cardSurcharge', v_share,
            'priceBeforeCardFee', (v_entry.value->>'unitPrice')::NUMERIC
          )
        );
      END LOOP;
      normalized_items := v_surcharged_items;
    END IF;

    -- ---- Pagamento dividido: soma exata ao centavo ----
    -- Base: total calculado pelo servidor. Em conversao de reserva, o saldo
    -- apos o sinal (o sinal ja entrou no caixa como pos_reservation_payments).
    IF p_payments IS NOT NULL THEN
      v_expected_payment_total := calculated_gross;
      IF p_reservation_id IS NOT NULL THEN
        v_expected_payment_total := calculated_gross - v_reservation.deposit_amount;
      END IF;
      IF v_payment_total <> v_expected_payment_total THEN
        RAISE EXCEPTION 'Payment lines do not match the sale total';
      END IF;

      IF v_payment_count = 1 THEN
        v_payment_method := UPPER(p_payments->0->>'paymentMethod');
      ELSE
        v_payment_method := 'DIVIDIDO';
      END IF;
      FOR payment IN SELECT entries.value FROM jsonb_array_elements(p_payments) AS entries(value) LOOP
        -- Linha com taxa repassada: grava o valor cobrado na maquininha (com juros).
        v_line_surcharge := 0;
        IF COALESCE((payment->>'passFee')::BOOLEAN, FALSE) THEN
          v_line_surcharge := public.pos_card_surcharge(
            (payment->>'amount')::NUMERIC,
            public.pos_card_fee_rate(v_config.card_fee_table, UPPER(payment->>'paymentMethod'),
              COALESCE(NULLIF(payment->>'installments', '')::INTEGER, 1))
          );
        END IF;
        INSERT INTO public.sale_payments (
          tenant_id, unit_id, terminal_id, cash_session_id, sale_id,
          payment_method, amount, installments, created_by_name, surcharge_amount
        ) VALUES (
          v_terminal.tenant_id, v_terminal.unit_id, v_terminal.id, v_cash.id, p_sale_id,
          UPPER(payment->>'paymentMethod'),
          (payment->>'amount')::NUMERIC + v_line_surcharge,
          COALESCE(NULLIF(payment->>'installments', '')::INTEGER, 1),
          v_terminal.display_name,
          v_line_surcharge
        );
      END LOOP;
    ELSE
      -- Legado: nenhuma lista de pagamentos -> mantem o metodo recebido.
      v_payment_method := p_payment_method;
    END IF;

    UPDATE public.sales
    SET items = normalized_items,
        payment_method = v_payment_method,
        reservation_deposit_applied = CASE WHEN p_reservation_id IS NULL THEN 0 ELSE v_reservation.deposit_amount END,
        -- Total com os juros repassados; liquido = total - taxa do cartao (fee_amount
        -- e somado pela trigger zz_sale_payment_card_fee a cada linha de pagamento).
        gross_amount = calculated_gross + v_surcharge_total,
        net_amount = calculated_gross + v_surcharge_total - fee_amount
    WHERE tenant_id = v_terminal.tenant_id AND id = p_sale_id;

    IF p_reservation_id IS NOT NULL THEN
      UPDATE public.product_reservations
      SET status = 'CONVERTIDA', sale_id = p_sale_id, updated_at = NOW()
      WHERE id = p_reservation_id AND tenant_id = v_terminal.tenant_id AND status = 'ATIVA';
    END IF;

    RETURN jsonb_build_object('status', 'OK');
  END;
  $$;

-- ---------------- Troca/devolucao: bloco do cashback (copia da 20261224) ----------------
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
    v_cashback_back NUMERIC := 0;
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

    -- Cashback (20261225): a parte da venda paga com cashback volta como cashback, nao em
    -- dinheiro/vale; cashback ja liberado dos itens devolvidos sai do saldo do cliente.
    v_cashback_back := public.cashback_apply_return(v_sale.tenant_id, v_sale.id, v_return_id, v_total);
    IF v_cashback_back > 0 THEN
      v_total := v_total - v_cashback_back;
      UPDATE public.sale_returns SET total_amount = v_total WHERE id = v_return_id;
    END IF;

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
      'needsFiscalNote', v_sale.fiscal_status = 'AUTORIZADA',
      'cashbackRestored', v_cashback_back
    );
  END;
  $$;

REVOKE ALL ON FUNCTION public.process_pos_terminal_sale(
  TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, NUMERIC,
  TEXT, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN, UUID, JSONB, TEXT, TEXT
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_pos_terminal_sale(
  TEXT, TEXT, JSONB, TEXT, NUMERIC, NUMERIC, NUMERIC,
  TEXT, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN, UUID, JSONB, TEXT, TEXT
) TO authenticated;
REVOKE ALL ON FUNCTION public.process_pos_sale_return(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_pos_sale_return(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) TO authenticated;

COMMIT;
