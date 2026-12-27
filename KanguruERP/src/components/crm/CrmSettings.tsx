import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, KeyRound, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import {
  CRM_LOGIN_DOMAIN, CRM_STAGE_TYPE_LABELS, listCrmAttendants, listCrmPdvSellers, manageCrmUser, saveCrmPipeline, updateCrmAttendant,
  type CrmAttendant, type CrmPdvSeller, type CrmPipeline, type CrmStageType,
} from '../../db/crm';
import type { CrmActions, CrmData } from './CrmView';
import { getCashbackSettings, saveCashbackSettings, type CashbackStoreSetting } from '../../db/cashback';
import ValueInput from '../ValueInput';
import { ErrorBox, Modal, errorText, formatDateTime, inputClass, labelClass, primaryButton, secondaryButton } from './crmUi';

// Configuracoes do CRM (so o dono): funis/etapas e equipe de atendentes com login proprio.

export default function CrmSettings({ data, actions }: { data: CrmData; actions: CrmActions }) {
  const [tab, setTab] = useState<'funis' | 'equipe' | 'cashback'>('funis');
  return (
    <div className="max-w-4xl space-y-4">
      <div className="flex items-center gap-2">
        <h1 className="mr-2 text-xl font-bold text-slate-800">Configurações do CRM</h1>
        {([['funis', 'Funis e etapas'], ['equipe', 'Equipe (atendentes)'], ['cashback', 'Cashback']] as const).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`rounded-full border px-3 py-1 text-xs font-semibold ${tab === id ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600'}`}>{label}</button>
        ))}
      </div>
      {tab === 'funis' && <PipelinesPanel data={data} actions={actions} />}
      {tab === 'equipe' && <TeamPanel data={data} actions={actions} />}
      {tab === 'cashback' && <CashbackSettingsPanel />}
    </div>
  );
}

// ---------------- Funis ----------------

interface StageDraft { id?: string; name: string; color: string; type: CrmStageType }

function PipelinesPanel({ data, actions }: { data: CrmData; actions: CrmActions }) {
  const [editing, setEditing] = useState<CrmPipeline | 'novo' | null>(null);
  const countOf = (pipelineId: string) => data.deals.filter(deal => deal.pipelineId === pipelineId && deal.status === 'OPEN').length;
  return (
    <section className="space-y-3">
      <p className="text-sm text-slate-600">Cada funil é um quadro de colunas. Toda coluna é de um tipo: <b>Aberta</b> (o card está andando), <b>Fila do vendedor</b> (esperando alguém da loja pegar), <b>Ganho</b> e <b>Perdido</b>.</p>
      {data.boot.pipelines.map(pipeline => (
        <div key={pipeline.id} className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex items-center gap-2">
            <p className="font-bold text-slate-800">{pipeline.name}</p>
            {!pipeline.isActive && <span className="rounded-full bg-slate-100 px-2 text-xs font-semibold text-slate-500">Desligado</span>}
            <span className="text-xs text-slate-500">{countOf(pipeline.id)} cards abertos</span>
            <button type="button" className={`${secondaryButton} ml-auto`} onClick={() => setEditing(pipeline)}><Pencil className="h-4 w-4" />Editar</button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {pipeline.stages.map(stage => (
              <span key={stage.id} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-1 text-xs text-slate-700">
                <span className="h-2 w-2 rounded-full" style={{ background: stage.color }} />{stage.name}
              </span>
            ))}
          </div>
        </div>
      ))}
      <button type="button" className={primaryButton} onClick={() => setEditing('novo')}><Plus className="h-4 w-4" />Novo funil</button>
      {editing && (
        <PipelineModal
          pipeline={editing === 'novo' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await actions.reload(); }}
        />
      )}
    </section>
  );
}

const NEW_PIPELINE_STAGES: StageDraft[] = [
  { name: 'Novo', color: '#38bdf8', type: 'OPEN' },
  { name: 'Em andamento', color: '#eab308', type: 'OPEN' },
  { name: 'Ganho', color: '#16a34a', type: 'WON' },
  { name: 'Perdido', color: '#64748b', type: 'LOST' },
];

function PipelineModal({ pipeline, onClose, onSaved }: { pipeline: CrmPipeline | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(pipeline?.name ?? '');
  const [active, setActive] = useState(pipeline?.isActive ?? true);
  const [stages, setStages] = useState<StageDraft[]>(pipeline ? pipeline.stages.map(stage => ({ id: stage.id, name: stage.name, color: stage.color, type: stage.type })) : NEW_PIPELINE_STAGES);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (index: number, patch: Partial<StageDraft>) => setStages(current => current.map((stage, i) => (i === index ? { ...stage, ...patch } : stage)));
  const move = (index: number, delta: number) => setStages(current => {
    const next = [...current];
    const target = index + delta;
    if (target < 0 || target >= next.length) return current;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await saveCrmPipeline(pipeline?.id ?? null, name, active, stages);
      await onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      wide
      title={pipeline ? `Editar funil: ${pipeline.name}` : 'Novo funil'}
      onClose={onClose}
      footer={<>
        <button type="button" className={secondaryButton} onClick={onClose}>Cancelar</button>
        <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </>}
    >
      <ErrorBox message={error} />
      <div className="mb-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <div>
          <label className={labelClass}>Nome do funil</label>
          <input className={inputClass} value={name} onChange={event => setName(event.target.value)} placeholder="Ex.: Assistência técnica" />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-700"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />Ligado</label>
      </div>
      <p className={labelClass}>Etapas (da esquerda para a direita)</p>
      <div className="space-y-2">
        {stages.map((stage, index) => (
          <div key={stage.id ?? `novo-${index}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-2">
            <input type="color" value={stage.color} onChange={event => update(index, { color: event.target.value })} className="h-9 w-10 cursor-pointer rounded border border-slate-200" aria-label="Cor" />
            <input className={`${inputClass} min-w-[160px] flex-1`} value={stage.name} onChange={event => update(index, { name: event.target.value })} />
            <select className="rounded-lg border border-slate-300 px-2 py-2 text-sm" value={stage.type} onChange={event => update(index, { type: event.target.value as CrmStageType })}>
              {(Object.keys(CRM_STAGE_TYPE_LABELS) as CrmStageType[]).map(type => <option key={type} value={type}>{CRM_STAGE_TYPE_LABELS[type]}</option>)}
            </select>
            <button type="button" onClick={() => move(index, -1)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Subir"><ArrowUp className="h-4 w-4" /></button>
            <button type="button" onClick={() => move(index, 1)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Descer"><ArrowDown className="h-4 w-4" /></button>
            <button type="button" onClick={() => setStages(current => current.filter((_, i) => i !== index))} className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Tirar"><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <button type="button" className={`${secondaryButton} mt-2`} onClick={() => setStages(current => {
        const lastOpen = current.reduce((last, stage, i) => (stage.type === 'OPEN' || stage.type === 'QUEUE' ? i : last), -1);
        const next = [...current];
        next.splice(lastOpen + 1, 0, { name: 'Nova etapa', color: '#64748b', type: 'OPEN' });
        return next;
      })}><Plus className="h-4 w-4" />Etapa</button>
      <p className="mt-3 text-xs text-slate-500">Precisa ter uma etapa Ganho, uma Perdido e pelo menos uma aberta. Uma etapa com cards só sai depois que os cards forem movidos.</p>
    </Modal>
  );
}

// ---------------- Equipe ----------------

function TeamPanel({ data, actions }: { data: CrmData; actions: CrmActions }) {
  const [attendants, setAttendants] = useState<CrmAttendant[]>([]);
  const [sellers, setSellers] = useState<CrmPdvSeller[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<CrmAttendant | 'novo' | null>(null);
  const [passwordFor, setPasswordFor] = useState<CrmAttendant | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, pdv] = await Promise.all([listCrmAttendants(), listCrmPdvSellers()]);
      setAttendants(list);
      setSellers(pdv);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const storeName = (unitId: string) => data.boot.stores.find(store => store.unitId === unitId)?.name ?? unitId;

  const toggle = async (attendant: CrmAttendant) => {
    setBusy(attendant.authUid);
    setError(null);
    try {
      await manageCrmUser({ action: 'set_active', authUid: attendant.authUid, active: !attendant.isActive });
      await load();
      await actions.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-3">
      <p className="text-sm text-slate-600">Atendentes entram no sistema com <b>usuário e senha</b> (não precisam de e-mail) e só enxergam o CRM da loja deles: nunca custos, caixa ou relatórios. Gerentes do ERP entram no CRM liberando a área "CRM" em Configurações › Usuários do ERP.</p>
      <ErrorBox message={error} />
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr><th className="p-3">Atendente</th><th className="p-3">Usuário</th><th className="p-3">Loja</th><th className="p-3">Vendedor do PDV</th><th className="p-3">Último acesso</th><th className="p-3" /></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {attendants.map(attendant => (
              <tr key={attendant.authUid} className={attendant.isActive ? '' : 'opacity-50'}>
                <td className="p-3 font-semibold text-slate-800">{attendant.name}{!attendant.isActive && <span className="ml-2 rounded-full bg-slate-100 px-2 text-xs text-slate-500">Desativado</span>}</td>
                <td className="p-3 font-mono text-slate-700">{attendant.username}</td>
                <td className="p-3 text-slate-600">{storeName(attendant.unitId)}</td>
                <td className="p-3 text-slate-600">{attendant.sellerCode ? `${attendant.sellerCode} · ${attendant.sellerName}` : '—'}</td>
                <td className="p-3 text-slate-600">{formatDateTime(attendant.lastSignInAt)}</td>
                <td className="p-3">
                  <div className="flex justify-end gap-1">
                    <button type="button" title="Editar" onClick={() => setForm(attendant)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100"><Pencil className="h-4 w-4" /></button>
                    <button type="button" title="Trocar senha" onClick={() => setPasswordFor(attendant)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100"><KeyRound className="h-4 w-4" /></button>
                    <button type="button" title={attendant.isActive ? 'Desativar' : 'Reativar'} disabled={busy === attendant.authUid} onClick={() => void toggle(attendant)} className={`rounded p-1.5 hover:bg-slate-100 ${attendant.isActive ? 'text-rose-500' : 'text-emerald-600'}`}><Power className="h-4 w-4" /></button>
                  </div>
                </td>
              </tr>
            ))}
            {!loading && attendants.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-slate-400">Nenhum atendente ainda.</td></tr>}
          </tbody>
        </table>
      </div>
      <button type="button" className={primaryButton} onClick={() => setForm('novo')}><Plus className="h-4 w-4" />Novo atendente</button>

      {form && (
        <AttendantModal
          attendant={form === 'novo' ? null : form}
          stores={data.boot.stores}
          sellers={sellers}
          onClose={() => setForm(null)}
          onSaved={async () => { setForm(null); await load(); await actions.reload(); }}
        />
      )}
      {passwordFor && <PasswordModal attendant={passwordFor} onClose={() => setPasswordFor(null)} />}
    </section>
  );
}

function AttendantModal({ attendant, stores, sellers, onClose, onSaved }: {
  attendant: CrmAttendant | null;
  stores: CrmData['boot']['stores'];
  sellers: CrmPdvSeller[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(attendant?.name ?? '');
  const [username, setUsername] = useState(attendant?.username ?? '');
  const [password, setPassword] = useState('');
  const [unitId, setUnitId] = useState(attendant?.unitId ?? stores[0]?.unitId ?? '');
  const [sellerId, setSellerId] = useState(attendant?.pdvOperatorId ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storeSellers = sellers.filter(seller => seller.unitId === unitId);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (attendant) {
        await updateCrmAttendant(attendant.authUid, name, unitId, sellerId || null);
      } else {
        await manageCrmUser({ action: 'create', name, username: username.trim().toLowerCase(), password, unitId, pdvOperatorId: sellerId || null });
      }
      await onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={attendant ? 'Editar atendente' : 'Novo atendente'}
      onClose={onClose}
      footer={<>
        <button type="button" className={secondaryButton} onClick={onClose}>Cancelar</button>
        <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </>}
    >
      <ErrorBox message={error} />
      <div className="space-y-3">
        <div>
          <label className={labelClass}>Nome</label>
          <input className={inputClass} value={name} onChange={event => setName(event.target.value)} autoFocus />
        </div>
        {!attendant && (
          <>
            <div>
              <label className={labelClass}>Usuário (para entrar no sistema)</label>
              <input className={`${inputClass} font-mono`} value={username} autoCapitalize="none" onChange={event => setUsername(event.target.value.toLowerCase().replace(/\s/g, ''))} placeholder="ex.: caio.cg" />
              <p className="mt-1 text-xs text-slate-500">3 a 30 letras minúsculas, números, ponto, hífen ou sublinhado. Precisa ser único em todo o sistema.</p>
            </div>
            <div>
              <label className={labelClass}>Senha (mínimo 8 caracteres)</label>
              <input className={inputClass} type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} />
            </div>
          </>
        )}
        <div>
          <label className={labelClass}>Loja</label>
          <select className={inputClass} value={unitId} onChange={event => { setUnitId(event.target.value); setSellerId(''); }}>
            {stores.map(store => <option key={store.unitId} value={store.unitId}>{store.name}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass}>Vendedor do PDV (opcional)</label>
          <select className={inputClass} value={sellerId} onChange={event => setSellerId(event.target.value)}>
            <option value="">Nenhum</option>
            {storeSellers.map(seller => <option key={seller.id} value={seller.id}>{seller.code} · {seller.name}</option>)}
          </select>
          <p className="mt-1 text-xs text-slate-500">Liga o atendente ao código dele no PDV (para os relatórios das próximas etapas).</p>
        </div>
        {!attendant && <p className="rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600">Na tela de entrada ele digita só o usuário (ex.: <span className="font-mono">caio.cg</span>) e a senha. Por baixo o sistema usa <span className="font-mono">{'<usuário>'}@{CRM_LOGIN_DOMAIN}</span>, que nunca recebe e-mail.</p>}
      </div>
    </Modal>
  );
}

function PasswordModal({ attendant, onClose }: { attendant: CrmAttendant; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await manageCrmUser({ action: 'set_password', authUid: attendant.authUid, password });
      setDone(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Trocar senha de ${attendant.name}`}
      onClose={onClose}
      footer={done
        ? <button type="button" className={primaryButton} onClick={onClose}>Fechar</button>
        : <>
          <button type="button" className={secondaryButton} onClick={onClose}>Cancelar</button>
          <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Trocar senha'}</button>
        </>}
    >
      <ErrorBox message={error} />
      {done ? (
        <p className="text-sm text-emerald-700">Senha trocada. Passe a senha nova para {attendant.name} pessoalmente.</p>
      ) : (
        <>
          <label className={labelClass}>Senha nova (mínimo 8 caracteres)</label>
          <input className={inputClass} type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} autoFocus />
        </>
      )}
    </Modal>
  );
}

// ---------------- Cashback ----------------
// Limite de uso por loja (quanto da compra pode ser pago com cashback). A % que cada produto gera
// fica no cadastro do produto (Catálogo & Estoque); libera depois do prazo de troca e vale 90 dias.

function CashbackSettingsPanel() {
  const [stores, setStores] = useState<CashbackStoreSetting[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, number | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await getCashbackSettings();
      if (!list) setMissing(true);
      setStores(list ?? []);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (store: CashbackStoreSetting) => {
    const value = store.unitId in drafts ? drafts[store.unitId] : store.maxUsePercent;
    if (value == null || value < 0 || value > 90) {
      setError('O limite precisa ficar entre 0% e 90% da compra.');
      return;
    }
    setBusy(store.unitId);
    setError(null);
    setSaved(null);
    try {
      await saveCashbackSettings(store.unitId, value);
      setDrafts(current => { const next = { ...current }; delete next[store.unitId]; return next; });
      await load();
      setSaved(store.name);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  if (missing) {
    return <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">O cashback ainda não foi ligado no banco (falta aplicar a atualização 20261225).</p>;
  }

  return (
    <section className="space-y-3">
      <p className="text-sm text-slate-600">
        O cliente identificado (CPF ou CNPJ) ganha cashback nos <b>produtos</b> com a porcentagem definida no cadastro do produto
        (Catálogo &amp; Estoque › Cashback %). O valor fica <b>a liberar</b> durante o prazo de troca da loja e depois vale <b>90 dias</b>,
        em qualquer loja da empresa. Aqui você define quanto de cada compra pode ser pago com cashback.
      </p>
      <ErrorBox message={error} />
      {saved && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">Limite da loja {saved} salvo.</p>}
      {!stores && <p className="text-sm text-slate-400">Carregando...</p>}
      {stores && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
              <tr><th className="p-3">Loja</th><th className="p-3">Prazo de troca (libera depois)</th><th className="p-3">Pode pagar com cashback até</th><th className="p-3" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stores.map(store => {
                const value = store.unitId in drafts ? drafts[store.unitId] : store.maxUsePercent;
                const changed = store.unitId in drafts && drafts[store.unitId] !== store.maxUsePercent;
                return (
                  <tr key={store.unitId}>
                    <td className="p-3 font-semibold text-slate-800">{store.name}</td>
                    <td className="p-3 text-slate-600">{store.exchangeDays} dias</td>
                    <td className="p-3">
                      <div className="flex items-center gap-1.5">
                        <ValueInput value={value} onValueChange={next => setDrafts(current => ({ ...current, [store.unitId]: next }))} className={`${inputClass} w-24`} />
                        <span className="text-slate-500">% da compra</span>
                      </div>
                    </td>
                    <td className="p-3 text-right">
                      <button type="button" className={changed ? primaryButton : secondaryButton} disabled={busy !== null || !changed} onClick={() => void save(store)}>
                        {busy === store.unitId ? 'Salvando...' : 'Salvar'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-slate-500">Exemplo: limite de 50% numa compra de R$ 200 = o cliente paga no máximo R$ 100 com cashback e o resto em outra forma. O prazo de troca muda em Configurações › Lojas › Regras do PDV.</p>
    </section>
  );
}
