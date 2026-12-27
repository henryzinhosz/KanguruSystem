import React from 'react';
import { X } from 'lucide-react';

// Pecas de tela comuns do CRM.

export const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20';
export const labelClass = 'mb-1 block text-xs font-semibold text-slate-600';
export const primaryButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50';
export const secondaryButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
export const dangerButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50';

export function Modal({ title, onClose, children, wide, footer }: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  footer?: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:items-center" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl bg-white shadow-2xl`}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="text-base font-bold text-slate-800">{title}</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Fechar"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{message}</div>;
}

export function Card({ title, value, hint, tone = 'slate' }: { title: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'slate' | 'blue' | 'green' | 'amber' | 'rose' }) {
  const tones: Record<string, string> = {
    slate: 'text-slate-800', blue: 'text-blue-700', green: 'text-emerald-700', amber: 'text-amber-700', rose: 'text-rose-700',
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      <p className={`mt-1 text-2xl font-bold ${tones[tone]}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

// Se uma tela do CRM quebrar, mostra o aviso no lugar dela (a barra com "Voltar ao ERP" continua).
export class CrmErrorBoundary extends React.Component<{ resetKey: string; children: React.ReactNode }, { message: string | null }> {
  // O projeto nao tem @types/react: declara o que a classe usa.
  declare props: { resetKey: string; children: React.ReactNode };
  declare setState: (state: { message: string | null }) => void;
  state = { message: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }
  componentDidCatch(error: unknown) {
    console.error('Erro na tela do CRM', error);
  }
  componentDidUpdate(previous: { resetKey: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.message) this.setState({ message: null });
  }
  render() {
    if (!this.state.message) return this.props.children;
    return (
      <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
        <p className="text-base font-bold text-rose-700">Esta tela do CRM teve um erro.</p>
        <p className="mt-2 text-sm text-rose-600">Tente outra seção ou clique em Atualizar. Se continuar, mande um print desta mensagem.</p>
        <p className="mt-3 break-words font-mono text-xs text-rose-500">{this.state.message}</p>
      </div>
    );
  }
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Não foi possível concluir.');

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
export const formatDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

// <input type="datetime-local"> trabalha no horario do computador.
export const toLocalInput = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
