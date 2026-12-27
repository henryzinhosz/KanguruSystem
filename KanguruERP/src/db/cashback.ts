import { supabase } from './supabaseClient';

// Cashback do CRM (migration 20261225): % por produto, liberado depois do prazo de troca da loja,
// vale 90 dias, usado no PDV como forma de pagamento ate o limite da loja (configurado no CRM).

export interface CashbackMovement {
  kind: 'GANHO' | 'USO' | 'ESTORNO_USO' | 'DEVOLUCAO' | 'ESTORNO_GANHO' | 'VENCIDO' | string;
  amount: number;
  at: string;
  saleId: string | null;
  receiptNumber: number | null;
  expiresAt: string | null;
}

export interface CashbackSummary {
  balance: number;
  pending: number;
  nextReleaseAt: string | null;
  expiringSoon: number;
  nextExpiresAt: string | null;
  movements: CashbackMovement[];
}

export interface CashbackStoreSetting {
  unitId: string;
  name: string;
  maxUsePercent: number;
  exchangeDays: number;
}

const num = (value: unknown) => Number(value) || 0;

function toSummary(data: unknown): CashbackSummary {
  const raw = (data ?? {}) as Record<string, unknown>;
  return {
    balance: num(raw.balance),
    pending: num(raw.pending),
    nextReleaseAt: (raw.nextReleaseAt as string | null) ?? null,
    expiringSoon: num(raw.expiringSoon),
    nextExpiresAt: (raw.nextExpiresAt as string | null) ?? null,
    movements: ((Array.isArray(raw.movements) ? raw.movements : []) as Array<Record<string, unknown>>).map(row => ({
      kind: String(row.kind ?? ''),
      amount: num(row.amount),
      at: String(row.at ?? ''),
      saleId: (row.saleId as string | null) ?? null,
      receiptNumber: row.receiptNumber == null ? null : Number(row.receiptNumber),
      expiresAt: (row.expiresAt as string | null) ?? null,
    })),
  };
}

// Erro "funcao nao existe" = migration ainda nao aplicada: a tela some em vez de mostrar erro.
const missingFunction = (error: { code?: string; message?: string }) =>
  error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || '');

export async function getCustomerCashback(customerId: string): Promise<CashbackSummary | null> {
  const { data, error } = await supabase.rpc('get_customer_cashback', { p_customer_id: customerId });
  if (error) {
    if (missingFunction(error)) return null;
    throw error;
  }
  return toSummary(data);
}

// null = migration nao aplicada; linked false = contato sem cadastro de cliente (sem CPF/CNPJ).
export async function getCrmContactCashback(contactId: string): Promise<(CashbackSummary & { linked: boolean }) | null> {
  const { data, error } = await supabase.rpc('get_crm_contact_cashback', { p_contact_id: contactId });
  if (error) {
    if (missingFunction(error)) return null;
    throw error;
  }
  const raw = (data ?? {}) as Record<string, unknown>;
  return { ...toSummary(raw), linked: raw.linked === true };
}

export async function getCashbackSettings(): Promise<CashbackStoreSetting[] | null> {
  const { data, error } = await supabase.rpc('get_cashback_settings');
  if (error) {
    if (missingFunction(error)) return null;
    throw error;
  }
  return ((Array.isArray(data) ? data : []) as Array<Record<string, unknown>>).map(row => ({
    unitId: String(row.unitId),
    name: String(row.name ?? row.unitId),
    maxUsePercent: num(row.maxUsePercent),
    exchangeDays: num(row.exchangeDays) || 7,
  }));
}

export async function saveCashbackSettings(unitId: string, maxUsePercent: number): Promise<void> {
  const { error } = await supabase.rpc('save_cashback_settings', { p_unit_id: unitId, p_max_use_percent: maxUsePercent });
  if (error) throw error;
}

export const CASHBACK_MOVEMENT_LABEL: Record<string, string> = {
  GANHO: 'Ganhou numa compra',
  USO: 'Usou numa compra',
  ESTORNO_USO: 'Voltou (venda estornada)',
  DEVOLUCAO: 'Voltou (devolução de compra paga com cashback)',
  ESTORNO_GANHO: 'Retirado (compra estornada ou devolvida)',
  VENCIDO: 'Venceu',
};
