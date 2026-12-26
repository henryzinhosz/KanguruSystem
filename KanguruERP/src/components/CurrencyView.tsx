import { useCallback, useEffect, useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownRight, ArrowUpRight, Calculator, Copy, CreditCard, ExternalLink, Globe2, LineChart as LineChartIcon, RefreshCw, Save, Settings2, Store } from 'lucide-react';
import { User, UserRole } from '../types';
import ValueInput from './ValueInput';
import {
  CURRENCY_LABELS,
  DEFAULT_CURRENCY_SETTINGS,
  fetchHistory,
  fetchParaguayDollar,
  fetchQuotes,
  formatPct,
  formatRate,
  getCurrencySettings,
  saveCurrencySettings,
  type CurrencyCode,
  type CurrencySettings,
  type HistoryPoint,
  type ParaguayDollar,
  type Quote,
} from '../db/currency';

// Cotacao de moedas (desenho aprovado em 2026-12-04): cotacoes reais (AwesomeAPI) com maxima e
// minima do dia, dolar no cartao (turismo + IOF), dolar Paraguai automatico (Compras Paraguai), dolar da loja (com a
// margem da empresa), simulador, grafico 7 dias / 30 dias / 1 ano e "Copiar resumo" para WhatsApp.

type Range = 7 | 30 | 365;
type RateKey = 'COMERCIAL' | 'TURISMO' | 'CARTAO' | 'PARAGUAI' | 'LOJA';

const RANGE_LABEL: Record<Range, string> = { 7: '7 dias', 30: '30 dias', 365: '1 ano' };
const money = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const foreign = (value: number, currency: 'USD' | 'EUR') => value.toLocaleString('pt-BR', { style: 'currency', currency });
const errorText = (error: unknown) => error instanceof Error ? error.message : (error as { message?: string })?.message || 'erro';
const inputClass = 'w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs outline-none focus:ring-1 focus:ring-blue-500';
const shortDate = (key: string) => key.split('-').reverse().slice(0, 2).join('/');

export default function CurrencyView({ currentUser }: { currentUser: User }) {
  const isOwner = currentUser.role === UserRole.ADMIN;
  const [quotes, setQuotes] = useState<Partial<Record<CurrencyCode, Quote>>>({});
  const [settings, setSettings] = useState<CurrencySettings>(DEFAULT_CURRENCY_SETTINGS);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [paraguay, setParaguay] = useState<ParaguayDollar | null>(null);
  const [paraguayError, setParaguayError] = useState('');

  const loadParaguay = useCallback(async () => {
    try {
      setParaguay(await fetchParaguayDollar());
      setParaguayError('');
    } catch (loadError) {
      setParaguayError(errorText(loadError));
    }
  }, []);

  // O servidor so le o site a cada 30 min; aqui pergunta a cada 10 min.
  useEffect(() => {
    void loadParaguay();
    const timer = window.setInterval(() => void loadParaguay(), 600_000);
    return () => window.clearInterval(timer);
  }, [loadParaguay]);

  const loadQuotes = useCallback(async () => {
    setLoading(true);
    try {
      setQuotes(await fetchQuotes());
      setError('');
    } catch (loadError) {
      setError(errorText(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQuotes();
    getCurrencySettings().then(setSettings).catch(() => undefined); // antes da migration 20261218: padrao
    const timer = window.setInterval(() => void loadQuotes(), 60_000);
    return () => window.clearInterval(timer);
  }, [loadQuotes]);

  const usd = quotes['USD-BRL'];
  const usdT = quotes['USD-BRLT'];
  const eur = quotes['EUR-BRL'];
  const eurT = quotes['EUR-BRLT'];

  // Taxas por moeda (o que se paga, em R$ por 1 unidade).
  const rates = useMemo(() => {
    const iof = 1 + settings.cardIof / 100;
    const build = (commercial?: Quote, tourism?: Quote, paraguay?: number | null) => ({
      COMERCIAL: commercial?.ask ?? 0,
      TURISMO: tourism?.ask ?? 0,
      CARTAO: tourism ? tourism.ask * iof : 0,
      PARAGUAI: paraguay ?? 0,
      LOJA: commercial ? commercial.ask + settings.marginBrl : 0,
    });
    return { USD: build(usd, usdT, paraguay?.value ?? null), EUR: build(eur, eurT, null) };
  }, [usd, usdT, eur, eurT, settings, paraguay]);

  const updatedAt = usd?.updatedAt ? new Date(usd.updatedAt.replace(' ', 'T')).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';

  const copySummary = async () => {
    const line = (label: string, value: number) => (value > 0 ? `${label}: ${formatRate(value, 2)}` : null);
    const text = [
      `*Cotação de moedas* (${new Date().toLocaleDateString('pt-BR')} ${updatedAt})`,
      line('Dólar comercial', rates.USD.COMERCIAL),
      line('Dólar turismo', rates.USD.TURISMO),
      line(`Dólar no cartão (IOF ${settings.cardIof.toLocaleString('pt-BR')}%)`, rates.USD.CARTAO),
      line('Dólar Paraguai', rates.USD.PARAGUAI),
      line('Euro comercial', rates.EUR.COMERCIAL),
      line('Euro turismo', rates.EUR.TURISMO),
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Resumo copiado: cole no WhatsApp.');
    } catch {
      setError('Não foi possível copiar.');
    }
  };

  const quoteCards: { code: CurrencyCode; quote?: Quote }[] = [
    { code: 'USD-BRL', quote: usd }, { code: 'USD-BRLT', quote: usdT }, { code: 'EUR-BRL', quote: eur }, { code: 'EUR-BRLT', quote: eurT },
  ];

  return (
    <div className="space-y-4 font-sans text-xs">
      <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider flex items-center"><Globe2 className="w-5 h-5 text-blue-600 mr-2" />Cotação de moedas</h2>
          <p className="text-slate-500">Valores reais, atualizados a cada 1 minuto{updatedAt ? ` (última às ${updatedAt})` : ''}. Fonte: AwesomeAPI.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void copySummary()} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 font-bold text-emerald-700 hover:bg-emerald-100"><Copy className="w-4 h-4" />Copiar resumo</button>
          <button type="button" onClick={() => { void loadQuotes(); void loadParaguay(); }} disabled={loading} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Atualizar</button>
        </div>
      </div>

      {error && <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg font-medium">{error}</div>}
      {message && <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg font-medium">{message}</div>}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {quoteCards.map(({ code, quote }) => {
          const tourism = code.endsWith('T');
          const up = (quote?.pctChange ?? 0) >= 0;
          return (
            <div key={code} className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
              <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">{CURRENCY_LABELS[code].name}</p>
              {quote ? (
                <>
                  <div className="mt-1 flex items-end justify-between gap-2">
                    <p className="text-xl font-black font-mono text-slate-900">{formatRate(tourism ? quote.ask : quote.bid)}</p>
                    <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono font-bold ${up ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                      {up ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}{formatPct(quote.pctChange)}
                    </span>
                  </div>
                  <p className="mt-2 grid grid-cols-2 gap-x-2 text-[11px] text-slate-500">
                    <span>Compra <b className="font-mono text-slate-700">{formatRate(quote.bid)}</b></span>
                    <span>Venda <b className="font-mono text-slate-700">{formatRate(quote.ask)}</b></span>
                    <span>Máxima <b className="font-mono text-slate-700">{formatRate(quote.high)}</b></span>
                    <span>Mínima <b className="font-mono text-slate-700">{formatRate(quote.low)}</b></span>
                  </p>
                </>
              ) : <p className="mt-2 text-slate-400">Carregando...</p>}
            </div>
          );
        })}
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider flex items-center gap-1"><CreditCard className="w-3.5 h-3.5" />Dólar no cartão</p>
          <p className="mt-1 text-xl font-black font-mono text-slate-900">{rates.USD.CARTAO ? formatRate(rates.USD.CARTAO) : '—'}</p>
          <p className="text-[11px] text-slate-500">Turismo + IOF de {settings.cardIof.toLocaleString('pt-BR')}% (compra internacional no cartão). Euro: {rates.EUR.CARTAO ? formatRate(rates.EUR.CARTAO) : '—'}</p>
        </div>
        <ParaguayCard data={paraguay} error={paraguayError} />
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider flex items-center gap-1"><Store className="w-3.5 h-3.5" />Dólar da loja</p>
          <p className="mt-1 text-xl font-black font-mono text-slate-900">{rates.USD.LOJA ? formatRate(rates.USD.LOJA) : '—'}</p>
          <p className="text-[11px] text-slate-500">Comercial (venda) {settings.marginBrl >= 0 ? '+' : '−'} margem de {money(Math.abs(settings.marginBrl))} por dólar.</p>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Simulator rates={rates} />
        <HistoryChart paraguayHistory={paraguay?.history ?? []} />
      </div>

      {isOwner && <SettingsCard settings={settings} onSaved={next => { setSettings(next); setMessage('Ajustes da cotação salvos.'); }} onError={setError} />}
    </div>
  );
}

function Simulator({ rates }: { rates: Record<'USD' | 'EUR', Record<RateKey, number>> }) {
  const [direction, setDirection] = useState<'TO_BRL' | 'FROM_BRL'>('TO_BRL');
  const [currency, setCurrency] = useState<'USD' | 'EUR'>('USD');
  const [rateKey, setRateKey] = useState<RateKey>('COMERCIAL');
  const [amount, setAmount] = useState<number | null>(100);
  const [iof, setIof] = useState<number | null>(null);
  const [freight, setFreight] = useState<number | null>(null);
  const [margin, setMargin] = useState<number | null>(null);

  const rate = rates[currency][rateKey];
  const effective = rate * (1 + (iof ?? 0) / 100);
  const value = amount ?? 0;
  const cost = direction === 'TO_BRL' ? value * effective + (freight ?? 0) : 0;
  const sale = cost * (1 + (margin ?? 0) / 100);
  const converted = direction === 'FROM_BRL' && effective > 0 ? Math.max(0, value - (freight ?? 0)) / effective : 0;

  const rateOptions: { key: RateKey; label: string }[] = [
    { key: 'COMERCIAL', label: 'Comercial' },
    { key: 'TURISMO', label: 'Turismo' },
    { key: 'CARTAO', label: 'Cartão (com IOF)' },
    ...(currency === 'USD' ? [{ key: 'PARAGUAI' as const, label: 'Paraguai' }] : []),
    ...(currency === 'USD' ? [{ key: 'LOJA' as const, label: 'Dólar da loja' }] : []),
  ];

  return (
    <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
      <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5"><Calculator className="w-4 h-4 text-blue-600" />Simulador</h3>
      <div className="grid grid-cols-2 gap-3">
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">Converter</span>
          <select value={direction} onChange={event => setDirection(event.target.value as typeof direction)} className={inputClass}>
            <option value="TO_BRL">Moeda → Real</option>
            <option value="FROM_BRL">Real → Moeda</option>
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">Moeda</span>
          <select value={currency} onChange={event => { const next = event.target.value as 'USD' | 'EUR'; setCurrency(next); if (next === 'EUR' && (rateKey === 'PARAGUAI' || rateKey === 'LOJA')) setRateKey('COMERCIAL'); }} className={inputClass}>
            <option value="USD">Dólar (USD)</option>
            <option value="EUR">Euro (EUR)</option>
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">Cotação usada</span>
          <select value={rateKey} onChange={event => setRateKey(event.target.value as RateKey)} className={inputClass}>
            {rateOptions.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">{direction === 'TO_BRL' ? `Valor em ${currency}` : 'Valor em R$'}</span>
          <ValueInput value={amount} onValueChange={setAmount} className={`${inputClass} font-mono`} />
        </label>
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">IOF / taxa extra (%)</span>
          <ValueInput value={iof} onValueChange={setIof} placeholder="0" className={`${inputClass} font-mono`} />
        </label>
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">Frete (R$)</span>
          <ValueInput value={freight} onValueChange={setFreight} placeholder="0,00" className={`${inputClass} font-mono`} />
        </label>
        {direction === 'TO_BRL' && (
          <label className="block space-y-1">
            <span className="font-bold text-slate-700">Margem de lucro (%)</span>
            <ValueInput value={margin} onValueChange={setMargin} placeholder="0" className={`${inputClass} font-mono`} />
          </label>
        )}
      </div>
      <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1">
        {rate <= 0 ? <p className="text-amber-700">Cotação {rateKey === 'PARAGUAI' ? 'do Paraguai' : ''} indisponível agora.</p> : direction === 'TO_BRL' ? (
          <>
            <p className="flex justify-between"><span className="text-slate-500">Cotação {iof ? `com ${iof.toLocaleString('pt-BR')}%` : ''}</span><b className="font-mono">{formatRate(effective)}</b></p>
            <p className="flex justify-between"><span className="text-slate-500">Custo em reais{freight ? ' (com frete)' : ''}</span><b className="font-mono text-slate-900">{money(cost)}</b></p>
            {!!margin && <p className="flex justify-between text-base"><span className="text-slate-600 font-bold">Preço de venda (+{margin.toLocaleString('pt-BR')}%)</span><b className="font-mono text-emerald-700">{money(sale)}</b></p>}
          </>
        ) : (
          <>
            <p className="flex justify-between"><span className="text-slate-500">Cotação {iof ? `com ${iof.toLocaleString('pt-BR')}%` : ''}</span><b className="font-mono">{formatRate(effective)}</b></p>
            <p className="flex justify-between text-base"><span className="text-slate-600 font-bold">Dá para comprar{freight ? ' (já sem o frete)' : ''}</span><b className="font-mono text-emerald-700">{foreign(converted, currency)}</b></p>
          </>
        )}
      </div>
    </div>
  );
}

function ParaguayCard({ data, error }: { data: ParaguayDollar | null; error: string }) {
  const value = data?.value ?? null;
  const variation = data?.variation ?? 0;
  const when = data?.sourceAt || data?.fetchedAt;
  const whenText = when ? new Date(when).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
      <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider flex items-center gap-1">Dólar Paraguai</p>
      <div className="mt-1 flex items-end justify-between gap-2">
        <p className="text-xl font-black font-mono text-slate-900">{value ? formatRate(value) : (data || error ? 'indisponível' : 'Carregando...')}</p>
        {value != null && data?.variation != null && (
          <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono font-bold ${variation >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
            {variation >= 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}{formatPct(variation)}
          </span>
        )}
      </div>
      <p className="text-[11px] text-slate-500">
        Automático{whenText ? `, atualizado em ${whenText}` : ''}. Fonte:{' '}
        <a href="https://www.comprasparaguai.com.br/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-bold text-blue-600 hover:underline">Compras Paraguai<ExternalLink className="w-3 h-3" /></a>
      </p>
      {(error || (data?.stale && value != null)) && (
        <p className="mt-1 text-[11px] font-semibold text-amber-700">{error || 'Valor desatualizado: o site não respondeu na última leitura.'}</p>
      )}
    </div>
  );
}

type ChartCode = CurrencyCode | 'PY';

function HistoryChart({ paraguayHistory }: { paraguayHistory: Array<{ date: string; value: number }> }) {
  const [code, setCode] = useState<ChartCode>('USD-BRL');
  const [range, setRange] = useState<Range>(30);
  const [points, setPoints] = useState<HistoryPoint[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setError('');
    const from = new Date(Date.now() - range * 86400000);
    const fromKey = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
    if (code === 'PY') {
      // Historico que o proprio Compras Paraguai mostra (1 ano).
      const rows = paraguayHistory.map(item => ({ date: item.date, bid: item.value, high: item.value, low: item.value }));
      setPoints(rows.filter(row => row.date >= fromKey));
      if (!rows.length) setError('Histórico do Paraguai ainda não carregado.');
      return () => { alive = false; };
    }
    fetchHistory(code, range === 365 ? 360 : range + 5)
      .then(rows => {
        if (!alive) return;
        setPoints(rows.filter(row => row.date >= fromKey));
      })
      .catch(loadError => { if (alive) setError(errorText(loadError)); });
    return () => { alive = false; };
  }, [code, range, paraguayHistory]);

  const values = points.map(point => point.bid);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 0;
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  const change = first ? ((last - first) / first) * 100 : 0;

  return (
    <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5"><LineChartIcon className="w-4 h-4 text-blue-600" />Histórico</h3>
        <div className="flex flex-wrap gap-2">
          <select value={code} onChange={event => setCode(event.target.value as ChartCode)} className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5">
            {(Object.keys(CURRENCY_LABELS) as CurrencyCode[]).map(item => <option key={item} value={item}>{CURRENCY_LABELS[item].short}</option>)}
            <option value="PY">Dólar Paraguai</option>
          </select>
          <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
            {([7, 30, 365] as Range[]).map(item => (
              <button key={item} type="button" onClick={() => setRange(item)} className={`px-2.5 py-1.5 font-bold ${range === item ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{RANGE_LABEL[item]}</button>
            ))}
          </div>
        </div>
      </div>
      {error ? <p className="text-rose-600">{error}</p> : (
        <>
          <p className="text-[11px] text-slate-500">
            No período: mínima <b className="font-mono">{formatRate(min)}</b> · máxima <b className="font-mono">{formatRate(max)}</b> ·
            variação <b className={`font-mono ${change >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{formatPct(change)}</b>
          </p>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 5, right: 10, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fontSize: 10 }} minTickGap={20} />
                <YAxis domain={['auto', 'auto']} tick={{ fontSize: 10 }} width={48} tickFormatter={(value: number) => value.toFixed(2)} />
                <Tooltip formatter={(value: number) => [formatRate(value), code === 'PY' ? 'Paraguai' : 'Compra']} labelFormatter={(label: string) => label.split('-').reverse().join('/')} />
                <Line type="monotone" dataKey="bid" stroke="#2563eb" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  );
}

function SettingsCard({ settings, onSaved, onError }: { settings: CurrencySettings; onSaved: (next: CurrencySettings) => void; onError: (text: string) => void }) {
  const [marginBrl, setMarginBrl] = useState<number | null>(settings.marginBrl || null);
  const [cardIof, setCardIof] = useState<number | null>(settings.cardIof);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setMarginBrl(settings.marginBrl || null);
    setCardIof(settings.cardIof);
  }, [settings]);

  const save = async () => {
    setSaving(true);
    try {
      onSaved(await saveCurrencySettings({ ...settings, marginBrl: marginBrl ?? 0, cardIof: cardIof ?? 0 }));
    } catch (saveError) {
      onError(`Não foi possível salvar: ${errorText(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
      <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5"><Settings2 className="w-4 h-4 text-blue-600" />Ajustes da empresa (só o dono)</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">Margem por dólar (R$)</span>
          <ValueInput value={marginBrl} onValueChange={setMarginBrl} decimals={4} placeholder="0,10" className={`${inputClass} font-mono`} />
          <span className="text-[10px] text-slate-400">Somada ao comercial no "Dólar da loja".</span>
        </label>
        <label className="block space-y-1">
          <span className="font-bold text-slate-700">IOF do cartão (%)</span>
          <ValueInput value={cardIof} onValueChange={setCardIof} placeholder="3,5" className={`${inputClass} font-mono`} />
          <span className="text-[10px] text-slate-400">Usado no "Dólar no cartão".</span>
        </label>
      </div>
      <div className="flex justify-end">
        <button type="button" disabled={saving} onClick={() => void save()} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 font-bold text-white hover:bg-blue-700 disabled:opacity-50"><Save className="w-4 h-4" />{saving ? 'Salvando...' : 'Salvar ajustes'}</button>
      </div>
    </div>
  );
}
