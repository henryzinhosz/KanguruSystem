import { useEffect, useState } from 'react';
import { CURRENCY_LABELS, fetchQuotes, formatPct, formatRate, type CurrencyCode, type Quote } from '../db/currency';

// Faixa girando no topo do ERP com dolar e euro (comercial e turismo) e a variacao do dia.
// Atualiza a cada 1 minuto; clicar abre a tela "Cotação de moedas".

const ORDER: CurrencyCode[] = ['USD-BRL', 'USD-BRLT', 'EUR-BRL', 'EUR-BRLT'];

export default function CurrencyTicker({ onOpen }: { onOpen: () => void }) {
  const [quotes, setQuotes] = useState<Partial<Record<CurrencyCode, Quote>>>({});

  useEffect(() => {
    let alive = true;
    const load = () => fetchQuotes().then(result => { if (alive) setQuotes(result); }).catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const loaded = ORDER.filter(code => quotes[code]).map(code => quotes[code] as Quote);
  if (loaded.length === 0) return null;
  // Repete para a faixa cobrir telas largas sem buraco.
  const items = [...loaded, ...loaded].map((quote, index) => ({ ...quote, key: `${quote.code}-${index}` }));

  const strip = (copy: number) => (
    <div className="flex shrink-0 items-center gap-8 pr-8" aria-hidden={copy > 0}>
      {items.map(quote => {
        const isTourism = quote.code.endsWith('T');
        const price = isTourism ? quote.ask : quote.bid;
        const up = quote.pctChange >= 0;
        return (
          <span key={`${copy}-${quote.key}`} className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="text-slate-400">{CURRENCY_LABELS[quote.code].short}</span>
            <span className="font-mono font-bold text-white">{formatRate(price)}</span>
            <span className={`font-mono font-bold ${up ? 'text-emerald-400' : 'text-rose-400'}`}>{up ? '▲' : '▼'} {formatPct(quote.pctChange)}</span>
          </span>
        );
      })}
    </div>
  );

  return (
    <button type="button" onClick={onOpen} title="Abrir Cotação de moedas" className="group relative block w-full overflow-hidden border-b border-slate-800 bg-slate-900 py-1 text-[11px]">
      <style>{'@keyframes currency-ticker{from{transform:translateX(0)}to{transform:translateX(-50%)}}'}</style>
      <div className="flex w-max group-hover:[animation-play-state:paused]" style={{ animation: 'currency-ticker 40s linear infinite' }}>
        {strip(0)}
        {strip(1)}
      </div>
    </button>
  );
}
