import { formatMoney } from '../db/finance';
import { CASHBACK_MOVEMENT_LABEL, type CashbackSummary } from '../db/cashback';

// Saldo e extrato do cashback do cliente (ficha do cliente no ERP e ficha do contato no CRM).

const date = (value: string | null) => (value ? new Date(value).toLocaleDateString('pt-BR') : '—');
const NEGATIVE = new Set(['USO', 'ESTORNO_GANHO', 'VENCIDO']);

export default function CashbackPanel({ summary, compact = false }: { summary: CashbackSummary; compact?: boolean }) {
  const movements = compact ? summary.movements.slice(0, 8) : summary.movements;
  return (
    <div className="space-y-3 text-xs">
      <div className={`grid gap-2 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
        <Box label="Disponível" value={formatMoney(summary.balance)} tone="text-emerald-700" />
        <Box label="A liberar" value={formatMoney(summary.pending)} hint={summary.nextReleaseAt ? `Próximo em ${date(summary.nextReleaseAt)}` : undefined} />
        <Box label="Vence em 15 dias" value={formatMoney(summary.expiringSoon)} tone={summary.expiringSoon > 0 ? 'text-amber-700' : undefined} />
        <Box label="Próximo vencimento" value={date(summary.nextExpiresAt)} />
      </div>
      {movements.length === 0 ? (
        <p className="text-slate-400">Nenhum cashback ainda. Ele aparece quando o cliente compra produtos com cashback e passa o prazo de troca.</p>
      ) : (
        <ul className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
          {movements.map((movement, index) => (
            <li key={index} className="px-3 py-2 flex flex-wrap justify-between gap-2">
              <span className="text-slate-600">
                {date(movement.at)} · {CASHBACK_MOVEMENT_LABEL[movement.kind] ?? movement.kind}
                {movement.receiptNumber ? ` · cupom ${String(movement.receiptNumber).padStart(5, '0')}` : ''}
                {movement.kind === 'GANHO' && movement.expiresAt ? ` · vale até ${date(movement.expiresAt)}` : ''}
              </span>
              <strong className={NEGATIVE.has(movement.kind) ? 'text-rose-600' : 'text-emerald-700'}>
                {NEGATIVE.has(movement.kind) ? '-' : '+'} {formatMoney(Math.abs(movement.amount))}
              </strong>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Box({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
      <p className="text-[10px] uppercase tracking-wider font-bold text-slate-400">{label}</p>
      <p className={`text-sm font-black ${tone ?? 'text-slate-800'}`}>{value}</p>
      {hint && <p className="text-[10px] text-slate-500">{hint}</p>}
    </div>
  );
}
