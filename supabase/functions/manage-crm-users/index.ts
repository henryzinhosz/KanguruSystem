import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Atendentes do CRM criados pelo dono da empresa (ADMIN): login com usuario e senha (sem e-mail
// de verdade), trocar senha e ativar/desativar. O atendente NAO entra em app_users: so enxerga o CRM.
// Por baixo, o login usa o e-mail interno <usuario>@atendente.kangurusistemas.com (nunca recebe
// mensagens; o mesmo sufixo esta no ERP em src/db/crm.ts). Os dados ficam em crm_attendants
// (save_crm_attendant), que tambem confere se quem chama e o ADMIN da empresa.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const LOGIN_DOMAIN = 'atendente.kangurusistemas.com';
const MIN_PASSWORD = 8;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;

type Payload = {
  action?: 'create' | 'set_password' | 'set_active';
  authUid?: string;
  username?: string;
  name?: string;
  unitId?: string;
  pdvOperatorId?: string | null;
  password?: string;
  active?: boolean;
};

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const authorization = request.headers.get('Authorization');
  if (!authorization) return json({ error: 'Autenticação obrigatória.' }, 401);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: 'Serviço de usuários indisponível.' }, 500);

  const callerClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authorization } } });
  const service = createClient(supabaseUrl, serviceRoleKey);

  const { data: userData, error: userError } = await callerClient.auth.getUser();
  if (userError || !userData.user) return json({ error: 'Sessão inválida ou expirada.' }, 401);
  const callerId = userData.user.id;

  const { data: caller } = await service
    .from('app_users')
    .select('role, tenant_id, is_active')
    .eq('auth_uid', callerId)
    .maybeSingle();
  if (!caller || caller.role !== 'ADMIN' || !caller.tenant_id || caller.is_active === false) {
    return json({ error: 'Só o dono da empresa pode gerenciar os atendentes.' }, 403);
  }

  let payload: Payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Dados inválidos.' }, 400);
  }

  // Atendente alvo precisa ser da mesma empresa.
  const targetInTenant = async (authUid: string | undefined) => {
    if (!authUid) return false;
    const { data } = await service
      .from('crm_attendants')
      .select('auth_uid')
      .eq('auth_uid', authUid)
      .eq('tenant_id', caller.tenant_id)
      .maybeSingle();
    return Boolean(data);
  };

  if (payload.action === 'create') {
    const name = payload.name?.trim() || '';
    const username = payload.username?.trim().toLowerCase() || '';
    const password = payload.password || '';
    if (!name) return json({ error: 'Informe o nome do atendente.' }, 400);
    if (!USERNAME.test(username)) {
      return json({ error: 'Usuário: de 3 a 30 letras minúsculas, números, ponto, hífen ou sublinhado, sem espaço.' }, 400);
    }
    if (password.length < MIN_PASSWORD) return json({ error: `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.` }, 400);

    const { data: taken } = await service.from('crm_attendants').select('auth_uid').eq('username', username).maybeSingle();
    if (taken) return json({ error: `O usuário "${username}" já existe. Tente outro, por exemplo com a cidade da loja: ${username}.cg` }, 400);

    const { data: created, error: createError } = await service.auth.admin.createUser({
      email: `${username}@${LOGIN_DOMAIN}`,
      password,
      email_confirm: true,
      user_metadata: { name, crm_attendant: true },
    });
    if (createError || !created.user) {
      const already = /already|registered|exists/i.test(createError?.message || '');
      return json({ error: already ? `O usuário "${username}" já existe. Tente outro.` : 'Não foi possível criar o login.' }, 400);
    }

    const { error: saveError } = await service.rpc('save_crm_attendant', {
      p_caller: callerId,
      p_auth_uid: created.user.id,
      p_username: username,
      p_name: name,
      p_unit_id: payload.unitId ?? null,
      p_pdv_operator_id: payload.pdvOperatorId || null,
      p_create: true,
    });
    if (saveError) {
      await service.auth.admin.deleteUser(created.user.id);
      return json({ error: saveError.message || 'Não foi possível salvar o atendente.' }, 400);
    }
    return json({ authUid: created.user.id }, 201);
  }

  if (payload.action === 'set_password') {
    if (!(await targetInTenant(payload.authUid))) return json({ error: 'Atendente não encontrado nesta empresa.' }, 404);
    const password = payload.password || '';
    if (password.length < MIN_PASSWORD) return json({ error: `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.` }, 400);
    const { error } = await service.auth.admin.updateUserById(payload.authUid!, { password });
    if (error) return json({ error: 'Não foi possível trocar a senha.' }, 400);
    return json({ ok: true });
  }

  if (payload.action === 'set_active') {
    if (!(await targetInTenant(payload.authUid))) return json({ error: 'Atendente não encontrado nesta empresa.' }, 404);
    const active = payload.active === true;
    const { error: dbError } = await service.rpc('set_crm_attendant_active', {
      p_caller: callerId,
      p_auth_uid: payload.authUid,
      p_active: active,
    });
    if (dbError) return json({ error: dbError.message || 'Não foi possível alterar o atendente.' }, 400);
    // Desativado: bloqueia o login (e as renovacoes de sessao).
    const { error } = await service.auth.admin.updateUserById(payload.authUid!, { ban_duration: active ? 'none' : '876000h' });
    if (error) return json({ error: 'Atendente marcado, mas o bloqueio do login falhou. Tente de novo.' }, 400);
    return json({ ok: true });
  }

  return json({ error: 'Ação inválida.' }, 400);
});
