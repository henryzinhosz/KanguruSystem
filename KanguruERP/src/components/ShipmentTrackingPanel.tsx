import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Archive, ArchiveRestore, ChevronDown, ChevronUp, Copy, Loader2, Pencil, Plus, RefreshCw, Trash2, Truck, X } from 'lucide-react';
import type { StoreConfig, Supplier } from '../types';
import { listPurchaseOrders, type PurchaseOrder } from '../db/supplierCatalogs';
import {
  COURIERS, KIND_LABEL, deleteShipmentTracking, formatForecast, getTrackingConfigured, isProblem, listShipmentTrackings,
  refreshShipmentTracking, saveShipmentTracking, setShipmentTrackingArchived, statusInfo,
  type ShipmentKind, type ShipmentTracking,
} from '../db/shipmentTracking';

// Fornecedores › Rastreios: encomendas de fornecedor, envios para cliente e outros.
// Atualiza sozinho ~3x por dia (servidor) e pelo botao "Atualizar agora".

interface Props {
  storeConfigs: StoreConfig[];
  suppliers: Supplier[];
}

const TONE: Record<string, string> = {
  slate: 'bg-slate-100 text-slate-600',
  blue: 'bg-blue-50 text-blue-700',
  amber: 'bg-amber-50 text-amber-700',
  emerald: 'bg-emerald-50 text-emerald-700',
  rose: 'bg-rose-50 text-rose-700',
  violet: 'bg-violet-50 text-violet-700',
};

const DAY = 24 * 60 * 60 * 1000;
const dateTime = (value: string | null) => value ? new Date(value).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
const oldDelivered = (item: ShipmentTracking) => Boolean(item.deliveredAt && Date.now() - new Date(item.deliveredAt).getTime() > 30 * DAY);

const emptyForm = { unitId: '', code: '', courier: '', kind: 'COMPRA' as ShipmentKind, counterpart: '', purchaseOrderId: '', notes: '' };

export default function ShipmentTrackingPanel({ storeConfigs, suppliers }: Props) {
  const stores = storeConfigs.filter(store => store.unitId !== 'central');
  const storeName = (unitId: string) => stores.find(store => store.unitId === unitId)?.tradeName || unitId;
  const [items, setItems] = useState<ShipmentTracking[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [storeFilter, setStoreFilter] = useState('TODAS');
  const [kindFilter, setKindFilter] = useState<'TODOS' | ShipmentKind>('TODOS');
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    try {
      setItems(await listShipmentTrackings());
      setError('');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    void getTrackingConfigured().then(setConfigured);
    listPurchaseOrders().then(setOrders).catch(() => setOrders([]));
  }, [reload]);

  const supplierName = (id: string) => suppliers.find(supplier => supplier.id === id)?.name || 'Fornecedor';

  const active = items.filter(item => !item.archivedAt && !oldDelivered(item));
  const cards = [
    { label: 'Acompanhando', value: active.filter(item => !item.deliveredAt).length, tone: 'text-slate-900' },
    { label: 'Saiu para entrega / retirada', value: active.filter(item => ['OUT_FOR_DELIVERY', 'AVAILABLE_FOR_PICKUP'].includes(item.status)).length, tone: 'text-violet-700' },
    { label: 'Com problema', value: active.filter(item => isProblem(item.status)).length, tone: 'text-rose-700' },
    { label: 'Entregues (30 dias)', value: active.filter(item => item.deliveredAt).length, tone: 'text-emerald-700' },
  ];

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items
      .filter(item => showArchived ? (item.archivedAt || oldDelivered(item)) : (!item.archivedAt && !oldDelivered(item)))
      .filter(item => storeFilter === 'TODAS' || item.unitId === storeFilter)
      .filter(item => kindFilter === 'TODOS' || item.kind === kindFilter)
      .filter(item => !term || item.code.toLowerCase().includes(term) || item.counterpart.toLowerCase().includes(term) || item.notes.toLowerCase().includes(term))
      .sort((a, b) => Number(Boolean(a.deliveredAt)) - Number(Boolean(b.deliveredAt)) || Number(isProblem(b.status)) - Number(isProblem(a.status)) || b.createdAt.localeCompare(a.createdAt));
  }, [items, showArchived, storeFilter, kindFilter, search]);

  const openNew = () => {
    setEditingId(null);
    setForm({ ...emptyForm, unitId: storeFilter !== 'TODAS' ? storeFilter : stores[0]?.unitId || '' });
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (item: ShipmentTracking) => {
    setEditingId(item.id);
    setForm({ unitId: item.unitId, code: item.code, courier: item.courier || '', kind: item.kind, counterpart: item.counterpart, purchaseOrderId: item.purchaseOrderId || '', notes: item.notes });
    setFormError('');
    setFormOpen(true);
  };

  const submit = async () => {
    setFormError('');
    if (!form.unitId) { setFormError('Escolha a loja.'); return; }
    if (form.code.replace(/[^A-Za-z0-9-]/g, '').length < 4) { setFormError('Digite o código de rastreio.'); return; }
    setSaving(true);
    try {
      const id = await saveShipmentTracking(editingId, { ...form, purchaseOrderId: form.purchaseOrderId || null });
      setFormOpen(false);
      await reload();
      // Rastreio novo: ja consulta uma vez (se a chave estiver configurada).
      if (!editingId && configured) {
        setBusyId(id);
        try { await refreshShipmentTracking(id); } catch { /* a rodada automatica tenta de novo */ }
        setBusyId(null);
        await reload();
      }
    } catch (failure) {
      setFormError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const refresh = async (item: ShipmentTracking) => {
    setBusyId(item.id);
    setNotice('');
    setError('');
    try {
      const skipped = await refreshShipmentTracking(item.id);
      if (skipped) setNotice(`Rastreio ${item.code}: ${skipped}.`);
      await reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const archive = async (item: ShipmentTracking, archived: boolean) => {
    setBusyId(item.id);
    try {
      await setShipmentTrackingArchived(item.id, archived);
      await reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (item: ShipmentTracking) => {
    if (!window.confirm(`Excluir o rastreio ${item.code}?`)) return;
    setBusyId(item.id);
    try {
      await deleteShipmentTracking(item.id);
      await reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const ordersForStore = orders.filter(order => order.unitId === form.unitId && order.status !== 'CANCELADO');

  return (
    <div className="space-y-4 text-xs">
      {configured === false && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>O rastreio automático ainda não foi ligado (falta a chave da PacoteVício no servidor). Você já pode cadastrar os códigos; a situação começa a aparecer quando a chave for configurada.</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map(card => (
          <div key={card.label} className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[11px] font-semibold text-slate-500">{card.label}</p>
            <p className={`mt-1 text-xl font-bold ${card.tone}`}>{card.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 md:flex-row md:items-center">
        <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar por código, fornecedor/cliente ou observação..." className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-semibold outline-none focus:ring-1 focus:ring-blue-500" />
        {stores.length > 1 && (
          <select value={storeFilter} onChange={event => setStoreFilter(event.target.value)} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-semibold outline-none md:w-48">
            <option value="TODAS">Todas as lojas</option>
            {stores.map(store => <option key={store.unitId} value={store.unitId}>{store.tradeName}</option>)}
          </select>
        )}
        <select value={kindFilter} onChange={event => setKindFilter(event.target.value as 'TODOS' | ShipmentKind)} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-semibold outline-none md:w-48">
          <option value="TODOS">Todos os tipos</option>
          {(Object.keys(KIND_LABEL) as ShipmentKind[]).map(kind => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
        </select>
        <button type="button" onClick={openNew} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 font-bold text-white hover:bg-blue-700">
          <Plus className="h-4 w-4" />Novo rastreio
        </button>
      </div>

      <label className="flex items-center gap-1.5 px-1 font-semibold text-slate-600">
        <input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} />
        Mostrar arquivados e entregues há mais de 30 dias
      </label>

      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-600">{notice}</p>}

      {loading ? (
        <p className="flex items-center gap-2 p-4 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Carregando rastreios...</p>
      ) : visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-400">
          <Truck className="mx-auto mb-2 h-6 w-6" />
          {showArchived ? 'Nenhum rastreio arquivado.' : 'Nenhuma encomenda sendo acompanhada. Clique em "Novo rastreio".'}
        </div>
      ) : (
        <ul className="space-y-2">
          {visible.map(item => {
            const info = statusInfo(item.status);
            const last = item.events.length > 0 ? item.events[item.events.length - 1] : null;
            const forecast = formatForecast(item.estimatedDelivery);
            const order = item.purchaseOrderId ? orders.find(entry => entry.id === item.purchaseOrderId) : null;
            const open = expanded === item.id;
            return (
              <li key={item.id} className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${TONE[info.tone]}`}>{info.label}</span>
                      <button type="button" title="Copiar código" onClick={() => void navigator.clipboard?.writeText(item.code)} className="inline-flex items-center gap-1 font-mono text-sm font-bold text-slate-900 hover:text-blue-700">
                        {item.code}<Copy className="h-3 w-3" />
                      </button>
                      <span className="text-slate-400">{COURIERS.find(courier => courier.value === item.courier)?.label || item.courier || ''}{item.service ? ` · ${item.service}` : ''}</span>
                    </div>
                    <p className="text-slate-600">
                      <b>{KIND_LABEL[item.kind]}</b>{item.counterpart ? ` · ${item.counterpart}` : ''}{stores.length > 1 ? ` · ${storeName(item.unitId)}` : ''}
                      {order ? ` · Pedido nº ${order.orderNumber} (${supplierName(order.supplierId)})` : ''}
                    </p>
                    {last && (
                      <p className="text-slate-700">
                        {last.description}{last.location ? ` — ${last.location}` : ''} <span className="text-slate-400">({dateTime(last.at)})</span>
                      </p>
                    )}
                    {forecast && !item.deliveredAt && <p className="text-slate-500">Previsão de entrega: <b>{forecast}</b></p>}
                    {item.deliveredAt && <p className="font-semibold text-emerald-700">Entregue em {dateTime(item.deliveredAt)}</p>}
                    {item.lastError && <p className="text-amber-700">{item.lastError}</p>}
                    {item.notes && <p className="text-slate-500">Obs.: {item.notes}</p>}
                    <p className="text-[10px] text-slate-400">Última consulta: {dateTime(item.lastCheckedAt)} · cadastrado por {item.createdByName || '—'}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    {!item.archivedAt && !item.deliveredAt && (
                      <button type="button" disabled={busyId !== null} onClick={() => void refresh(item)} title="Atualizar agora" className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                        {busyId === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Atualizar
                      </button>
                    )}
                    <button type="button" onClick={() => openEdit(item)} title="Editar" className="rounded p-1.5 text-blue-700 hover:bg-blue-50"><Pencil className="h-3.5 w-3.5" /></button>
                    <button type="button" disabled={busyId !== null} onClick={() => void archive(item, !item.archivedAt)} title={item.archivedAt ? 'Desarquivar' : 'Arquivar'} className="rounded p-1.5 text-slate-600 hover:bg-slate-100">
                      {item.archivedAt ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                    </button>
                    <button type="button" disabled={busyId !== null} onClick={() => void remove(item)} title="Excluir" className="rounded p-1.5 text-rose-600 hover:bg-rose-50"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>

                {item.events.length > 0 && (
                  <button type="button" onClick={() => setExpanded(open ? null : item.id)} className="mt-2 inline-flex items-center gap-1 font-semibold text-blue-700">
                    {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    {open ? 'Esconder histórico' : `Ver histórico (${item.events.length})`}
                  </button>
                )}
                {open && (
                  <div className="mt-2 rounded-lg bg-slate-50 p-2">
                    <ol className="space-y-1.5">
                      {[...item.events].reverse().map((event, index) => (
                        <li key={`${event.at}-${index}`} className="border-l-2 border-slate-300 pl-2">
                          <p className="font-semibold text-slate-800">{event.description}</p>
                          <p className="text-[10px] text-slate-500">{dateTime(event.at)}{event.location ? ` · ${event.location}` : ''}</p>
                          {event.detail && <p className="text-[10px] text-slate-500">{event.detail}</p>}
                        </li>
                      ))}
                    </ol>
                    <p className="mt-2 text-[10px] text-slate-400">Rastreio por <a href="https://pacotevicio.dev" target="_blank" rel="noreferrer" className="underline">PacoteVício</a></p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-label="Rastreio">
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-900"><Truck className="h-4 w-4 text-blue-600" />{editingId ? 'Editar rastreio' : 'Novo rastreio'}</h3>
              <button type="button" onClick={() => setFormOpen(false)} aria-label="Fechar" className="rounded p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-3 px-5 py-4 text-xs">
              {formError && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-rose-700">{formError}</p>}
              <label className="block font-bold text-slate-700">Código de rastreio
                <input autoFocus value={form.code} onChange={event => setForm({ ...form, code: event.target.value.toUpperCase().replace(/\s/g, '') })} placeholder="Ex.: AA123456789BR" className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono outline-none" />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block font-bold text-slate-700">Transportadora
                  <select value={form.courier} onChange={event => setForm({ ...form, courier: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 outline-none">
                    {COURIERS.map(courier => <option key={courier.value} value={courier.value}>{courier.label}</option>)}
                  </select>
                </label>
                <label className="block font-bold text-slate-700">Tipo
                  <select value={form.kind} onChange={event => setForm({ ...form, kind: event.target.value as ShipmentKind })} className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 outline-none">
                    {(Object.keys(KIND_LABEL) as ShipmentKind[]).map(kind => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block font-bold text-slate-700">Loja
                  <select value={form.unitId} onChange={event => setForm({ ...form, unitId: event.target.value, purchaseOrderId: '' })} className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 outline-none">
                    <option value="">Escolha...</option>
                    {stores.map(store => <option key={store.unitId} value={store.unitId}>{store.tradeName}</option>)}
                  </select>
                </label>
                <label className="block font-bold text-slate-700">{form.kind === 'ENVIO' ? 'Cliente' : form.kind === 'COMPRA' ? 'Fornecedor' : 'De / para'}
                  <input list="tracking-suppliers" value={form.counterpart} onChange={event => setForm({ ...form, counterpart: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 outline-none" />
                  <datalist id="tracking-suppliers">{suppliers.map(supplier => <option key={supplier.id} value={supplier.name} />)}</datalist>
                </label>
              </div>
              {form.kind === 'COMPRA' && ordersForStore.length > 0 && (
                <label className="block font-bold text-slate-700">Pedido de compra <span className="font-normal text-slate-400">(opcional)</span>
                  <select value={form.purchaseOrderId} onChange={event => {
                    const order = orders.find(entry => entry.id === event.target.value);
                    setForm({ ...form, purchaseOrderId: event.target.value, counterpart: form.counterpart || (order ? supplierName(order.supplierId) : '') });
                  }} className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 outline-none">
                    <option value="">Nenhum</option>
                    {ordersForStore.map(order => <option key={order.id} value={order.id}>Pedido nº {order.orderNumber} · {supplierName(order.supplierId)}</option>)}
                  </select>
                </label>
              )}
              <label className="block font-bold text-slate-700">Observação
                <input value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} placeholder="Ex.: 3 controles PS5 + 10 cabos" className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 outline-none" />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button type="button" onClick={() => setFormOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancelar</button>
              <button type="button" disabled={saving} onClick={() => void submit()} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}{editingId ? 'Salvar' : 'Começar a acompanhar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
