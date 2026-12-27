import { supabase } from './supabaseClient';

// CRM, etapa 1 (migration 20261221_crm_base, Edge Function manage-crm-users).
// Tudo passa por RPC: o atendente nao tem acesso a nenhuma tabela do ERP.

// Login do atendente: usuario sem "@" vira este e-mail interno (o mesmo da Edge Function).
export const CRM_LOGIN_DOMAIN = 'atendente.kangurusistemas.com';
export const loginEmailOf = (value: string) => {
  const text = value.trim();
  return text.includes('@') ? text : `${text.toLowerCase()}@${CRM_LOGIN_DOMAIN}`;
};

export type CrmMemberKind = 'OWNER' | 'MANAGER' | 'ATTENDANT';
export type CrmStageType = 'OPEN' | 'QUEUE' | 'WON' | 'LOST';
export type CrmDealStatus = 'OPEN' | 'WON' | 'LOST';
export type CrmDealType = 'LOJA' | 'ASSISTENCIA' | 'TROCA' | 'OUTRO';
export type CrmOrigin = 'TRAFEGO' | 'PORTA' | 'INDICACAO' | 'INSTAGRAM' | 'RETORNO' | 'OUTRO';

export const CRM_ORIGIN_LABELS: Record<CrmOrigin, string> = {
  TRAFEGO: 'Tráfego pago',
  PORTA: 'Porta da loja',
  INDICACAO: 'Indicação',
  INSTAGRAM: 'Instagram',
  RETORNO: 'Cliente que voltou',
  OUTRO: 'Outro',
};

export const CRM_DEAL_TYPE_LABELS: Record<CrmDealType, string> = {
  LOJA: 'Venda na loja',
  ASSISTENCIA: 'Assistência',
  TROCA: 'Troca',
  OUTRO: 'Outro',
};

export const CRM_STAGE_TYPE_LABELS: Record<CrmStageType, string> = {
  OPEN: 'Aberta',
  QUEUE: 'Fila do vendedor',
  WON: 'Ganho',
  LOST: 'Perdido',
};

export interface CrmStage { id: string; name: string; color: string; type: CrmStageType; position: number }
export interface CrmPipeline { id: string; name: string; position: number; isActive: boolean; stages: CrmStage[] }
export interface CrmMember { authUid: string; name: string; kind: CrmMemberKind; unitIds: string[] | null }
export interface CrmStore { unitId: string; name: string }

export interface CrmBootstrap {
  me: { authUid: string; kind: CrmMemberKind; name: string; tenantId: string; canManage: boolean; unitIds: string[] | null };
  stores: CrmStore[];
  pipelines: CrmPipeline[];
  team: CrmMember[];
}

export interface CrmContact {
  id: string;
  unitId: string;
  name: string;
  phone: string;
  customerId: string | null;
  origin: CrmOrigin;
  tags: string[];
  notes: string | null;
  doNotContact: boolean;
  createdByName: string | null;
  createdAt: string;
  lastActivityAt: string;
  purchases: number;
  purchasesAmount: number;
  lastPurchaseAt: string | null;
}

export interface CrmDeal {
  id: string;
  unitId: string;
  pipelineId: string;
  stageId: string;
  contactId: string;
  title: string;
  dealType: CrmDealType;
  productId: string | null;
  productName: string | null;
  value: number | null;
  ownerAuthUid: string | null;
  ownerName: string | null;
  status: CrmDealStatus;
  wonAmount: number | null;
  wonSaleId: string | null;
  wonBy: 'PDV' | 'MANUAL' | null;
  lostReason: string | null;
  stageEnteredAt: string;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CrmTask {
  id: string;
  unitId: string;
  contactId: string;
  dealId: string | null;
  title: string;
  dueAt: string;
  doneAt: string | null;
  assigneeAuthUid: string | null;
  assigneeName: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface CrmActivity {
  id: string;
  dealId: string | null;
  kind: 'NOTE' | 'CREATED' | 'STAGE' | 'WON' | 'LOST' | 'REOPENED' | 'SALE' | 'TASK';
  text: string;
  actorName: string | null;
  createdAt: string;
}

export interface CrmPurchase {
  saleId: string;
  date: string;
  unitId: string;
  total: number;
  sellerName: string | null;
  items: Array<{ name: string; quantity: number }> | null;
}

export interface CrmProduct { id: string; sku: string; name: string; price: number; category: string | null; stock: number }

export interface CrmAttendant {
  authUid: string;
  username: string;
  name: string;
  unitId: string;
  pdvOperatorId: string | null;
  sellerCode: string | null;
  sellerName: string | null;
  isActive: boolean;
  lastSignInAt: string | null;
}

export interface CrmPdvSeller { id: string; name: string; code: string; unitId: string | null }

const rpc = async <T>(name: string, params?: Record<string, unknown>): Promise<T> => {
  const { data, error } = await supabase.rpc(name, params);
  if (error) throw new Error(error.message || 'Não foi possível concluir.');
  return data as T;
};

const num = (value: unknown) => (value === null || value === undefined || value === '' ? null : Number(value));

// Nulo = o login nao tem CRM (ou a migration ainda nao foi aplicada).
export async function getCrmBootstrap(): Promise<CrmBootstrap | null> {
  const { data, error } = await supabase.rpc('get_crm_bootstrap');
  if (error) {
    if (/get_crm_bootstrap/.test(error.message || '')) return null;
    throw new Error(error.message);
  }
  const boot = (data as CrmBootstrap | null) ?? null;
  if (!boot) return null;
  // Login sem nome cadastrado (display_name vazio) ou funil sem etapas nao podem quebrar a tela.
  return {
    ...boot,
    me: { ...boot.me, name: boot.me?.name || '' },
    stores: boot.stores || [],
    pipelines: (boot.pipelines || []).map(pipeline => ({ ...pipeline, stages: pipeline.stages || [] })),
    team: (boot.team || []).map(member => ({ ...member, name: member.name || 'Sem nome' })),
  };
}

// Login sem app_users: confere se e atendente do CRM.
export async function getMyCrmAttendant(): Promise<{ tenantId: string; unitId: string; name: string; username: string; isActive: boolean; tenantActive: boolean } | null> {
  const { data, error } = await supabase.rpc('get_my_crm_attendant');
  if (error) {
    if (/get_my_crm_attendant/.test(error.message || '')) return null;
    throw new Error(error.message);
  }
  return (data as never) ?? null;
}

export async function listCrmContacts(): Promise<CrmContact[]> {
  const rows = await rpc<Record<string, unknown>[]>('list_crm_contacts');
  return (rows || []).map(row => ({
    ...(row as unknown as CrmContact),
    tags: (row.tags as string[]) || [],
    purchases: Number(row.purchases ?? 0),
    purchasesAmount: Number(row.purchasesAmount ?? 0),
  }));
}

export async function listCrmDeals(closedDays = 60): Promise<CrmDeal[]> {
  const rows = await rpc<Record<string, unknown>[]>('list_crm_deals', { p_closed_days: closedDays });
  return (rows || []).map(row => ({
    ...(row as unknown as CrmDeal),
    value: num(row.value),
    wonAmount: num(row.wonAmount),
  }));
}

export const listCrmTasks = async () => (await rpc<CrmTask[]>('list_crm_tasks')) || [];
export const listCrmActivities = async (contactId: string) => (await rpc<CrmActivity[]>('list_crm_activities', { p_contact_id: contactId })) || [];
export async function getCrmContactPurchases(contactId: string): Promise<CrmPurchase[]> {
  const rows = (await rpc<CrmPurchase[]>('get_crm_contact_purchases', { p_contact_id: contactId })) || [];
  return rows.map(row => ({ ...row, total: Number(row.total ?? 0) }));
}
export async function searchCrmProducts(query: string): Promise<CrmProduct[]> {
  const rows = (await rpc<CrmProduct[]>('search_crm_products', { p_query: query })) || [];
  return rows.map(row => ({ ...row, price: Number(row.price ?? 0), stock: Number(row.stock ?? 0) }));
}

export interface CrmContactInput {
  unitId: string;
  name: string;
  phone: string;
  origin: CrmOrigin;
  tags: string[];
  notes: string;
  doNotContact: boolean;
}
export const saveCrmContact = (id: string | null, data: CrmContactInput) => rpc<string>('save_crm_contact', { p_id: id, p_data: data });
export const deleteCrmContact = (id: string) => rpc<void>('delete_crm_contact', { p_id: id });

export interface CrmDealInput {
  contactId?: string;
  pipelineId?: string;
  stageId?: string | null;
  title: string;
  dealType: CrmDealType;
  productId: string | null;
  productName: string | null;
  value: number | null;
  ownerAuthUid: string | null;
}
export const saveCrmDeal = (id: string | null, data: CrmDealInput) => rpc<string>('save_crm_deal', { p_id: id, p_data: data });
export const moveCrmDeal = (id: string, stageId: string) => rpc<void>('move_crm_deal', { p_id: id, p_stage_id: stageId });
export const closeCrmDeal = (id: string, status: CrmDealStatus, amount?: number | null, reason?: string | null) =>
  rpc<void>('close_crm_deal', { p_id: id, p_status: status, p_amount: amount ?? null, p_reason: reason ?? null });

export const addCrmNote = (contactId: string, dealId: string | null, text: string) =>
  rpc<void>('add_crm_note', { p_contact_id: contactId, p_deal_id: dealId, p_text: text });

export interface CrmTaskInput { contactId?: string; dealId?: string | null; title: string; dueAt: string; assigneeAuthUid: string | null }
export const saveCrmTask = (id: string | null, data: CrmTaskInput) => rpc<string>('save_crm_task', { p_id: id, p_data: data });
export const setCrmTaskDone = (id: string, done: boolean) => rpc<void>('set_crm_task_done', { p_id: id, p_done: done });
export const deleteCrmTask = (id: string) => rpc<void>('delete_crm_task', { p_id: id });

export interface CrmStageInput { id?: string; name: string; color: string; type: CrmStageType }
export const saveCrmPipeline = (id: string | null, name: string, active: boolean, stages: CrmStageInput[]) =>
  rpc<string>('save_crm_pipeline', { p_id: id, p_name: name, p_active: active, p_stages: stages });

export const listCrmAttendants = async () => (await rpc<CrmAttendant[]>('list_crm_attendants')) || [];
export const listCrmPdvSellers = async () => (await rpc<CrmPdvSeller[]>('list_crm_pdv_sellers')) || [];
export const updateCrmAttendant = (authUid: string, name: string, unitId: string, pdvOperatorId: string | null) =>
  rpc<void>('save_crm_attendant', {
    p_caller: null, p_auth_uid: authUid, p_username: null, p_name: name, p_unit_id: unitId, p_pdv_operator_id: pdvOperatorId, p_create: false,
  });

export async function manageCrmUser(body: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase.functions.invoke('manage-crm-users', { body });
  if (error) {
    const context = (error as { context?: Response }).context;
    const payload = context && typeof context.json === 'function' ? await context.json().catch(() => null) : null;
    throw new Error(payload?.error || 'Não foi possível concluir. Confira se a função manage-crm-users foi publicada.');
  }
  if (data?.error) throw new Error(data.error);
}

// ---------- Regras de tela ----------

export const formatPhone = (phone: string) => {
  const digits = phone.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return phone;
};

export const whatsappLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}`;

// Ciclo de vida pelo historico de compras (sem IA): igual ao video de referencia.
export type CrmLifecycle = 'NOVO' | 'FRIO' | 'ATIVO' | 'SUMINDO' | 'INATIVO';
export const CRM_LIFECYCLE_LABELS: Record<CrmLifecycle, string> = {
  NOVO: 'Lead novo',
  FRIO: 'Lead frio',
  ATIVO: 'Cliente ativo',
  SUMINDO: 'Sumindo',
  INATIVO: 'Inativo',
};
export const CRM_LIFECYCLE_COLORS: Record<CrmLifecycle, string> = {
  NOVO: 'bg-sky-100 text-sky-700',
  FRIO: 'bg-slate-100 text-slate-600',
  ATIVO: 'bg-emerald-100 text-emerald-700',
  SUMINDO: 'bg-amber-100 text-amber-700',
  INATIVO: 'bg-rose-100 text-rose-700',
};

const DAY = 86_400_000;
export function lifecycleOf(contact: CrmContact, now = Date.now()): CrmLifecycle {
  if (!contact.purchases || !contact.lastPurchaseAt) {
    return now - new Date(contact.createdAt).getTime() <= 30 * DAY ? 'NOVO' : 'FRIO';
  }
  const days = (now - new Date(contact.lastPurchaseAt).getTime()) / DAY;
  if (days <= 90) return 'ATIVO';
  if (days <= 180) return 'SUMINDO';
  return 'INATIVO';
}

export const daysSince = (iso: string, now = Date.now()) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY));

export const brl = (value: number | null | undefined) =>
  (value ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
