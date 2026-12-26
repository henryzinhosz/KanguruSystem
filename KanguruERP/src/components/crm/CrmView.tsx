import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BarChart3, CheckSquare, Home, KanbanSquare, LogOut, MessageCircle, MessagesSquare, RefreshCw, Send, Settings, Users } from 'lucide-react';
import type { User } from '../../types';
import {
  CrmBootstrap, CrmContact, CrmDeal, CrmTask,
  getCrmBootstrap, listCrmContacts, listCrmDeals, listCrmTasks,
} from '../../db/crm';
import CrmHome from './CrmHome';
import CrmBoard from './CrmBoard';
import CrmContacts from './CrmContacts';
import CrmTasks from './CrmTasks';
import CrmReports from './CrmReports';
import CrmSettings from './CrmSettings';
import CrmContactDrawer from './CrmContactDrawer';
import CrmDealModal from './CrmDealModal';
import { CrmErrorBoundary, errorText } from './crmUi';

// CRM em tela cheia (igual a Agencia). Dono e gerente com a area "CRM" entram pelo menu do ERP
// e voltam com "Voltar ao ERP"; o atendente entra direto aqui pelo login dele e so tem "Sair".

export type CrmSection = 'inicio' | 'conversas' | 'funis' | 'clientes' | 'tarefas' | 'relacionamento' | 'relatorios' | 'configuracoes';

export interface CrmData {
  boot: CrmBootstrap;
  contacts: CrmContact[];
  deals: CrmDeal[];
  tasks: CrmTask[];
}

// O que as telas recebem para abrir a ficha e os cards.
export interface CrmActions {
  openContact: (contactId: string) => void;
  openDeal: (dealId: string) => void;
  newDeal: (preset?: { contactId?: string; stageId?: string; pipelineId?: string }) => void;
  reload: () => Promise<void>;
}

interface Props {
  currentUser: User;
  onExit?: () => void;
  onLogout?: () => void;
}

const SECTIONS: Array<{ id: CrmSection; name: string; icon: typeof Home; soon?: boolean; ownerOnly?: boolean }> = [
  { id: 'inicio', name: 'Início', icon: Home },
  { id: 'conversas', name: 'Conversas', icon: MessageCircle, soon: true },
  { id: 'funis', name: 'Funis', icon: KanbanSquare },
  { id: 'clientes', name: 'Clientes', icon: Users },
  { id: 'tarefas', name: 'Tarefas', icon: CheckSquare },
  { id: 'relacionamento', name: 'Relacionamento', icon: Send, soon: true },
  { id: 'relatorios', name: 'Relatórios', icon: BarChart3 },
  { id: 'configuracoes', name: 'Configurações', icon: Settings, ownerOnly: true },
];

export default function CrmView({ currentUser, onExit, onLogout }: Props) {
  const [data, setData] = useState<CrmData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [noAccess, setNoAccess] = useState(false);
  const [section, setSection] = useState<CrmSection>('inicio');
  const [storeFilter, setStoreFilter] = useState('');
  const [contactId, setContactId] = useState<string | null>(null);
  const [dealModal, setDealModal] = useState<{ dealId: string | null; preset?: { contactId?: string; stageId?: string; pipelineId?: string } } | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const boot = await getCrmBootstrap();
      if (!boot) {
        setNoAccess(true);
        setData(null);
        return;
      }
      const [contacts, deals, tasks] = await Promise.all([listCrmContacts(), listCrmDeals(), listCrmTasks()]);
      setNoAccess(false);
      setData({ boot, contacts, deals, tasks });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);
  // Atualiza sozinho a cada 2 minutos (vendas do PDV fecham cards).
  useEffect(() => {
    const timer = window.setInterval(() => { void reload(); }, 120_000);
    return () => window.clearInterval(timer);
  }, [reload]);

  const filtered = useMemo<CrmData | null>(() => {
    if (!data || !storeFilter) return data;
    return {
      ...data,
      contacts: data.contacts.filter(contact => contact.unitId === storeFilter),
      deals: data.deals.filter(deal => deal.unitId === storeFilter),
      tasks: data.tasks.filter(task => task.unitId === storeFilter),
    };
  }, [data, storeFilter]);

  const actions: CrmActions = {
    openContact: id => setContactId(id),
    openDeal: id => setDealModal({ dealId: id }),
    newDeal: preset => setDealModal({ dealId: null, preset }),
    reload,
  };

  const canManage = Boolean(data?.boot.me.canManage);
  const visibleSections = SECTIONS.filter(item => !item.ownerOnly || canManage);
  const stores = data?.boot.stores ?? [];
  const openTasks = (filtered?.tasks ?? []).filter(task => !task.doneAt && new Date(task.dueAt).getTime() <= endOfToday()).length;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-50 font-sans">
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-800 bg-slate-950 px-4 py-2">
        {onExit ? (
          <button type="button" onClick={onExit} className="flex items-center gap-2 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-500">
            <ArrowLeft className="h-4 w-4" />Voltar ao ERP
          </button>
        ) : (
          <button type="button" onClick={onLogout} className="flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-800">
            <LogOut className="h-4 w-4" />Sair
          </button>
        )}
        <h2 className="flex items-center gap-2 text-lg font-bold text-white">
          <MessagesSquare className="h-5 w-5 text-blue-400" />CRM
        </h2>
        {stores.length > 1 && (
          <select value={storeFilter} onChange={event => setStoreFilter(event.target.value)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-200">
            <option value="">Todas as lojas</option>
            {stores.map(store => <option key={store.unitId} value={store.unitId}>{store.name}</option>)}
          </select>
        )}
        {stores.length === 1 && <span className="text-sm text-slate-400">{stores[0].name}</span>}
        <span className="ml-auto text-sm text-slate-300">{data?.boot.me.name || currentUser.name}</span>
        <button type="button" onClick={() => { setLoading(true); void reload(); }} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white" title="Atualizar">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-white p-2 md:w-56 md:flex-col md:border-b-0 md:border-r">
          {visibleSections.map(item => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${active ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="whitespace-nowrap">{item.name}</span>
                {item.soon && <span className="ml-auto whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-500">breve</span>}
                {item.id === 'tarefas' && openTasks > 0 && <span className="ml-auto min-w-[20px] rounded-full bg-rose-600 px-1.5 text-center text-[11px] font-bold text-white">{openTasks}</span>}
              </button>
            );
          })}
        </nav>

        <main className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5">
          {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}
          {noAccess && (
            <div className="mx-auto mt-10 max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
              Seu login não tem acesso ao CRM. Peça ao dono da empresa para liberar a área "CRM" no seu usuário.
            </div>
          )}
          {!data && loading && !noAccess && <p className="mt-10 text-center text-sm text-slate-500">Carregando o CRM...</p>}
          {filtered && (
            <CrmErrorBoundary resetKey={section}>
              {section === 'inicio' && <CrmHome data={filtered} actions={actions} onGo={setSection} />}
              {section === 'funis' && <CrmBoard data={filtered} actions={actions} />}
              {section === 'clientes' && <CrmContacts data={filtered} actions={actions} defaultUnitId={storeFilter || stores[0]?.unitId || ''} />}
              {section === 'tarefas' && <CrmTasks data={filtered} actions={actions} />}
              {section === 'relatorios' && <CrmReports data={filtered} />}
              {section === 'configuracoes' && canManage && <CrmSettings data={data!} actions={actions} />}
              {(section === 'conversas' || section === 'relacionamento') && <ComingSoon section={section} />}
            </CrmErrorBoundary>
          )}
        </main>
      </div>

      {data && contactId && (
        <CrmContactDrawer
          data={data}
          contactId={contactId}
          actions={actions}
          onClose={() => setContactId(null)}
        />
      )}
      {data && dealModal && (
        <CrmDealModal
          data={data}
          dealId={dealModal.dealId}
          preset={dealModal.preset}
          defaultUnitId={storeFilter || stores[0]?.unitId || ''}
          onClose={() => setDealModal(null)}
          onSaved={async () => { setDealModal(null); await reload(); }}
          onOpenContact={id => { setDealModal(null); setContactId(id); }}
        />
      )}
    </div>
  );
}

export const endOfToday = () => {
  const date = new Date();
  date.setHours(23, 59, 59, 999);
  return date.getTime();
};

function ComingSoon({ section }: { section: CrmSection }) {
  const text = section === 'conversas'
    ? 'Aqui vão aparecer as conversas do WhatsApp da loja, num lugar só, com a ficha do cliente ao lado. Chega na etapa 3, depois que a Meta liberar o número oficial.'
    : 'Aqui vão ficar os retornos automáticos (30 min, 1 dia, 7 dias), as campanhas por etiqueta ou funil e o cashback. Chegam nas etapas 2 a 4.';
  return (
    <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
      <p className="text-base font-bold text-slate-700">{section === 'conversas' ? 'Conversas' : 'Relacionamento'}: em breve</p>
      <p className="mt-2 text-sm text-slate-500">{text}</p>
    </div>
  );
}
