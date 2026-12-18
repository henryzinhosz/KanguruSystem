// CPF valido: 11 digitos com os dois digitos verificadores certos.
export function isValidCpf(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  const check = (length: number) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) sum += Number(digits[index]) * (length + 1 - index);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === Number(digits[9]) && check(10) === Number(digits[10]);
}

// CNPJ valido (so numeros): 14 digitos com os dois digitos verificadores certos.
// Mesma regra do banco (is_valid_cnpj).
export function isValidCnpj(value: string): boolean {
  const digits = value.replace(/\D/g, '');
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

// Cliente pode ser pessoa (CPF) ou empresa (CNPJ).
export function isValidDocument(value: string): boolean {
  const length = value.replace(/\D/g, '').length;
  return length === 14 ? isValidCnpj(value) : isValidCpf(value);
}

// Digitos completos (11 ou 14) para mostrar "invalido" so quando terminou de digitar.
export function isDocumentComplete(value: string): boolean {
  const length = value.replace(/\D/g, '').length;
  return length === 11 || length === 14;
}

export function documentLabel(value: string | null | undefined): 'CPF' | 'CNPJ' {
  return (value ?? '').replace(/\D/g, '').length === 14 ? 'CNPJ' : 'CPF';
}

export function maskCpf(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  return digits
    .replace(/^(\d{3})(\d)/, '$1.$2')
    .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1-$2');
}

// Ate 11 digitos: mascara de CPF; 12 a 14: mascara de CNPJ (00.000.000/0000-00).
export function maskDocument(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 14);
  if (digits.length <= 11) return maskCpf(digits);
  return digits
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2')
    .replace(/(\d{4})(\d)/, '$1-$2');
}

// CPF ou CNPJ formatado; outro tamanho volta como veio.
export function formatDocument(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '');
  if (digits.length === 11) return maskCpf(digits);
  if (digits.length === 14) return maskDocument(digits);
  return value ?? '';
}
