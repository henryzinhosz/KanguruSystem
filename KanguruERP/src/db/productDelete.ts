import { supabase } from './supabaseClient';

// Excluir produto (migration 20261214): só o dono.
// APAGAR = sem história, sai de vez; ARQUIVAR = com história, estoque zerado e cadastro escondido;
// BLOQUEADO = reserva ativa ou unidade com serial ainda em estoque.

export type ProductDeleteMode = 'APAGAR' | 'ARQUIVAR' | 'BLOQUEADO';

export interface ProductDeletePreview {
  mode: ProductDeleteMode;
  name: string;
  sku: string;
  stock: number;
  archived: boolean;
  history: string[];
  blockers: string[];
}

const clean = (error: { message?: string } | null) => {
  const message = error?.message || 'Não foi possível concluir.';
  if (/get_product_delete_preview|delete_product|product_delete_check/.test(message) && /function|não existe|does not exist/i.test(message)) {
    return new Error('A exclusão de produtos ainda não foi ativada no banco (falta aplicar a atualização 20261214).');
  }
  return new Error(message.replace(/^.*?ERROR:\s*/, ''));
};

export async function getProductDeletePreview(productId: string): Promise<ProductDeletePreview> {
  const { data, error } = await supabase.rpc('get_product_delete_preview', { p_product_id: productId });
  if (error) throw clean(error);
  const raw = (data || {}) as Record<string, unknown>;
  return {
    mode: (raw.mode as ProductDeleteMode) || 'BLOQUEADO',
    name: String(raw.name ?? ''),
    sku: String(raw.sku ?? ''),
    stock: Number(raw.stock ?? 0),
    archived: Boolean(raw.archived),
    history: Array.isArray(raw.history) ? (raw.history as string[]) : [],
    blockers: Array.isArray(raw.blockers) ? (raw.blockers as string[]) : [],
  };
}

export async function deleteProduct(productId: string): Promise<ProductDeleteMode> {
  const { data, error } = await supabase.rpc('delete_product', { p_product_id: productId });
  if (error) throw clean(error);
  return ((data as Record<string, unknown>)?.mode as ProductDeleteMode) || 'ARQUIVAR';
}
