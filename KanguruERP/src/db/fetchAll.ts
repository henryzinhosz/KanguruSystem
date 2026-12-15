// O Supabase entrega no maximo 1.000 linhas por consulta e nao avisa quando corta.
// Toda lista que pode passar disso precisa ser lida por aqui, em paginas, ate acabar.
//
// A consulta PRECISA ter ordem fixa (terminar com .order() numa coluna unica): sem ela o banco
// pode repetir ou pular linhas entre uma pagina e outra.

export const PAGE_SIZE = 1000;

type PageResult = { data: unknown; error: unknown };

export async function fetchAllRows<T = any>(
  page: (from: number, to: number) => PromiseLike<PageResult>,
  // Identifica a linha: se alguem vender enquanto as paginas sao lidas, a lista anda uma posicao
  // e a ultima linha de uma pagina volta na seguinte. Sem isso ela contaria duas vezes.
  keyOf: (row: any) => string = row => String(row.id),
): Promise<T[]> {
  const rows = new Map<string, T>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const list = (data ?? []) as T[];
    list.forEach(row => {
      const key = keyOf(row);
      if (!rows.has(key)) rows.set(key, row);
    });
    if (list.length < PAGE_SIZE) return Array.from(rows.values());
  }
}

// Lista de ids grande demais para caber no endereco de uma consulta so: busca em grupos.
export async function fetchAllByIds<T = any>(
  ids: string[],
  page: (group: string[], from: number, to: number) => PromiseLike<PageResult>,
  keyOf?: (row: any) => string,
): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const group = ids.slice(start, start + 100);
    rows.push(...await fetchAllRows<T>((from, to) => page(group, from, to), keyOf));
  }
  return rows;
}
