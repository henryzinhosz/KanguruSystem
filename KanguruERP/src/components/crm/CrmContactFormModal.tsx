import { useState } from 'react';
import { CRM_ORIGIN_LABELS, saveCrmContact, type CrmContact, type CrmOrigin, type CrmStore } from '../../db/crm';
import { ErrorBox, Modal, errorText, inputClass, labelClass, primaryButton, secondaryButton } from './crmUi';

// Criar ou editar contato: nome + WhatsApp bastam. CPF fica no cadastro de clientes do PDV/ERP;
// o banco liga os dois sozinho pelo telefone.

export default function CrmContactFormModal({ contact, stores, defaultUnitId, onClose, onSaved }: {
  contact: CrmContact | null;
  stores: CrmStore[];
  defaultUnitId: string;
  onClose: () => void;
  onSaved: (id: string) => Promise<void> | void;
}) {
  const [form, setForm] = useState({
    unitId: contact?.unitId ?? defaultUnitId ?? stores[0]?.unitId ?? '',
    name: contact?.name ?? '',
    phone: contact?.phone ? contact.phone.replace(/^55(?=\d{10,11}$)/, '') : '',
    origin: (contact?.origin ?? 'PORTA') as CrmOrigin,
    tags: (contact?.tags ?? []).join(', '),
    notes: contact?.notes ?? '',
    doNotContact: contact?.doNotContact ?? false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const id = await saveCrmContact(contact?.id ?? null, {
        unitId: form.unitId,
        name: form.name,
        phone: form.phone,
        origin: form.origin,
        tags: form.tags.split(',').map(tag => tag.trim()).filter(Boolean),
        notes: form.notes,
        doNotContact: form.doNotContact,
      });
      await onSaved(id);
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={contact ? 'Editar contato' : 'Novo contato'}
      onClose={onClose}
      footer={<>
        <button type="button" className={secondaryButton} onClick={onClose}>Cancelar</button>
        <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </>}
    >
      <ErrorBox message={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={labelClass}>Nome</label>
          <input className={inputClass} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} autoFocus />
        </div>
        <div>
          <label className={labelClass}>WhatsApp (com DDD)</label>
          <input className={inputClass} value={form.phone} inputMode="tel" onChange={event => setForm({ ...form, phone: event.target.value })} placeholder="(21) 99999-0000" />
        </div>
        <div>
          <label className={labelClass}>Como chegou</label>
          <select className={inputClass} value={form.origin} onChange={event => setForm({ ...form, origin: event.target.value as CrmOrigin })}>
            {(Object.keys(CRM_ORIGIN_LABELS) as CrmOrigin[]).map(origin => <option key={origin} value={origin}>{CRM_ORIGIN_LABELS[origin]}</option>)}
          </select>
        </div>
        {stores.length > 1 && (
          <div className="sm:col-span-2">
            <label className={labelClass}>Loja</label>
            <select className={inputClass} value={form.unitId} onChange={event => setForm({ ...form, unitId: event.target.value })}>
              {stores.map(store => <option key={store.unitId} value={store.unitId}>{store.name}</option>)}
            </select>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className={labelClass}>Etiquetas (separe por vírgula)</label>
          <input className={inputClass} value={form.tags} onChange={event => setForm({ ...form, tags: event.target.value })} placeholder="ps5, pc gamer, natal" />
        </div>
        <div className="sm:col-span-2">
          <label className={labelClass}>Observações</label>
          <textarea className={inputClass} rows={3} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
          <input type="checkbox" checked={form.doNotContact} onChange={event => setForm({ ...form, doNotContact: event.target.checked })} />
          Não contatar (o cliente pediu para não receber mensagens)
        </label>
      </div>
    </Modal>
  );
}
