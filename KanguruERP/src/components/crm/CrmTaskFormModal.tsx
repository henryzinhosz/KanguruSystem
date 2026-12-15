import { useState } from 'react';
import { saveCrmTask, type CrmMember, type CrmTask } from '../../db/crm';
import { ErrorBox, Modal, errorText, inputClass, labelClass, primaryButton, secondaryButton, toLocalInput } from './crmUi';

// Tarefa de retorno (ligar, mandar foto, avisar que chegou...).

const QUICK = [
  { label: 'Em 30 min', minutes: 30 },
  { label: 'Amanhã 10h', tomorrowAt: 10 },
  { label: 'Em 7 dias', days: 7 },
];

export default function CrmTaskFormModal({ task, contactId, dealId, team, myAuthUid, onClose, onSaved }: {
  task: CrmTask | null;
  contactId: string;
  dealId: string | null;
  team: CrmMember[];
  myAuthUid: string;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [dueAt, setDueAt] = useState(toLocalInput(task ? new Date(task.dueAt) : new Date(Date.now() + 24 * 3_600_000)));
  const [assignee, setAssignee] = useState(task?.assigneeAuthUid ?? myAuthUid);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const quick = (item: (typeof QUICK)[number]) => {
    const date = new Date();
    if (item.minutes) date.setMinutes(date.getMinutes() + item.minutes);
    if (item.days) date.setDate(date.getDate() + item.days);
    if (item.tomorrowAt) { date.setDate(date.getDate() + 1); date.setHours(item.tomorrowAt, 0, 0, 0); }
    setDueAt(toLocalInput(date));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const date = new Date(dueAt);
      if (Number.isNaN(date.getTime())) throw new Error('Escolha o dia e a hora');
      await saveCrmTask(task?.id ?? null, { contactId, dealId, title, dueAt: date.toISOString(), assigneeAuthUid: assignee || null });
      await onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={task ? 'Editar tarefa' : 'Nova tarefa'}
      onClose={onClose}
      footer={<>
        <button type="button" className={secondaryButton} onClick={onClose}>Cancelar</button>
        <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </>}
    >
      <ErrorBox message={error} />
      <div className="space-y-3">
        <div>
          <label className={labelClass}>O que fazer</label>
          <input className={inputClass} value={title} onChange={event => setTitle(event.target.value)} placeholder="Ex.: mandar foto do PS5 usado" autoFocus />
        </div>
        <div>
          <label className={labelClass}>Quando</label>
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {QUICK.map(item => <button key={item.label} type="button" onClick={() => quick(item)} className="rounded-full border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">{item.label}</button>)}
          </div>
          <input type="datetime-local" className={inputClass} value={dueAt} onChange={event => setDueAt(event.target.value)} />
        </div>
        <div>
          <label className={labelClass}>Responsável</label>
          <select className={inputClass} value={assignee} onChange={event => setAssignee(event.target.value)}>
            <option value="">Ninguém</option>
            {team.map(member => <option key={member.authUid} value={member.authUid}>{member.name}</option>)}
          </select>
        </div>
      </div>
    </Modal>
  );
}
