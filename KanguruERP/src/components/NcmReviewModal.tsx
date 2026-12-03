import { useEffect, useMemo, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import type { Product } from '../types';
import { fetchNetworkNcm, formatCest, suggestNcm, type NcmSuggestion, type NetworkNcm } from '../db/ncmSuggest';

// Produtos sem NCM: mostra a sugestao de cada um e aplica com um clique (so NCM e CEST; nao mexe
// na categoria nem em mais nada). Sem sugestao: abre o cadastro normal pelo lapis do Catalogo.

interface Props {
  products: Product[];
  missing: Product[];
  onSave: (product: Product) => Promise<void>;
  onClose: () => void;
}

export default function NcmReviewModal({ products, missing, onSave, onClose }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  // Sugestao da rede para todos os produtos sem NCM de uma vez (calculada no servidor).
  const [network, setNetwork] = useState<Record<string, NetworkNcm>>({});
  useEffect(() => {
    let alive = true;
    fetchNetworkNcm(missing.map(product => product.name)).then(result => { if (alive) setNetwork(result); }).catch(() => undefined);
    return () => { alive = false; };
    // so ao abrir
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(() => missing.map(product => ({
    product,
    suggestions: suggestNcm(product.name, products, product.id, network[product.name.trim()] ?? null),
  })), [missing, products, network]);

  const apply = async (product: Product, suggestion: NcmSuggestion) => {
    setBusyId(product.id);
    setError('');
    try {
      await onSave({
        ...product,
        ncm: suggestion.ncm,
        cest: product.cest?.trim() ? product.cest : suggestion.cest,
      });
      setDone(previous => ({ ...previous, [product.id]: suggestion.ncm }));
    } catch (failure) {
      setError(`${product.name}: ${(failure as Error)?.message || 'não foi possível salvar.'}`);
    } finally {
      setBusyId(null);
    }
  };

  const withSuggestion = rows.filter(row => row.suggestions.length > 0 && !done[row.product.id]);

  const applyAll = async () => {
    for (const row of withSuggestion) {
      // eslint-disable-next-line no-await-in-loop
      await apply(row.product, row.suggestions[0]);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-label="Produtos sem NCM">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">Produtos sem NCM ({missing.length})</h3>
            <p className="text-xs text-slate-500">Sem NCM o produto não sai em NFC-e. As sugestões vêm dos produtos parecidos da empresa, das outras lojas da rede e do nome. Confira com o contador.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="rounded p-1 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {error && <p role="alert" className="mb-2 rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">{error}</p>}
          <ul className="divide-y divide-slate-100">
            {rows.map(({ product, suggestions }) => (
              <li key={product.id} className="py-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-800" title={product.name}>{product.name}</p>
                    <p className="text-[11px] text-slate-500">Código {product.sku} · {product.category}</p>
                  </div>
                  {done[product.id] ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700"><Check className="h-3.5 w-3.5" />NCM {done[product.id]} salvo</span>
                  ) : suggestions.length === 0 ? (
                    <span className="text-[11px] text-slate-400">Sem sugestão: preencha pelo lápis do produto no Catálogo.</span>
                  ) : null}
                </div>
                {!done[product.id] && suggestions.map(suggestion => (
                  <div key={suggestion.ncm} className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700">
                    <span>
                      NCM <span className="font-mono font-bold">{suggestion.ncm}</span>
                      {suggestion.cest ? <> · CEST <span className="font-mono">{formatCest(suggestion.cest)}</span></> : null}
                      <span className="block text-[10px] text-slate-500">{suggestion.reason}</span>
                    </span>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void apply(product, suggestion)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {busyId === product.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Aplicar
                    </button>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-5 py-3">
          <p className="text-[11px] text-slate-400">"Aplicar" grava só o NCM (e o CEST, se o produto não tiver).</p>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Fechar</button>
            {withSuggestion.length > 1 && (
              <button type="button" disabled={busyId !== null} onClick={() => void applyAll()} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
                Aplicar a 1ª sugestão em todos ({withSuggestion.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
