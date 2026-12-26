import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Dolar do Paraguai automatico (migration 20261223_paraguay_dollar).
// Fonte: pagina publica https://www.comprasparaguai.com.br/historico-cotacao/ (o site nao tem
// API aberta). A pagina traz os dados prontos: "dollar_real" {value, date, variation} e o
// historico de 1 ano do grafico em Real ("currencyCode":"BRL" ... "series":[{date, value}]).
// Le o site no maximo a cada 30 min (e espera 5 min depois de uma falha); o resto do tempo
// devolve o que esta guardado. Se o site mudar ou cair, devolve o ultimo valor com stale = true.
// Usuario logado do ERP (Verify JWT pode ficar LIGADO). Sem segredo extra.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const SOURCE = 'https://www.comprasparaguai.com.br/historico-cotacao/';
const REFRESH_MS = 30 * 60 * 1000;
const RETRY_AFTER_ERROR_MS = 5 * 60 * 1000;

interface Row {
  value: number | null;
  variation: number | null;
  source_at: string | null;
  history: Array<{ date: string; value: number }>;
  fetched_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
}

// A pagina guarda os dados dentro de um texto com aspas escapadas (\"); aceita com ou sem a barra.
const Q = '\\\\?"';

export function parsePage(html: string) {
  const current = new RegExp(
    `${Q}dollar_real${Q}:\\{${Q}value${Q}:([0-9.]+),${Q}date${Q}:${Q}([0-9T:-]+)${Q},${Q}variation${Q}:(-?[0-9.]+)`,
  ).exec(html);
  let value = current ? Number(current[1]) : NaN;
  let sourceAt: string | null = current ? `${current[2]}-03:00` : null;
  const variation = current ? Number(current[3]) : null;

  // Reserva: o texto da barra "Dolar hoje: R$ 5,73".
  if (!Number.isFinite(value)) {
    const text = /D[oó]lar hoje:\s*(?:<\/span>)?\s*<strong[^>]*>\s*R\$\s*([0-9]+,[0-9]+)/i.exec(html);
    value = text ? Number(text[1].replace(',', '.')) : NaN;
    sourceAt = null;
  }
  if (!Number.isFinite(value) || value < 2 || value > 20) return null;

  // Historico: so a serie do grafico em Real.
  let history: Array<{ date: string; value: number }> = [];
  const brl = html.search(new RegExp(`${Q}currencyCode${Q}:${Q}BRL${Q}`));
  if (brl >= 0) {
    const start = html.indexOf('series', brl);
    const end = start >= 0 ? html.indexOf(']', start) : -1;
    if (start >= 0 && end > start) {
      const chunk = html.slice(start, end);
      const point = new RegExp(`${Q}date${Q}:${Q}(\\d{4}-\\d{2}-\\d{2})${Q},${Q}value${Q}:([0-9.]+)`, 'g');
      history = [...chunk.matchAll(point)]
        .map(match => ({ date: match[1], value: Number(match[2]) }))
        .filter(item => item.value >= 2 && item.value <= 20)
        .slice(-400);
    }
  }
  return { value, variation: Number.isFinite(variation ?? NaN) ? variation : null, sourceAt, history };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: 'Cotação indisponível.' }, 500);

  const authorization = request.headers.get('Authorization') || '';
  const caller = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: userData, error: userError } = await caller.auth.getUser();
  if (userError || !userData?.user) return json({ error: 'Faça login de novo.' }, 401);

  const service = createClient(supabaseUrl, serviceRoleKey);
  const { data: stored, error: readError } = await service
    .from('paraguay_dollar_rate')
    .select('value, variation, source_at, history, fetched_at, last_attempt_at, last_error')
    .eq('id', 1)
    .maybeSingle();
  if (readError) return json({ error: 'Cotação indisponível (aplique a migration 20261223).' }, 500);
  let row = (stored as Row | null) ?? null;

  const now = Date.now();
  const fetchedAgo = row?.fetched_at ? now - new Date(row.fetched_at).getTime() : Infinity;
  const attemptAgo = row?.last_attempt_at ? now - new Date(row.last_attempt_at).getTime() : Infinity;
  const lastFailed = Boolean(row?.last_error);
  const due = fetchedAgo >= REFRESH_MS && (!lastFailed || attemptAgo >= RETRY_AFTER_ERROR_MS);

  if (due) {
    const attemptAt = new Date().toISOString();
    let parsed: ReturnType<typeof parsePage> = null;
    let failure: string | null = null;
    try {
      const response = await fetch(SOURCE, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ERP-Cotacao/1.0)', Accept: 'text/html' },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) failure = `HTTP ${response.status}`;
      else {
        parsed = parsePage(await response.text());
        if (!parsed) failure = 'Não achei o dólar na página (o site mudou?)';
      }
    } catch (error) {
      failure = String(error).slice(0, 160);
    }

    const update = parsed
      ? {
          value: parsed.value,
          variation: parsed.variation,
          source_at: parsed.sourceAt ?? attemptAt,
          history: parsed.history.length ? parsed.history : row?.history ?? [],
          fetched_at: attemptAt,
          last_attempt_at: attemptAt,
          last_error: null,
        }
      : { last_attempt_at: attemptAt, last_error: failure };
    const { data: saved } = await service
      .from('paraguay_dollar_rate')
      .upsert({ id: 1, ...update })
      .select('value, variation, source_at, history, fetched_at, last_attempt_at, last_error')
      .maybeSingle();
    if (saved) row = saved as Row;
  }

  const value = row?.value != null ? Number(row.value) : null;
  const fresh = row?.fetched_at ? now - new Date(row.fetched_at).getTime() < 3 * 60 * 60 * 1000 : false;
  return json({
    value,
    variation: row?.variation != null ? Number(row.variation) : null,
    sourceAt: row?.source_at ?? null,
    fetchedAt: row?.fetched_at ?? null,
    history: (row?.history ?? []).map(item => ({ date: item.date, value: Number(item.value) })),
    stale: value == null || !fresh,
    error: row?.last_error ?? null,
    source: 'Compras Paraguai',
  });
});
