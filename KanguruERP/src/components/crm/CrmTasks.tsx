import { useMemo, useState } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { setCrmTaskDone, type CrmTask } from '../../db/crm';
import type { CrmActions, CrmData } from './CrmView';
import { endOfToday } from './CrmView';
import { errorText, formatDateTime } from './crmUi';

// Tarefas de todos os contatos: atrasadas, hoje, proximas e feitas (30 dias).

export default function CrmTasks({ data, actions }: { data: CrmData; actions: CrmActions }) {
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const contacts = useMemo(() => new Map(data.contacts.map(contact => [contact.id, contact.name])), [data.contacts]);

  const groups = useMemo(() => {
    const now = Date.now();
    const today = endOfToday();
    const list = data.tasks.filter(task => !mine || task.assigneeAuthUid === data.boot.me.authUid);
    const open = list.filter(task => !task.doneAt).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    return [
      { title: 'Atrasadas', tone: 'text-rose-600', items: open.filter(task => new Date(task.dueAt).getTime() < now) },
      { title: 'Hoje', tone: 'text-blue-700', items: open.filter(task => { const time = new Date(task.dueAt).getTime(); return time >= now && time <= today; }) },
      { title: 'Próximas', tone: 'text-slate-700', items: open.filter(task => new Date(task.dueAt).getTime() > today) },
      { title: 'Feitas (últimos 30 dias)', tone: 'text-slate-400', items: list.filter(task => task.doneAt).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')) },
    ];
  }, [data.tasks, mine, data.boot.me.authUid]);

  const toggle = async (task: CrmTask) => {
    setBusy(task.id);
    setError(null);
    try {
      await setCrmTaskDone(task.id, !task.doneAt);
      await actions.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold text-slate-800">Tarefas</h1>
        <label className="flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={mine} onChange={event => setMine(event.target.checked)} />Só as minhas</label>
        <p className="w-full text-xs text-slate-500">Para criar uma tarefa, abra a ficha do contato e clique em "Tarefa".</p>
      </div>
      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}
      {groups.map(group => (
        <section key={group.title}>
          <h2 className={`mb-2 text-sm font-bold ${group.tone}`}>{group.title} ({group.items.length})</h2>
          <div className="space-y-2">
            {group.items.map(task => (
              <div key={task.id} className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-3">
                <button type="button" disabled={busy === task.id} onClick={() => void toggle(task)} className="mt-0.5 text-slate-400 hover:text-emerald-600" aria-label="Feita">
                  {task.doneAt ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <Circle className="h-5 w-5" />}
                </button>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => actions.openContact(task.contactId)}>
                  <p className={`text-sm font-semibold ${task.doneAt ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{task.title}</p>
                  <p className="text-xs text-slate-500">{contacts.get(task.contactId) ?? 'Contato'} · {formatDateTime(task.dueAt)}{task.assigneeName ? ` · ${task.assigneeName}` : ''}</p>
                </button>
              </div>
            ))}
            {group.items.length === 0 && <p className="text-sm text-slate-400">Nada aqui.</p>}
          </div>
        </section>
      ))}
    </div>
  );
}
