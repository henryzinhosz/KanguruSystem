import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Rastreio de encomendas (migration 20261216) pela API PacoteVicio (https://pacotevicio.dev).
// Acoes:
//   tick    -> agendador do banco (pg_cron, a cada 20 min, header x-tracking-cron): consulta ate 8
//              rastreios vencidos (cada um no maximo a cada 8 h); respeita o limite de 10/min.
//   refresh -> usuario do ERP: "Atualizar agora" de um rastreio (acesso conferido pela RLS).
//   status  -> usuario do ERP: diz se a chave da API ja foi configurada.
// Segredo: PACOTE_VICIO_API_KEY (so no servidor; nunca vai para o navegador).
// Publicar com Verify JWT DESLIGADO (o agendador nao manda JWT; o usuario e conferido aqui).
// Plano gratis da PacoteVicio: o evento "Rastreio fornecido por PacoteVicio.dev" NAO pode ser
// removido; por isso os eventos sao gravados como vieram.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const API = 'https://api.pacotevicio.dev/v1/track';
const STATUSES = new Set(['pending', 'collected', 'in_transit', 'out_for_delivery', 'available_for_pickup', 'tax', 'delivered', 'exception', 'returned', 'unknown']);

interface TrackingRow {
  id: string;
  code: string;
  courier: string | null;
  delivered_at: string | null;
}

type FetchOutcome =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'not_found' }
  | { kind: 'no_courier' }
  | { kind: 'document_required' }
  | { kind: 'auth' }
  | { kind: 'rate' }
  | { kind: 'temporary'; detail: string };

async function fetchTracking(apiKey: string, code: string, courier: string | null): Promise<FetchOutcome> {
  const url = courier ? `${API}/${encodeURIComponent(courier)}/${encodeURIComponent(code)}` : `${API}/${encodeURIComponent(code)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { 'X-API-Key': apiKey, Accept: 'application/json', 'User-Agent': 'ERP-Rastreio/1.0' },
      signal: AbortSignal.timeout(35000),
    });
  } catch (error) {
    return { kind: 'temporary', detail: String(error).slice(0, 120) };
  }
  let body: Record<string, unknown> = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  const code_ = String((body.error as Record<string, unknown> | undefined)?.code ?? body.code ?? '');
  if (response.ok) return { kind: 'ok', data: body };
  if (response.status === 404) return { kind: 'not_found' };
  if (response.status === 422 && code_.includes('document')) return { kind: 'document_required' };
  if (response.status === 422) return { kind: 'no_courier' };
  if (response.status === 401 || response.status === 403) return { kind: 'auth' };
  if (response.status === 429) return { kind: 'rate' };
  return { kind: 'temporary', detail: `HTTP ${response.status}` };
}

function locationText(location: unknown): string {
  if (!location || typeof location !== 'object') return '';
  const loc = location as Record<string, unknown>;
  const place = [loc.city, loc.state].filter(Boolean).join('/');
  return [loc.facility, place].filter(Boolean).join(' - ');
}

function mapData(data: Record<string, unknown>) {
  const rawStatus = String(data.status ?? 'unknown').toLowerCase();
  const status = STATUSES.has(rawStatus) ? rawStatus : 'unknown';
  const events = (Array.isArray(data.events) ? data.events : []).slice(-60).map((event: Record<string, unknown>) => ({
    at: event.timestamp ?? null,
    status: String(event.status ?? '').toLowerCase() || null,
    description: String(event.description ?? event.courier_status_label ?? 'Movimentação do objeto').slice(0, 300),
    location: locationText(event.location),
    detail: event.detail ? String(event.detail).slice(0, 300) : null,
  }));
  const last = events.length > 0 ? events[events.length - 1] : null;
  const deliveredAt = (data.delivered_at as string | null) ?? (status === 'delivered' ? (last?.at as string | null) ?? new Date().toISOString() : null);
  return {
    status: status.toUpperCase(),
    courier: typeof data.courier === 'string' ? data.courier : null,
    service: typeof data.service === 'string' ? data.service.slice(0, 80) : null,
    estimated_delivery: data.estimated_delivery && typeof data.estimated_delivery === 'object' ? data.estimated_delivery : null,
    delivered_at: deliveredAt,
    events,
    last_event_at: (last?.at as string | null) ?? null,
  };
}

// Consulta e grava um rastreio. Devolve 'stop' quando a rodada deve parar (chave ruim ou limite).
async function refreshOne(service: SupabaseClient, apiKey: string, row: TrackingRow): Promise<'ok' | 'stop'> {
  const outcome = await fetchTracking(apiKey, row.code, row.courier);
  const now = new Date().toISOString();
  let patch: Record<string, unknown> = { last_checked_at: now, updated_at: now };
  let result: 'ok' | 'stop' = 'ok';
  switch (outcome.kind) {
    case 'ok': {
      const mapped = mapData(outcome.data);
      patch = { ...patch, ...mapped, courier: row.courier ?? mapped.courier, last_error: null };
      break;
    }
    case 'not_found':
      patch = { ...patch, status: 'NAO_ENCONTRADO', last_error: 'A transportadora ainda não mostra este código (pode levar até 1 dia depois da postagem).' };
      break;
    case 'no_courier':
      patch = { ...patch, last_error: 'Não deu para descobrir a transportadora pelo código. Escolha a transportadora no rastreio.' };
      break;
    case 'document_required':
      patch = { ...patch, last_error: 'Esta transportadora pede o CPF/CNPJ do destinatário, o que ainda não é suportado.' };
      break;
    case 'auth':
      patch = { ...patch, last_error: 'A chave da PacoteVício foi recusada. Avise o suporte.' };
      result = 'stop';
      break;
    case 'rate':
      // limite da API: nao marca como consultado, tenta na proxima rodada
      return 'stop';
    case 'temporary':
      patch = { ...patch, last_error: 'Transportadora fora do ar no momento; nova tentativa mais tarde.' };
      break;
  }
  await service.from('shipment_trackings').update(patch).eq('id', row.id);
  return result;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: 'Rastreio indisponível.' }, 500);
  const service = createClient(supabaseUrl, serviceRoleKey);
  const apiKey = (Deno.env.get('PACOTE_VICIO_API_KEY') || '').trim();

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Dados inválidos.' }, 400);
  }

  if (payload.action === 'tick') {
    const cronHeader = request.headers.get('x-tracking-cron');
    if (!cronHeader) return json({ error: 'Não autorizado.' }, 401);
    const { data: secretRow } = await service.from('shipment_tracking_cron').select('secret').eq('id', 1).maybeSingle();
    if (!secretRow?.secret || secretRow.secret !== cronHeader) return json({ error: 'Não autorizado.' }, 401);
    if (!apiKey) return json({ ok: true, skipped: 'sem chave' });
    const { data: due, error } = await service.rpc('shipment_tracking_claim_due', { p_limit: 8 });
    if (error) return json({ error: 'Falha ao listar os rastreios.' }, 500);
    let checked = 0;
    for (const row of (due ?? []) as TrackingRow[]) {
      const result = await refreshOne(service, apiKey, row);
      checked += 1;
      if (result === 'stop') break;
      await sleep(1500);
    }
    return json({ ok: true, checked });
  }

  const authorization = request.headers.get('Authorization');
  if (!authorization) return json({ error: 'Autenticação obrigatória.' }, 401);
  const caller = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: userData, error: userError } = await caller.auth.getUser();
  if (userError || !userData.user) return json({ error: 'Sessão inválida ou expirada.' }, 401);

  if (payload.action === 'status') return json({ configured: Boolean(apiKey) });

  if (payload.action === 'refresh') {
    if (!apiKey) return json({ error: 'O rastreio automático ainda não foi ligado (falta a chave da PacoteVício).' }, 503);
    const id = String(payload.id || '');
    // A RLS de loja confere se esta pessoa pode ver o rastreio.
    const { data: row } = await caller.from('shipment_trackings')
      .select('id, code, courier, delivered_at, last_checked_at, archived_at').eq('id', id).maybeSingle();
    if (!row) return json({ error: 'Rastreio não encontrado.' }, 404);
    if (row.archived_at) return json({ error: 'Rastreio arquivado.' }, 400);
    if (row.last_checked_at && Date.now() - new Date(row.last_checked_at).getTime() < 5 * 60 * 1000) {
      return json({ ok: true, skipped: 'consultado há menos de 5 minutos' });
    }
    const result = await refreshOne(service, apiKey, row as TrackingRow);
    if (result === 'stop') return json({ error: 'Limite de consultas da PacoteVício atingido ou chave recusada. Tente mais tarde.' }, 429);
    return json({ ok: true });
  }

  return json({ error: 'Ação desconhecida.' }, 400);
});
