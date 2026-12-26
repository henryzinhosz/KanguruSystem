import { useMemo, type ReactNode } from 'react';
import { AlertTriangle, CheckSquare, Clock, Plus, UserPlus } from 'lucide-react';
import { brl, daysSince, formatPhone, type CrmContact, type CrmDeal } from '../../db/crm';
import type { CrmActions, CrmData, CrmSection } from './CrmView';
import { endOfToday } from './CrmView';
import { Card, formatDateTime, primaryButton } from './crmUi';

// Inicio: o que precisa de acao hoje + numeros do mes.

const STALE_DAYS = 3;

export default function CrmHome({ data, actions, onGo }: { data: CrmData; actions: CrmActions; onGo: (section: CrmSection) => void }) {
  const contactName = useMemo(() => new Map<string, CrmContact>(data.contacts.map(contact => [contact.id, contact])), [data.contacts]);
  const stageOf = useMemo(() => {
    const map = new Map<string, { name: string; type: string }>();
    data.boot.pipelines.forEach(pipeline => pipeline.stages.forEach(stage => map.set(stage.id, { name: stage.name, type: stage.type })));
    return map;
  }, [data.boot.pipelines]);

  const today = endOfToday();
  const lateTasks = data.tasks.filter(task => !task.doneAt && new Date(task.dueAt).getTime() <= today)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const openDeals = data.deals.filter(deal => deal.status === 'OPEN');
  const queue = openDeals.filter(deal => stageOf.get(deal.stageId)?.type === 'QUEUE');
  const stale = openDeals.filter(deal => stageOf.get(deal.stageId)?.type === 'OPEN' && daysSince(deal.stageEnteredAt) >= STALE_DAYS)
    .sort((a, b) => a.stageEnteredAt.localeCompare(b.stageEnteredAt));
  const noOwner = openDeals.filter(deal => !deal.ownerAuthUid);

  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const inMonth = (iso: string | null) => Boolean(iso && new Date(iso) >= monthStart);
  const wonMonth = data.deals.filter(deal => deal.status === 'WON' && inMonth(deal.closedAt));
  const lostMonth = data.deals.filter(deal => deal.status === 'LOST' && inMonth(deal.closedAt));
  const wonValue = wonMonth.reduce((sum, deal) => sum + (deal.wonAmount ?? 0), 0);
  const pipelineValue = openDeals.reduce((sum, deal) => sum + (deal.value ?? 0), 0);
  const newContacts = data.contacts.filter(contact => inMonth(contact.createdAt)).length;
  const closed = wonMonth.length + lostMonth.length;
  const conversion = closed ? Math.round((wonMonth.length / closed) * 100) : null;

  const actionCount = lateTasks.length + queue.length + stale.length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-800">{data.boot.me.name ? `Olá, ${data.boot.me.name.split(' ')[0]}` : 'Olá!'}</h1>
          <p className="text-sm text-slate-500">{actionCount ? `${actionCount} ${actionCount === 1 ? 'coisa precisa' : 'coisas precisam'} de ação hoje.` : 'Nada atrasado. Bom trabalho!'}</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={primaryButton} onClick={() => actions.newDeal()}><Plus className="h-4 w-4" />Novo card</button>
          <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50" onClick={() => onGo('clientes')}><UserPlus className="h-4 w-4" />Contatos</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card title="Ganhos no mês" value={brl(wonValue)} hint={`${wonMonth.length} ${wonMonth.length === 1 ? 'venda' : 'vendas'}`} tone="green" />
        <Card title="Em negociação" value={brl(pipelineValue)} hint={`${openDeals.length} cards abertos`} tone="blue" />
        <Card title="Conversão no mês" value={conversion === null ? '—' : `${conversion}%`} hint={`${wonMonth.length} ganhos, ${lostMonth.length} perdidos`} />
        <Card title="Contatos novos" value={newContacts} hint="neste mês" />
        <Card title="Sem responsável" value={noOwner.length} hint="cards abertos" tone={noOwner.length ? 'amber' : 'slate'} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel icon={<CheckSquare className="h-4 w-4 text-rose-600" />} title="Tarefas para hoje ou atrasadas" count={lateTasks.length} onAll={() => onGo('tarefas')}>
          {lateTasks.slice(0, 8).map(task => {
            const contact = contactName.get(task.contactId);
            const late = new Date(task.dueAt).getTime() < Date.now();
            return (
              <button key={task.id} type="button" onClick={() => actions.openContact(task.contactId)} className="w-full rounded-lg border border-slate-200 p-2.5 text-left hover:border-blue-300">
                <p className="text-sm font-semibold text-slate-800">{task.title}</p>
                <p className="text-xs text-slate-500">{contact?.name ?? 'Contato'} · <span className={late ? 'font-semibold text-rose-600' : ''}>{formatDateTime(task.dueAt)}</span>{task.assigneeName ? ` · ${task.assigneeName}` : ''}</p>
              </button>
            );
          })}
        </Panel>

        <Panel icon={<AlertTriangle className="h-4 w-4 text-orange-500" />} title="Oportunidade pro vendedor" count={queue.length} onAll={() => onGo('funis')}>
          {queue.slice(0, 8).map(deal => (
            <div key={deal.id}><DealLine deal={deal} contactName={contactName.get(deal.contactId)?.name} phone={contactName.get(deal.contactId)?.phone} onClick={() => actions.openDeal(deal.id)} detail={`esperando há ${daysSince(deal.stageEnteredAt)} d`} /></div>
          ))}
        </Panel>

        <Panel icon={<Clock className="h-4 w-4 text-amber-600" />} title={`Parados há ${STALE_DAYS}+ dias`} count={stale.length} onAll={() => onGo('funis')}>
          {stale.slice(0, 8).map(deal => (
            <div key={deal.id}><DealLine deal={deal} contactName={contactName.get(deal.contactId)?.name} phone={contactName.get(deal.contactId)?.phone} onClick={() => actions.openDeal(deal.id)} detail={`${stageOf.get(deal.stageId)?.name ?? ''} · ${daysSince(deal.stageEnteredAt)} d`} /></div>
          ))}
        </Panel>
      </div>
    </div>
  );
}

function Panel({ icon, title, count, onAll, children }: { icon: ReactNode; title: string; count: number; onAll: () => void; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        {icon}
        <h2 className="text-sm font-bold text-slate-800">{title}</h2>
        <span className="rounded-full bg-slate-100 px-2 text-xs font-bold text-slate-600">{count}</span>
        <button type="button" onClick={onAll} className="ml-auto text-xs font-semibold text-blue-600 hover:underline">Ver tudo</button>
      </div>
      <div className="space-y-2">
        {count === 0 ? <p className="text-sm text-slate-400">Nada aqui.</p> : children}
      </div>
    </section>
  );
}

interface DealLineProps { deal: CrmDeal; contactName?: string; phone?: string; detail: string; onClick: () => void }

function DealLine({ deal, contactName, phone, detail, onClick }: DealLineProps) {
  return (
    <button type="button" onClick={onClick} className="w-full rounded-lg border border-slate-200 p-2.5 text-left hover:border-blue-300">
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-sm font-semibold text-slate-800">{contactName ?? 'Contato'}</p>
        {deal.value ? <span className="shrink-0 text-xs font-bold text-slate-700">{brl(deal.value)}</span> : null}
      </div>
      <p className="truncate text-xs text-slate-500">{deal.title} · {detail}{phone ? ` · ${formatPhone(phone)}` : ''}</p>
    </button>
  );
}
