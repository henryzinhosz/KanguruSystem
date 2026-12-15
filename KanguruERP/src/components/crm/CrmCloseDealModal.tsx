import { useState } from 'react';
import ValueInput from '../ValueInput';
import { closeCrmDeal, type CrmDeal } from '../../db/crm';
import { ErrorBox, Modal, errorText, inputClass, labelClass, primaryButton, secondaryButton } from './crmUi';

// Ganho manual (pede o valor) ou Perdido (pede o motivo). Venda feita no PDV ja fecha sozinha.

export const LOST_REASONS = ['Achou mais barato', 'Sem estoque', 'Desistiu da compra', 'Não respondeu', 'Comprou em outra loja', 'Preço acima do orçamento'];

export default function CrmCloseDealModal({ deal, status, onClose, onDone }: {
  deal: CrmDeal;
  status: 'WON' | 'LOST';
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const [amount, setAmount] = useState<number | null>(deal.value ?? null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await closeCrmDeal(deal.id, status, status === 'WON' ? amount : null, status === 'LOST' ? reason : null);
      await onDone();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={status === 'WON' ? 'Marcar como ganho' : 'Marcar como perdido'}
      onClose={onClose}
      footer={<>
        <button type="button" className={secondaryButton} onClick={onClose}>Cancelar</button>
        <button type="button" className={primaryButton} disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Confirmar'}</button>
      </>}
    >
      <ErrorBox message={error} />
      <p className="mb-3 text-sm text-slate-600">{deal.title}</p>
      {status === 'WON' ? (
        <>
          <label className={labelClass}>Valor da venda (R$)</label>
          <ValueInput className={inputClass} value={amount} onValueChange={setAmount} placeholder="0,00" autoFocus />
          <p className="mt-2 text-xs text-slate-500">Dica: se a venda for registrada no PDV com o CPF do cliente, o card fecha sozinho com o valor certo. Use este botão só para vendas que não passaram pelo PDV.</p>
        </>
      ) : (
        <>
          <label className={labelClass}>Motivo da perda</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {LOST_REASONS.map(item => (
              <button key={item} type="button" onClick={() => setReason(item)} className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${reason === item ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{item}</button>
            ))}
          </div>
          <input className={inputClass} value={reason} onChange={event => setReason(event.target.value)} placeholder="Ou escreva o motivo" />
        </>
      )}
    </Modal>
  );
}
