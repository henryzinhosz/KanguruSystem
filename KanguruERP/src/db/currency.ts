import { supabase } from './supabaseClient';

// Cotacao de moedas (desenho aprovado em 2026-12-04). Dados reais da AwesomeAPI (gratis, sem
// chave): https://economia.awesomeapi.com.br. Dolar Paraguai: automatico (fetchParaguayDollar).

const API = 'https://economia.awesomeapi.com.br/json';

export type CurrencyCode = 'USD-BRL' | 'USD-BRLT' | 'EUR-BRL' | 'EUR-BRLT';

export const CURRENCY_LABELS: Record<CurrencyCode, { short: string; name: string }> = {
  'USD-BRL': { short: 'Dólar comercial', name: 'Dólar comercial (USD)' },
  'USD-BRLT': { short: 'Dólar turismo', name: 'Dólar turismo (USD)' },
  'EUR-BRL': { short: 'Euro comercial', name: 'Euro comercial (EUR)' },
  'EUR-BRLT': { short: 'Euro turismo', name: 'Euro turismo (EUR)' },
};

export interface Quote {
  code: CurrencyCode;
  bid: number;        // compra
  ask: number;        // venda (o que se paga)
  high: number;
  low: number;
  varBid: number;
  pctChange: number;
  updatedAt: string;  // "2026-12-04 13:03:36"
}

export interface HistoryPoint {
  date: string; // AAAA-MM-DD
  bid: number;
  high: number;
  low: number;
}

export interface CurrencySettings {
  paraguayRate: number | null;
  paraguayUpdatedAt: string | null;
  marginBrl: number;
  cardIof: number;
}

export const DEFAULT_CURRENCY_SETTINGS: CurrencySettings = { paraguayRate: null, paraguayUpdatedAt: null, marginBrl: 0, cardIof: 3.5 };

const num = (value: unknown) => Number(value) || 0;

export async function fetchQuotes(): Promise<Record<CurrencyCode, Quote>> {
  const codes: CurrencyCode[] = ['USD-BRL', 'USD-BRLT', 'EUR-BRL', 'EUR-BRLT'];
  const response = await fetch(`${API}/last/${codes.join(',')}`);
  if (!response.ok) throw new Error('Cotação indisponível agora. Tente de novo em instantes.');
  const data = await response.json() as Record<string, Record<string, string>>;
  const result = {} as Record<CurrencyCode, Quote>;
  codes.forEach(code => {
    const item = data[code.replace('-', '')];
    if (!item) return;
    result[code] = {
      code,
      bid: num(item.bid),
      ask: num(item.ask),
      high: num(item.high),
      low: num(item.low),
      varBid: num(item.varBid),
      pctChange: num(item.pctChange),
      updatedAt: item.create_date ?? '',
    };
  });
  return result;
}

// Historico diario (a API devolve no maximo 360 dias uteis).
export async function fetchHistory(code: CurrencyCode, days: number): Promise<HistoryPoint[]> {
  const response = await fetch(`${API}/daily/${code}/${Math.min(360, Math.max(2, days))}`);
  if (!response.ok) throw new Error('Histórico indisponível agora.');
  const rows = await response.json() as Record<string, string>[];
  const byDay = new Map<string, HistoryPoint>();
  rows.forEach(row => {
    const date = new Date(num(row.timestamp) * 1000);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    if (!byDay.has(key)) byDay.set(key, { date: key, bid: num(row.bid), high: num(row.high), low: num(row.low) });
  });
  return Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
}

// Dolar do Paraguai: lido do Compras Paraguai pela Edge Function paraguay-dollar (migration
// 20261223), no maximo a cada 30 min; a mesma cotacao para todas as franquias.
export interface ParaguayDollar {
  value: number | null;
  variation: number | null;
  sourceAt: string | null;   // horario da cotacao no site
  fetchedAt: string | null;  // quando o sistema leu o site
  history: Array<{ date: string; value: number }>;
  stale: boolean;            // sem leitura boa ha mais de 3 h (site fora do ar ou mudou)
  error: string | null;
}

export async function fetchParaguayDollar(): Promise<ParaguayDollar> {
  const { data, error } = await supabase.functions.invoke('paraguay-dollar', { body: {} });
  if (error) throw new Error('Dólar do Paraguai indisponível agora.');
  const raw = (data ?? {}) as Partial<ParaguayDollar>;
  return {
    value: raw.value != null ? Number(raw.value) : null,
    variation: raw.variation != null ? Number(raw.variation) : null,
    sourceAt: raw.sourceAt ?? null,
    fetchedAt: raw.fetchedAt ?? null,
    history: (raw.history ?? []).map(item => ({ date: item.date, value: Number(item.value) })),
    stale: Boolean(raw.stale),
    error: raw.error ?? null,
  };
}

export async function getCurrencySettings(): Promise<CurrencySettings> {
  const { data, error } = await supabase.rpc('get_currency_settings');
  if (error) throw error;
  const raw = (data ?? {}) as Partial<CurrencySettings>;
  return {
    paraguayRate: raw.paraguayRate != null ? Number(raw.paraguayRate) : null,
    paraguayUpdatedAt: raw.paraguayUpdatedAt ?? null,
    marginBrl: raw.marginBrl != null ? Number(raw.marginBrl) : 0,
    cardIof: raw.cardIof != null ? Number(raw.cardIof) : 3.5,
  };
}

export async function saveCurrencySettings(settings: CurrencySettings): Promise<CurrencySettings> {
  const { error } = await supabase.rpc('save_currency_settings', {
    p_settings: { paraguayRate: settings.paraguayRate, marginBrl: settings.marginBrl, cardIof: settings.cardIof },
  });
  if (error) throw error;
  return getCurrencySettings();
}

export const formatRate = (value: number, digits = 4) => `R$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const formatPct = (value: number) => `${value > 0 ? '+' : ''}${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
