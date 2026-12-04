import { useCallback, useEffect, useState } from 'react';
import { Download, Eye, FileText, Loader2, Pencil, Plus, ShieldAlert, Trash2, X } from 'lucide-react';
import { supabase } from '../db/supabaseClient';
import {
  FRANCHISE_DOC_CATEGORIES,
  categoryLabel,
  deleteFranchiseDocument,
  documentStatus,
  franchiseFileUrl,
  listFranchiseDocuments,
  removeFranchiseFile,
  saveFranchiseDocument,
  uploadFranchiseFile,
  type FranchiseDocument,
  type FranchiseDocumentInput,
} from '../db/franchiseDocuments';

// Documentos da franquia (desenho aprovado em 2026-12-04): usado no ERP (dono), no UCP (ficha
// do cliente) e no Painel da Rede (ficha da franquia). Todos veem, baixam e sobem; apagar so
// quem subiu ou a plataforma.

interface Props {
  tenantId: string;
  viewer: 'FRANQUEADO' | 'PLATAFORMA' | 'REDE';
}

const errorText = (error: unknown) => error instanceof Error ? error.message : (error as { message?: string })?.message || 'erro no banco';
const formatDate = (key: string | null) => (key ? key.split('-').reverse().join('/') : '—');
const inputClass = 'w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs outline-none focus:ring-1 focus:ring-blue-500';
const ROLE_LABEL = { FRANQUEADO: 'franqueado', PLATAFORMA: 'plataforma', REDE: 'rede' } as const;

function StatusBadge({ expiresOn }: { expiresOn: string | null }) {
  const { status, days } = documentStatus(expiresOn);
  if (status === 'SEM_VALIDADE') return <span className="text-[10px] text-slate-400">sem validade</span>;
  const style = status === 'VENCIDO' ? 'bg-rose-50 text-rose-700 border-rose-200'
    : status === 'VENCE_LOGO' ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-emerald-50 text-emerald-700 border-emerald-200';
  const text = status === 'VENCIDO' ? `Vencido há ${Math.abs(days ?? 0)} dia(s)`
    : status === 'VENCE_LOGO' ? (days === 0 ? 'Vence hoje' : `Vence em ${days} dia(s)`) : 'Em dia';
  return <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${style}`}>{text}</span>;
}

export default function FranchiseDocumentsPanel({ tenantId, viewer }: Props) {
  const [documents, setDocuments] = useState<FranchiseDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [myUid, setMyUid] = useState<string | null>(null);
  const [editing, setEditing] = useState<FranchiseDocument | 'new' | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDocuments(await listFranchiseDocuments(tenantId));
      setError('');
    } catch (loadError) {
      setError(`Não foi possível carregar os documentos: ${errorText(loadError)}`);
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { supabase.auth.getUser().then(({ data }) => setMyUid(data.user?.id ?? null)).catch(() => undefined); }, []);

  const open = async (doc: FranchiseDocument, download: boolean) => {
    if (!doc.filePath) return;
    try {
      const url = await franchiseFileUrl(doc.filePath, download ? doc.fileName || 'documento' : undefined);
      window.open(url, '_blank', 'noopener');
    } catch (openError) {
      setError(errorText(openError));
    }
  };

  const remove = async (doc: FranchiseDocument) => {
    if (!window.confirm(`Apagar o documento "${doc.name}"? O arquivo também será apagado.`)) return;
    try {
      await deleteFranchiseDocument(doc.id);
      setMessage('Documento apagado.');
      await load();
    } catch (removeError) {
      setError(errorText(removeError));
    }
  };

  const canDelete = (doc: FranchiseDocument) => viewer === 'PLATAFORMA' || (!!myUid && doc.uploadedBy === myUid);
  const alerts = documents.filter(doc => ['VENCIDO', 'VENCE_LOGO'].includes(documentStatus(doc.expiresOn).status));

  return (
    <section className="space-y-3 text-xs">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2"><FileText className="w-4 h-4 text-blue-600" />Documentos da franquia</h3>
          <p className="text-slate-500">Contrato, alvará, certidões e outros. O franqueado, a rede e a plataforma veem e baixam os mesmos arquivos. Aviso 30 dias antes de vencer.</p>
        </div>
        <button type="button" onClick={() => setEditing('new')} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 font-bold text-white hover:bg-blue-700">
          <Plus className="w-4 h-4" />Novo documento
        </button>
      </div>

      {error && <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg font-medium">{error}</div>}
      {message && <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg font-medium">{message}</div>}
      {alerts.length > 0 && (
        <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg font-medium flex items-center gap-2">
          <ShieldAlert className="w-4 h-4" />{alerts.length} documento(s) vencido(s) ou vencendo nos próximos 30 dias.
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-x-auto">
        <table className="w-full text-left">
          <thead className="bg-slate-50 text-[10px] uppercase text-slate-400">
            <tr>
              <th className="px-3 py-2">Documento</th>
              <th className="px-3 py-2">Tipo</th>
              <th className="px-3 py-2">Validade</th>
              <th className="px-3 py-2">Enviado por</th>
              <th className="px-3 py-2 text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && <tr><td colSpan={5} className="py-8 text-center text-slate-400"><Loader2 className="inline w-4 h-4 animate-spin" /></td></tr>}
            {!loading && documents.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-slate-400">Nenhum documento cadastrado.</td></tr>}
            {documents.map(doc => (
              <tr key={doc.id} className="hover:bg-slate-50/60">
                <td className="px-3 py-2.5">
                  <p className="font-bold text-slate-800">{doc.name}</p>
                  <p className="text-[10px] text-slate-500">
                    {doc.number ? `Nº ${doc.number}` : ''}{doc.number && doc.issuedOn ? ' · ' : ''}{doc.issuedOn ? `emitido em ${formatDate(doc.issuedOn)}` : ''}
                    {!doc.filePath && <span className="text-amber-600">{doc.number || doc.issuedOn ? ' · ' : ''}sem arquivo</span>}
                  </p>
                  {doc.notes && <p className="text-[10px] text-slate-500 italic">{doc.notes}</p>}
                </td>
                <td className="px-3 py-2.5 text-slate-600">{categoryLabel(doc.category)}</td>
                <td className="px-3 py-2.5">
                  <p className="font-mono">{formatDate(doc.expiresOn)}</p>
                  <StatusBadge expiresOn={doc.expiresOn} />
                </td>
                <td className="px-3 py-2.5 text-slate-600">{doc.uploadedByName}<span className="block text-[10px] text-slate-400">{ROLE_LABEL[doc.uploadedRole]} · {new Date(doc.createdAt).toLocaleDateString('pt-BR')}</span></td>
                <td className="px-3 py-2.5">
                  <div className="flex justify-end gap-1">
                    {doc.filePath && (
                      <>
                        <button type="button" onClick={() => void open(doc, false)} title="Ver" aria-label="Ver" className="p-1.5 rounded hover:bg-slate-100 text-slate-600"><Eye className="w-4 h-4" /></button>
                        <button type="button" onClick={() => void open(doc, true)} title="Baixar" aria-label="Baixar" className="p-1.5 rounded hover:bg-slate-100 text-slate-600"><Download className="w-4 h-4" /></button>
                      </>
                    )}
                    <button type="button" onClick={() => setEditing(doc)} title="Editar" aria-label="Editar" className="p-1.5 rounded hover:bg-slate-100 text-slate-600"><Pencil className="w-4 h-4" /></button>
                    {canDelete(doc) && <button type="button" onClick={() => void remove(doc)} title="Apagar" aria-label="Apagar" className="p-1.5 rounded hover:bg-rose-50 text-rose-600"><Trash2 className="w-4 h-4" /></button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <DocumentForm
          tenantId={tenantId}
          doc={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async text => {
            setEditing(null);
            setError('');
            setMessage(text);
            await load();
          }}
        />
      )}
    </section>
  );
}

function DocumentForm({ tenantId, doc, onClose, onSaved }: { tenantId: string; doc: FranchiseDocument | null; onClose: () => void; onSaved: (text: string) => void | Promise<void> }) {
  const [form, setForm] = useState<FranchiseDocumentInput>({
    category: doc?.category ?? 'CONTRATO',
    name: doc?.name ?? '',
    number: doc?.number ?? '',
    issuedOn: doc?.issuedOn ?? '',
    expiresOn: doc?.expiresOn ?? '',
    notes: doc?.notes ?? '',
  });
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const isCertificate = form.category === 'CERTIFICADO_A1';

  const set = <K extends keyof FranchiseDocumentInput>(key: K, value: FranchiseDocumentInput[K]) => setForm(previous => ({ ...previous, [key]: value }));

  const save = async () => {
    if (!form.name.trim()) return setError('Informe o nome do documento.');
    if (isCertificate && !form.expiresOn) return setError('Informe a data de vencimento do certificado.');
    if (file && /\.(pfx|p12)$/i.test(file.name)) return setError('Não envie o arquivo do certificado (.pfx): só a data e, se quiser, um comprovante em PDF ou foto.');
    setSaving(true);
    setError('');
    let uploaded: { path: string; name: string; size: number } | null = null;
    try {
      if (file) uploaded = await uploadFranchiseFile(tenantId, file);
      await saveFranchiseDocument(tenantId, doc?.id ?? null, form, uploaded ?? undefined);
      if (uploaded && doc?.filePath) await removeFranchiseFile(doc.filePath).catch(() => undefined);
      await onSaved(doc ? 'Documento atualizado.' : 'Documento cadastrado.');
    } catch (saveError) {
      if (uploaded) await removeFranchiseFile(uploaded.path).catch(() => undefined);
      setError(errorText(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
      <div className="bg-white w-full max-w-lg rounded-xl shadow-xl border border-slate-200 overflow-hidden text-xs">
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 bg-slate-50">
          <h3 className="text-sm font-bold text-slate-900">{doc ? 'Editar documento' : 'Novo documento'}</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Fechar"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-3">
          {error && <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg font-medium">{error}</div>}
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-bold text-slate-700">Tipo</span>
              <select value={form.category} onChange={event => set('category', event.target.value as FranchiseDocumentInput['category'])} className={inputClass}>
                {FRANCHISE_DOC_CATEGORIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-bold text-slate-700">Número</span>
              <input value={form.number} onChange={event => set('number', event.target.value)} maxLength={60} placeholder="Opcional" className={inputClass} />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-bold text-slate-700">Nome do documento</span>
            <input value={form.name} onChange={event => set('name', event.target.value)} maxLength={120} placeholder={isCertificate ? 'Certificado A1 da empresa' : 'Ex.: Alvará de funcionamento 2026'} className={inputClass} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-bold text-slate-700">Emitido em</span>
              <input type="date" value={form.issuedOn} onChange={event => set('issuedOn', event.target.value)} className={inputClass} />
            </label>
            <label className="block space-y-1">
              <span className="font-bold text-slate-700">Vence em {isCertificate ? '' : '(se tiver)'}</span>
              <input type="date" value={form.expiresOn} onChange={event => set('expiresOn', event.target.value)} className={inputClass} />
            </label>
          </div>
          {isCertificate && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">
              Por segurança, o arquivo do certificado (.pfx) e a senha <b>nunca</b> entram aqui: cadastre só a data de vencimento.
              Se quiser, anexe um comprovante (PDF ou foto da tela com os dados do certificado).
            </p>
          )}
          <label className="block space-y-1">
            <span className="font-bold text-slate-700">Arquivo (PDF ou foto, até 10 MB)</span>
            <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={event => setFile(event.target.files?.[0] ?? null)} className="block w-full text-xs" />
            {doc?.fileName && !file && <span className="text-[10px] text-slate-500">Arquivo atual: {doc.fileName} (escolha outro para trocar)</span>}
          </label>
          <label className="block space-y-1">
            <span className="font-bold text-slate-700">Observação</span>
            <textarea value={form.notes} onChange={event => set('notes', event.target.value)} rows={2} maxLength={500} className={inputClass} />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-700">Cancelar</button>
            <button type="button" disabled={saving} onClick={() => void save()} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50">
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
