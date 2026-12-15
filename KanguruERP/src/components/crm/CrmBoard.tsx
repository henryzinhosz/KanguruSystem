import { useMemo, useState } from 'react';
import { Plus, Search, Store, Trophy, XCircle } from 'lucide-react';
import { brl, CRM_DEAL_TYPE_LABELS, daysSince, moveCrmDeal, type CrmDeal } from '../../db/crm';
import type { CrmActions, CrmData } from './CrmView';
import CrmCloseDealModal from './CrmCloseDealModal';
import { errorText, inputClass, primaryButton } from './crmUi';

// Funis em colunas: arrastar o card muda a etapa. Soltar em Ganho pede o valor; em Perdido, o motivo.

export default function CrmBoard({ data, actions }: { data: CrmData; actions: CrmActions }) {
  const activePipelines = data.boot.pipelines.filter(pipeline => pipeline.isActive);
  const [pipelineId, setPipelineId] = useState(activePipelines[0]?.id ?? '');
  const [owner, setOwner] = useState<'todos' | 'meus' | 'sem'>('todos');
  const [search, setSearch] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ deal: CrmDeal; status: 'WON' | 'LOST' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Movimento otimista: mostra na coluna nova enquanto o banco confirma.
  const [moved, setMoved] = useState<Record<string, string>>({});

  const pipeline = data.boot.pipelines.find(item => item.id === pipelineId) ?? activePipelines[0];
  const contacts = useMemo(() => new Map(data.contacts.map(contact => [contact.id, contact])), [data.contacts]);
  const stores = useMemo(() => new Map(data.boot.stores.map(store => [store.unitId, store.name])), [data.boot.stores]);

  const deals = useMemo(() => {
    const text = search.trim().toLowerCase();
    return data.deals.filter(deal => {
      if (deal.pipelineId !== pipeline?.id) return false;
      if (owner === 'meus' && deal.ownerAuthUid !== data.boot.me.authUid) return false;
      if (owner === 'sem' && deal.ownerAuthUid) return false;
      if (!text) return true;
      const contact = contacts.get(deal.contactId);
      return [deal.title, deal.productName, contact?.name, contact?.phone].some(value => value?.toLowerCase().includes(text));
    });
  }, [data.deals, pipeline?.id, owner, search, contacts, data.boot.me.authUid]);

  if (!pipeline) {
    return <p className="text-sm text-slate-500">Nenhum funil ativo. O dono pode criar um em Configurações.</p>;
  }

  const drop = async (stageId: string) => {
    const dealId = dragging;
    setDragging(null);
    setOverStage(null);
    if (!dealId) return;
    const deal = data.deals.find(item => item.id === dealId);
    const stage = pipeline.stages.find(item => item.id === stageId);
    if (!deal || !stage || (moved[deal.id] ?? deal.stageId) === stageId) return;
    if (stage.type === 'WON' || stage.type === 'LOST') {
      if (deal.status !== 'OPEN') return;
      setClosing({ deal, status: stage.type });
      return;
    }
    if (deal.status !== 'OPEN') {
      setError('Este card já está fechado. Abra o card e use "Reabrir" antes de mover.');
      return;
    }
    setError(null);
    setMoved(current => ({ ...current, [deal.id]: stageId }));
    try {
      await moveCrmDeal(deal.id, stageId);
      await actions.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setMoved(current => { const next = { ...current }; delete next[deal.id]; return next; });
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {activePipelines.length > 1 && (
          <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
            {activePipelines.map(item => (
              <button key={item.id} type="button" onClick={() => setPipelineId(item.id)} className={`rounded-md px-3 py-1.5 text-sm font-semibold ${item.id === pipeline.id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{item.name}</button>
            ))}
          </div>
        )}
        <select value={owner} onChange={event => setOwner(event.target.value as typeof owner)} className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm">
          <option value="todos">Todos os cards</option>
          <option value="meus">Só os meus</option>
          <option value="sem">Sem responsável</option>
        </select>
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input className={`${inputClass} pl-8`} value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar por cliente, produto ou telefone" />
        </div>
        <button type="button" className={primaryButton} onClick={() => actions.newDeal({ pipelineId: pipeline.id })}><Plus className="h-4 w-4" />Novo card</button>
      </div>
      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

      <div className="flex min-h-[420px] flex-1 gap-3 overflow-x-auto pb-2">
        {pipeline.stages.map(stage => {
          const stageDeals = deals.filter(deal => (moved[deal.id] ?? deal.stageId) === stage.id)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          const total = stageDeals.reduce((sum, deal) => sum + ((deal.status === 'WON' ? deal.wonAmount : deal.value) ?? 0), 0);
          return (
            <div
              key={stage.id}
              onDragOver={event => { event.preventDefault(); setOverStage(stage.id); }}
              onDragLeave={() => setOverStage(current => (current === stage.id ? null : current))}
              onDrop={event => { event.preventDefault(); void drop(stage.id); }}
              className={`flex w-72 shrink-0 flex-col rounded-xl border bg-slate-100/70 ${overStage === stage.id ? 'border-blue-400 ring-2 ring-blue-200' : 'border-slate-200'}`}
            >
              <div className="rounded-t-xl border-t-4 bg-white px-3 py-2" style={{ borderTopColor: stage.color }}>
                <div className="flex items-center gap-2">
                  {stage.type === 'WON' && <Trophy className="h-4 w-4 text-emerald-600" />}
                  {stage.type === 'LOST' && <XCircle className="h-4 w-4 text-slate-500" />}
                  <p className="truncate text-sm font-bold text-slate-800">{stage.name}</p>
                  <span className="ml-auto rounded-full bg-slate-100 px-2 text-xs font-bold text-slate-600">{stageDeals.length}</span>
                </div>
                <p className="text-xs text-slate-500">{brl(total)}</p>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto p-2">
                {stageDeals.map(deal => {
                  const contact = contacts.get(deal.contactId);
                  const days = daysSince(deal.stageEnteredAt);
                  return (
                    <div
                      key={deal.id}
                      draggable
                      onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; setDragging(deal.id); }}
                      onDragEnd={() => { setDragging(null); setOverStage(null); }}
                      onClick={() => actions.openDeal(deal.id)}
                      className={`cursor-pointer rounded-lg border border-slate-200 bg-white p-2.5 shadow-sm hover:border-blue-300 ${dragging === deal.id ? 'opacity-50' : ''}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold leading-tight text-slate-800">{contact?.name ?? 'Contato'}</p>
                        {(deal.status === 'WON' ? deal.wonAmount : deal.value) ? (
                          <span className="shrink-0 text-xs font-bold text-slate-700">{brl(deal.status === 'WON' ? deal.wonAmount : deal.value)}</span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{deal.title}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5">{CRM_DEAL_TYPE_LABELS[deal.dealType]}</span>
                        {data.boot.stores.length > 1 && <span className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5"><Store className="h-3 w-3" />{stores.get(deal.unitId) ?? deal.unitId}</span>}
                        {deal.status === 'OPEN' && <span className={days >= 3 ? 'font-semibold text-amber-600' : ''}>{days === 0 ? 'hoje' : `${days} d na etapa`}</span>}
                        {deal.status === 'WON' && deal.wonBy === 'PDV' && <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700">Venda no PDV</span>}
                        {deal.status === 'LOST' && deal.lostReason && <span className="truncate">{deal.lostReason}</span>}
                      </div>
                      <p className="mt-1 text-[11px] font-semibold text-slate-500">{deal.ownerName ?? <span className="text-amber-600">Sem responsável</span>}</p>
                    </div>
                  );
                })}
                {stageDeals.length === 0 && <p className="px-1 py-4 text-center text-xs text-slate-400">Arraste um card para cá</p>}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-slate-500">Cards ganhos ou perdidos ficam aqui por 60 dias. Quando o cliente compra no PDV com o CPF, o card mais recente dele vai sozinho para Ganho com o valor da venda.</p>

      {closing && (
        <CrmCloseDealModal
          deal={closing.deal}
          status={closing.status}
          onClose={() => setClosing(null)}
          onDone={async () => { setClosing(null); await actions.reload(); }}
        />
      )}
    </div>
  );
}
