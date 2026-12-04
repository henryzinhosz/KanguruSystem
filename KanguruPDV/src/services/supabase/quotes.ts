import { supabase } from './client';

// Orcamento de PC pelo PDV com a sessao do terminal. Etapa 1: nao gera venda nem mexe no estoque.

export const PART_TYPES = [
  'Processador', 'Placa-mãe', 'Memória RAM', 'SSD', 'HD', 'Placa de vídeo', 'Fonte', 'Gabinete',
  'Cooler', 'Monitor', 'Periférico', 'Montagem', 'Outro',
];

export type QuoteKind = 'QUOTE' | 'TEMPLATE';

export interface QuoteLine {
  source: 'TYPED' | 'STOCK';
  partType: string;
  description: string;
  productId: string | null;
  sku: string | null;
  quantity: number;
  unitCost: number | null;
  marginPercent: number | null;
  unitPrice: number;
  lineTotal: number;
}

export interface QuoteRecord {
  quoteId: string;
  kind: QuoteKind;
  quoteNumber: number | null;
  status: 'ABERTO' | 'CONVERTIDO' | 'VENDIDO' | 'CANCELADO';
  title: string;
  customerName: string | null;
  customerPhone: string | null;
  validUntil: string | null;
  isExpired: boolean;
  installmentMarkup: number;
  items: QuoteLine[];
  totalCost: number;
  totalPrice: number;
  sellerCode: string | null;
  sellerName: string | null;
  marginApproved: boolean;
  productId: string | null;
  saleId: string | null;
  soldAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuoteConversion {
  quote: QuoteRecord;
  productId: string;
  sku: string;
  stockLines: Array<{ productId: string; sku: string | null; quantity: number }>;
}

export interface QuoteSettings {
  minMargin: number;
  installmentMarkup: number;
  validDays: number;
}

export interface PartSuggestion {
  source: 'COTACAO' | 'FORNECEDOR';
  name: string;
  partType: string | null;
  cost: number;
  date: string;
  supplier: string | null;
}

export interface SaveQuoteInput {
  quoteId: string | null;
  kind: QuoteKind;
  title: string;
  customerName: string;
  customerPhone: string;
  sellerCode: string | null;
  validUntil: string | null;
  installmentMarkup: number;
  items: Array<Pick<QuoteLine, 'partType' | 'description' | 'productId' | 'quantity' | 'unitCost' | 'unitPrice'>>;
  adminPassword: string | null;
}

export type SaveQuoteResult =
  | { status: 'OK'; quote: QuoteRecord }
  | { status: 'PASSWORD_REQUIRED'; minMargin: number }
  | { status: 'INVALID'; remainingAttempts: number }
  | { status: 'LOCKED'; lockedUntil: string }
  | { status: 'INVALID_SELLER' };

function mapQuote(row: QuoteRecord): QuoteRecord {
  return {
    ...row,
    installmentMarkup: Number(row.installmentMarkup),
    totalCost: Number(row.totalCost),
    totalPrice: Number(row.totalPrice),
    items: (row.items ?? []).map((line) => ({
      ...line,
      quantity: Number(line.quantity),
      unitCost: line.unitCost == null ? null : Number(line.unitCost),
      marginPercent: line.marginPercent == null ? null : Number(line.marginPercent),
      unitPrice: Number(line.unitPrice),
      lineTotal: Number(line.lineTotal),
    })),
  };
}

export async function getQuoteSettings(): Promise<QuoteSettings> {
  const { data, error } = await supabase.rpc('get_pos_quote_settings');
  if (error) throw error;
  const row = data as QuoteSettings;
  return { minMargin: Number(row.minMargin), installmentMarkup: Number(row.installmentMarkup), validDays: Number(row.validDays) };
}

export async function listQuotes(kind: QuoteKind, query: string): Promise<QuoteRecord[]> {
  const { data, error } = await supabase.rpc('list_pos_quotes', { p_kind: kind, p_query: query.trim() || null });
  if (error) throw error;
  return ((data ?? []) as QuoteRecord[]).map(mapQuote);
}

export async function saveQuote(input: SaveQuoteInput): Promise<SaveQuoteResult> {
  const { data, error } = await supabase.rpc('save_pos_quote', {
    p_quote_id: input.quoteId,
    p_kind: input.kind,
    p_title: input.title,
    p_customer_name: input.customerName,
    p_customer_phone: input.customerPhone,
    p_seller_code: input.sellerCode,
    p_valid_until: input.validUntil,
    p_installment_markup: input.installmentMarkup,
    p_items: input.items,
    p_admin_password: input.adminPassword,
  });
  if (error) throw error;
  const result = data as SaveQuoteResult;
  return result.status === 'OK' ? { status: 'OK', quote: mapQuote(result.quote) } : result;
}

export async function cancelQuote(quoteId: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_pos_quote', { p_quote_id: quoteId });
  if (error) throw error;
}

export async function convertQuote(quoteId: string): Promise<QuoteConversion> {
  const { data, error } = await supabase.rpc('convert_pos_quote', { p_quote_id: quoteId });
  if (error) throw error;
  const result = data as QuoteConversion;
  return {
    ...result,
    quote: mapQuote(result.quote),
    stockLines: (result.stockLines ?? []).map((line) => ({ ...line, quantity: Number(line.quantity) })),
  };
}

// ---- Foto dos setups (migration 20261218) ----
// Bucket publico: o link vai no WhatsApp. Caminho <empresa>/<aleatorio>.jpg (impossivel de adivinhar).
const QUOTE_IMAGE_BUCKET = 'quote-setup-images';

// id do setup/orcamento -> caminho da foto. Antes da migration: sem fotos.
export async function listQuoteImages(): Promise<Record<string, string>> {
  const { data, error } = await supabase.rpc('get_pos_quote_images');
  if (error) return {};
  return (data ?? {}) as Record<string, string>;
}

export function quoteImageUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  return supabase.storage.from(QUOTE_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

// Reduz a foto (no maximo 1280 px, JPEG) para o envio ficar leve.
async function shrinkImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Não foi possível preparar a foto.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob) throw new Error('Não foi possível preparar a foto.');
  return blob;
}

export async function uploadQuoteImage(tenantId: string, file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Escolha uma imagem (JPG, PNG ou WEBP).');
  const blob = await shrinkImage(file);
  const path = `${tenantId}/${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from(QUOTE_IMAGE_BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  return path;
}

// Liga (ou tira, com null) a foto ao setup/orcamento; apaga o arquivo antigo se ninguem mais usa.
export async function setQuoteImage(quoteId: string, path: string | null): Promise<void> {
  const { data, error } = await supabase.rpc('set_pos_quote_image', { p_quote_id: quoteId, p_path: path });
  if (error) throw error;
  if (typeof data === 'string' && data) await supabase.storage.from(QUOTE_IMAGE_BUCKET).remove([data]);
}

export async function searchPartSuggestions(query: string): Promise<PartSuggestion[]> {
  const { data, error } = await supabase.rpc('search_pos_quote_parts', { p_query: query });
  if (error) throw error;
  return ((data ?? []) as PartSuggestion[]).map((row) => ({ ...row, cost: Number(row.cost) }));
}
