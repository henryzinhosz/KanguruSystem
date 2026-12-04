import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileUp, Loader2, X } from 'lucide-react';
import type { StoreConfig } from '../types';
import { listPayoutChecks, rulesOf, setPayoutCheck, todayKey, type PayoutCheck, type ReceivableEntry } from '../db/receivables';
import {
  matchTransactions,
  parseStoneFile,
  stoneTransactions,
  systemCardPayments,
  type StoneParseResult,
} from '../db/stoneStatement';

// Importar o extrato da Stone (desenho aprovado em 2026-12-04): por dia e loja, quanto a Stone
// pagou x quanto o sistema esperava em cartao; transacoes da Stone sem venda no sistema (e o
// contrario); "Conferir" grava a conferencia dos dias marcados com 1 clique. Cada Stonecode e
// ligado a uma loja e a ligacao fica guardada (store_configs.settlement_rules.stoneCodes).

interface Props {
  entries: ReceivableEntry[];
  stores: StoreConfig[];
  updateStoreConfig?: (unitId: string, updated: Partial<StoreConfig>) => unknown;
  onClose: () => void;
  onDone: (message: string) => void | Promise<void>;
}

interface DayCompare {
  key: string;
  payoutDate: string;
  unitId: string;
  stoneNet: number;
  systemCard: number;
  pix: number;
  expectedTotal: number;
  difference: number;
}

const IGNORE = '__ignorar__';
const money = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const formatDate = (key: string) => key.split('-').reverse().join('/');
const round2 = (value: number) => Math.round(value * 100) / 100;
const errorText = (error: unknown) => error instanceof Error ? error.message : (error as { message?: string })?.message || 'erro';

export default function StoneImportModal({ entries, stores, updateStoreConfig, onClose, onDone }: Props) {
  const today = todayKey();
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<StoneParseResult | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<PayoutCheck[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const storeName = (unitId: string) => stores.find(store => store.unitId === unitId)?.tradeName || unitId;

  const readFile = async (file: File) => {
    setReading(true);
    setError('');
    setParsed(null);
    try {
      const result = await parseStoneFile(file);
      if (result.rows.length === 0) throw new Error('Nenhum recebimento encontrado no arquivo.');
      setFileName(file.name);
      // Ligacao Stonecode -> loja: a guardada; com uma loja so, ela.
      const codes = Array.from(new Set(result.rows.map(row => row.stonecode)));
      const initial: Record<string, string> = {};
      codes.forEach(code => {
        const saved = stores.find(store => rulesOf(store).stoneCodes?.includes(code));
        initial[code] = saved?.unitId ?? (stores.length === 1 ? stores[0].unitId : '');
      });
      setMapping(initial);
      const dates = result.rows.map(row => row.payoutDate).sort();
      const loaded = await listPayoutChecks(dates[0], dates[dates.length - 1]).catch(() => [] as PayoutCheck[]);
      setChecks(loaded);
      setParsed(result);
      setSelected(new Set(['__auto__']));
    } catch (readError) {
      setError(errorText(readError));
    } finally {
      setReading(false);
    }
  };

  const unitOf = (code: string) => (mapping[code] && mapping[code] !== IGNORE ? mapping[code] : null);
  const mappedRows = useMemo(() => (parsed?.rows ?? []).filter(row => unitOf(row.stonecode)), [parsed, mapping]); // eslint-disable-line react-hooks/exhaustive-deps
  const mappedUnits = useMemo(() => new Set(mappedRows.map(row => unitOf(row.stonecode) as string)), [mappedRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const payoutRange = useMemo(() => {
    const dates = (parsed?.rows ?? []).map(row => row.payoutDate).sort();
    return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
  }, [parsed]);
  const saleRange = useMemo(() => {
    const dates = mappedRows.map(row => row.saleDate).sort();
    return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
  }, [mappedRows]);

  // Por dia e loja: Stone x sistema (cartao). O Pix entra como previsto na conferencia.
  const days = useMemo<DayCompare[]>(() => {
    if (!payoutRange) return [];
    const map = new Map<string, DayCompare>();
    const rowOf = (payoutDate: string, unitId: string) => {
      const key = `${payoutDate}|${unitId}`;
      const current = map.get(key) ?? { key, payoutDate, unitId, stoneNet: 0, systemCard: 0, pix: 0, expectedTotal: 0, difference: 0 };
      map.set(key, current);
      return current;
    };
    mappedRows.forEach(row => { rowOf(row.payoutDate, unitOf(row.stonecode) as string).stoneNet += row.net; });
    entries
      .filter(entry => mappedUnits.has(entry.unitId) && entry.payoutDate >= payoutRange.from && entry.payoutDate <= payoutRange.to)
      .forEach(entry => {
        const day = rowOf(entry.payoutDate, entry.unitId);
        day.expectedTotal += entry.net;
        if (entry.method === 'PIX' && !entry.isRefund) day.pix += entry.net;
        else day.systemCard += entry.net;
      });
    return Array.from(map.values())
      .map(day => ({
        ...day,
        stoneNet: round2(day.stoneNet), systemCard: round2(day.systemCard), pix: round2(day.pix), expectedTotal: round2(day.expectedTotal),
        difference: round2(day.stoneNet - day.systemCard),
      }))
      .sort((a, b) => a.payoutDate.localeCompare(b.payoutDate) || a.unitId.localeCompare(b.unitId));
  }, [mappedRows, mappedUnits, entries, payoutRange]); // eslint-disable-line react-hooks/exhaustive-deps

  const checkOf = (day: DayCompare) => checks.find(item => item.unitId === day.unitId && item.payoutDate === day.payoutDate);
  const checkable = (day: DayCompare) => day.payoutDate <= today && !checkOf(day);
  // Ao ler o arquivo, marca todos os dias que ja cairam e ainda nao foram conferidos.
  const effectiveSelected = selected.has('__auto__') ? new Set(days.filter(checkable).map(day => day.key)) : selected;
  const toggle = (key: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSelected(next);
  };

  const match = useMemo(() => {
    if (!saleRange) return null;
    const stone = stoneTransactions(mappedRows, code => unitOf(code));
    const system = systemCardPayments(entries).filter(item => mappedUnits.has(item.unitId));
    return matchTransactions(stone, system, saleRange.from, saleRange.to);
  }, [mappedRows, mappedUnits, entries, saleRange]); // eslint-disable-line react-hooks/exhaustive-deps

  const codes = useMemo(() => {
    const map = new Map<string, { count: number; net: number }>();
    (parsed?.rows ?? []).forEach(row => {
      const current = map.get(row.stonecode) ?? { count: 0, net: 0 };
      current.count += 1;
      current.net += row.net;
      map.set(row.stonecode, current);
    });
    return Array.from(map.entries());
  }, [parsed]);
  const unmappedCodes = codes.filter(([code]) => !mapping[code]);

  // Guarda a ligacao Stonecode -> loja nas regras de recebimento de cada loja.
  const saveMapping = async () => {
    if (!updateStoreConfig) return;
    const fileCodes = codes.map(([code]) => code);
    for (const store of stores) {
      const rules = rulesOf(store);
      const current = rules.stoneCodes ?? [];
      const next = Array.from(new Set([
        ...current.filter(code => !fileCodes.includes(code)),
        ...fileCodes.filter(code => mapping[code] === store.unitId),
      ])).sort();
      if (next.join(',') !== [...current].sort().join(',')) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve(updateStoreConfig(store.unitId, { settlementRules: { ...rules, stoneCodes: next } }));
      }
    }
  };

  const confirm = async () => {
    const chosen = days.filter(day => effectiveSelected.has(day.key) && checkable(day));
    if (unmappedCodes.length) return setError('Escolha a loja (ou "Ignorar") de cada Stonecode.');
    setSaving(true);
    setError('');
    try {
      await saveMapping();
      for (const day of chosen) {
        const received = round2(day.stoneNet + day.pix);
        const note = `Extrato da Stone: cartão ${money(day.stoneNet)}${day.pix ? `; Pix ${money(day.pix)} considerado como previsto` : ''}.`;
        // eslint-disable-next-line no-await-in-loop
        await setPayoutCheck(day.unitId, day.payoutDate, day.expectedTotal, received, note);
      }
      await onDone(chosen.length ? `${chosen.length} dia(s) conferido(s) pelo extrato da Stone.` : 'Ligação dos Stonecodes salva.');
    } catch (saveError) {
      setError(`Não foi possível conferir: ${errorText(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  const selectedCount = days.filter(day => effectiveSelected.has(day.key) && checkable(day)).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4" role="dialog" aria-modal="true" aria-label="Importar extrato da Stone">
      <div className="bg-white w-full max-w-5xl max-h-[92vh] rounded-xl shadow-xl border border-slate-200 overflow-hidden text-xs flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 bg-slate-50">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Importar extrato da Stone</h3>
            <p className="text-[11px] text-slate-500">Portal da Stone › Recebimentos › exportar (CSV ou Excel). Nada é lançado sem você clicar em Conferir.</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg font-medium">{error}</div>}

          <label className="flex items-center gap-3 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-4 cursor-pointer hover:bg-slate-100">
            {reading ? <Loader2 className="w-5 h-5 animate-spin text-blue-600" /> : <FileUp className="w-5 h-5 text-blue-600" />}
            <span className="font-semibold text-slate-700">{fileName ? `Arquivo: ${fileName} (escolher outro)` : 'Escolher o arquivo do extrato'}</span>
            <input type="file" accept=".csv,.txt,.xlsx,.xls" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.target.value = ''; }} />
          </label>

          {parsed && payoutRange && (
            <>
              <p className="text-slate-600">
                {parsed.rows.length} recebimentos de {formatDate(payoutRange.from)} a {formatDate(payoutRange.to)}
                {parsed.cancelled ? ` · ${parsed.cancelled} cancelado(s) fora da conta` : ''}
                {parsed.skipped ? ` · ${parsed.skipped} linha(s) sem data/valor ignorada(s)` : ''}
              </p>

              <section className="rounded-lg border border-slate-200 p-3 space-y-2">
                <h4 className="font-bold text-slate-800">De qual loja é cada Stonecode?</h4>
                <div className="grid gap-2 sm:grid-cols-2">
                  {codes.map(([code, info]) => (
                    <label key={code} className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-1.5">
                      <span><span className="font-mono font-bold">{code || '(sem código)'}</span> <span className="text-slate-500">· {info.count} recebimentos · {money(info.net)}</span></span>
                      <select value={mapping[code] ?? ''} onChange={event => setMapping({ ...mapping, [code]: event.target.value })} className="rounded border border-slate-200 bg-white px-2 py-1">
                        <option value="">Escolher…</option>
                        {stores.map(store => <option key={store.unitId} value={store.unitId}>{store.tradeName || store.unitId}</option>)}
                        <option value={IGNORE}>Ignorar</option>
                      </select>
                    </label>
                  ))}
                </div>
                <p className="text-[10px] text-slate-400">A escolha fica guardada para as próximas importações.</p>
              </section>

              <section className="space-y-2">
                <h4 className="font-bold text-slate-800">Por dia: Stone pagou × sistema esperava (cartão)</h4>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left">
                    <thead className="bg-slate-50 text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-3 py-2 w-8" />
                        <th className="px-3 py-2">Dia</th>
                        {stores.length > 1 && <th className="px-3 py-2">Loja</th>}
                        <th className="px-3 py-2 text-right">Stone pagou</th>
                        <th className="px-3 py-2 text-right">Sistema esperava</th>
                        <th className="px-3 py-2 text-right">Diferença</th>
                        <th className="px-3 py-2">Situação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {days.map(day => {
                        const check = checkOf(day);
                        const future = day.payoutDate > today;
                        return (
                          <tr key={day.key} className={day.difference !== 0 ? 'bg-amber-50/40' : ''}>
                            <td className="px-3 py-2">
                              {checkable(day) && <input type="checkbox" checked={effectiveSelected.has(day.key)} onChange={() => toggle(day.key)} aria-label={`Conferir ${formatDate(day.payoutDate)}`} />}
                            </td>
                            <td className="px-3 py-2 font-mono font-bold text-slate-800">{formatDate(day.payoutDate)}</td>
                            {stores.length > 1 && <td className="px-3 py-2">{storeName(day.unitId)}</td>}
                            <td className="px-3 py-2 text-right font-mono">{money(day.stoneNet)}</td>
                            <td className="px-3 py-2 text-right font-mono">{money(day.systemCard)}</td>
                            <td className={`px-3 py-2 text-right font-mono font-bold ${day.difference === 0 ? 'text-emerald-600' : day.difference < 0 ? 'text-rose-600' : 'text-amber-600'}`}>
                              {day.difference === 0 ? 'ok' : `${day.difference > 0 ? '+' : ''}${money(day.difference)}`}
                            </td>
                            <td className="px-3 py-2 text-[11px]">
                              {check ? <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="w-3.5 h-3.5" />já conferido</span>
                                : future ? <span className="text-slate-400">previsto (ainda não caiu)</span>
                                  : <span className="text-slate-500">a conferir</span>}
                            </td>
                          </tr>
                        );
                      })}
                      {days.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-slate-400">Escolha a loja dos Stonecodes para comparar.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <p className="text-[10px] text-slate-400">Na conferência, o valor que caiu = cartão pago pela Stone + Pix do dia como previsto (o Pix não passa pela Stone).</p>
              </section>

              {match && (
                <div className="grid gap-3 lg:grid-cols-2">
                  <section className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                    <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
                      {match.unmatchedStone.length ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                      Na Stone e sem venda no sistema ({match.unmatchedStone.length})
                    </h4>
                    {match.unmatchedStone.length === 0 && <p className="text-slate-500">Todas as transações da Stone têm venda no sistema ({match.matched} conferidas).</p>}
                    <ul className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                      {match.unmatchedStone.map(item => (
                        <li key={`${item.stonecode}-${item.stoneId}`} className="flex justify-between gap-2 py-1">
                          <span>{formatDate(item.saleDate)} {item.saleTime} · {item.product === 'DEBITO' ? 'Débito' : `Crédito${item.installments > 1 ? ` ${item.installments}x` : ''}`} {item.brand}{stores.length > 1 ? ` · ${storeName(item.unitId)}` : ''}</span>
                          <span className="font-mono font-bold">{money(item.gross)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                    <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
                      {match.unmatchedSystem.length ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                      No sistema e sem a transação na Stone ({match.unmatchedSystem.length})
                    </h4>
                    {match.unmatchedSystem.length === 0 && <p className="text-slate-500">Todas as vendas em cartão do período aparecem na Stone.</p>}
                    <ul className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                      {match.unmatchedSystem.map(item => (
                        <li key={item.key} className="flex justify-between gap-2 py-1">
                          <span>{formatDate(item.saleDate)} · {item.label} · {item.method === 'DEBITO' ? 'Débito' : 'Crédito'}</span>
                          <span className="font-mono font-bold">{money(item.gross)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-[10px] text-slate-400">Pode ser venda passada em outra maquininha ou com valor digitado diferente.</p>
                  </section>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-slate-100 bg-slate-50">
          <p className="text-[11px] text-slate-500">{parsed ? `${selectedCount} dia(s) marcado(s) para conferir` : ''}</p>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-700">Fechar</button>
            {parsed && (
              <button type="button" disabled={saving} onClick={() => void confirm()} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50">
                {saving ? 'Conferindo...' : selectedCount ? `Conferir estes dias (${selectedCount})` : 'Salvar ligação dos Stonecodes'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
