import { supabase } from './client';

export interface CashSession {
  id: string;
  cashNumber: string;
  openedAt: string;
  openedByName: string;
  openingFloatAmount: number;
}

export interface CashClosureSummary extends CashSession {
  expectedCashAmount: number;
  expectedPixAmount: number;
  expectedCreditAmount: number;
  expectedDebitAmount: number;
  expectedVoucherAmount: number;
  expectedCreditAccountAmount: number;
  suppliesAmount: number;
  withdrawalsAmount: number;
}

function numberValue(value: unknown): number {
  return Number(value ?? 0);
}

function mapSession(row: Record<string, unknown>): CashSession {
  return {
    id: String(row.cash_session_id),
    cashNumber: String(row.cash_number),
    openedAt: String(row.opened_at),
    openedByName: String(row.opened_by_name),
    openingFloatAmount: numberValue(row.opening_float_amount),
  };
}

export async function getOpenCashSession(): Promise<CashSession | null> {
  const { data, error } = await supabase.rpc('get_open_pos_cash_register');
  if (error) throw error;
  return data?.[0] ? mapSession(data[0]) : null;
}

export async function openCashSession(cashNumber: string, openedByName: string, openingFloatAmount: number): Promise<CashSession> {
  const { data, error } = await supabase.rpc('open_pos_cash_register', {
    p_cash_number: cashNumber,
    p_opened_by_name: openedByName,
    p_opening_float_amount: openingFloatAmount,
  });
  if (error || !data?.[0]) throw error ?? new Error('Nao foi possivel abrir o caixa.');
  return mapSession(data[0]);
}

// movementId: numero unico do lancamento. Reenviar o mesmo numero nao grava de novo
// (migration 20261219); devolve false quando ele ja estava registrado.
export async function recordCashMovement(movementId: string, type: 'SANGRIA' | 'SUPRIMENTO', amount: number, reason: string, operatorName: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('record_pos_cash_movement_once', {
    p_id: movementId,
    p_type: type,
    p_amount: amount,
    p_reason: reason,
    p_operator_name: operatorName,
  });
  if (error) throw error;
  return data !== 'DUPLICATE';
}

export async function getCashClosureSummary(): Promise<CashClosureSummary> {
  const { data, error } = await supabase.rpc('get_pos_cash_closure_summary');
  if (error || !data?.[0]) throw error ?? new Error('Nao ha caixa aberto para fechar.');
  const row = data[0] as Record<string, unknown>;
  return {
    ...mapSession(row),
    expectedCashAmount: numberValue(row.expected_cash_amount),
    expectedPixAmount: numberValue(row.expected_pix_amount),
    expectedCreditAmount: numberValue(row.expected_credit_amount),
    expectedDebitAmount: numberValue(row.expected_debit_amount),
    expectedVoucherAmount: numberValue(row.expected_voucher_amount),
    expectedCreditAccountAmount: numberValue(row.expected_credit_account_amount),
    suppliesAmount: numberValue(row.supplies_amount),
    withdrawalsAmount: numberValue(row.withdrawals_amount),
  };
}

export interface CashCounts {
  cash: number;
  pix: number;
  credit: number;
  debit: number;
  voucher: number;
  creditAccount: number;
}

export async function closeCashSession(closedByName: string, counts: CashCounts, notes: string): Promise<void> {
  const { error } = await supabase.rpc('close_pos_cash_register', {
    p_closed_by_name: closedByName,
    p_counted_cash_amount: counts.cash,
    p_counted_pix_amount: counts.pix,
    p_counted_credit_amount: counts.credit,
    p_counted_debit_amount: counts.debit,
    p_counted_voucher_amount: counts.voucher,
    p_counted_credit_account_amount: counts.creditAccount,
    p_notes: notes || null,
  });
  if (error) throw error;
}

// Relatorio de fechamento (caixa aberto do terminal): cupons, faturamento, estornos e sinais.
export interface CashSessionReport {
  sessionNumber: number;
  terminalName: string;
  saleCount: number;
  listTotal: number;
  grossTotal: number;
  directTotal: number;
  reservationTotal: number;
  nfceCount: number;
  nonFiscalCount: number;
  cancelledCount: number;
  cancelledTotal: number;
  depositsReceived: number;
  depositsRefunded: number;
  returnCount: number;
  returnRefunds: number;
  returnCredits: number;
  // Cada sangria/suprimento do caixa (motivo, hora, valor); vazio se a consulta falhar.
  movements: CashMovementLine[];
}

export interface CashMovementLine {
  type: 'SANGRIA' | 'SUPRIMENTO';
  amount: number;
  reason: string;
  operatorName: string;
  createdAt: string;
}

async function getCashMovements(): Promise<CashMovementLine[]> {
  const { data, error } = await supabase.rpc('get_pos_cash_movements');
  if (error) throw error;
  return ((Array.isArray(data) ? data : []) as Array<Record<string, unknown>>).map((row) => ({
    type: String(row.type) as CashMovementLine['type'],
    amount: numberValue(row.amount),
    reason: String(row.reason ?? ''),
    operatorName: String(row.operatorName ?? ''),
    createdAt: String(row.createdAt),
  }));
}

export async function getCashSessionReport(): Promise<CashSessionReport | null> {
  const { data, error } = await supabase.rpc('get_pos_cash_session_report');
  if (error) throw error;
  if (!data) return null;
  const row = data as Record<string, unknown>;
  const movements = await getCashMovements().catch(() => []);
  return {
    movements,
    sessionNumber: numberValue(row.sessionNumber),
    terminalName: String(row.terminalName ?? ''),
    saleCount: numberValue(row.saleCount),
    listTotal: numberValue(row.listTotal),
    grossTotal: numberValue(row.grossTotal),
    directTotal: numberValue(row.directTotal),
    reservationTotal: numberValue(row.reservationTotal),
    nfceCount: numberValue(row.nfceCount),
    nonFiscalCount: numberValue(row.nonFiscalCount),
    cancelledCount: numberValue(row.cancelledCount),
    cancelledTotal: numberValue(row.cancelledTotal),
    depositsReceived: numberValue(row.depositsReceived),
    depositsRefunded: numberValue(row.depositsRefunded),
    returnCount: numberValue(row.returnCount),
    returnRefunds: numberValue(row.returnRefunds),
    returnCredits: numberValue(row.returnCredits),
  };
}
