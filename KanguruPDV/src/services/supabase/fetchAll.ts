// O Supabase entrega no maximo 1.000 linhas por consulta e nao avisa quando corta: lista com
// todos os produtos precisa ser lida em paginas. A consulta PRECISA ter ordem fixa (coluna unica).

const PAGE_SIZE = 1000;

export async function fetchAllRows(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const list = (data ?? []) as Record<string, unknown>[];
    rows.push(...list);
    if (list.length < PAGE_SIZE) return rows;
  }
}
