-- Conferencia ANTES de aplicar a migration 20261221_crm_base.sql (so leitura, nao muda nada).
-- Rode no SQL Editor e mande a linha de resultado. Esperado:
--   tabelas_crm_ja_existem = 0, gatilho_ja_existe = 0, funcoes_ok = 4 e "faltando" = [] (lista vazia).
WITH needed(table_name, column_name) AS (
  VALUES
    ('app_users', 'auth_uid'), ('app_users', 'tenant_id'), ('app_users', 'unit_id'), ('app_users', 'role'),
    ('app_users', 'display_name'), ('app_users', 'permissions'), ('app_users', 'is_active'),
    ('user_store_access', 'auth_uid'), ('user_store_access', 'tenant_id'), ('user_store_access', 'unit_id'),
    ('tenants', 'subscription_status'),
    ('store_configs', 'trade_name'), ('store_configs', 'legal_name'),
    ('pdv_operators', 'code'), ('pdv_operators', 'unit_id'), ('pdv_operators', 'is_active'),
    ('customers', 'phone'),
    ('sales', 'customer_id'), ('sales', 'invoice_number'), ('sales', 'seller_name'), ('sales', 'gross_amount'),
    ('sales', 'timestamp'), ('sales', 'status'), ('sales', 'items'),
    ('products', 'archived_at'), ('products', 'loose_part'), ('products', 'quote_id'), ('products', 'sell_price'),
    ('inventory', 'quantities')
)
SELECT
  (SELECT COUNT(*) FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name LIKE 'crm\_%') AS tabelas_crm_ja_existem,
  (SELECT COUNT(*) FROM pg_trigger WHERE tgname = 'zz_sale_crm_link') AS gatilho_ja_existe,
  (SELECT COUNT(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    AND proname IN ('format_brl', 'current_user_tenant_id', 'current_user_has_store_access', 'current_user_is_admin')) AS funcoes_ok,
  (SELECT COALESCE(jsonb_agg(needed.table_name || '.' || needed.column_name), '[]'::jsonb)
    FROM needed
    WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns AS col
      WHERE col.table_schema = 'public' AND col.table_name = needed.table_name AND col.column_name = needed.column_name)) AS faltando,
  (SELECT pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conrelid = 'public.store_configs'::regclass AND contype = 'p') AS chave_store_configs;
