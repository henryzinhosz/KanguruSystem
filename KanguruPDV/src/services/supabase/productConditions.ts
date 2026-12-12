import { supabase } from './client';
import { fetchAllRows } from './fetchAll';

// Estado do produto (migration 20261216): so os que NAO sao novos (Seminovo / Recondicionado).
// Fica em memoria e numa copia local para funcionar sem internet e na hora de imprimir o cupom.
// Sem a migration (ou sem conexao) o mapa fica vazio e tudo aparece como novo.

export type ProductCondition = 'NOVO' | 'SEMINOVO' | 'RECONDICIONADO';

const STORAGE_KEY = 'kanguru.productConditions';
let bySku = new Map<string, ProductCondition>();
let byProductId = new Map<string, ProductCondition>();

function store(rows: { productId: string; sku: string; condition: ProductCondition }[]) {
  bySku = new Map(rows.map((row) => [row.sku.toUpperCase(), row.condition]));
  byProductId = new Map(rows.map((row) => [row.productId, row.condition]));
}

try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) store(JSON.parse(saved));
} catch {
  // sem copia local: espera a primeira carga
}

export async function loadProductConditions(): Promise<void> {
  const data = await fetchAllRows((from, to) => supabase.rpc('get_pos_product_conditions').order('product_id').range(from, to)).catch(() => null);
  if (!data) return;
  const rows = data
    .map((row) => ({
      productId: String(row.product_id),
      sku: String(row.sku ?? ''),
      condition: String(row.condition ?? 'NOVO') as ProductCondition,
    }))
    .filter((row) => row.condition === 'SEMINOVO' || row.condition === 'RECONDICIONADO');
  store(rows);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  } catch {
    // sem armazenamento: so fica em memoria
  }
}

export function findProductCondition(key: { productId?: string | null; sku?: string | null }): ProductCondition {
  if (key.productId && byProductId.has(key.productId)) return byProductId.get(key.productId) ?? 'NOVO';
  if (key.sku && bySku.has(key.sku.toUpperCase())) return bySku.get(key.sku.toUpperCase()) ?? 'NOVO';
  return 'NOVO';
}

// Texto para tela e cupom (null = novo, nao mostra nada).
export function conditionLabel(condition: ProductCondition): string | null {
  if (condition === 'SEMINOVO') return 'Produto seminovo';
  if (condition === 'RECONDICIONADO') return 'Produto recondicionado';
  return null;
}
