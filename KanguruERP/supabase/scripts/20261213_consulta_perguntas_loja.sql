-- Dados para o PDF "perguntas da loja" (mais vendidos, encalhados, servicos, catalogo).
-- SO LEITURA. Devolve 1 linha com 1 coluna (JSON). Sem nome, CPF ou telefone de cliente.
-- Empresa: a que tem mais vendas, menos a de Novo Hamburgo (CNPJ 08.976.793/0001-90).
WITH empresa AS (
  SELECT t.id, t.legal_name
  FROM public.tenants t
  WHERE regexp_replace(COALESCE(t.cnpj, ''), '\D', '', 'g') <> '08976793000190'
  ORDER BY (SELECT COUNT(*) FROM public.sales s WHERE s.tenant_id = t.id AND s.status = 'CONCLUIDA') DESC
  LIMIT 1
), lojas AS (
  SELECT c.unit_id, c.trade_name FROM public.store_configs c
  JOIN empresa e ON e.id = c.tenant_id WHERE c.unit_id <> 'central'
), vendas AS (
  SELECT s.* FROM public.sales s JOIN empresa e ON e.id = s.tenant_id WHERE s.status = 'CONCLUIDA'
), itens AS (
  SELECT v.id AS sale_id, v.unit_id, v."timestamp" AS ts,
    to_char(v."timestamp" AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS mes,
    UPPER(COALESCE(i->>'itemType', 'PRODUCT')) AS tipo,
    i->>'productId' AS product_id, i->>'serviceId' AS service_id,
    COALESCE(i->>'itemName', 'Sem nome') AS nome,
    COALESCE(NULLIF(i->>'quantity', '')::NUMERIC, 0) AS qtd,
    COALESCE(NULLIF(i->>'lineTotal', '')::NUMERIC,
      COALESCE(NULLIF(i->>'quantity', '')::NUMERIC, 0) * COALESCE(NULLIF(i->>'unitPrice', '')::NUMERIC, 0)) AS valor,
    NULLIF(i->>'costTotal', '')::NUMERIC AS custo
  FROM vendas v CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.items, '[]'::JSONB)) AS i
), vendidos AS (
  SELECT tipo, COALESCE(product_id, service_id, 'nome:' || nome) AS chave, unit_id, mes, MAX(nome) AS nome,
    SUM(qtd) AS qtd, ROUND(SUM(valor), 2) AS valor, ROUND(SUM(COALESCE(custo, 0)), 2) AS custo,
    COUNT(DISTINCT sale_id) AS vendas, MAX(ts) AS ultima
  FROM itens GROUP BY 1, 2, 3, 4
), devolvidos AS (
  SELECT r.unit_id, ri.product_id, SUM(ri.quantity) AS qtd, ROUND(SUM(ri.line_amount), 2) AS valor
  FROM public.sale_return_items ri JOIN public.sale_returns r ON r.id = ri.return_id
  JOIN empresa e ON e.id = r.tenant_id GROUP BY 1, 2
), entradas AS (
  SELECT m.product_id, MIN(m."timestamp") AS primeira, MAX(m."timestamp") AS ultima
  FROM public.movements m JOIN empresa e ON e.id = m.tenant_id
  WHERE m.type = 'ENTRADA' GROUP BY 1
), produtos AS (
  SELECT jsonb_build_object(
    'id', p.id, 'codigo', p.sku, 'nome', p.name, 'categoria', p.category, 'marca', p.brand,
    'preco', p.sell_price, 'custo', p.cost_price, 'estado', p.condition, 'serial', COALESCE(p.is_serialized, false),
    'arquivado', p.archived_at IS NOT NULL, 'pcOrcamento', p.quote_id IS NOT NULL, 'pecaAvulsa', p.loose_part,
    'cadastro', p.created_at, 'primeiraEntrada', en.primeira, 'ultimaEntrada', en.ultima,
    'estoque', (SELECT jsonb_object_agg(l.unit_id, jsonb_build_object(
      'qtd', COALESCE((inv.quantities -> l.unit_id ->> 'qty')::NUMERIC, 0),
      'custo', ROUND(CASE WHEN COALESCE(p.is_serialized, false) THEN COALESCE((
          SELECT SUM(COALESCE(u.unit_cost, p.cost_price, 0)) FROM public.product_serial_units u
          WHERE u.tenant_id = p.tenant_id AND u.product_id = p.id AND u.unit_id = l.unit_id AND u.status = 'DISPONIVEL'), 0)
        ELSE GREATEST(COALESCE((inv.quantities -> l.unit_id ->> 'qty')::NUMERIC, 0), 0) * COALESCE((
          SELECT c.avg_cost FROM public.product_store_costs c
          WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.unit_id = l.unit_id), p.cost_price, 0) END, 2)
    )) FROM lojas l)
  ) AS dado, p.name
  FROM public.products p JOIN empresa e ON e.id = p.tenant_id
  LEFT JOIN public.inventory inv ON inv.tenant_id = p.tenant_id AND inv.product_id = p.id
  LEFT JOIN entradas en ON en.product_id = p.id
), ordens AS (
  SELECT w.* FROM public.work_orders w JOIN empresa e ON e.id = w.tenant_id
)
SELECT jsonb_build_object(
  'geradoEm', NOW(),
  'empresa', (SELECT legal_name FROM empresa),
  'lojas', (SELECT jsonb_agg(jsonb_build_object('id', unit_id, 'nome', trade_name) ORDER BY trade_name) FROM lojas),
  'resumo', (SELECT jsonb_agg(x) FROM (
    SELECT unit_id AS loja, to_char("timestamp" AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS mes,
      COUNT(*) AS vendas, ROUND(SUM(gross_amount), 2) AS valor, MIN("timestamp") AS primeira, MAX("timestamp") AS ultima
    FROM vendas GROUP BY 1, 2 ORDER BY 2, 1) x),
  'vendidos', (SELECT jsonb_agg(v) FROM vendidos v),
  'devolvidos', (SELECT jsonb_agg(d) FROM devolvidos d),
  'produtos', (SELECT jsonb_agg(dado ORDER BY name) FROM produtos),
  'servicos', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'codigo', s.sku, 'nome', s.name, 'categoria', s.category,
      'preco', s.sell_price, 'custo', s.cost_price, 'ativo', s.is_active, 'descricao', s.nfse_description) ORDER BY s.name)
    FROM public.services s JOIN empresa e ON e.id = s.tenant_id),
  'ordensPorSituacao', (SELECT jsonb_agg(x) FROM (
    SELECT unit_id AS loja, status AS situacao, COALESCE(equipment_type, 'Não informado') AS aparelho, COUNT(*) AS total
    FROM ordens GROUP BY 1, 2, 3) x),
  'ordensPorServico', (SELECT jsonb_agg(x) FROM (
    SELECT COALESCE(i->>'itemName', i->>'name', i->>'serviceId') AS servico, COUNT(DISTINCT o.id) AS total
    FROM ordens o CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items, '[]'::JSONB)) AS i GROUP BY 1) x)
) AS dados;
