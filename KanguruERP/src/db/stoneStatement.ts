import type { ReceivableEntry } from './receivables';
import { readWorkbook } from './supplierCatalogParser';

// Extrato de recebimentos do portal da Stone (CSV ";" ou Excel), uma linha por parcela:
// DOCUMENTO;STONECODE;CATEGORIA;DATA DA VENDA;DATA DE VENCIMENTO;...;BANDEIRA;PRODUTO;STONE ID;
// QTD DE PARCELAS;Nº DA PARCELA;VALOR BRUTO;VALOR LÍQUIDO;...;ÚLTIMO STATUS;...
// DATA DE VENCIMENTO = dia em que o dinheiro cai. Desenho aprovado em 2026-12-04.

export interface StoneRow {
  stonecode: string;
  stoneId: string;
  saleDate: string;      // AAAA-MM-DD
  saleTime: string;      // hh:mm
  payoutDate: string;    // AAAA-MM-DD
  brand: string;
  product: 'CREDITO' | 'DEBITO' | 'OUTRO';
  installments: number;
  installment: number;
  gross: number;
  net: number;
  status: string;
}

export interface StoneParseResult {
  rows: StoneRow[];
  cancelled: number;   // linhas canceladas (fora da conta)
  skipped: number;     // linhas sem data/valor
}

const norm = (value: unknown) => String(value ?? '')
  .normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

function parseNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  const text = String(value ?? '').replace(/[R$\s]/g, '');
  if (!text) return 0;
  const clean = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  const parsed = Number(clean);
  return Number.isFinite(parsed) ? parsed : 0;
}

const pad = (value: number) => String(value).padStart(2, '0');

function parseDate(value: unknown): { date: string; time: string } | null {
  if (typeof value === 'number' && value > 20000) {
    // Data do Excel (dias desde 1899-12-30).
    const ms = Math.round((value - 25569) * 86400 * 1000);
    const date = new Date(ms);
    return {
      date: `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
      time: `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`,
    };
  }
  const match = String(value ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (match) return { date: `${match[3]}-${pad(Number(match[2]))}-${pad(Number(match[1]))}`, time: match[4] ? `${pad(Number(match[4]))}:${match[5]}` : '' };
  const iso = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
  if (iso) return { date: `${iso[1]}-${iso[2]}-${iso[3]}`, time: iso[4] ? `${iso[4]}:${iso[5]}` : '' };
  return null;
}

// CSV com ";" (ou ","), aspas opcionais.
function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const separator = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === separator) { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function readTable(file: File): Promise<unknown[][]> {
  const buffer = await file.arrayBuffer();
  if (/\.(xlsx|xls)$/i.test(file.name)) {
    const sheets = await readWorkbook(buffer);
    return Object.values(sheets).find(rows => rows.some(row => row.some(cell => norm(cell) === 'STONECODE'))) ?? [];
  }
  let text = new TextDecoder('utf-8').decode(buffer);
  if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buffer);
  return parseCsv(text.replace(/^﻿/, ''));
}

export async function parseStoneFile(file: File): Promise<StoneParseResult> {
  const table = await readTable(file);
  const headerIndex = table.findIndex(row => row.some(cell => norm(cell) === 'STONECODE'));
  if (headerIndex < 0) throw new Error('Não achei a coluna STONECODE: use o extrato de recebimentos do portal da Stone.');
  const header = table[headerIndex].map(norm);
  const column = (...names: string[]) => header.findIndex(name => names.includes(name));
  const col = {
    stonecode: column('STONECODE'),
    category: column('CATEGORIA'),
    saleDate: column('DATA DA VENDA'),
    payoutDate: column('DATA DE VENCIMENTO'),
    brand: column('BANDEIRA'),
    product: column('PRODUTO'),
    stoneId: column('STONE ID'),
    installments: column('QTD DE PARCELAS'),
    installment: column('N DA PARCELA', 'NO DA PARCELA', 'NUMERO DA PARCELA'),
    gross: column('VALOR BRUTO'),
    net: column('VALOR LIQUIDO'),
    status: column('ULTIMO STATUS'),
  };
  const missing = (['payoutDate', 'net', 'gross'] as const).filter(key => col[key] < 0);
  if (missing.length) throw new Error('O arquivo não tem as colunas DATA DE VENCIMENTO, VALOR BRUTO e VALOR LÍQUIDO.');

  const rows: StoneRow[] = [];
  let cancelled = 0;
  let skipped = 0;
  table.slice(headerIndex + 1).forEach((cells, index) => {
    if (!cells || cells.every(cell => String(cell ?? '').trim() === '')) return;
    const payout = parseDate(cells[col.payoutDate]);
    const gross = parseNumber(cells[col.gross]);
    const net = parseNumber(cells[col.net]);
    if (!payout || (!gross && !net)) { skipped += 1; return; }
    const status = String(cells[col.status] ?? '').trim();
    if (/cancel/i.test(status)) { cancelled += 1; return; }
    const sale = col.saleDate >= 0 ? parseDate(cells[col.saleDate]) : null;
    const productText = norm(cells[col.product]);
    rows.push({
      stonecode: String(cells[col.stonecode] ?? '').trim().replace(/\.0$/, ''),
      stoneId: col.stoneId >= 0 ? String(cells[col.stoneId] ?? '').trim() || `linha-${index}` : `linha-${index}`,
      saleDate: sale?.date ?? payout.date,
      saleTime: sale?.time ?? '',
      payoutDate: payout.date,
      brand: String(cells[col.brand] ?? '').trim(),
      product: productText.startsWith('CRED') ? 'CREDITO' : productText.startsWith('DEB') ? 'DEBITO' : 'OUTRO',
      installments: Math.max(1, Math.round(parseNumber(cells[col.installments])) || 1),
      installment: Math.max(1, Math.round(parseNumber(cells[col.installment])) || 1),
      gross,
      net,
      status,
    });
  });
  return { rows, cancelled, skipped };
}

// ---- Casamento das transacoes da Stone com as vendas do sistema ----

export interface StoneTransaction {
  stoneId: string;
  stonecode: string;
  unitId: string;
  saleDate: string;
  saleTime: string;
  product: StoneRow['product'];
  brand: string;
  installments: number;
  gross: number;        // valor total da venda (estimado se o arquivo nao tem todas as parcelas)
}

export interface SystemPayment {
  key: string;
  unitId: string;
  saleDate: string;
  label: string;
  method: string;
  gross: number;
}

const dayDiff = (a: string, b: string) => Math.abs(new Date(`${a}T12:00:00`).getTime() - new Date(`${b}T12:00:00`).getTime()) / 86400000;

export function stoneTransactions(rows: StoneRow[], unitOf: (stonecode: string) => string | null): StoneTransaction[] {
  const groups = new Map<string, StoneRow[]>();
  rows.forEach(row => {
    const key = `${row.stonecode}|${row.stoneId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  });
  const result: StoneTransaction[] = [];
  groups.forEach(items => {
    const first = items[0];
    const unitId = unitOf(first.stonecode);
    if (!unitId) return;
    const parcels = new Set(items.map(item => item.installment)).size;
    const sum = items.reduce((total, item) => total + item.gross, 0);
    const gross = parcels < first.installments ? (sum / parcels) * first.installments : sum;
    result.push({
      stoneId: first.stoneId, stonecode: first.stonecode, unitId, saleDate: first.saleDate, saleTime: first.saleTime,
      product: first.product, brand: first.brand, installments: first.installments, gross: Math.round(gross * 100) / 100,
    });
  });
  return result.sort((a, b) => a.saleDate.localeCompare(b.saleDate) || a.saleTime.localeCompare(b.saleTime));
}

// Pagamentos em cartao do sistema (vendas e aportes no cartao; sem devolucoes e sem Pix).
export function systemCardPayments(entries: ReceivableEntry[]): SystemPayment[] {
  const map = new Map<string, SystemPayment>();
  entries.forEach((entry, index) => {
    if (entry.isRefund || entry.method === 'PIX') return;
    const key = entry.installment ? `${entry.saleId}|${entry.method}|parcelado` : `${entry.saleId}|${entry.method}|${index}`;
    const current = map.get(key);
    if (current) current.gross += entry.gross;
    else map.set(key, { key, unitId: entry.unitId, saleDate: entry.saleDate, label: entry.saleLabel, method: entry.method, gross: entry.gross });
  });
  return Array.from(map.values());
}

export interface MatchResult {
  unmatchedStone: StoneTransaction[];
  unmatchedSystem: SystemPayment[];
  matched: number;
}

// Mesmo valor (diferenca ate R$ 0,10), mesma loja, data da venda com ate 1 dia de diferenca.
export function matchTransactions(stone: StoneTransaction[], system: SystemPayment[], fromKey: string, toKey: string): MatchResult {
  const pool = system.filter(item => item.saleDate >= fromKey && item.saleDate <= toKey);
  const used = new Set<string>();
  const unmatchedStone: StoneTransaction[] = [];
  let matched = 0;
  stone.forEach(transaction => {
    const method = transaction.product === 'DEBITO' ? 'DEBITO' : transaction.product === 'CREDITO' ? 'CREDITO' : null;
    const candidates = pool
      .filter(item => !used.has(item.key) && item.unitId === transaction.unitId && Math.abs(item.gross - transaction.gross) <= 0.1
        && dayDiff(item.saleDate, transaction.saleDate) <= 1)
      .sort((a, b) => Number(b.method === method) - Number(a.method === method) || dayDiff(a.saleDate, transaction.saleDate) - dayDiff(b.saleDate, transaction.saleDate));
    if (candidates[0]) { used.add(candidates[0].key); matched += 1; }
    else unmatchedStone.push(transaction);
  });
  return { unmatchedStone, unmatchedSystem: pool.filter(item => !used.has(item.key)), matched };
}
