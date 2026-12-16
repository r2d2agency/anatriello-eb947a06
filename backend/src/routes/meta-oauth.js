import { Router } from 'express';
import crypto from 'crypto';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { exchangeLongLived, syncConnectionAssets } from '../lib/meta-connect.js';
import { listInboxMembers, setInboxMembers } from '../lib/meta-inbox.js';

const router = Router();
const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
const PROVIDERS = new Set(['facebook', 'instagram', 'whatsapp']);
const CONNECT_ROLES = new Set(['owner', 'admin']);

function hashState(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function redirectUriFor(req, requested) {
  const configured = process.env.META_OAUTH_REDIRECT_URI;
  const value = String(requested || configured || '').trim();
  if (!value || !/^https:\/\//i.test(value)) return null;
  return value;
}

async function getMembership(userId, organizationId) {
  const result = await query(
    `SELECT om.organization_id, om.role, COALESCE(u.is_superadmin, false) AS is_superadmin
       FROM organization_members om
       JOIN users u ON u.id = om.user_id
      WHERE om.user_id = $1 AND om.organization_id = $2`,
    [userId, organizationId]
  );
  return result.rows[0] || null;
}

function scopesFor(provider) {
  if (provider === 'instagram') {
    // Instagram Business accounts are discovered through their linked
    // Facebook Page, so request the Page scopes as well as Instagram scopes.
    return [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_metadata',
      'pages_manage_ads',
      'business_management',
      'instagram_basic',
      'instagram_manage_messages',
      'instagram_content_publish',
      'instagram_manage_comments',
      'pages_manage_posts',
      'pages_manage_engagement',
      'pages_read_user_content',
      'pages_messaging',
      'leads_retrieval',
    ];
  }
  if (provider === 'whatsapp') {
    return ['business_management', 'whatsapp_business_management', 'whatsapp_business_messaging'];
  }
  return ['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_manage_ads', 'pages_messaging', 'leads_retrieval', 'instagram_basic', 'instagram_manage_messages', 'instagram_content_publish', 'instagram_manage_comments', 'pages_manage_posts', 'pages_manage_engagement', 'pages_read_user_content'];
}

router.post('/start', authenticate, async (req, res) => {
  try {
    const provider = String(req.body?.provider || '').trim().toLowerCase();
    const organizationId = String(req.body?.organization_id || '').trim();
    if (!PROVIDERS.has(provider) || !organizationId) {
      return res.status(400).json({ error: 'provider e organization_id são obrigatórios' });
    }
    const membership = await getMembership(req.userId, organizationId);
    if (!membership || (!membership.is_superadmin && !CONNECT_ROLES.has(membership.role))) {
      return res.status(403).json({ error: 'Apenas administradores da organização podem conectar o Meta' });
    }
    const appId = String(process.env.META_APP_ID || '').trim();
    if (!appId) return res.status(503).json({ error: 'META_APP_ID não configurado no backend' });
    const redirectUri = redirectUriFor(req, req.body?.redirect_uri);
    if (!redirectUri) return res.status(400).json({ error: 'META_OAUTH_REDIRECT_URI HTTPS não configurado' });

    const state = crypto.randomBytes(32).toString('base64url');
    await query(
      `INSERT INTO meta_oauth_states (state_hash, organization_id, user_id, provider, redirect_uri, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '10 minutes')`,
      [hashState(state), organizationId, req.userId, provider, redirectUri]
    );
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: scopesFor(provider).join(','),
    });
    // Apps do tipo Empresa usam "Login do Facebook para Empresas": as permissões vêm da configuração criada no app
    const configId = String(process.env.META_LOGIN_CONFIG_ID || '').trim();
    if (configId && provider !== 'whatsapp') {
      params.set('config_id', configId);
      params.delete('scope');
    }
    // Pede de novo o que a pessoa tinha recusado antes
    params.set('auth_type', 'rerequest');
    res.json({ url: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params}` });
  } catch (error) {
    console.error('[Meta OAuth] start failed:', error.message);
    res.status(500).json({ error: 'Não foi possível iniciar a conexão Meta' });
  }
});

router.get('/callback', async (req, res) => {
  const frontend = process.env.FRONTEND_URL || process.env.APP_URL || '/conectar-meta';
  try {
    const { code, state, error: oauthError, error_description: errorDescription } = req.query;
    if (oauthError) return res.redirect(`${frontend}?meta=error&message=${encodeURIComponent(errorDescription || oauthError)}`);
    if (!code || !state) return res.redirect(`${frontend}?meta=error&message=callback_invalido`);

    const stateResult = await query(
      `UPDATE meta_oauth_states SET consumed_at = NOW()
        WHERE state_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
        RETURNING *`,
      [hashState(String(state))]
    );
    const oauthState = stateResult.rows[0];
    if (!oauthState) return res.redirect(`${frontend}?meta=error&message=state_invalido_ou_expirado`);

    const appId = String(process.env.META_APP_ID || '').trim();
    const appSecret = String(process.env.META_APP_SECRET || '').trim();
    if (!appId || !appSecret) throw new Error('Credenciais META_APP_ID/META_APP_SECRET ausentes');
    const tokenUrl = new URL(`${GRAPH_BASE}/oauth/access_token`);
    tokenUrl.search = new URLSearchParams({ client_id: appId, client_secret: appSecret, redirect_uri: oauthState.redirect_uri, code: String(code) });
    const tokenResponse = await fetch(tokenUrl);
    const tokenBody = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenBody.access_token) throw new Error(tokenBody?.error?.message || 'Falha ao trocar código OAuth');

    // O login devolve um acesso curto (1 a 2 horas): troca pelo de cerca de 60 dias
    const long = await exchangeLongLived(tokenBody.access_token);
    const accessToken = long?.access_token || tokenBody.access_token;
    const expiresAt = long?.expires_at || (tokenBody.expires_in ? new Date(Date.now() + Number(tokenBody.expires_in) * 1000) : null);
    const connMeta = (name) => JSON.stringify({ fb_user_name: name || null, long_lived: !!long, expired: false });
    const meResponse = await fetch(`${GRAPH_BASE}/me?fields=id,name&access_token=${encodeURIComponent(accessToken)}`);
    const meBody = await meResponse.json().catch(() => ({}));
    if (!meResponse.ok || !meBody.id) throw new Error(meBody?.error?.message || 'Não foi possível validar usuário Meta');

    await query(
      `UPDATE meta_oauth_connections
          SET user_id = $2, access_token = $5, token_expires_at = $6,
              scopes = $7, metadata = $8::jsonb, updated_at = NOW()
        WHERE organization_id = $1 AND provider = $3 AND fb_user_id = $4`,
      [oauthState.organization_id, oauthState.user_id, oauthState.provider, meBody.id, accessToken,
        expiresAt, scopesFor(oauthState.provider), connMeta(meBody.name)]
    );
    await query(
      `INSERT INTO meta_oauth_connections (organization_id, user_id, provider, fb_user_id, access_token, token_expires_at, scopes, metadata)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8::jsonb
        WHERE NOT EXISTS (
          SELECT 1 FROM meta_oauth_connections
           WHERE organization_id = $1 AND provider = $3 AND fb_user_id = $4
        )`,
      [oauthState.organization_id, oauthState.user_id, oauthState.provider, meBody.id, accessToken,
        expiresAt, scopesFor(oauthState.provider), connMeta(meBody.name)]
    );
    // Já traz as Páginas e o Instagram e liga os avisos da Meta (se falhar, dá para sincronizar depois)
    let synced = 0;
    if (oauthState.provider !== 'whatsapp') {
      try {
        const conn = await query(
          `SELECT id, user_id, provider, access_token, metadata FROM meta_oauth_connections WHERE organization_id = $1 AND provider = $2 AND fb_user_id = $3`,
          [oauthState.organization_id, oauthState.provider, meBody.id]
        );
        if (conn.rows[0]) synced = (await syncConnectionAssets(oauthState.organization_id, conn.rows[0])).body?.synced || 0;
      } catch (e) {
        console.error('[Meta OAuth] sync after callback failed:', e.message);
      }
    }
    res.redirect(`${frontend}?meta=ok&provider=${encodeURIComponent(oauthState.provider)}&synced=${synced}`);
  } catch (error) {
    console.error('[Meta OAuth] callback failed:', error.message);
    res.redirect(`${frontend}?meta=error&message=${encodeURIComponent(error.message || 'falha_oauth')}`);
  }
});

router.get('/assets', authenticate, async (req, res) => {
  try {
    const organizationId = String(req.query.organization_id || '').trim();
    if (!organizationId) return res.status(400).json({ error: 'organization_id é obrigatório' });
    if (!await getMembership(req.userId, organizationId)) return res.status(403).json({ error: 'Organização não autorizada' });
    const result = await query(
      `SELECT mp.id, mp.oauth_connection_id, mp.kind, mp.external_id, mp.external_name, mp.waba_id, mp.phone_number, mp.status, mp.metadata, mp.created_at, mp.updated_at,
              c.id AS inbox_connection_id, c.status AS inbox_status,
              (SELECT COUNT(*)::int FROM connection_members cm WHERE cm.connection_id = c.id) AS inbox_members
         FROM meta_pages mp
         LEFT JOIN connections c ON c.meta_page_pk = mp.id AND c.organization_id = mp.organization_id
        WHERE mp.organization_id = $1 ORDER BY mp.kind, mp.external_name NULLS LAST`,
      [organizationId]
    );
    res.json({ assets: result.rows });
  } catch (error) {
    console.error('[Meta OAuth] assets list failed:', error.message);
    res.status(500).json({ error: 'Não foi possível listar ativos Meta' });
  }
});

// Quem atende o direct / Messenger de cada Página
router.get('/inbox/:connectionId/members', authenticate, async (req, res) => {
  try {
    const organizationId = String(req.query.organization_id || '').trim();
    const membership = await getMembership(req.userId, organizationId);
    if (!membership || (!membership.is_superadmin && !CONNECT_ROLES.has(membership.role))) return res.status(403).json({ error: 'Apenas administradores escolhem quem atende' });
    const members = await listInboxMembers(organizationId, req.params.connectionId);
    if (!members) return res.status(404).json({ error: 'Conexão não encontrada' });
    res.json({ members });
  } catch (error) {
    console.error('[Meta OAuth] inbox members failed:', error.message);
    res.status(500).json({ error: 'Não foi possível listar a equipe' });
  }
});

router.put('/inbox/:connectionId/members', authenticate, async (req, res) => {
  try {
    const organizationId = String(req.body?.organization_id || '').trim();
    const membership = await getMembership(req.userId, organizationId);
    if (!membership || (!membership.is_superadmin && !CONNECT_ROLES.has(membership.role))) return res.status(403).json({ error: 'Apenas administradores escolhem quem atende' });
    const userIds = Array.isArray(req.body?.user_ids) ? req.body.user_ids.map(String) : [];
    const members = await setInboxMembers(organizationId, req.params.connectionId, userIds);
    if (!members) return res.status(404).json({ error: 'Conexão não encontrada' });
    res.json({ members });
  } catch (error) {
    console.error('[Meta OAuth] inbox members save failed:', error.message);
    res.status(500).json({ error: 'Não foi possível salvar a equipe' });
  }
});

router.post('/assets/sync', authenticate, async (req, res) => {
  try {
    const organizationId = String(req.body?.organization_id || '').trim();
    const connectionId = String(req.body?.connection_id || '').trim();
    if (!organizationId || !connectionId) return res.status(400).json({ error: 'organization_id e connection_id são obrigatórios' });
    const membership = await getMembership(req.userId, organizationId);
    if (!membership || (!membership.is_superadmin && !CONNECT_ROLES.has(membership.role))) return res.status(403).json({ error: 'Sem permissão para sincronizar ativos' });
    const connectionResult = await query(
      `SELECT id, user_id, provider, access_token, metadata FROM meta_oauth_connections WHERE id = $1 AND organization_id = $2`,
      [connectionId, organizationId]
    );
    const connection = connectionResult.rows[0];
    if (!connection) return res.status(404).json({ error: 'Conexão Meta não encontrada' });
    const result = await syncConnectionAssets(organizationId, connection);
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('[Meta OAuth] assets sync failed:', error.message);
    res.status(500).json({ error: 'Não foi possível sincronizar ativos Meta' });
  }
});

router.patch('/assets/:id', authenticate, async (req, res) => {
  try {
    const organizationId = String(req.body?.organization_id || '').trim();
    const status = String(req.body?.status || '').trim();
    if (!organizationId) return res.status(400).json({ error: 'organization_id é obrigatório' });
    if (!['active', 'paused'].includes(status)) return res.status(400).json({ error: 'status deve ser active ou paused' });
    const membership = await getMembership(req.userId, organizationId);
    if (!membership || (!membership.is_superadmin && !CONNECT_ROLES.has(membership.role))) return res.status(403).json({ error: 'Sem permissão para alterar ativos' });
    const result = await query(
      `UPDATE meta_pages SET status = $1, updated_at = NOW()
        WHERE id = $2 AND organization_id = $3
        RETURNING id, kind, external_id, external_name, status`,
      [status, req.params.id, organizationId]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Ativo não encontrado' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('[Meta OAuth] asset update failed:', error.message);
    res.status(500).json({ error: 'Não foi possível atualizar o ativo' });
  }
});

router.delete('/connections/:id', authenticate, async (req, res) => {
  try {
    const organizationId = String(req.body?.organization_id || '').trim();
    if (!organizationId) return res.status(400).json({ error: 'organization_id é obrigatório' });
    const membership = await getMembership(req.userId, organizationId);
    if (!membership || (!membership.is_superadmin && !CONNECT_ROLES.has(membership.role))) {
      return res.status(403).json({ error: 'Sem permissão para remover a conexão Meta' });
    }
    const result = await query(
      `DELETE FROM meta_oauth_connections
        WHERE id = $1 AND organization_id = $2
        RETURNING id, provider`,
      [req.params.id, organizationId]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Conexão Meta não encontrada' });
    res.json({ success: true, connection: result.rows[0] });
  } catch (error) {
    console.error('[Meta OAuth] connection delete failed:', error.message);
    res.status(500).json({ error: 'Não foi possível remover a conexão Meta' });
  }
});

router.get('/connections', authenticate, async (req, res) => {
  const organizationId = String(req.query.organization_id || '').trim();
  if (!organizationId) return res.status(400).json({ error: 'organization_id é obrigatório' });
  const membership = await getMembership(req.userId, organizationId);
  if (!membership) return res.status(403).json({ error: 'Organização não autorizada' });
  const result = await query(
    `SELECT id, provider, fb_user_id, token_expires_at, scopes, metadata, created_at, updated_at
       FROM meta_oauth_connections WHERE organization_id = $1 ORDER BY created_at DESC`,
    [organizationId]
  );
  res.json({ connections: result.rows });
});

export default router;
