// CPF (pessoa) ou CNPJ (empresa) do cliente. Mesmas regras do banco
// (is_valid_cpf / is_valid_cnpj) e do PDV (src/app/cpf.ts). CNPJ so com numeros.

const onlyDigits = (value: string) => value.replace(/\D/g, '');

export function isValidCpf(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  const check = (length: number) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) sum += Number(digits[index]) * (length + 1 - index);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === Number(digits[9]) && check(10) === Number(digits[10]);
}

export function isValidCnpj(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) return false;
  const check = (length: number) => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let index = 0; index < length; index += 1) sum += Number(digits[index]) * weights[index];
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return check(12) === Number(digits[12]) && check(13) === Number(digits[13]);
}

export function isValidDocument(value: string): boolean {
  return onlyDigits(value).length === 14 ? isValidCnpj(value) : isValidCpf(value);
}

export function documentLabel(value: string | null | undefined): 'CPF' | 'CNPJ' {
  return onlyDigits(value ?? '').length === 14 ? 'CNPJ' : 'CPF';
}

// Ate 11 digitos: mascara de CPF; 12 a 14: mascara de CNPJ (00.000.000/0000-00).
export function maskDocument(value: string): string {
  const digits = onlyDigits(value).slice(0, 14);
  if (digits.length <= 11) {
    return digits
      .replace(/^(\d{3})(\d)/, '$1.$2')
      .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d)/, '.$1-$2');
  }
  return digits
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2')
    .replace(/(\d{4})(\d)/, '$1-$2');
}

// CPF ou CNPJ formatado; outro tamanho volta como veio.
export function formatDocument(value: string | null | undefined): string {
  const length = onlyDigits(value ?? '').length;
  return length === 11 || length === 14 ? maskDocument(value ?? '') : value ?? '';
}
