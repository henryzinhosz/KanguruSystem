-- =========================================================================
-- Sangria/suprimento sem duplicar (desenho aprovado em 2026-12-12).
-- Antes: se a internet caia depois de o banco gravar, o PDV nao recebia a resposta e enviava
-- de novo (fila offline ou nova tentativa na tela), e o caixa ficava com o lancamento em dobro.
-- Agora cada lancamento leva um numero unico (p_id) e o reenvio do mesmo numero e ignorado.
--
-- Aditiva: so cria uma funcao nova. record_pos_cash_movement, o fechamento, os gatilhos e os
-- dados existentes nao mudam (o PDV antigo continua funcionando).
-- Aplicar ANTES de publicar o PDV 0.2.39.
-- =========================================================================

CREATE OR REPLACE FUNCTION public.record_pos_cash_movement_once(
  p_id UUID,
  p_type TEXT,
  p_amount NUMERIC,
  p_reason TEXT,
  p_operator_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_terminal public.pos_terminals%ROWTYPE;
  v_cash public.cash_register_sessions%ROWTYPE;
  v_owner UUID;
BEGIN
  IF p_id IS NULL THEN RAISE EXCEPTION 'Cash movement id is required'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('SANGRIA', 'SUPRIMENTO') THEN RAISE EXCEPTION 'Invalid cash movement type'; END IF;
  IF COALESCE(p_amount, 0) <= 0 OR COALESCE(BTRIM(p_reason), '') = '' OR COALESCE(BTRIM(p_operator_name), '') = '' THEN
    RAISE EXCEPTION 'Amount, reason and responsible name are required';
  END IF;

  -- Trava o terminal: dois envios do mesmo lancamento ao mesmo tempo entram um de cada vez.
  SELECT * INTO v_terminal FROM public.pos_terminals
  WHERE device_auth_uid = auth.uid() AND is_active
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active terminal session required'; END IF;

  -- Ja gravado (reenvio): nada a fazer, mesmo que o caixa daquele dia ja esteja fechado.
  SELECT terminal_id INTO v_owner FROM public.cash_register_movements WHERE id = p_id;
  IF FOUND THEN
    IF v_owner <> v_terminal.id THEN RAISE EXCEPTION 'Cash movement id already used'; END IF;
    RETURN 'DUPLICATE';
  END IF;

  SELECT * INTO v_cash FROM public.cash_register_sessions
  WHERE terminal_id = v_terminal.id AND status = 'ABERTO'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Open cash register required'; END IF;

  -- O gatilho zz_pos_cash_withdrawal_manager continua conferindo a senha Gerente aqui.
  INSERT INTO public.cash_register_movements (
    id, cash_session_id, tenant_id, unit_id, terminal_id, type, amount, reason, operator_name
  ) VALUES (
    p_id, v_cash.id, v_terminal.tenant_id, v_terminal.unit_id, v_terminal.id,
    p_type, p_amount, BTRIM(p_reason), BTRIM(p_operator_name)
  );
  RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.record_pos_cash_movement_once(UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_pos_cash_movement_once(UUID, TEXT, NUMERIC, TEXT, TEXT) TO authenticated;
