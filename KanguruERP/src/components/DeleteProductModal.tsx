import { useEffect, useState } from 'react';
import { AlertTriangle, Archive, Loader2, Trash2, X } from 'lucide-react';
import { deleteProduct, getProductDeletePreview, type ProductDeleteMode, type ProductDeletePreview } from '../db/productDelete';

// Excluir produto (só o dono): mostra antes se o cadastro vai ser apagado de vez ou arquivado.

interface Props {
  productId: string;
  productName: string;
  onDone: (mode: ProductDeleteMode) => void | Promise<void>;
  onClose: () => void;
}

export default function DeleteProductModal({ productId, productName, onDone, onClose }: Props) {
  const [preview, setPreview] = useState<ProductDeletePreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    getProductDeletePreview(productId)
      .then(result => { if (alive) setPreview(result); })
      .catch(failure => { if (alive) setError((failure as Error)?.message || 'Não foi possível verificar o produto.'); });
    return () => { alive = false; };
  }, [productId]);

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const mode = await deleteProduct(productId);
      await onDone(mode);
    } catch (failure) {
      setError((failure as Error)?.message || 'Não foi possível excluir o produto.');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-label="Excluir produto">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-base font-bold text-slate-900"><Trash2 className="h-4 w-4 text-rose-600" />Excluir produto</h3>
            <p className="truncate text-xs text-slate-500" title={productName}>{productName}{preview?.sku ? ` · Código ${preview.sku}` : ''}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Fechar" className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-40"><X className="h-4 w-4" /></button>
        </div>

        <div className="space-y-3 px-5 py-4 text-sm text-slate-700">
          {!preview && !error && <p className="flex items-center gap-2 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Verificando o histórico do produto...</p>}

          {preview?.mode === 'APAGAR' && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3">
              <p className="font-bold text-rose-800">O produto será apagado de vez.</p>
              <p className="mt-1 text-rose-700">
                Ele nunca foi vendido, reservado nem devolvido. Saem o cadastro, o estoque{preview.stock > 0 ? ` (${preview.stock} unidade(s))` : ''}, o custo e as entradas dele. Não dá para desfazer.
              </p>
            </div>
          )}

          {preview?.mode === 'ARQUIVAR' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="flex items-center gap-1.5 font-bold text-amber-800"><Archive className="h-4 w-4" />O produto será arquivado (não pode ser apagado).</p>
              <p className="mt-1 text-amber-800">
                Ele aparece em: <b>{preview.history.join(', ')}</b>. Esses registros precisam dele, então o cadastro fica guardado.
              </p>
              <p className="mt-1 text-amber-800">
                {preview.stock > 0 ? `O estoque (${preview.stock} unidade(s)) vai para zero, com registro do ajuste. ` : ''}
                Ele some do catálogo, do PDV, da busca e dos alertas, e continua nas vendas antigas e em "Mostrar arquivados".
              </p>
              {preview.archived && <p className="mt-1 text-xs text-amber-700">Este produto já está arquivado.</p>}
            </div>
          )}

          {preview?.mode === 'BLOQUEADO' && (
            <div className="rounded-lg border border-slate-300 bg-slate-50 p-3">
              <p className="flex items-center gap-1.5 font-bold text-slate-800"><AlertTriangle className="h-4 w-4 text-amber-600" />Ainda não dá para excluir.</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
                {preview.blockers.map(item => <li key={item}>{item}</li>)}
              </ul>
            </div>
          )}

          {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</p>}
          <p className="text-xs text-slate-400">Fica anotado no Registro de ações.</p>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancelar</button>
          {preview && preview.mode !== 'BLOQUEADO' && !(preview.mode === 'ARQUIVAR' && preview.archived && preview.stock === 0) && (
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={busy}
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold text-white disabled:opacity-60 ${preview.mode === 'APAGAR' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-amber-600 hover:bg-amber-700'}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : preview.mode === 'APAGAR' ? <Trash2 className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              {preview.mode === 'APAGAR' ? 'Apagar de vez' : 'Zerar estoque e arquivar'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
