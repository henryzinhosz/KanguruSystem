import { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, Circle, MessageCircle, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  addCrmNote, brl, CRM_LIFECYCLE_COLORS, CRM_LIFECYCLE_LABELS, CRM_ORIGIN_LABELS, deleteCrmContact, deleteCrmTask,
  formatPhone, getCrmContactPurchases, lifecycleOf, listCrmActivities, setCrmTaskDone, whatsappLink,
  type CrmActivity, type CrmPurchase, type CrmTask,
} from '../../db/crm';
import type { CrmActions, CrmData } from './CrmView';
import CrmContactFormModal from './CrmContactFormModal';
import CrmTaskFormModal from './CrmTaskFormModal';
import CashbackPanel from '../CashbackPanel';
import { getCrmContactCashback, type CashbackSummary } from '../../db/cashback';
import { dangerButton, errorText, formatDate, formatDateTime, inputClass, primaryButton, secondaryButton } from './crmUi';

// Ficha do contato (painel na direita): dados, cards, tarefas, compras e linha do tempo.

const ACTIVITY_ICON: Record<CrmActivity['kind'], string> = {
  NOTE: '📝', CREATED: '➕', STAGE: '➡️', WON: '🏆', LOST: '✖️', REOPENED: '↩️', SALE: '🛒', TASK: '✅',
};

export default function CrmContactDrawer({ data, contactId, actions, onClose }: {
  data: CrmData;
  contactId: string;
  actions: CrmActions;
  onClose: () => void;
}) {
  const contact = data.contacts.find(item => item.id === contactId);
  const [tab, setTab] = useState<'cards' | 'tarefas' | 'compras' | 'cashback' | 'historico'>('cards');
  // null = migration 20261225 nao aplicada (aba escondida); linked false = sem cadastro de cliente.
  const [cashback, setCashback] = useState<(CashbackSummary & { linked: boolean }) | null>(null);
  const [activities, setActivities] = useState<CrmActivity[]>([]);
  const [purchases, setPurchases] = useState<CrmPurchase[] | null>(null);
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState(false);
  const [taskForm, setTaskForm] = useState<{ task: CrmTask | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDetails = useCallback(async () => {
    try {
      const [timeline, bought] = await Promise.all([listCrmActivities(contactId), getCrmContactPurchases(contactId)]);
      setActivities(timeline);
      setPurchases(bought);
      setCashback(await getCrmContactCashback(contactId).catch(() => null));
    } catch (err) {
      setError(errorText(err));
    }
  }, [contactId]);
  useEffect(() => { void loadDetails(); }, [loadDetails, data]);

  const stages = useMemo(() => {
    const map = new Map<string, { name: string; color: string; pipeline: string }>();
    data.boot.pipelines.forEach(pipeline => pipeline.stages.forEach(stage => map.set(stage.id, { name: stage.name, color: stage.color, pipeline: pipeline.name })));
    return map;
  }, [data.boot.pipelines]);

  if (!contact) {
    return null;
  }

  const deals = data.deals.filter(deal => deal.contactId === contact.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const tasks = data.tasks.filter(task => task.contactId === contact.id).sort((a, b) => Number(Boolean(a.doneAt)) - Number(Boolean(b.doneAt)) || a.dueAt.localeCompare(b.dueAt));
  const life = lifecycleOf(contact);
  const store = data.boot.stores.find(item => item.unitId === contact.unitId);

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
      await actions.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const saveNote = () => run(async () => {
    await addCrmNote(contact.id, null, note);
    setNote('');
    setTab('historico');
  });

  const remove = () => {
    if (!window.confirm(`Apagar o contato ${contact.name}? Os cards, tarefas e anotações dele também somem. As vendas do PDV não mudam.`)) return;
    void run(async () => { await deleteCrmContact(contact.id); onClose(); });
  };

  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-slate-900/30" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        <div className="border-b border-slate-200 px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-2 truncate text-lg font-bold text-slate-800">{contact.name}{contact.doNotContact && <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700"><Ban className="h-3 w-3" />Não contatar</span>}</h2>
              <p className="text-sm text-slate-600">{formatPhone(contact.phone)} · {CRM_ORIGIN_LABELS[contact.origin]}{store && data.boot.stores.length > 1 ? ` · ${store.name}` : ''}</p>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${CRM_LIFECYCLE_COLORS[life]}`}>{CRM_LIFECYCLE_LABELS[life]}</span>
                {contact.tags.map(tag => <span key={tag} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{tag}</span>)}
                {!contact.customerId && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700" title="Quando ele comprar no PDV com o CPF e este telefone, a ligação acontece sozinha">Ainda sem cadastro de cliente</span>}
              </div>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" aria-label="Fechar"><X className="h-5 w-5" /></button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {!contact.doNotContact && (
              <a href={whatsappLink(contact.phone)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700"><MessageCircle className="h-4 w-4" />WhatsApp</a>
            )}
            <button type="button" className={primaryButton} onClick={() => actions.newDeal({ contactId: contact.id })}><Plus className="h-4 w-4" />Novo card</button>
            <button type="button" className={secondaryButton} onClick={() => setTaskForm({ task: null })}><Plus className="h-4 w-4" />Tarefa</button>
            <button type="button" className={secondaryButton} onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />Editar</button>
            {data.boot.me.canManage && <button type="button" className={dangerButton} disabled={busy} onClick={remove}><Trash2 className="h-4 w-4" /></button>}
          </div>
          {contact.notes && <p className="mt-3 whitespace-pre-wrap rounded-lg bg-slate-50 p-2.5 text-sm text-slate-700">{contact.notes}</p>}
        </div>

        <div className="flex gap-1 border-b border-slate-200 px-3">
          {([['cards', `Cards (${deals.length})`], ['tarefas', `Tarefas (${tasks.filter(task => !task.doneAt).length})`], ['compras', `Compras (${contact.purchases})`], ...(cashback ? [['cashback', 'Cashback']] as const : []), ['historico', 'Histórico']] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)} className={`border-b-2 px-3 py-2 text-sm font-semibold ${tab === id ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>{label}</button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

          {tab === 'cards' && (
            <div className="space-y-2">
              {deals.map(deal => {
                const stage = stages.get(deal.stageId);
                return (
                  <button key={deal.id} type="button" onClick={() => actions.openDeal(deal.id)} className="w-full rounded-lg border border-slate-200 p-3 text-left hover:border-blue-300">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-slate-800">{deal.title}</p>
                      <span className="text-sm font-bold text-slate-700">{brl(deal.status === 'WON' ? deal.wonAmount : deal.value)}</span>
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                      <span className="inline-block h-2 w-2 rounded-full" style={{ background: stage?.color }} />
                      {stage?.pipeline} · {stage?.name}{deal.ownerName ? ` · ${deal.ownerName}` : ''}{deal.lostReason ? ` · ${deal.lostReason}` : ''}
                    </p>
                  </button>
                );
              })}
              {deals.length === 0 && <p className="text-sm text-slate-400">Nenhum card. Crie um quando ele pedir alguma coisa.</p>}
            </div>
          )}

          {tab === 'tarefas' && (
            <div className="space-y-2">
              {tasks.map(task => {
                const late = !task.doneAt && new Date(task.dueAt).getTime() < Date.now();
                return (
                  <div key={task.id} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2.5">
                    <button type="button" disabled={busy} onClick={() => void run(() => setCrmTaskDone(task.id, !task.doneAt))} className="mt-0.5 text-slate-400 hover:text-emerald-600" aria-label="Feita">
                      {task.doneAt ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <Circle className="h-5 w-5" />}
                    </button>
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setTaskForm({ task })}>
                      <p className={`text-sm font-semibold ${task.doneAt ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{task.title}</p>
                      <p className={`text-xs ${late ? 'font-semibold text-rose-600' : 'text-slate-500'}`}>{formatDateTime(task.dueAt)}{task.assigneeName ? ` · ${task.assigneeName}` : ''}</p>
                    </button>
                    <button type="button" disabled={busy} onClick={() => void run(() => deleteCrmTask(task.id))} className="text-slate-300 hover:text-rose-600" aria-label="Apagar"><Trash2 className="h-4 w-4" /></button>
                  </div>
                );
              })}
              {tasks.length === 0 && <p className="text-sm text-slate-400">Nenhuma tarefa.</p>}
            </div>
          )}

          {tab === 'cashback' && cashback && (
            cashback.linked
              ? <CashbackPanel summary={cashback} compact />
              : <p className="text-sm text-slate-500">Este contato ainda não tem cadastro de cliente (CPF/CNPJ). O cashback aparece depois da primeira compra identificada no PDV.</p>
          )}

          {tab === 'compras' && (
            <div className="space-y-2">
              {purchases === null && <p className="text-sm text-slate-400">Carregando...</p>}
              {purchases?.map(purchase => (
                <div key={purchase.saleId} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold text-slate-800">{formatDate(purchase.date)}</p>
                    <span className="text-sm font-bold text-slate-700">{brl(purchase.total)}</span>
                  </div>
                  <p className="text-xs text-slate-500">{(purchase.items ?? []).map(item => `${item.quantity > 1 ? `${item.quantity}x ` : ''}${item.name}`).join(', ')}{purchase.sellerName ? ` · vendedor ${purchase.sellerName}` : ''}</p>
                </div>
              ))}
              {purchases && purchases.length === 0 && (
                <p className="text-sm text-slate-400">{contact.customerId ? 'Nenhuma compra concluída.' : 'As compras aparecem quando ele comprar no PDV com o CPF (o cadastro de cliente precisa ter este mesmo telefone).'}</p>
              )}
            </div>
          )}

          {tab === 'historico' && (
            <ol className="space-y-2.5">
              {activities.map(activity => (
                <li key={activity.id} className="flex gap-2 text-sm">
                  <span className="w-5 shrink-0 text-center">{ACTIVITY_ICON[activity.kind]}</span>
                  <div className="min-w-0">
                    <p className="whitespace-pre-wrap text-slate-700">{activity.text}</p>
                    <p className="text-xs text-slate-400">{formatDateTime(activity.createdAt)}{activity.actorName ? ` · ${activity.actorName}` : ''}</p>
                  </div>
                </li>
              ))}
              {activities.length === 0 && <p className="text-sm text-slate-400">Nada registrado ainda.</p>}
            </ol>
          )}
        </div>

        <div className="border-t border-slate-200 p-3">
          <div className="flex gap-2">
            <textarea className={`${inputClass} min-h-[42px]`} rows={1} value={note} onChange={event => setNote(event.target.value)} placeholder="Escrever uma anotação (ex.: quer o controle preto)" />
            <button type="button" className={primaryButton} disabled={busy || !note.trim()} onClick={() => void saveNote()}>Anotar</button>
          </div>
        </div>
      </aside>

      {editing && (
        <CrmContactFormModal
          contact={contact}
          stores={data.boot.stores}
          defaultUnitId={contact.unitId}
          onClose={() => setEditing(false)}
          onSaved={async () => { setEditing(false); await actions.reload(); }}
        />
      )}
      {taskForm && (
        <CrmTaskFormModal
          task={taskForm.task}
          contactId={contact.id}
          dealId={taskForm.task?.dealId ?? null}
          team={data.boot.team}
          myAuthUid={data.boot.me.authUid}
          onClose={() => setTaskForm(null)}
          onSaved={async () => { setTaskForm(null); await actions.reload(); }}
        />
      )}
    </div>
  );
}
