// Sugestao de NCM/CEST/categoria pelo nome do produto (sem IA, sem custo).
// Duas fontes: (1) produtos parecidos que a PROPRIA empresa ja cadastrou com NCM (nunca de outra
// empresa) e (2) uma tabela de palavras com os itens comuns de loja de games, montada com os NCMs
// ja usados pela rede (validados pelo contador da loja do dono, 2026-11). Sempre so SUGESTAO:
// nada e preenchido sozinho e o contador do franqueado confere.

import type { Product } from '../types';
import { supabase } from './supabaseClient';

// Sugestao das OUTRAS empresas da mesma rede (migration 20261217): so o agregado, calculado no
// servidor (NCM usado por 2+ empresas em produtos parecidos). Sem a migration ou sem rede: vazio.
export interface NetworkNcm { ncm: string; cest: string | null; category: string | null; stores: number }

export async function fetchNetworkNcm(names: string[]): Promise<Record<string, NetworkNcm>> {
  const unique = Array.from(new Set(names.map(name => name.trim()).filter(name => name.length >= 3))).slice(0, 1000);
  if (unique.length === 0) return {};
  const { data, error } = await supabase.rpc('suggest_network_ncm', { p_names: unique });
  if (error || !data || typeof data !== 'object') return {};
  return data as Record<string, NetworkNcm>;
}

export interface NcmSuggestion {
  ncm: string;            // formato 0000.00.00
  cest: string | null;    // 7 digitos ou null
  category: string | null;
  reason: string;         // de onde veio (mostrado na tela)
}

interface Rule { test: RegExp; ncm: string; cest?: string; category: string; label: string }

// Ordem importa: o mais especifico primeiro (ex.: "cabo iphone" e cabo, nao celular).
const RULES: Rule[] = [
  { test: /pasta termica/, ncm: '3824.99.89', category: 'Peças', label: 'pasta térmica' },
  { test: /processador|\bryzen\b|\bintel core\b/, ncm: '8542.31.90', category: 'Peças', label: 'processador' },
  { test: /placa[ -]?mae|motherboard/, ncm: '8473.30.41', category: 'Peças', label: 'placa-mãe' },
  { test: /memoria ram|\bddr[345]\b/, ncm: '8473.30.42', cest: '2103500', category: 'Peças', label: 'memória RAM' },
  { test: /\bssd\b|\bnvme\b/, ncm: '8471.70.40', category: 'Peças', label: 'SSD' },
  { test: /placa de video|\brtx\b|\bgtx\b|\bradeon\b/, ncm: '8473.30.49', category: 'Peças', label: 'placa de vídeo' },
  { test: /gabinete/, ncm: '8473.30.19', cest: '2103500', category: 'Peças', label: 'gabinete' },
  { test: /cooler|ventoinha|\bfan\b/, ncm: '8414.59.90', cest: '2108800', category: 'Peças', label: 'cooler' },
  { test: /monitor/, ncm: '8528.52.00', cest: '2106800', category: 'Computadores', label: 'monitor' },
  { test: /\bjogos? (de )?(switch|nintendo)/, ncm: '8523.51.90', category: 'Videogames', label: 'jogo de Nintendo' },
  { test: /\bjogos? (de )?(ps ?[2345]|play ?[2345]|playstation|xbox|pc)\b/, ncm: '8523.49.90', category: 'Videogames', label: 'jogo de videogame' },
  { test: /carta|cards?\b|booster|pokemon tcg|blister/, ncm: '9504.40.00', category: 'Cards', label: 'cartas' },
  { test: /figurinha|album/, ncm: '4911.91.00', category: 'Cards', label: 'figurinhas' },
  { test: /mouse ?pad|mousepad/, ncm: '4016.10.90', category: 'Periféricos', label: 'mousepad' },
  { test: /pelicula/, ncm: '3919.90.90', category: 'Acessórios', label: 'película' },
  { test: /capa|\bcase\b|queise|estojo|bolsa|mochila/, ncm: '4202.92.00', category: 'Acessórios', label: 'capa/estojo' },
  { test: /^suporte|\bsuporte (de |para |p )?(celular|cel|tel|tablet|controle|headset|monitor|tv|note)/, ncm: '3926.90.90', category: 'Acessórios', label: 'suporte' },
  { test: /cabo|\bhdmi\b.*\d ?m|\blan\b|ethernet/, ncm: '8544.42.00', cest: '1200700', category: 'Cabos', label: 'cabo' },
  { test: /power ?bank|bateria/, ncm: '8507.60.00', category: 'Carregadores', label: 'power bank/bateria' },
  { test: /\bfonte\b/, ncm: '8504.40.21', category: 'Carregadores', label: 'fonte' },
  { test: /carregador|base carregadora|dock/, ncm: '8504.40.10', cest: '2103700', category: 'Carregadores', label: 'carregador' },
  { test: /pilha/, ncm: '8506.10.19', category: 'Acessórios', label: 'pilha' },
  { test: /(adaptador|receptor|dongle).*(wi-?fi|bluetooth|wireless)|(wi-?fi|bluetooth).*(adaptador|receptor)/, ncm: '8517.62.77', category: 'Adaptadores', label: 'adaptador sem fio' },
  { test: /filtro de linha|regua/, ncm: '8536.30.00', category: 'Adaptadores', label: 'filtro de linha' },
  { test: /adaptador|\botg\b|conector|tomada|benjamin/, ncm: '8536.69.90', cest: '1200400', category: 'Adaptadores', label: 'adaptador' },
  { test: /controle|joy-?con|dual ?sense|dual ?shock|gamepad|volante/, ncm: '9504.50.00', category: 'Videogames', label: 'controle' },
  { test: /headset|fone|earphone|airpods|\btws\b/, ncm: '8518.30.00', cest: '2105700', category: 'Fones', label: 'fone/headset' },
  { test: /caixa de som|\bcx som\b|speaker|sound ?bar|\bjbl\b/, ncm: '8518.22.00', cest: '2105700', category: 'Caixas de som', label: 'caixa de som' },
  { test: /microfone|micro fone|lapela/, ncm: '8518.10.90', cest: '2105700', category: 'Periféricos', label: 'microfone' },
  { test: /mouse/, ncm: '8471.60.53', cest: '2103100', category: 'Periféricos', label: 'mouse' },
  { test: /teclado/, ncm: '8471.60.52', cest: '2103100', category: 'Periféricos', label: 'teclado' },
  { test: /web ?cam|camera/, ncm: '8525.89.29', category: 'Periféricos', label: 'câmera' },
  { test: /pen ?drive/, ncm: '8523.51.90', category: 'Acessórios', label: 'pendrive' },
  { test: /cartao de memoria|micro ?sd/, ncm: '8523.51.10', cest: '2106200', category: 'Acessórios', label: 'cartão de memória' },
  { test: /pelucia/, ncm: '9503.00.31', category: 'Geek', label: 'pelúcia' },
  { test: /funko|boneco|boneca|action figure|figure|miniatura|diorama/, ncm: '9503.00.99', category: 'Geek', label: 'boneco/colecionável' },
  { test: /caneca/, ncm: '6912.00.00', cest: '1400900', category: 'Geek', label: 'caneca' },
  { test: /copo|garrafa|squeeze|tumbler/, ncm: '3924.10.00', cest: '1400600', category: 'Geek', label: 'copo/garrafa' },
  { test: /almofada/, ncm: '9404.90.00', category: 'Geek', label: 'almofada' },
  { test: /smart ?watch|relogio inteligente/, ncm: '8517.62.77', cest: '2112700', category: 'Acessórios', label: 'smartwatch' },
  { test: /celular|smartphone|iphone|redmi|galaxy|motorola|poco/, ncm: '8517.13.00', cest: '2105301', category: 'Celulares', label: 'celular' },
  { test: /notebook|\bnote\b|tablet|ipad|\bpad\b/, ncm: '8471.30.19', cest: '2102800', category: 'Computadores', label: 'notebook/tablet' },
  { test: /pc (montado|gamer)|computador/, ncm: '8471.50.10', category: 'Computadores', label: 'computador' },
  { test: /\bps ?[2345]\b|playstation|\bxbox\b|nintendo|switch|console|video ?game|mini ?game|\bpsp\b/, ncm: '9504.50.00', cest: '2107900', category: 'Videogames', label: 'console' },
  { test: /ring ?light|luminaria|led/, ncm: '9405.42.00', category: 'Acessórios', label: 'iluminação' },
  { test: /tripe|bastao de selfie|pau de selfie/, ncm: '9620.00.00', category: 'Acessórios', label: 'tripé' },
  { test: /suporte|base\b/, ncm: '3926.90.90', category: 'Acessórios', label: 'suporte' },
];

const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'para', 'p', 'c', 's', 'e', 'em', 'sem', 'the', 'and', 'kit', 'novo', 'usado', 'seminovo', 'preto', 'branco', 'azul', 'rosa', 'vermelho']);

export function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function tokens(name: string): string[] {
  return normalizeName(name).split(' ').filter(word => word.length >= 3 && !STOP.has(word));
}

export function formatNcm(value: string | null | undefined): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length === 8 ? `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6)}` : null;
}

// Ate 3 sugestoes: produtos parecidos da empresa, depois os da rede, depois a tabela de palavras.
export function suggestNcm(name: string, products: Product[], excludeId?: string | null, network?: NetworkNcm | null): NcmSuggestion[] {
  const text = normalizeName(name);
  if (text.length < 3) return [];
  const out: NcmSuggestion[] = [];

  // (1) Produtos parecidos da propria empresa (com NCM valido).
  const mine = tokens(name);
  if (mine.length > 0) {
    const needed = mine.length === 1 ? 1 : 2;
    // A 1a palavra costuma ser o tipo do produto ("capa", "cabo", "controle"): precisa ser igual,
    // senao "Capa controle PS5" viraria NCM de controle.
    const scored = products
      .filter(product => product.id !== excludeId && !product.archivedAt && formatNcm(product.ncm))
      .map(product => {
        const theirList = tokens(product.name);
        const theirs = new Set(theirList);
        const sameType = theirList[0] === mine[0];
        return { product, score: sameType ? mine.filter(word => theirs.has(word)).length : 0 };
      })
      .filter(item => item.score >= needed)
      .sort((a, b) => b.score - a.score);
    if (scored.length > 0) {
      const best = scored[0].score;
      const top = scored.filter(item => item.score === best);
      const votes = new Map<string, { count: number; sample: Product }>();
      top.forEach(({ product }) => {
        const key = formatNcm(product.ncm)!;
        const current = votes.get(key);
        votes.set(key, { count: (current?.count ?? 0) + 1, sample: current?.sample ?? product });
      });
      const [ncm, vote] = [...votes.entries()].sort((a, b) => b[1].count - a[1].count)[0];
      out.push({
        ncm,
        cest: (vote.sample.cest || '').replace(/\D/g, '') || null,
        category: vote.sample.category || null,
        reason: vote.count > 1 ? `igual a ${vote.count} produtos parecidos já cadastrados (ex.: "${vote.sample.name}")` : `igual a "${vote.sample.name}", já cadastrado`,
      });
    }
  }

  // (2) Outras empresas da mesma rede (so o agregado).
  if (network?.ncm) {
    const same = out.find(item => item.ncm === network.ncm);
    if (same) {
      same.reason += ` · também usado por ${network.stores} lojas da rede`;
    } else {
      out.push({ ncm: network.ncm, cest: network.cest, category: network.category, reason: `usado por ${network.stores} lojas da rede em produtos parecidos` });
    }
  }

  // (3) Tabela de palavras.
  const rule = RULES.find(item => item.test.test(text));
  if (rule && !out.some(item => item.ncm === rule.ncm)) {
    out.push({ ncm: rule.ncm, cest: rule.cest ?? null, category: rule.category, reason: `pelo nome (${rule.label})` });
  }
  return out.slice(0, 3);
}

export function formatCest(value: string | null | undefined): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length === 7 ? `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5)}` : '';
}
