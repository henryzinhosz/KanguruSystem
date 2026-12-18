import { useMemo, useState } from 'react';
import { Ban, Plus, Search } from 'lucide-react';
import {
  brl, CRM_LIFECYCLE_COLORS, CRM_LIFECYCLE_LABELS, CRM_ORIGIN_LABELS, formatPhone, lifecycleOf,
  type CrmLifecycle, type CrmOrigin,
} from '../../db/crm';
import type { CrmActions, CrmData } from './CrmView';
import CrmContactFormModal from './CrmContactFormModal';
import { formatDate, inputClass, primaryButton } from './crmUi';

// Clientes do CRM: busca, ciclo de vida, origem e etiquetas.

export default function CrmContacts({ data, actions, defaultUnitId }: { data: CrmData; actions: CrmActions; defaultUnitId: string }) {
  const [search, setSearch] = useState('');
  const [lifecycle, setLifecycle] = useState<CrmLifecycle | ''>('');
  const [origin, setOrigin] = useState<CrmOrigin | ''>('');
  const [tag, setTag] = useState('');
  const [creating, setCreating] = useState(false);

  const openByContact = useMemo(() => {
    const map = new Map<string, number>();
    data.deals.forEach(deal => { if (deal.status === 'OPEN') map.set(deal.contactId, (map.get(deal.contactId) ?? 0) + 1); });
    return map;
  }, [data.deals]);
  const allTags = useMemo(() => [...new Set(data.contacts.flatMap(contact => contact.tags))].sort(), [data.contacts]);
  const stores = useMemo(() => new Map(data.boot.stores.map(store => [store.unitId, store.name])), [data.boot.stores]);

  const rows = useMemo(() => {
    const text = search.trim().toLowerCase();
    const digits = text.replace(/\D/g, '');
    return data.contacts
      .map(contact => ({ contact, life: lifecycleOf(contact) }))
      .filter(({ contact, life }) => {
        if (lifecycle && life !== lifecycle) return false;
        if (origin && contact.origin !== origin) return false;
        if (tag && !contact.tags.includes(tag)) return false;
        if (!text) return true;
        return contact.name.toLowerCase().includes(text) || (digits.length >= 3 && contact.phone.includes(digits)) || contact.tags.some(item => item.includes(text));
      });
  }, [data.contacts, search, lifecycle, origin, tag]);

  const counts = useMemo(() => {
    const result: Record<CrmLifecycle, number> = { NOVO: 0, FRIO: 0, ATIVO: 0, SUMINDO: 0, INATIVO: 0 };
    data.contacts.forEach(contact => { result[lifecycleOf(contact)] += 1; });
    return result;
  }, [data.contacts]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-xl font-bold text-slate-800">Clientes</h1>
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input className={`${inputClass} pl-8`} value={search} onChange={event => setSearch(event.target.value)} placeholder="Nome, telefone ou etiqueta" />
        </div>
        <select className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm" value={origin} onChange={event => setOrigin(event.target.value as CrmOrigin | '')}>
          <option value="">Todas as origens</option>
          {(Object.keys(CRM_ORIGIN_LABELS) as CrmOrigin[]).map(item => <option key={item} value={item}>{CRM_ORIGIN_LABELS[item]}</option>)}
        </select>
        {allTags.length > 0 && (
          <select className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm" value={tag} onChange={event => setTag(event.target.value)}>
            <option value="">Todas as etiquetas</option>
            {allTags.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        )}
        <button type="button" className={primaryButton} onClick={() => setCreating(true)}><Plus className="h-4 w-4" />Novo contato</button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => setLifecycle('')} className={`rounded-full border px-3 py-1 text-xs font-semibold ${!lifecycle ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600'}`}>Todos ({data.contacts.length})</button>
        {(Object.keys(CRM_LIFECYCLE_LABELS) as CrmLifecycle[]).map(item => (
          <button key={item} type="button" onClick={() => setLifecycle(item)} className={`rounded-full border px-3 py-1 text-xs font-semibold ${lifecycle === item ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600'}`}>
            {CRM_LIFECYCLE_LABELS[item]} ({counts[item]})
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-500">Lead novo: cadastrado há até 30 dias sem compra · Lead frio: mais de 30 dias sem compra · Ativo: comprou nos últimos 90 dias · Sumindo: 91 a 180 dias · Inativo: mais de 180 dias. As compras contam quando o cliente compra no PDV com o CPF (o contato se liga ao cadastro pelo telefone).</p>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="p-3">Contato</th>
              <th className="p-3">Situação</th>
              <th className="p-3">Origem</th>
              <th className="p-3">Compras</th>
              <th className="p-3">Última compra</th>
              <th className="p-3">Cards abertos</th>
              {data.boot.stores.length > 1 && <th className="p-3">Loja</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(({ contact, life }) => (
              <tr key={contact.id} onClick={() => actions.openContact(contact.id)} className="cursor-pointer hover:bg-blue-50/40">
                <td className="p-3">
                  <p className="flex items-center gap-1.5 font-semibold text-slate-800">{contact.name}{contact.doNotContact && <Ban className="h-3.5 w-3.5 text-rose-500" aria-label="Não contatar" />}</p>
                  <p className="text-xs text-slate-500">{formatPhone(contact.phone)}{contact.tags.length ? ` · ${contact.tags.join(', ')}` : ''}</p>
                </td>
                <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${CRM_LIFECYCLE_COLORS[life]}`}>{CRM_LIFECYCLE_LABELS[life]}</span></td>
                <td className="p-3 text-slate-600">{CRM_ORIGIN_LABELS[contact.origin]}</td>
                <td className="p-3 text-slate-700">{contact.purchases ? `${contact.purchases} · ${brl(contact.purchasesAmount)}` : '—'}</td>
                <td className="p-3 text-slate-600">{formatDate(contact.lastPurchaseAt)}</td>
                <td className="p-3 text-slate-600">{openByContact.get(contact.id) ?? 0}</td>
                {data.boot.stores.length > 1 && <td className="p-3 text-slate-600">{stores.get(contact.unitId) ?? contact.unitId}</td>}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={7} className="p-6 text-center text-sm text-slate-400">Nenhum contato encontrado.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {creating && (
        <CrmContactFormModal
          contact={null}
          stores={data.boot.stores}
          defaultUnitId={defaultUnitId}
          onClose={() => setCreating(false)}
          onSaved={async id => { setCreating(false); await actions.reload(); actions.openContact(id); }}
        />
      )}
    </div>
  );
}
