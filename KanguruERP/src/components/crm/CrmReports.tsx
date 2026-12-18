import { useMemo, useState } from 'react';
import { brl, CRM_ORIGIN_LABELS, type CrmOrigin } from '../../db/crm';
import type { CrmData } from './CrmView';
import { Card } from './crmUi';

// Relatorios do CRM: por responsavel, motivos de perda e origem dos contatos.

type Period = 'mes' | '30' | 'passado';

const rangeOf = (period: Period) => {
  const now = new Date();
  if (period === '30') return { from: new Date(now.getTime() - 30 * 86_400_000), to: now };
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  if (period === 'mes') return { from: start, to: now };
  return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: start };
};

export default function CrmReports({ data }: { data: CrmData }) {
  const [period, setPeriod] = useState<Period>('mes');
  const { from, to } = rangeOf(period);
  const inRange = (iso: string | null) => Boolean(iso && new Date(iso) >= from && new Date(iso) < to);

  const closed = data.deals.filter(deal => deal.status !== 'OPEN' && inRange(deal.closedAt));
  const won = closed.filter(deal => deal.status === 'WON');
  const lost = closed.filter(deal => deal.status === 'LOST');
  const wonValue = won.reduce((sum, deal) => sum + (deal.wonAmount ?? 0), 0);
  const created = data.deals.filter(deal => inRange(deal.createdAt));

  const byOwner = useMemo(() => {
    const map = new Map<string, { name: string; won: number; lost: number; value: number; open: number }>();
    const row = (key: string, name: string) => {
      if (!map.has(key)) map.set(key, { name, won: 0, lost: 0, value: 0, open: 0 });
      return map.get(key)!;
    };
    closed.forEach(deal => {
      const item = row(deal.ownerAuthUid ?? '-', deal.ownerName ?? 'Sem responsável');
      if (deal.status === 'WON') { item.won += 1; item.value += deal.wonAmount ?? 0; } else item.lost += 1;
    });
    data.deals.filter(deal => deal.status === 'OPEN').forEach(deal => { row(deal.ownerAuthUid ?? '-', deal.ownerName ?? 'Sem responsável').open += 1; });
    return [...map.values()].sort((a, b) => b.value - a.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.deals, period]);

  const lostReasons = useMemo(() => {
    const map = new Map<string, number>();
    lost.forEach(deal => map.set(deal.lostReason ?? 'Sem motivo', (map.get(deal.lostReason ?? 'Sem motivo') ?? 0) + 1));
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.deals, period]);

  const origins = useMemo(() => {
    const contactsInRange = data.contacts.filter(contact => inRange(contact.createdAt));
    const map = new Map<CrmOrigin, number>();
    contactsInRange.forEach(contact => map.set(contact.origin, (map.get(contact.origin) ?? 0) + 1));
    return { total: contactsInRange.length, rows: [...map.entries()].sort((a, b) => b[1] - a[1]) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.contacts, period]);

  const conversion = closed.length ? Math.round((won.length / closed.length) * 100) : null;
  const maxLost = Math.max(1, ...lostReasons.map(([, count]) => count));
  const maxOrigin = Math.max(1, ...origins.rows.map(([, count]) => count));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-xl font-bold text-slate-800">Relatórios</h1>
        {([['mes', 'Este mês'], ['30', 'Últimos 30 dias'], ['passado', 'Mês passado']] as const).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setPeriod(id)} className={`rounded-full border px-3 py-1 text-xs font-semibold ${period === id ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600'}`}>{label}</button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card title="Vendido pelo CRM" value={brl(wonValue)} hint={`${won.length} cards ganhos`} tone="green" />
        <Card title="Conversão" value={conversion === null ? '—' : `${conversion}%`} hint={`${won.length} ganhos de ${closed.length} fechados`} />
        <Card title="Cards criados" value={created.length} />
        <Card title="Ticket médio" value={won.length ? brl(wonValue / won.length) : '—'} />
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold text-slate-800">Por responsável</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs font-semibold uppercase text-slate-500">
              <tr><th className="py-2">Pessoa</th><th className="py-2 text-right">Ganhos</th><th className="py-2 text-right">Perdidos</th><th className="py-2 text-right">Conversão</th><th className="py-2 text-right">Vendido</th><th className="py-2 text-right">Abertos agora</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {byOwner.map(row => (
                <tr key={row.name}>
                  <td className="py-2 font-semibold text-slate-800">{row.name}</td>
                  <td className="py-2 text-right">{row.won}</td>
                  <td className="py-2 text-right">{row.lost}</td>
                  <td className="py-2 text-right">{row.won + row.lost ? `${Math.round((row.won / (row.won + row.lost)) * 100)}%` : '—'}</td>
                  <td className="py-2 text-right font-semibold">{brl(row.value)}</td>
                  <td className="py-2 text-right">{row.open}</td>
                </tr>
              ))}
              {byOwner.length === 0 && <tr><td colSpan={6} className="py-4 text-center text-slate-400">Nada no período.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="mb-3 text-sm font-bold text-slate-800">Por que perdemos ({lost.length})</h2>
          <div className="space-y-2">
            {lostReasons.map(([reason, count]) => (
              <div key={reason}>
                <div className="flex justify-between text-sm"><span className="text-slate-700">{reason}</span><span className="font-semibold text-slate-800">{count}</span></div>
                <div className="mt-1 h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-slate-500" style={{ width: `${(count / maxLost) * 100}%` }} /></div>
              </div>
            ))}
            {lostReasons.length === 0 && <p className="text-sm text-slate-400">Nenhuma perda no período.</p>}
          </div>
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="mb-3 text-sm font-bold text-slate-800">De onde vieram os contatos novos ({origins.total})</h2>
          <div className="space-y-2">
            {origins.rows.map(([origin, count]) => (
              <div key={origin}>
                <div className="flex justify-between text-sm"><span className="text-slate-700">{CRM_ORIGIN_LABELS[origin]}</span><span className="font-semibold text-slate-800">{count}</span></div>
                <div className="mt-1 h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-blue-600" style={{ width: `${(count / maxOrigin) * 100}%` }} /></div>
              </div>
            ))}
            {origins.rows.length === 0 && <p className="text-sm text-slate-400">Nenhum contato novo no período.</p>}
          </div>
        </section>
      </div>
      <p className="text-xs text-slate-500">"Mês passado" mostra os cards fechados nos últimos 60 dias que caem nesse mês.</p>
    </div>
  );
}
