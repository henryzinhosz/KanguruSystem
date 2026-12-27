-- 20261223 - Dolar do Paraguai automatico (Compras Paraguai).
-- Uma linha so para o sistema inteiro (a cotacao e a mesma para todas as franquias).
-- Quem grava: so a Edge Function paraguay-dollar (chave de servico), que le a pagina
-- https://www.comprasparaguai.com.br/historico-cotacao/ no maximo a cada 30 minutos.
-- Quem le: a mesma funcao devolve o valor ao ERP (usuario logado). Tabela fechada: sem
-- politicas e sem GRANT (nem o ERP le direto).
-- Aditiva: so tabela nova. Nada existente muda.

CREATE TABLE IF NOT EXISTS public.paraguay_dollar_rate (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  value NUMERIC(10, 4),
  variation NUMERIC(10, 4),
  source_at TIMESTAMPTZ,
  history JSONB NOT NULL DEFAULT '[]'::JSONB,
  fetched_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT
);

ALTER TABLE public.paraguay_dollar_rate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paraguay_dollar_rate FROM PUBLIC, anon, authenticated;

INSERT INTO public.paraguay_dollar_rate (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Conferencia (deve devolver 1 linha com id = 1):
-- select id, value, fetched_at from public.paraguay_dollar_rate;
