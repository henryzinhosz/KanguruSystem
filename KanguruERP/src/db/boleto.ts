// Leitura do codigo de barras / linha digitavel de boletos (padrao FEBRABAN).
// - Boleto bancario: 44 numeros (codigo de barras) ou 47 (linha digitavel). Traz valor e vencimento.
// - Conta de consumo / tributo (comeca com 8): 44 ou 48 numeros. Traz o valor; o vencimento nao
//   tem lugar padrao no codigo (cada empresa usa de um jeito), entao nao e lido.
// Confere todos os digitos verificadores: numero digitado errado = "invalido".

export interface BoletoInfo {
  kind: 'BANCARIO' | 'CONSUMO';
  valid: boolean;
  barcode: string;          // 44 numeros (quando deu para montar)
  amount: number | null;    // null = boleto sem valor no codigo
  dueDate: string | null;   // AAAA-MM-DD; null = sem vencimento no codigo
  problem?: string;
}

const onlyDigits = (value: string) => value.replace(/\D/g, '');

function mod10(block: string): number {
  let sum = 0;
  let weight = 2;
  for (let index = block.length - 1; index >= 0; index -= 1) {
    let product = Number(block[index]) * weight;
    if (product > 9) product = Math.floor(product / 10) + (product % 10);
    sum += product;
    weight = weight === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

function weightedMod11(block: string): number {
  let sum = 0;
  let weight = 2;
  for (let index = block.length - 1; index >= 0; index -= 1) {
    sum += Number(block[index]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  return sum % 11;
}

// DV geral do boleto bancario: 0, 10 e 11 viram 1.
function bankDv(block: string): number {
  const dv = 11 - weightedMod11(block);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

// DV de arrecadacao (modulo 11): 10 e 11 viram 0.
function collectionDv11(block: string): number {
  const dv = 11 - weightedMod11(block);
  return dv >= 10 ? 0 : dv;
}

const utcKey = (date: Date) => date.toISOString().slice(0, 10);
const addDaysUtc = (base: string, days: number) => {
  const date = new Date(`${base}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return utcKey(date);
};

// Fator de vencimento: dias desde 07/10/1997. Em 22/02/2025 chegou a 9999 e recomecou em 1000.
// Fica a data (das duas possiveis) mais perto de hoje.
function dueDateFromFactor(factor: number, today = new Date()): string | null {
  if (!factor) return null;
  const candidates = [addDaysUtc('1997-10-07', factor)];
  if (factor >= 1000) candidates.push(addDaysUtc('2025-02-22', factor - 1000));
  const now = today.getTime();
  return candidates.sort((a, b) =>
    Math.abs(new Date(`${a}T12:00:00Z`).getTime() - now) - Math.abs(new Date(`${b}T12:00:00Z`).getTime() - now))[0];
}

function parseBank(digits: string): BoletoInfo {
  let barcode = digits;
  if (digits.length === 47) {
    const fields = [digits.slice(0, 10), digits.slice(10, 21), digits.slice(21, 32)];
    const wrongField = fields.findIndex(field => mod10(field.slice(0, -1)) !== Number(field.slice(-1)));
    if (wrongField >= 0) {
      return { kind: 'BANCARIO', valid: false, barcode: '', amount: null, dueDate: null, problem: `Número errado no ${wrongField + 1}º bloco da linha digitável.` };
    }
    barcode = digits.slice(0, 4) + digits[32] + digits.slice(33, 47) + digits.slice(4, 9) + digits.slice(10, 20) + digits.slice(21, 31);
  }
  if (barcode.length !== 44) return { kind: 'BANCARIO', valid: false, barcode: '', amount: null, dueDate: null, problem: 'Boleto bancário tem 44 ou 47 números.' };
  if (bankDv(barcode.slice(0, 4) + barcode.slice(5)) !== Number(barcode[4])) {
    return { kind: 'BANCARIO', valid: false, barcode, amount: null, dueDate: null, problem: 'Dígito verificador não confere: confira os números.' };
  }
  const cents = Number(barcode.slice(9, 19));
  return {
    kind: 'BANCARIO',
    valid: true,
    barcode,
    amount: cents > 0 ? cents / 100 : null,
    dueDate: dueDateFromFactor(Number(barcode.slice(5, 9))),
  };
}

function parseCollection(digits: string): BoletoInfo {
  const valueId = digits[2];
  const useMod10 = valueId === '6' || valueId === '7';
  if (!['6', '7', '8', '9'].includes(valueId)) {
    return { kind: 'CONSUMO', valid: false, barcode: '', amount: null, dueDate: null, problem: 'Código de conta de consumo não reconhecido.' };
  }
  const blockDv = (block: string) => (useMod10 ? mod10(block) : collectionDv11(block));
  let barcode = digits;
  if (digits.length === 48) {
    const blocks = [0, 1, 2, 3].map(index => digits.slice(index * 12, index * 12 + 12));
    const wrong = blocks.findIndex(block => blockDv(block.slice(0, 11)) !== Number(block[11]));
    if (wrong >= 0) {
      return { kind: 'CONSUMO', valid: false, barcode: '', amount: null, dueDate: null, problem: `Número errado no ${wrong + 1}º bloco da linha digitável.` };
    }
    barcode = blocks.map(block => block.slice(0, 11)).join('');
  }
  if (barcode.length !== 44) return { kind: 'CONSUMO', valid: false, barcode: '', amount: null, dueDate: null, problem: 'Conta de consumo tem 44 ou 48 números.' };
  if (blockDv(barcode.slice(0, 3) + barcode.slice(4)) !== Number(barcode[3])) {
    return { kind: 'CONSUMO', valid: false, barcode, amount: null, dueDate: null, problem: 'Dígito verificador não confere: confira os números.' };
  }
  // 6 e 8 = valor efetivo em reais; 7 e 9 = quantidade de moeda/indice (nao e valor).
  const cents = valueId === '6' || valueId === '8' ? Number(barcode.slice(4, 15)) : 0;
  return { kind: 'CONSUMO', valid: true, barcode, amount: cents > 0 ? cents / 100 : null, dueDate: null };
}

// Devolve null se ainda nao tem numeros suficientes para ler.
export function parseBoleto(input: string): BoletoInfo | null {
  const digits = onlyDigits(input);
  if (![44, 47, 48].includes(digits.length)) return null;
  if (digits[0] === '8' && digits.length !== 47) return parseCollection(digits);
  return parseBank(digits);
}
