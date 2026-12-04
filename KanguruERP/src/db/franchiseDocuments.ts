import { supabase } from './supabaseClient';

// Documentos da franquia (migration 20261218): franqueado, plataforma e rede veem, baixam e sobem.
// Apagar: quem subiu ou a plataforma. Certificado A1: so a data e um comprovante, nunca o .pfx.

export const FRANCHISE_DOC_BUCKET = 'franchise-documents';

export type FranchiseDocCategory = 'CONTRATO' | 'ALVARA' | 'CERTIDAO' | 'CERTIFICADO_A1' | 'LICENCA' | 'SEGURO' | 'OUTRO';

export const FRANCHISE_DOC_CATEGORIES: { value: FranchiseDocCategory; label: string }[] = [
  { value: 'CONTRATO', label: 'Contrato' },
  { value: 'ALVARA', label: 'Alvará' },
  { value: 'CERTIDAO', label: 'Certidão' },
  { value: 'CERTIFICADO_A1', label: 'Certificado digital A1' },
  { value: 'LICENCA', label: 'Licença (bombeiros, vigilância...)' },
  { value: 'SEGURO', label: 'Seguro' },
  { value: 'OUTRO', label: 'Outro' },
];

export const categoryLabel = (value: string) => FRANCHISE_DOC_CATEGORIES.find(item => item.value === value)?.label ?? value;

export interface FranchiseDocument {
  id: string;
  tenantId: string;
  category: FranchiseDocCategory;
  name: string;
  number: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  notes: string | null;
  filePath: string | null;
  fileName: string | null;
  fileSize: number | null;
  uploadedBy: string | null;
  uploadedByName: string;
  uploadedRole: 'FRANQUEADO' | 'PLATAFORMA' | 'REDE';
  createdAt: string;
  updatedAt: string;
}

export interface FranchiseDocumentInput {
  category: FranchiseDocCategory;
  name: string;
  number: string;
  issuedOn: string;
  expiresOn: string;
  notes: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mapRow = (row: any): FranchiseDocument => ({
  id: row.id,
  tenantId: row.tenant_id,
  category: row.category,
  name: row.name,
  number: row.number,
  issuedOn: row.issued_on,
  expiresOn: row.expires_on,
  notes: row.notes,
  filePath: row.file_path,
  fileName: row.file_name,
  fileSize: row.file_size,
  uploadedBy: row.uploaded_by,
  uploadedByName: row.uploaded_by_name,
  uploadedRole: row.uploaded_role,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export async function listFranchiseDocuments(tenantId?: string | null): Promise<FranchiseDocument[]> {
  let query = supabase.from('franchise_documents').select('*').order('expires_on', { ascending: true, nullsFirst: false }).order('name');
  if (tenantId) query = query.eq('tenant_id', tenantId);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(mapRow);
}

export async function uploadFranchiseFile(tenantId: string, file: File): Promise<{ path: string; name: string; size: number }> {
  if (/\.(pfx|p12)$/i.test(file.name)) throw new Error('Não envie o arquivo do certificado digital: cadastre só a data de vencimento (e um comprovante em PDF, se quiser).');
  if (file.size > 10 * 1024 * 1024) throw new Error('O arquivo pode ter no máximo 10 MB.');
  const safeName = file.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-80);
  const path = `${tenantId}/${crypto.randomUUID()}-${safeName}`;
  const { error } = await supabase.storage.from(FRANCHISE_DOC_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw error;
  return { path, name: file.name, size: file.size };
}

export async function removeFranchiseFile(path: string | null) {
  if (path) await supabase.storage.from(FRANCHISE_DOC_BUCKET).remove([path]);
}

export async function saveFranchiseDocument(
  tenantId: string,
  id: string | null,
  input: FranchiseDocumentInput,
  file?: { path: string | null; name: string | null; size: number | null },
): Promise<string> {
  const data: Record<string, unknown> = { ...input };
  if (file) {
    data.filePath = file.path;
    data.fileName = file.name;
    data.fileSize = file.size;
  }
  const { data: result, error } = await supabase.rpc('save_franchise_document', { p_tenant_id: tenantId, p_id: id, p_data: data });
  if (error) throw error;
  return result as string;
}

export async function deleteFranchiseDocument(id: string): Promise<void> {
  const { data, error } = await supabase.rpc('delete_franchise_document', { p_id: id });
  if (error) throw error;
  await removeFranchiseFile((data as string | null) ?? null).catch(() => undefined);
}

export async function franchiseFileUrl(path: string, download?: string): Promise<string> {
  const { data, error } = await supabase.storage.from(FRANCHISE_DOC_BUCKET).createSignedUrl(path, 300, download ? { download } : undefined);
  if (error) throw error;
  return data.signedUrl;
}

// Situacao pela validade (aviso 30 dias antes).
export type DocStatus = 'VENCIDO' | 'VENCE_LOGO' | 'EM_DIA' | 'SEM_VALIDADE';

export function documentStatus(expiresOn: string | null, today = new Date()): { status: DocStatus; days: number | null } {
  if (!expiresOn) return { status: 'SEM_VALIDADE', days: null };
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const [y, m, d] = expiresOn.split('-').map(Number);
  const days = Math.round((new Date(y, m - 1, d).getTime() - start) / 86400000);
  if (days < 0) return { status: 'VENCIDO', days };
  if (days <= 30) return { status: 'VENCE_LOGO', days };
  return { status: 'EM_DIA', days };
}
