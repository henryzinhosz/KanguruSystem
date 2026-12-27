import { supabase } from './client';

// Cashback do CRM (migration 20261225). Tudo conferido no servidor: o PDV so mostra o saldo,
// lanca a forma "CASHBACK" (o banco confere saldo e limite da loja) e imprime no cupom quanto a
// compra gerou. Sem a migration (ou sem internet) as funcoes devolvem nulo e nada aparece.

export interface PosCashback {
  balance: number;
  pending: number;
  nextReleaseAt: string | null;
  expiringSoon: number;
  nextExpiresAt: string | null;
  maxUsePercent: number;
}

export interface SaleCashback {
  amount: number;
  releaseAt: string | null;
  expiresAt: string | null;
}

const num = (value: unknown) => Number(value) || 0;

export async function getPosCashback(doc: string): Promise<PosCashback | null> {
  const digits = doc.replace(/\D/g, '');
  if (digits.length !== 11 && digits.length !== 14) return null;
  const { data, error } = await supabase.rpc('get_pos_cashback', { p_doc: digits });
  if (error || !data) return null;
  const raw = data as Record<string, unknown>;
  return {
    balance: num(raw.balance),
    pending: num(raw.pending),
    nextReleaseAt: (raw.nextReleaseAt as string | null) ?? null,
    expiringSoon: num(raw.expiringSoon),
    nextExpiresAt: (raw.nextExpiresAt as string | null) ?? null,
    maxUsePercent: raw.maxUsePercent == null ? 50 : num(raw.maxUsePercent),
  };
}

export async function getSaleCashback(saleId: string): Promise<SaleCashback | null> {
  const { data, error } = await supabase.rpc('get_pos_sale_cashback', { p_sale_id: saleId });
  if (error || !data) return null;
  const raw = data as Record<string, unknown>;
  return { amount: num(raw.amount), releaseAt: (raw.releaseAt as string | null) ?? null, expiresAt: (raw.expiresAt as string | null) ?? null };
}

export async function getSaleCashbackPaid(saleId: string): Promise<{ paid: number; gross: number } | null> {
  const { data, error } = await supabase.rpc('get_pos_sale_cashback_paid', { p_sale_id: saleId });
  if (error || !data) return null;
  const raw = data as Record<string, unknown>;
  return { paid: num(raw.paid), gross: num(raw.gross) };
}

// Linha do cupom: guardada antes de imprimir (o cupom e montado sem esperar a rede).
const receiptLines = new Map<string, string>();

export async function loadSaleCashbackLine(saleId: string, clientCpf: string | null): Promise<void> {
  const digits = (clientCpf ?? '').replace(/\D/g, '');
  if (digits.length !== 11 && digits.length !== 14) return;
  const cashback = await getSaleCashback(saleId).catch(() => null);
  if (!cashback || cashback.amount <= 0) return;
  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-BR') : '');
  const money = cashback.amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  receiptLines.set(
    saleId,
    `VOCÊ GANHOU ${money} DE CASHBACK. LIBERADO EM ${date(cashback.releaseAt)}, VÁLIDO ATÉ ${date(cashback.expiresAt)}.`,
  );
}

export function saleCashbackLine(saleId: string): string | null {
  return receiptLines.get(saleId) ?? null;
}
