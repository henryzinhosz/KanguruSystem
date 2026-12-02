import { getSupabaseConfig, supabase } from './supabaseClient';

// Rastreio de encomendas (migration 20261216, Edge Function shipment-tracking, API PacoteVicio).

export type ShipmentKind = 'COMPRA' | 'ENVIO' | 'OUTRO';

export interface ShipmentEvent {
  at: string | null;
  status: string | null;
  description: string;
  location: string;
  detail: string | null;
}

export interface ShipmentTracking {
  id: string;
  unitId: string;
  code: string;
  courier: string | null;
  kind: ShipmentKind;
  counterpart: string;
  purchaseOrderId: string | null;
  notes: string;
  status: string;
  service: string | null;
  estimatedDelivery: { type?: string; from_date?: string; to_date?: string } | null;
  deliveredAt: string | null;
  events: ShipmentEvent[];
  lastEventAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  archivedAt: string | null;
  createdByName: string;
  createdAt: string;
}

export const COURIERS: { value: string; label: string }[] = [
  { value: '', label: 'Descobrir pelo código' },
  { value: 'correios', label: 'Correios' },
  { value: 'jadlog', label: 'Jadlog' },
  { value: 'jtexpress', label: 'J&T Express' },
  { value: 'totalexpress', label: 'Total Express' },
  { value: 'shopee', label: 'Shopee' },
  { value: 'aliexpress', label: 'AliExpress' },
  { value: 'anjun', label: 'Anjun' },
];

export const KIND_LABEL: Record<ShipmentKind, string> = {
  COMPRA: 'Compra de fornecedor',
  ENVIO: 'Envio para cliente',
  OUTRO: 'Outro',
};

// Situacao normalizada da PacoteVicio + as nossas.
export const STATUS_INFO: Record<string, { label: string; tone: 'slate' | 'blue' | 'amber' | 'emerald' | 'rose' | 'violet' }> = {
  AGUARDANDO_CONSULTA: { label: 'Aguardando 1ª consulta', tone: 'slate' },
  NAO_ENCONTRADO: { label: 'Ainda não encontrado', tone: 'slate' },
  PENDING: { label: 'Aguardando postagem', tone: 'slate' },
  COLLECTED: { label: 'Postado', tone: 'blue' },
  IN_TRANSIT: { label: 'Em trânsito', tone: 'blue' },
  OUT_FOR_DELIVERY: { label: 'Saiu para entrega', tone: 'violet' },
  AVAILABLE_FOR_PICKUP: { label: 'Disponível para retirada', tone: 'violet' },
  TAX: { label: 'Aguardando pagamento de taxa', tone: 'amber' },
  DELIVERED: { label: 'Entregue', tone: 'emerald' },
  EXCEPTION: { label: 'Com problema', tone: 'rose' },
  RETURNED: { label: 'Devolvido ao remetente', tone: 'rose' },
  UNKNOWN: { label: 'Situação não informada', tone: 'slate' },
};

export const statusInfo = (status: string) => STATUS_INFO[status] ?? STATUS_INFO.UNKNOWN;
export const isProblem = (status: string) => status === 'EXCEPTION' || status === 'RETURNED' || status === 'TAX';

const toTracking = (row: Record<string, any>): ShipmentTracking => ({
  id: row.id,
  unitId: row.unit_id,
  code: row.code,
  courier: row.courier ?? null,
  kind: row.kind,
  counterpart: row.counterpart ?? '',
  purchaseOrderId: row.purchase_order_id ?? null,
  notes: row.notes ?? '',
  status: row.status,
  service: row.service ?? null,
  estimatedDelivery: row.estimated_delivery ?? null,
  deliveredAt: row.delivered_at ?? null,
  events: Array.isArray(row.events) ? row.events : [],
  lastEventAt: row.last_event_at ?? null,
  lastCheckedAt: row.last_checked_at ?? null,
  lastError: row.last_error ?? null,
  archivedAt: row.archived_at ?? null,
  createdByName: row.created_by_name ?? '',
  createdAt: row.created_at,
});

const clean = (error: unknown) => {
  const message = (error as { message?: string })?.message || String(error);
  if (/shipment_trackings|save_shipment_tracking|does not exist|schema cache/i.test(message)) {
    return new Error('O rastreio ainda não foi instalado no banco (falta aplicar a atualização 20261216).');
  }
  return new Error(message);
};

export async function listShipmentTrackings(): Promise<ShipmentTracking[]> {
  const { data, error } = await supabase.from('shipment_trackings').select('*').order('created_at', { ascending: false }).limit(500);
  if (error) throw clean(error);
  return (data || []).map(toTracking);
}

export async function saveShipmentTracking(id: string | null, data: {
  unitId: string; code: string; courier: string; kind: ShipmentKind; counterpart: string; purchaseOrderId: string | null; notes: string;
}): Promise<string> {
  const { data: result, error } = await supabase.rpc('save_shipment_tracking', { p_id: id, p_data: data });
  if (error) throw clean(error);
  return String(result);
}

export async function setShipmentTrackingArchived(id: string, archived: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_shipment_tracking_archived', { p_id: id, p_archived: archived });
  if (error) throw clean(error);
}

export async function deleteShipmentTracking(id: string): Promise<void> {
  const { error } = await supabase.rpc('delete_shipment_tracking', { p_id: id });
  if (error) throw clean(error);
}

async function callFunction<T>(body: Record<string, unknown>): Promise<T> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) throw new Error('Sessão expirada. Entre de novo.');
  const { url, anonKey } = getSupabaseConfig();
  const response = await fetch(`${url}/functions/v1/shipment-tracking`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let result: Record<string, unknown> = {};
  try {
    result = await response.json();
  } catch {
    // sem corpo
  }
  if (!response.ok) {
    if (response.status === 404 && !result.error) throw new Error('O rastreio ainda não foi publicado no servidor.');
    throw new Error(String(result.error || 'Não foi possível consultar o rastreio.'));
  }
  return result as T;
}

export async function getTrackingConfigured(): Promise<boolean> {
  try {
    const result = await callFunction<{ configured?: boolean }>({ action: 'status' });
    return Boolean(result.configured);
  } catch {
    return false;
  }
}

export async function refreshShipmentTracking(id: string): Promise<string | null> {
  const result = await callFunction<{ skipped?: string }>({ action: 'refresh', id });
  return result.skipped ?? null;
}

export function formatForecast(estimated: ShipmentTracking['estimatedDelivery']): string | null {
  if (!estimated) return null;
  const br = (value?: string) => {
    if (!value) return '';
    const [y, m, d] = value.split('T')[0].split('-');
    return d && m && y ? `${d}/${m}/${y}` : value;
  };
  if (estimated.from_date && estimated.to_date && estimated.from_date !== estimated.to_date) {
    return `entre ${br(estimated.from_date)} e ${br(estimated.to_date)}`;
  }
  return br(estimated.from_date || estimated.to_date) || null;
}
