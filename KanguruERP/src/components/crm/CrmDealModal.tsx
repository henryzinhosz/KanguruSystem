import { useEffect, useMemo, useState } from 'react';
import { RotateCcw, Search, Trophy, UserRound, XCircle } from 'lucide-react';
import ValueInput from '../ValueInput';
import {
  brl, closeCrmDeal, CRM_DEAL_TYPE_LABELS, CRM_ORIGIN_LABELS, formatPhone, saveCrmContact, saveCrmDeal, searchCrmProducts,
  type CrmDealType, type CrmOrigin, type CrmProduct,
} from '../../db/crm';
import type { CrmData } from './CrmView';
import CrmCloseDealModal from './CrmCloseDealModal';
import { ErrorBox, Modal, errorText, formatDateTime, inputClass, labelClass, primaryButton, secondaryButton } from './crmUi';

// Criar ou editar um card. Card novo pode criar o contato na hora (nome + WhatsApp).

export default function CrmDealModal({ data, dealId, preset, defaultUnitId, onClose, onSaved, onOpenContact }: {
  data: CrmData;
  dealId: string | null;
  preset?: { contactId?: string; stageId?: string; pipelineId?: string };
  defaultUnitId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onOpenContact: (contactId: string) => void;
}) {
  const deal = dealId ? data.deals.find(item => item.id === dealId) ?? null : null;
  const activePipelines = data.boot.pipelines.filter(pipeline => pipeline.isActive);
  const [contactId, setContactId] = useState(deal?.contactId ?? preset?.contactId ?? '');
  const [newContact, setNewContact] = useState({ name: '', phone: '', origin: 'PORTA' as CrmOrigin, unitId: defaultUnitId || data.boot.stores[0]?.unitId || '' });
  const [contactSearch, setContactSearch] = useState('');
  const [pipelineId, setPipelineId] = useState(deal?.pipelineId ?? preset?.pipelineId ?? activePipelines[0]?.id ?? '');
  const [stageId, setStageId] = useState(deal?.stageId ?? preset?.stageId ?? '');
  const [title, setTitle] = useState(deal?.title ?? '');
  const [dealType, setDealType] = useState<CrmDealType>(deal?.dealType ?? 'LOJA');
  const [product, setProduct] = useState<{ id: string | null; name: string | null }>({ id: deal?.productId ?? null, name: deal?.productName ?? null });
  const [productQuery, setProductQuery] = useState('');
  const [productResults, setProductResults] = useState<CrmProduct[]>([]);
  const [value, setValue] = useState<number | null>(deal?.value ?? null);
  const [owner, setOwner] = useState(deal ? deal.ownerAuthUid ?? '' : data.boot.me.authUid);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState<'WON' | 'LOST' | null>(null);

  const pipeline = data.boot.pipelines.find(item => item.id === pipelineId);
  const openStages = (pipeline?.stages ?? []).filter(stage => stage.type === 'OPEN' || stage.type === 'QUEUE');
  const contact = data.contacts.find(item => item.id === contactId) ?? null;

  const contactMatches = useMemo(() => {
    const text = contactSearch.trim().toLowerCase();
    if (text.length < 2) return [];
    const digits = text.replace(/\D/g, '');
    return data.contacts.filter(item => item.name.toLowerCase().includes(text) || (digits.length >= 3 && item.phone.includes(digits))).slice(0, 6);
  }, [contactSearch, data.contacts]);

  // Busca de produto (sem custo) com uma pequena espera entre as letras.
  useEffect(() => {
    const text = productQuery.trim();
    if (text.length < 2) { setProductResults([]); return; }
    const timer = window.setTimeout(() => {
      searchCrmProducts(text).then(setProductResults).catch(() => setProductResults([]));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [productQuery]);

  const pickProduct = (item: CrmProduct) => {
    setProduct({ id: item.id, name: item.name });
    setProductQuery('');
    setProductResults([]);
    if (!title.trim()) setTitle(item.name);
    if (value === null) setValue(item.price);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      let targetContact = contactId;
      if (!deal && !targetContact) {
        if (!newContact.name.trim() || !newContact.phone.trim()) throw new Error('Escolha um contato ou preencha nome e WhatsApp do novo contato');
        targetContact = await saveCrmContact(null, { ...newContact, tags: [], notes: '', doNotContact: false });
        setContactId(targetContact);
      }
      await saveCrmDeal(deal?.id ?? null, {
        contactId: targetContact,
        pipelineId,
        stageId: deal ? null : stageId || null,
        title: title.trim() || product.name || '',
        dealType,
        productId: product.id,
        productName: product.name,
        value,
        ownerAuthUid: owner || null,
      });
      await onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const reopen = async () => {
    setSaving(true);
    setError(null);
    try {
      await closeCrmDeal(deal!.id, 'OPEN');
      await onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      wide
      title={deal ? 'Card' : 'Novo card'}
      onClose={onClose}
      footer={<>
        {deal?.status === 'OPEN' && (
          <>
            <button type="button" className="mr-auto inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700" onClick={() => setClosing('WON')}><Trophy className="h-4 w-4" />Ganho</button>
            <button type="button" className={secondaryButton} onClick={() => setClosing('LOST')}><XCircle className="h-4 w-4" />Perdido</button>
          </>
        )}
        {deal && deal.status !== 'OPEN' && (
          <button type="button" className={`${secondaryButton} mr-auto`} disabled={saving} onClick={reopen}><RotateCcw className="h-4 w-4" />Reabrir</button>
        )}
        <button type="button" className={secondaryButton} onClick={onClose}>Fechar</button>
        <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </>}
    >
      <ErrorBox message={error} />
      {deal && deal.status !== 'OPEN' && (
        <div className={`mb-3 rounded-lg px-3 py-2 text-sm ${deal.status === 'WON' ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
          {deal.status === 'WON'
            ? `Ganho em ${formatDateTime(deal.closedAt)}: ${brl(deal.wonAmount)}${deal.wonBy === 'PDV' ? ' (venda registrada no PDV)' : ' (marcado à mão)'}`
            : `Perdido em ${formatDateTime(deal.closedAt)}: ${deal.lostReason ?? ''}`}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Contato</p>
          {contact ? (
            <div className="flex items-center gap-3 rounded-lg border border-slate-200 p-3">
              <UserRound className="h-8 w-8 rounded-full bg-slate-100 p-1.5 text-slate-500" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-slate-800">{contact.name}</p>
                <p className="text-xs text-slate-500">{formatPhone(contact.phone)}</p>
              </div>
              {deal ? (
                <button type="button" className="text-xs font-semibold text-blue-600 hover:underline" onClick={() => onOpenContact(contact.id)}>Abrir ficha</button>
              ) : (
                <button type="button" className="text-xs font-semibold text-blue-600 hover:underline" onClick={() => setContactId('')}>Trocar</button>
              )}
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                <input className={`${inputClass} pl-8`} value={contactSearch} onChange={event => setContactSearch(event.target.value)} placeholder="Buscar contato por nome ou telefone" />
              </div>
              {contactMatches.map(item => (
                <button key={item.id} type="button" onClick={() => { setContactId(item.id); setContactSearch(''); }} className="block w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-sm hover:border-blue-300">
                  <span className="font-semibold text-slate-800">{item.name}</span> <span className="text-slate-500">{formatPhone(item.phone)}</span>
                </button>
              ))}
              <div className="rounded-lg border border-dashed border-slate-300 p-3">
                <p className="mb-2 text-xs font-semibold text-slate-600">Ou cadastre um contato novo</p>
                <div className="grid gap-2">
                  <input className={inputClass} value={newContact.name} onChange={event => setNewContact({ ...newContact, name: event.target.value })} placeholder="Nome" />
                  <input className={inputClass} value={newContact.phone} inputMode="tel" onChange={event => setNewContact({ ...newContact, phone: event.target.value })} placeholder="WhatsApp com DDD" />
                  <div className="grid grid-cols-2 gap-2">
                    <select className={inputClass} value={newContact.origin} onChange={event => setNewContact({ ...newContact, origin: event.target.value as CrmOrigin })}>
                      {(Object.keys(CRM_ORIGIN_LABELS) as CrmOrigin[]).map(origin => <option key={origin} value={origin}>{CRM_ORIGIN_LABELS[origin]}</option>)}
                    </select>
                    {data.boot.stores.length > 1 ? (
                      <select className={inputClass} value={newContact.unitId} onChange={event => setNewContact({ ...newContact, unitId: event.target.value })}>
                        {data.boot.stores.map(store => <option key={store.unitId} value={store.unitId}>{store.name}</option>)}
                      </select>
                    ) : <span />}
                  </div>
                </div>
              </div>
            </>
          )}

          {!deal && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelClass}>Funil</label>
                <select className={inputClass} value={pipelineId} onChange={event => { setPipelineId(event.target.value); setStageId(''); }}>
                  {activePipelines.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass}>Etapa</label>
                <select className={inputClass} value={stageId || openStages[0]?.id || ''} onChange={event => setStageId(event.target.value)}>
                  {openStages.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
                </select>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">O que ele quer</p>
          <div>
            <label className={labelClass}>Produto do estoque (opcional)</label>
            {product.name ? (
              <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <span className="truncate font-semibold text-slate-800">{product.name}</span>
                <button type="button" className="text-xs font-semibold text-blue-600 hover:underline" onClick={() => setProduct({ id: null, name: null })}>Tirar</button>
              </div>
            ) : (
              <>
                <input className={inputClass} value={productQuery} onChange={event => setProductQuery(event.target.value)} placeholder="Buscar por nome ou código" />
                {productResults.length > 0 && (
                  <div className="mt-1 max-h-48 overflow-y-auto rounded-lg border border-slate-200">
                    {productResults.map(item => (
                      <button key={item.id} type="button" onClick={() => pickProduct(item)} className="flex w-full items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-blue-50">
                        <span className="truncate">{item.name}</span>
                        <span className="shrink-0 text-xs text-slate-500">{brl(item.price)} · {item.stock > 0 ? `${item.stock} em estoque` : <span className="font-semibold text-rose-600">sem estoque</span>}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div>
            <label className={labelClass}>Título do card</label>
            <input className={inputClass} value={title} onChange={event => setTitle(event.target.value)} placeholder="Ex.: PS5 Slim digital em 10x" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelClass}>Tipo</label>
              <select className={inputClass} value={dealType} onChange={event => setDealType(event.target.value as CrmDealType)}>
                {(Object.keys(CRM_DEAL_TYPE_LABELS) as CrmDealType[]).map(item => <option key={item} value={item}>{CRM_DEAL_TYPE_LABELS[item]}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass}>Valor previsto (R$)</label>
              <ValueInput className={inputClass} value={value} onValueChange={setValue} placeholder="0,00" />
            </div>
          </div>
          <div>
            <label className={labelClass}>Responsável</label>
            <select className={inputClass} value={owner} onChange={event => setOwner(event.target.value)}>
              <option value="">Sem responsável</option>
              {data.boot.team.map(member => <option key={member.authUid} value={member.authUid}>{member.name}</option>)}
            </select>
          </div>
        </div>
      </div>

      {closing && deal && (
        <CrmCloseDealModal
          deal={{ ...deal, value }}
          status={closing}
          onClose={() => setClosing(null)}
          onDone={async () => { setClosing(null); await onSaved(); }}
        />
      )}
    </Modal>
  );
}
