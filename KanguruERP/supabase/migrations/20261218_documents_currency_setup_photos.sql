-- 20261218 - Documentos da franquia + configuracao de moedas + foto dos setups do Orcamento de PC
-- Desenho aprovado em 2026-12-04. ADITIVA: so tabelas, colunas, funcoes e buckets novos;
-- nenhuma funcao existente muda. (Leitura do boleto e importacao do extrato da Stone nao mexem
-- no banco: a ligacao Stonecode -> loja fica em store_configs.settlement_rules, que ja existe.)
--
-- 1) Documentos da franquia: franqueado (dono, no ERP), plataforma (UCP) e rede (Painel da Rede)
--    veem, baixam e sobem documentos da empresa. Apagar: quem subiu ou a plataforma.
--    Certificado A1: so a data de vencimento e um comprovante em PDF/foto, nunca o arquivo .pfx.
-- 2) Cotacao de moedas: ajustes por empresa (dolar Paraguai digitado, margem em R$, IOF do cartao).
-- 3) Foto dos setups: 1 foto por setup (pos_quotes kind TEMPLATE), enviada pelo PDV, em bucket
--    PUBLICO (o link vai no WhatsApp); caminho <empresa>/<aleatorio>.jpg, impossivel de adivinhar.

-- ======================= 1. Documentos da franquia =======================
CREATE TABLE IF NOT EXISTS public.franchise_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('CONTRATO', 'ALVARA', 'CERTIDAO', 'CERTIFICADO_A1', 'LICENCA', 'SEGURO', 'OUTRO')),
  name TEXT NOT NULL CHECK (btrim(name) <> ''),
  number TEXT,
  issued_on DATE,
  expires_on DATE,
  notes TEXT,
  file_path TEXT,
  file_name TEXT,
  file_size INTEGER,
  uploaded_by UUID,
  uploaded_by_name TEXT NOT NULL DEFAULT '',
  uploaded_role TEXT NOT NULL CHECK (uploaded_role IN ('FRANQUEADO', 'PLATAFORMA', 'REDE')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS franchise_documents_tenant_idx ON public.franchise_documents (tenant_id, expires_on);

-- Quem esta logado pode mexer nos documentos desta empresa? Devolve o papel ou NULL.
CREATE OR REPLACE FUNCTION public.franchise_doc_role(p_tenant_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_network UUID;
BEGIN
  IF p_tenant_id IS NULL OR auth.uid() IS NULL THEN RETURN NULL; END IF;
  IF public.current_user_is_super_admin() THEN RETURN 'PLATAFORMA'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.app_users
    WHERE auth_uid = auth.uid() AND tenant_id = p_tenant_id AND role = 'ADMIN' AND COALESCE(is_active, true)
  ) THEN
    RETURN 'FRANQUEADO';
  END IF;
  SELECT network_id INTO v_network FROM public.tenants WHERE id = p_tenant_id;
  IF v_network IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.network_users WHERE auth_uid = auth.uid() AND is_active AND network_id = v_network
  ) THEN
    RETURN 'REDE';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.franchise_doc_role(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.franchise_doc_role(UUID) TO authenticated;

ALTER TABLE public.franchise_documents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS franchise_documents_read ON public.franchise_documents;
CREATE POLICY franchise_documents_read ON public.franchise_documents FOR SELECT TO authenticated
  USING (public.franchise_doc_role(tenant_id) IS NOT NULL);
REVOKE ALL ON public.franchise_documents FROM PUBLIC, anon;
GRANT SELECT ON public.franchise_documents TO authenticated;

-- Nome de quem esta logado (ERP, rede ou plataforma).
CREATE OR REPLACE FUNCTION public.franchise_doc_actor_name()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT NULLIF(btrim(display_name), '') FROM public.app_users WHERE auth_uid = auth.uid() LIMIT 1),
    (SELECT NULLIF(btrim(display_name), '') FROM public.network_users WHERE auth_uid = auth.uid() LIMIT 1),
    'Usuário'
  );
$$;
REVOKE ALL ON FUNCTION public.franchise_doc_actor_name() FROM PUBLIC, anon, authenticated;

-- Cria ou altera um documento. O arquivo sobe antes pelo Storage; aqui so o caminho.
CREATE OR REPLACE FUNCTION public.save_franchise_document(p_tenant_id UUID, p_id UUID, p_data JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := public.franchise_doc_role(p_tenant_id);
  v_path TEXT := NULLIF(btrim(COALESCE(p_data->>'filePath', '')), '');
  v_row public.franchise_documents%ROWTYPE;
  v_id UUID;
BEGIN
  IF v_role IS NULL THEN RAISE EXCEPTION 'Sem acesso aos documentos desta empresa'; END IF;
  IF NULLIF(btrim(COALESCE(p_data->>'name', '')), '') IS NULL THEN RAISE EXCEPTION 'Informe o nome do documento'; END IF;
  IF v_path IS NOT NULL AND v_path NOT LIKE p_tenant_id::TEXT || '/%' THEN RAISE EXCEPTION 'Arquivo inválido'; END IF;
  IF v_path IS NOT NULL AND lower(v_path) ~ '\.(pfx|p12)$' THEN
    RAISE EXCEPTION 'Não envie o arquivo do certificado digital: cadastre só a data de vencimento';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.franchise_documents (
      tenant_id, category, name, number, issued_on, expires_on, notes,
      file_path, file_name, file_size, uploaded_by, uploaded_by_name, uploaded_role
    ) VALUES (
      p_tenant_id, COALESCE(NULLIF(p_data->>'category', ''), 'OUTRO'), left(btrim(p_data->>'name'), 120),
      NULLIF(left(btrim(COALESCE(p_data->>'number', '')), 60), ''),
      NULLIF(p_data->>'issuedOn', '')::DATE, NULLIF(p_data->>'expiresOn', '')::DATE,
      NULLIF(left(btrim(COALESCE(p_data->>'notes', '')), 500), ''),
      v_path, NULLIF(left(COALESCE(p_data->>'fileName', ''), 200), ''), NULLIF(p_data->>'fileSize', '')::INTEGER,
      auth.uid(), public.franchise_doc_actor_name(), v_role
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  SELECT * INTO v_row FROM public.franchise_documents WHERE id = p_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Documento não encontrado'; END IF;
  UPDATE public.franchise_documents SET
    category = COALESCE(NULLIF(p_data->>'category', ''), category),
    name = left(btrim(p_data->>'name'), 120),
    number = NULLIF(left(btrim(COALESCE(p_data->>'number', '')), 60), ''),
    issued_on = NULLIF(p_data->>'issuedOn', '')::DATE,
    expires_on = NULLIF(p_data->>'expiresOn', '')::DATE,
    notes = NULLIF(left(btrim(COALESCE(p_data->>'notes', '')), 500), ''),
    file_path = CASE WHEN p_data ? 'filePath' THEN v_path ELSE file_path END,
    file_name = CASE WHEN p_data ? 'filePath' THEN NULLIF(left(COALESCE(p_data->>'fileName', ''), 200), '') ELSE file_name END,
    file_size = CASE WHEN p_data ? 'filePath' THEN NULLIF(p_data->>'fileSize', '')::INTEGER ELSE file_size END,
    updated_at = now()
  WHERE id = p_id;
  RETURN p_id;
END;
$$;

-- Apaga: quem subiu ou a plataforma. Devolve o caminho do arquivo (o app apaga do Storage).
CREATE OR REPLACE FUNCTION public.delete_franchise_document(p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.franchise_documents%ROWTYPE;
  v_role TEXT;
BEGIN
  SELECT * INTO v_row FROM public.franchise_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Documento não encontrado'; END IF;
  v_role := public.franchise_doc_role(v_row.tenant_id);
  IF v_role IS NULL THEN RAISE EXCEPTION 'Sem acesso aos documentos desta empresa'; END IF;
  IF v_role <> 'PLATAFORMA' AND v_row.uploaded_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Só quem subiu o documento (ou a plataforma) pode apagar';
  END IF;
  DELETE FROM public.franchise_documents WHERE id = p_id;
  RETURN v_row.file_path;
END;
$$;

REVOKE ALL ON FUNCTION public.save_franchise_document(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_franchise_document(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_franchise_document(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_franchise_document(UUID) TO authenticated;

-- Arquivos: bucket privado, 10 MB, PDF/JPG/PNG/WEBP. Caminho <empresa>/<documento>/<arquivo>.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('franchise-documents', 'franchise-documents', false, 10485760,
        ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.franchise_doc_file_allowed(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_folder TEXT := split_part(COALESCE(p_name, ''), '/', 1);
BEGIN
  IF v_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
  RETURN public.franchise_doc_role(v_folder::UUID) IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.franchise_doc_file_allowed(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.franchise_doc_file_allowed(TEXT) TO authenticated;

DROP POLICY IF EXISTS franchise_documents_files_read ON storage.objects;
CREATE POLICY franchise_documents_files_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'franchise-documents' AND public.franchise_doc_file_allowed(name));
DROP POLICY IF EXISTS franchise_documents_files_insert ON storage.objects;
CREATE POLICY franchise_documents_files_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'franchise-documents' AND public.franchise_doc_file_allowed(name));
DROP POLICY IF EXISTS franchise_documents_files_delete ON storage.objects;
CREATE POLICY franchise_documents_files_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'franchise-documents' AND public.franchise_doc_file_allowed(name)
         AND (owner_id = auth.uid()::TEXT OR public.current_user_is_super_admin()));

-- ======================= 2. Cotacao de moedas =======================
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS currency_settings JSONB;

CREATE OR REPLACE FUNCTION public.get_currency_settings()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(currency_settings, '{}'::JSONB) FROM public.tenants WHERE id = public.current_user_tenant_id();
$$;

-- So o dono: dolar Paraguai digitado, margem em R$ e IOF do cartao.
CREATE OR REPLACE FUNCTION public.save_currency_settings(p_settings JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.current_user_tenant_id();
  v_clean JSONB;
  v_py NUMERIC := NULLIF(p_settings->>'paraguayRate', '')::NUMERIC;
  v_margin NUMERIC := COALESCE(NULLIF(p_settings->>'marginBrl', '')::NUMERIC, 0);
  v_iof NUMERIC := COALESCE(NULLIF(p_settings->>'cardIof', '')::NUMERIC, 3.5);
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Sessão do ERP necessária'; END IF;
  IF NOT public.current_user_is_admin() THEN RAISE EXCEPTION 'Só o dono da empresa altera a cotação'; END IF;
  IF v_py IS NOT NULL AND (v_py <= 0 OR v_py > 50) THEN RAISE EXCEPTION 'Dólar Paraguai inválido'; END IF;
  IF v_margin < -5 OR v_margin > 5 THEN RAISE EXCEPTION 'Margem deve ficar entre -5 e 5 reais'; END IF;
  IF v_iof < 0 OR v_iof > 20 THEN RAISE EXCEPTION 'IOF inválido'; END IF;
  v_clean := jsonb_build_object(
    'paraguayRate', v_py,
    'paraguayUpdatedAt', CASE WHEN v_py IS NULL THEN NULL ELSE now() END,
    'marginBrl', v_margin,
    'cardIof', v_iof
  );
  UPDATE public.tenants SET currency_settings = v_clean WHERE id = v_tenant;
  RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION public.get_currency_settings() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_currency_settings(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_currency_settings() TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_currency_settings(JSONB) TO authenticated;

-- ======================= 3. Foto dos setups do Orcamento de PC =======================
ALTER TABLE public.pos_quotes ADD COLUMN IF NOT EXISTS image_path TEXT;

-- Empresa do terminal do PDV logado (NULL se nao for terminal).
CREATE OR REPLACE FUNCTION public.pos_terminal_tenant()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id FROM public.pos_terminals WHERE device_auth_uid = auth.uid() AND is_active LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.pos_terminal_tenant() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_terminal_tenant() TO authenticated;

-- PDV: fotos dos setups e dos orcamentos da empresa (id -> caminho). O orcamento criado a partir
-- de um setup leva o mesmo arquivo (vai no PDF e no link do WhatsApp).
CREATE OR REPLACE FUNCTION public.get_pos_quote_images()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.pos_terminal_tenant();
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Active terminal session required'; END IF;
  RETURN COALESCE((
    SELECT jsonb_object_agg(id::TEXT, image_path)
    FROM public.pos_quotes
    WHERE tenant_id = v_tenant AND image_path IS NOT NULL
  ), '{}'::JSONB);
END;
$$;

-- PDV: grava (ou tira, com NULL) a foto de um setup ou orcamento. Devolve o caminho antigo so se
-- nenhum outro orcamento usa o mesmo arquivo (ai o PDV apaga do Storage).
CREATE OR REPLACE FUNCTION public.set_pos_quote_image(p_quote_id UUID, p_path TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant UUID := public.pos_terminal_tenant();
  v_old TEXT;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Active terminal session required'; END IF;
  IF p_path IS NOT NULL AND p_path !~ ('^' || v_tenant::TEXT || '/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$') THEN
    RAISE EXCEPTION 'Foto inválida';
  END IF;
  SELECT image_path INTO v_old FROM public.pos_quotes
  WHERE id = p_quote_id AND tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Orçamento não encontrado'; END IF;
  UPDATE public.pos_quotes SET image_path = p_path WHERE id = p_quote_id;
  IF v_old IS NULL OR v_old IS NOT DISTINCT FROM p_path
     OR EXISTS (SELECT 1 FROM public.pos_quotes WHERE tenant_id = v_tenant AND image_path = v_old) THEN
    RETURN NULL;
  END IF;
  RETURN v_old;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pos_quote_images() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_pos_quote_image(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_quote_images() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_pos_quote_image(UUID, TEXT) TO authenticated;

-- Bucket PUBLICO (link no WhatsApp), 5 MB, so imagens. So o terminal da empresa sobe/apaga.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('quote-setup-images', 'quote-setup-images', true, 5242880,
        ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS quote_setup_images_insert ON storage.objects;
CREATE POLICY quote_setup_images_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'quote-setup-images' AND split_part(name, '/', 1) = public.pos_terminal_tenant()::TEXT);
DROP POLICY IF EXISTS quote_setup_images_delete ON storage.objects;
CREATE POLICY quote_setup_images_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'quote-setup-images' AND split_part(name, '/', 1) = public.pos_terminal_tenant()::TEXT);

-- Conferencia depois de aplicar:
-- select id, public from storage.buckets where id in ('franchise-documents', 'quote-setup-images');
-- select proname from pg_proc where proname in ('franchise_doc_role','save_franchise_document','get_currency_settings','set_pos_quote_image');
