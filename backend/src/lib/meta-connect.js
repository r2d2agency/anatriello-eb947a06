import { query } from '../db.js';
import { syncInboxConnections } from './meta-inbox.js';
import { logError, logInfo } from '../logger.js';

/**
 * Conexão de cada empresa com o Facebook/Instagram (login da Meta).
 *
 * - O login devolve um acesso curto (1 a 2 horas). Trocamos pelo acesso longo (cerca de 60 dias);
 *   os acessos das Páginas tirados dele não vencem.
 * - Depois de achar as Páginas, inscrevemos cada uma no app para a Meta mandar os avisos
 *   (leads e mensagens) para /api/meta/webhook.
 * - Quando o acesso estiver perto de vencer, os donos e admins da empresa recebem um aviso.
 */

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
/** Campos dos avisos da Página. 'messages' exige pages_messaging; sem ela, ficam só os leads. */
export const PAGE_FIELDS = ['leadgen', 'messages', 'messaging_postbacks', 'feed'];
export const EXPIRED_MESSAGE = 'A conexão com o Facebook expirou. Clique em "Conectar de novo".';

let graphFetch = (...args) => fetch(...args);
/** Para testes */
export function setGraphFetch(fn) { graphFetch = fn; }

async function graph(path, { method = 'GET', params = {} } = {}) {
  const url = new URL(path.startsWith('http') ? path : `${GRAPH_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const res = await graphFetch(url.toString(), { method });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok && !body?.error, status: res.status, body };
}

/** Acesso vencido ou revogado (a pessoa precisa entrar de novo) */
export const isExpiredError = (err) => Number(err?.code) === 190;

/** Troca o acesso curto pelo longo. Devolve { access_token, expires_at } ou null. */
export async function exchangeLongLived(shortToken) {
  const appId = String(process.env.META_APP_ID || '').trim();
  const appSecret = String(process.env.META_APP_SECRET || '').trim();
  if (!appId || !appSecret || !shortToken) return null;
  const r = await graph('/oauth/access_token', {
    params: { grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: shortToken },
  });
  if (!r.ok || !r.body?.access_token) {
    logInfo('[meta-connect] troca por acesso longo falhou', { status: r.status, error: r.body?.error?.message });
    return null;
  }
  const expiresIn = Number(r.body.expires_in) || 60 * 24 * 3600;
  return { access_token: r.body.access_token, expires_at: new Date(Date.now() + expiresIn * 1000) };
}

/** Inscreve a Página no app. Tenta leads + mensagens; sem permissão de mensagens, só leads. */
export async function subscribePage(pageId, pageToken) {
  if (!pageId || !pageToken) return { fields: [], error: 'Página sem acesso' };
  let lastError = null;
  // Sem a permissão de mensagens, tenta leads + comentários; por último só leads
  for (const fields of [PAGE_FIELDS, ['leadgen', 'feed'], ['leadgen']]) {
    const r = await graph(`/${encodeURIComponent(pageId)}/subscribed_apps`, {
      method: 'POST', params: { subscribed_fields: fields.join(','), access_token: pageToken },
    });
    if (r.ok && r.body?.success !== false) return { fields, error: null };
    lastError = r.body?.error?.message || `Erro ${r.status}`;
    if (isExpiredError(r.body?.error)) break;
  }
  return { fields: [], error: lastError };
}

/** O que cada função precisa. Usado para dizer na tela o que falta autorizar. */
export const FEATURE_SCOPES = {
  pages: ['pages_show_list'],
  leads: ['leads_retrieval', 'pages_manage_ads'],
  instagram: ['instagram_basic'],
  messenger: ['pages_messaging'],
  direct: ['instagram_basic', 'instagram_manage_messages'],
  publish: ['instagram_content_publish', 'pages_manage_posts'],
  comments: ['instagram_manage_comments', 'pages_manage_engagement', 'pages_read_user_content'],
};

/** Pergunta à Meta quais permissões o login realmente entregou */
export async function checkPermissions(token) {
  const r = await graph('/me/permissions', { params: { access_token: token, limit: 200 } });
  if (!r.ok || !Array.isArray(r.body?.data)) return null;
  const granted = r.body.data.filter((p) => p.status === 'granted').map((p) => p.permission);
  const declined = r.body.data.filter((p) => p.status !== 'granted').map((p) => p.permission);
  const missing = {};
  for (const [feature, scopes] of Object.entries(FEATURE_SCOPES)) {
    const lack = scopes.filter((s) => !granted.includes(s));
    if (lack.length) missing[feature] = lack;
  }
  return { granted, declined, missing, checked_at: new Date().toISOString() };
}

async function markExpired(connectionId) {
  await query(
    `UPDATE meta_oauth_connections SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"expired": true}'::jsonb, updated_at = NOW() WHERE id = $1`,
    [connectionId]
  );
}

/**
 * Busca as Páginas (e o Instagram de cada uma) da conexão, guarda e inscreve nos avisos.
 * Devolve { status, body } para a rota responder.
 */
export async function syncConnectionAssets(organizationId, connection) {
  let token = connection.access_token;
  // Conexões antigas guardaram o acesso curto: tenta trocar enquanto ele ainda vale
  if (connection.metadata?.long_lived !== true) {
    const long = await exchangeLongLived(token);
    if (long) {
      token = long.access_token;
      await query(
        `UPDATE meta_oauth_connections SET access_token = $2, token_expires_at = $3,
                metadata = COALESCE(metadata, '{}'::jsonb) || '{"long_lived": true, "expired": false}'::jsonb, updated_at = NOW()
          WHERE id = $1`,
        [connection.id, token, long.expires_at]
      );
    }
  }

  // Guarda o que a Meta de fato autorizou (o que foi pedido nem sempre vem)
  const perms = await checkPermissions(token).catch(() => null);
  if (perms) {
    await query(
      `UPDATE meta_oauth_connections SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('permissions', $2::jsonb), updated_at = NOW() WHERE id = $1`,
      [connection.id, JSON.stringify(perms)]
    );
  }
  const r = await graph('/me/accounts', {
    params: { fields: 'id,name,access_token,instagram_business_account{id,username,name}', limit: 100, access_token: token },
  });
  const graphError = r.body?.error || {};
  const pages = Array.isArray(r.body?.data) ? r.body.data : [];
  const diagnostic = {
    provider: connection.provider,
    graph_status: r.status,
    returned_pages: pages.length,
    graph_code: graphError.code || null,
    graph_subcode: graphError.error_subcode || null,
    fbtrace_id: graphError.fbtrace_id || null,
    message: pages.length === 0 && r.ok
      ? 'A Meta não retornou nenhuma Página para esta autorização. Verifique se você é administrador da Página e se marcou a Página na tela da Meta.'
      : null,
  };
  if (!r.ok) {
    if (isExpiredError(graphError)) {
      await markExpired(connection.id);
      return { status: 401, body: { error: EXPIRED_MESSAGE, code: 'meta_token_expired', diagnostic } };
    }
    logError('[meta-connect] Graph /me/accounts falhou', { organization_id: organizationId, connection_id: connection.id, ...diagnostic });
    return { status: 502, body: { error: graphError.message || 'Falha ao consultar a Meta', diagnostic } };
  }

  let synced = 0;
  const subscribed = [];
  const seen = { facebook_page: [], instagram_account: [] };
  for (const page of pages) {
    const pageId = String(page.id);
    seen.facebook_page.push(pageId);
    const sub = await subscribePage(pageId, page.access_token);
    subscribed.push({ page_id: pageId, name: page.name || null, ...sub });
    const meta = { source: 'oauth', provider: connection.provider, subscribed_fields: sub.fields, subscribe_error: sub.error, subscribed_at: new Date().toISOString() };
    await query(
      `INSERT INTO meta_pages (organization_id, oauth_connection_id, kind, external_id, external_name, page_access_token, metadata, status)
       VALUES ($1, $2, 'facebook_page', $3, $4, $5, $6::jsonb, 'active')
       ON CONFLICT (organization_id, kind, external_id) DO UPDATE SET
         oauth_connection_id = EXCLUDED.oauth_connection_id, external_name = EXCLUDED.external_name,
         page_access_token = EXCLUDED.page_access_token, metadata = COALESCE(meta_pages.metadata, '{}'::jsonb) || EXCLUDED.metadata,
         status = 'active', updated_at = NOW()`,
      [organizationId, connection.id, pageId, page.name || null, page.access_token || null, JSON.stringify(meta)]
    );
    synced += 1;
    const ig = page.instagram_business_account;
    if (ig?.id) {
      seen.instagram_account.push(String(ig.id));
      await query(
        `INSERT INTO meta_pages (organization_id, oauth_connection_id, kind, external_id, external_name, page_access_token, metadata, status)
         VALUES ($1, $2, 'instagram_account', $3, $4, $5, $6::jsonb, 'active')
         ON CONFLICT (organization_id, kind, external_id) DO UPDATE SET
           oauth_connection_id = EXCLUDED.oauth_connection_id, external_name = EXCLUDED.external_name,
           page_access_token = EXCLUDED.page_access_token, metadata = COALESCE(meta_pages.metadata, '{}'::jsonb) || EXCLUDED.metadata,
           status = 'active', updated_at = NOW()`,
        [organizationId, connection.id, String(ig.id), ig.username ? `@${ig.username}` : (ig.name || null), page.access_token || null,
          JSON.stringify({ source: 'oauth', page_id: pageId, provider: connection.provider })]
      );
      synced += 1;
    }
  }
  // Resposta vazia costuma ser falta de acesso: não pausa o que já funcionava
  if (pages.length === 0) return { status: 200, body: { success: true, synced: 0, subscribed, diagnostic } };
  // O que a Meta não devolveu mais fica no histórico, pausado
  for (const [kind, ids] of Object.entries(seen)) {
    await query(
      `UPDATE meta_pages SET status = 'paused', updated_at = NOW()
        WHERE organization_id = $1 AND oauth_connection_id = $2 AND kind = $3 AND NOT (external_id = ANY($4::text[]))`,
      [organizationId, connection.id, kind, ids]
    );
  }
  // Liga o direct / Messenger no chat para o que recebe mensagens
  let inbox = [];
  try { inbox = await syncInboxConnections(organizationId, connection.user_id || null); } catch (e) { console.error('[Meta] inbox sync failed:', e.message); }
  const noInstagram = pages.filter((p) => !p.instagram_business_account?.id).map((p) => p.name || String(p.id));
  return { status: 200, body: { success: true, synced, subscribed, inbox: inbox.length, permissions: perms, pages_without_instagram: noInstagram } };
}

let sendPush = async (userId, title, body) => {
  const { sendPushToUser } = await import('../routes/push.js');
  return sendPushToUser(userId, title, body, '/conectar-meta', {});
};
/** Para testes */
export function setExpiryPush(fn) { sendPush = fn; }

/**
 * Conexões que vencem em até 7 dias (ou já venceram): avisa donos e admins da empresa,
 * uma vez para cada data de vencimento.
 */
export async function warnExpiringConnections() {
  try {
    const r = await query(
      `SELECT id, organization_id, provider, token_expires_at, metadata FROM meta_oauth_connections
        WHERE token_expires_at IS NOT NULL AND token_expires_at <= NOW() + INTERVAL '7 days'
          AND COALESCE(metadata->>'expiry_warned_for', '') <> to_char(token_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS')`
    );
    let warned = 0;
    for (const c of r.rows) {
      const admins = await query(
        `SELECT user_id FROM organization_members WHERE organization_id = $1 AND role IN ('owner', 'admin')`,
        [c.organization_id]
      );
      const days = Math.ceil((new Date(c.token_expires_at).getTime() - Date.now()) / 86400000);
      const text = days > 0
        ? `A conexão com o Facebook/Instagram vence em ${days} dia(s). Abra "Conectar Meta" e clique em "Conectar de novo" para não parar de receber leads e mensagens.`
        : 'A conexão com o Facebook/Instagram venceu. Abra "Conectar Meta" e clique em "Conectar de novo".';
      for (const a of admins.rows) {
        try { await sendPush(a.user_id, 'Conexão com o Facebook', text); } catch (e) { logError('[meta-connect] aviso de vencimento', e); }
      }
      await query(
        `UPDATE meta_oauth_connections
            SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('expiry_warned_for', to_char(token_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'))
          WHERE id = $1`,
        [c.id]
      );
      warned++;
    }
    return { warned };
  } catch (e) {
    logError('[meta-connect] vencimentos', e);
    return { error: e.message };
  }
}
