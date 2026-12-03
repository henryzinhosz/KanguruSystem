-- 20261217 - Sugestao de NCM pelos cadastros das outras empresas da MESMA rede
-- Desenho aprovado em 2026-12-02: so empresas da mesma rede (tenants.network_id); um NCM e
-- sugerido quando outras empresas da rede usam esse NCM em produtos parecidos (minimo 1 por
-- enquanto, porque a rede tem 2 empresas; subir para 2 quando crescer: ver HAVING abaixo). Devolve SO o resultado agregado (NCM, CEST, categoria e quantas lojas):
-- nunca nome, preco, custo ou qual empresa. A conta e feita aqui no servidor.
-- ADITIVA: so uma funcao nova, somente leitura. Nenhuma tabela ou funcao existente muda.
--
-- Regra de "parecido" (igual a do ERP, db/ncmSuggest.ts): palavras do nome sem acento, com 3+
-- letras, sem palavras comuns; a 1a palavra (tipo do produto) precisa ser igual; nome com 1
-- palavra precisa dela, com 2+ palavras precisa de pelo menos 2 em comum; vale o maior numero
-- de palavras em comum.

CREATE OR REPLACE FUNCTION public.ncm_name_tokens(p_name TEXT)
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(array_agg(word ORDER BY position), ARRAY[]::TEXT[])
  FROM (
    SELECT word, position
    FROM unnest(regexp_split_to_array(
      btrim(regexp_replace(
        translate(lower(COALESCE(p_name, '')),
          'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
        '[^a-z0-9]+', ' ', 'g')),
      ' ')) WITH ORDINALITY AS t(word, position)
    WHERE length(word) >= 3
      AND word <> ALL (ARRAY['de','da','do','das','dos','com','para','sem','the','and','kit',
                             'novo','usado','seminovo','preto','branco','azul','rosa','vermelho'])
  ) AS words;
$$;

REVOKE ALL ON FUNCTION public.ncm_name_tokens(TEXT) FROM PUBLIC, anon, authenticated;

-- ERP: sugestao da rede para varios nomes de uma vez (cadastro = 1 nome; "Produtos sem NCM" = varios).
-- Devolve um JSON { "<nome>": {"ncm","cest","category","stores"} } so para os nomes com sugestao.
CREATE OR REPLACE FUNCTION public.suggest_network_ncm(p_names TEXT[])
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.current_user_tenant_id();
  v_network UUID;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Sessão do ERP necessária'; END IF;
  IF p_names IS NULL OR array_length(p_names, 1) IS NULL THEN RETURN '{}'::JSONB; END IF;
  IF array_length(p_names, 1) > 1000 THEN RAISE EXCEPTION 'Nomes demais (máximo 1000)'; END IF;

  SELECT network_id INTO v_network FROM public.tenants WHERE id = v_tenant;
  IF v_network IS NULL THEN RETURN '{}'::JSONB; END IF;

  RETURN COALESCE((
    WITH asked AS (
      SELECT DISTINCT name, public.ncm_name_tokens(name) AS tokens
      FROM unnest(p_names) AS name
      WHERE name IS NOT NULL AND btrim(name) <> ''
    ), asked_ok AS (
      SELECT name, tokens, CASE WHEN cardinality(tokens) = 1 THEN 1 ELSE 2 END AS needed
      FROM asked WHERE cardinality(tokens) >= 1
    ), network_products AS (
      SELECT product.tenant_id,
             regexp_replace(product.ncm, '\D', '', 'g') AS ncm_digits,
             NULLIF(regexp_replace(COALESCE(product.cest, ''), '\D', '', 'g'), '') AS cest,
             product.category,
             public.ncm_name_tokens(product.name) AS tokens
      FROM public.products AS product
      JOIN public.tenants AS tenant ON tenant.id = product.tenant_id
      WHERE tenant.network_id = v_network
        AND product.tenant_id <> v_tenant
        AND product.archived_at IS NULL
        AND regexp_replace(COALESCE(product.ncm, ''), '\D', '', 'g') ~ '^\d{8}$'
    ), matches AS (
      SELECT asked_ok.name, np.tenant_id, np.ncm_digits, np.cest, np.category,
             (SELECT count(*) FROM unnest(asked_ok.tokens) AS word WHERE word = ANY (np.tokens)) AS score,
             asked_ok.needed
      FROM asked_ok
      JOIN network_products AS np ON np.tokens[1] = asked_ok.tokens[1]
    ), good AS (
      SELECT * FROM matches WHERE score >= needed
    ), best AS (
      SELECT good.* FROM good
      JOIN (SELECT name, max(score) AS top FROM good GROUP BY name) AS m
        ON m.name = good.name AND m.top = good.score
    ), per_ncm AS (
      SELECT name, ncm_digits,
             count(DISTINCT tenant_id) AS stores,
             mode() WITHIN GROUP (ORDER BY cest) AS cest,
             mode() WITHIN GROUP (ORDER BY category) AS category
      FROM best
      GROUP BY name, ncm_digits
      -- Minimo de empresas (fora a de quem pergunta): 1 enquanto a rede e pequena (decisao do
      -- usuario em 2026-12-02, opcao B); subir para 2 quando a rede crescer (trocar so este numero).
      HAVING count(DISTINCT tenant_id) >= 1
    ), ranked AS (
      SELECT per_ncm.*, row_number() OVER (PARTITION BY name ORDER BY stores DESC, ncm_digits) AS position
      FROM per_ncm
    )
    SELECT jsonb_object_agg(name, jsonb_build_object(
      'ncm', substr(ncm_digits, 1, 4) || '.' || substr(ncm_digits, 5, 2) || '.' || substr(ncm_digits, 7, 2),
      'cest', cest,
      'category', category,
      'stores', stores
    ))
    FROM ranked WHERE position = 1
  ), '{}'::JSONB);
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_network_ncm(TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_network_ncm(TEXT[]) TO authenticated;

-- Conferencia depois de aplicar (logado no ERP, pelo app): nada a conferir no SQL Editor,
-- porque a funcao depende do usuario logado. Para ver se existe:
-- select proname from pg_proc where proname in ('suggest_network_ncm', 'ncm_name_tokens');
