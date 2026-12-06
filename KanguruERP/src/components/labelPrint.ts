// Etiquetas de produto (2.7b Parte 3): impressas pela janela de impressao do navegador,
// usando o driver da impressora de etiquetas instalada no Windows (ex.: App Tech 320B, Zebra GC420t).
// Formatos: 60x40 e 60x30 (uma etiqueta por linha), 33x21 com 3 por linha (rolo de Novo Hamburgo)
// e Personalizado (largura, altura, etiquetas por linha, espaco entre elas, margem).
// Rolo com varias por linha: cada "pagina" impressa e uma linha inteira do rolo.
// Codigo de barras Code 128 (aceita letras, numeros e hifen).
// Produto com serial: uma etiqueta por unidade, com DOIS codigos de barras (codigo do produto
// e serial), para o vendedor bipar qualquer um dos dois.

export type LabelFormat = '60x40' | '60x30' | '33x21x3' | 'custom';

export interface LabelLayout {
  width: number;    // mm, uma etiqueta
  height: number;   // mm
  columns: number;  // etiquetas por linha do rolo
  gap: number;      // mm entre duas etiquetas vizinhas
  margin: number;   // mm antes da primeira etiqueta
}

export interface LabelSettings {
  format: LabelFormat;
  custom: LabelLayout;
  // Ajuste fino (espaco e margem) dos formatos com varias por linha, por formato.
  tweaks: Partial<Record<LabelFormat, { gap: number; margin: number }>>;
}

export const LABEL_PRESETS: Record<Exclude<LabelFormat, 'custom'>, LabelLayout> = {
  '60x40': { width: 60, height: 40, columns: 1, gap: 0, margin: 0 },
  '60x30': { width: 60, height: 30, columns: 1, gap: 0, margin: 0 },
  // 3 x 33 + 2 x 2,5 = 104 mm: largura maxima de impressao da GC420t (203 dpi).
  '33x21x3': { width: 33, height: 21, columns: 3, gap: 2.5, margin: 0 },
};

export const LABEL_FORMAT_NAMES: Record<LabelFormat, string> = {
  '60x40': '60 × 40 mm',
  '60x30': '60 × 30 mm',
  '33x21x3': '33 × 21 mm (3 por linha)',
  custom: 'Personalizado',
};

export interface LabelData {
  name: string;
  price: number;
  code: string;
  serial?: string;
}

// Tabela padrao do Code 128 (larguras barra/espaco em modulos), valores 0..106.
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104;
const START_C = 105;
const CODE_B = 100; // dentro do conjunto C: passa para o B
const CODE_C = 99;  // dentro do conjunto B: passa para o C
const STOP = 106;

// Valores do Code 128. Trechos de numeros usam o conjunto C (2 digitos por simbolo, bem mais
// curto); letras usam o B. Codigo mais curto = barras mais grossas = leitura mais facil
// nas etiquetas pequenas.
function code128Values(text: string): number[] {
  const clean = Array.from(text).filter(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) <= 126).join('');
  const isDigit = (char: string) => char >= '0' && char <= '9';
  const digitRun = (from: number) => {
    let end = from;
    while (end < clean.length && isDigit(clean[end])) end += 1;
    return end - from;
  };
  const values: number[] = [];
  let set: 'B' | 'C' = digitRun(0) >= 4 ? 'C' : 'B';
  values.push(set === 'C' ? START_C : START_B);
  let index = 0;
  while (index < clean.length) {
    if (set === 'C') {
      if (digitRun(index) >= 2) {
        values.push(Number(clean.slice(index, index + 2)));
        index += 2;
      } else {
        values.push(CODE_B);
        set = 'B';
      }
      continue;
    }
    const run = digitRun(index);
    const reachesEnd = index + run === clean.length;
    if (run >= 6 || (reachesEnd && run >= 4)) {
      if (run % 2 === 1) {
        values.push(clean.charCodeAt(index) - 32);
        index += 1;
      }
      values.push(CODE_C);
      set = 'C';
      continue;
    }
    values.push(clean.charCodeAt(index) - 32);
    index += 1;
  }
  const checksum = values.reduce((sum, value, position) => sum + value * (position === 0 ? 1 : position), 0) % 103;
  values.push(checksum, STOP);
  return values;
}

// SVG do codigo de barras. Largura total em mm; a altura vem do CSS.
export function code128Svg(text: string, maxWidthMm: number, quiet = 8): string {
  const widths = code128Values(text).map(value => PATTERNS[value]).join('');
  let x = quiet;
  const bars: string[] = [];
  Array.from(widths).forEach((digit, index) => {
    const width = Number(digit);
    if (index % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${width}" height="10"/>`);
    x += width;
  });
  const total = x + quiet;
  // Modulo de 0,25 mm (2 pontos em 203 dpi) quando cabe; senao encolhe para caber na etiqueta.
  const widthMm = Math.min(maxWidthMm, total * 0.25);
  return `<svg class="bars" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 10" preserveAspectRatio="none" shape-rendering="crispEdges" style="width:${widthMm.toFixed(2)}mm">${bars.join('')}</svg>`;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string));

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

// Tamanho do texto pela etiqueta: grande (60x40), media (60x30) ou mini (33x21 e parecidas).
type Tier = 'large' | 'medium' | 'mini';
function tierOf(layout: LabelLayout): Tier {
  if (layout.width < 45 || layout.height < 26) return 'mini';
  return layout.height < 35 ? 'medium' : 'large';
}

function labelHtml(label: LabelData, layout: LabelLayout, tier: Tier): string {
  const e = escapeHtml;
  const padX = tier === 'mini' ? 0.8 : 2;
  const usable = Math.max(10, layout.width - padX * 2);
  const quiet = tier === 'mini' ? 5 : 8;
  const name = `<div class="name">${e(label.name)}</div>`;
  const price = `<div class="price">${money.format(label.price)}</div>`;
  const codeBlock = `<div class="code">${code128Svg(label.code, usable, quiet)}<div class="caption">Cód: ${e(label.code)}</div></div>`;
  const serialBlock = label.serial
    ? `<div class="code">${code128Svg(label.serial, usable, quiet)}<div class="caption">${tier === 'mini' ? 'S/N' : 'Serial'}: ${e(label.serial)}</div></div>`
    : '';
  const classes = ['label', tier === 'medium' ? 'small' : '', tier === 'mini' ? 'mini' : '', label.serial ? 'with-serial' : ''].filter(Boolean).join(' ');
  return `<section class="${classes}">${name}${price}${codeBlock}${serialBlock}</section>`;
}

export function pageWidthOf(layout: LabelLayout): number {
  const columns = Math.max(1, layout.columns);
  return layout.margin * 2 + layout.width * columns + layout.gap * (columns - 1);
}

const mm = (value: number) => `${Number(value.toFixed(2))}mm`;

export function buildLabelsHtml(labels: LabelData[], layout: LabelLayout, options: { outline?: boolean } = {}): string {
  const tier = tierOf(layout);
  const columns = Math.max(1, Math.floor(layout.columns));
  const rows: LabelData[][] = [];
  for (let index = 0; index < labels.length; index += columns) rows.push(labels.slice(index, index + columns));
  const pageWidth = pageWidthOf({ ...layout, columns });
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Etiquetas</title>
<style>
  @page { size: ${mm(pageWidth)} ${mm(layout.height)}; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; }
  .row { width: ${mm(pageWidth)}; height: ${mm(layout.height)}; padding-left: ${mm(layout.margin)}; display: flex; gap: ${mm(layout.gap)}; overflow: hidden; page-break-after: always; break-after: page; }
  .row:last-child { page-break-after: auto; break-after: auto; }
  .label { flex: none; width: ${mm(layout.width)}; height: ${mm(layout.height)}; padding: 1.5mm 2mm; overflow: hidden; display: flex; flex-direction: column; align-items: center; }
  ${options.outline ? '.label { outline: 0.2mm solid #000; outline-offset: -0.2mm; }' : ''}
  .name { width: 100%; font-size: 8.5pt; font-weight: bold; line-height: 1.15; text-align: center; max-height: 2.3em; overflow: hidden; }
  .price { font-size: 14pt; font-weight: bold; line-height: 1.1; margin: 0.4mm 0 0.6mm; }
  .code { display: flex; flex-direction: column; align-items: center; max-width: 100%; }
  .bars { display: block; height: 11mm; fill: #000; }
  .with-serial .bars { height: 6.5mm; }
  .caption { font-size: 7pt; font-weight: bold; line-height: 1.1; margin-top: 0.3mm; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .with-serial .code + .code { margin-top: 0.8mm; }
  .small { padding: 1mm 2mm; }
  .small .name { font-size: 7.5pt; max-height: 1.15em; white-space: nowrap; text-overflow: ellipsis; }
  .small .price { font-size: 11pt; margin: 0.2mm 0 0.4mm; }
  .small .bars { height: 8mm; }
  .small.with-serial .bars { height: 5mm; }
  .small .caption { font-size: 6pt; }
  .small.with-serial .code + .code { margin-top: 0.4mm; }
  .mini { padding: 0.7mm 0.8mm; justify-content: center; }
  .mini .name { font-size: 6pt; line-height: 1.1; max-height: 1.1em; white-space: nowrap; text-overflow: ellipsis; }
  .mini .price { font-size: 9.5pt; line-height: 1; margin: 0.2mm 0 0.4mm; }
  .mini .bars { height: 7mm; }
  .mini.with-serial .price { font-size: 8.5pt; margin: 0.1mm 0 0.2mm; }
  .mini.with-serial .bars { height: 3.8mm; }
  .mini .caption { font-size: 5pt; line-height: 1; margin-top: 0.2mm; }
  .mini.with-serial .caption { font-size: 4.5pt; }
  .mini.with-serial .code + .code { margin-top: 0.4mm; }
</style>
</head>
<body>
${rows.map(row => `<div class="row">${row.map(label => labelHtml(label, layout, tier)).join('')}</div>`).join('\n')}
</body>
</html>`;
}

// Mesmo jeito dos outros impressos do ERP: iframe invisivel (nao e bloqueado como pop-up).
export function printLabels(labels: LabelData[], layout: LabelLayout, options: { outline?: boolean } = {}) {
  if (labels.length === 0) return;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  Object.assign(frame.style, { position: 'fixed', width: '0', height: '0', border: '0', right: '0', bottom: '0' });
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(buildLabelsHtml(labels, layout, options));
  doc.close();
  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500), { once: true });
  setTimeout(() => {
    win.focus();
    win.print();
    setTimeout(() => frame.isConnected && frame.remove(), 60000);
  }, 150);
}

// Escolha guardada no navegador de cada computador (cada loja tem o seu rolo).
const SETTINGS_KEY = 'kanguru.labelSettings';
const OLD_SIZE_KEY = 'kanguru.labelSize';

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, number));
};

export function sanitizeLayout(layout: Partial<LabelLayout> | undefined, fallback: LabelLayout): LabelLayout {
  return {
    width: clamp(layout?.width, 15, 110, fallback.width),
    height: clamp(layout?.height, 10, 100, fallback.height),
    columns: Math.round(clamp(layout?.columns, 1, 5, fallback.columns)),
    gap: clamp(layout?.gap, 0, 10, fallback.gap),
    margin: clamp(layout?.margin, 0, 10, fallback.margin),
  };
}

export function defaultLabelSettings(): LabelSettings {
  return { format: '60x40', custom: { ...LABEL_PRESETS['33x21x3'] }, tweaks: {} };
}

export function loadLabelSettings(): LabelSettings {
  const fallback = defaultLabelSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      return { ...fallback, format: localStorage.getItem(OLD_SIZE_KEY) === '60x30' ? '60x30' : '60x40' };
    }
    const parsed = JSON.parse(raw) as Partial<LabelSettings>;
    const format: LabelFormat = parsed.format && parsed.format in LABEL_FORMAT_NAMES ? parsed.format : '60x40';
    const tweaks: LabelSettings['tweaks'] = {};
    for (const [key, value] of Object.entries(parsed.tweaks ?? {})) {
      if (!(key in LABEL_FORMAT_NAMES) || !value) continue;
      tweaks[key as LabelFormat] = { gap: clamp(value.gap, 0, 10, 0), margin: clamp(value.margin, 0, 10, 0) };
    }
    return { format, custom: sanitizeLayout(parsed.custom, fallback.custom), tweaks };
  } catch {
    return fallback;
  }
}

export function saveLabelSettings(settings: LabelSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // sem armazenamento: so nao lembra a escolha
  }
}

export function resolveLabelLayout(settings: LabelSettings): LabelLayout {
  if (settings.format === 'custom') return sanitizeLayout(settings.custom, LABEL_PRESETS['33x21x3']);
  const preset = LABEL_PRESETS[settings.format];
  const tweak = settings.tweaks[settings.format];
  return tweak && preset.columns > 1 ? { ...preset, gap: tweak.gap, margin: tweak.margin } : preset;
}
