// Direct do Instagram e Messenger da Página dentro do chat.
// Cada Página / Instagram conectado vira uma "conexão" do chat (provider
// 'messenger' ou 'instagram', status 'inbox'). O status 'inbox' nunca é
// 'connected', então nada que procura um WhatsApp ativo usa essas conexões.
import { query } from '../db.js';

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v21.0'}`;
export const INBOX_PROVIDERS = ['messenger', 'instagram'];
const PREFIX = { messenger: 'fb', instagram: 'ig' };
const HOUR = 3600 * 1000;

let graphFetch = (...a) => fetch(...a);
export function setInboxFetch(fn) { graphFetch = fn; }
let pushFn = async (orgId, payload) => {
  const { sendPushToOrgUsers } = await import('../routes/push.js');
  return sendPushToOrgUsers(orgId, payload);
};
export function setInboxPush(fn) { pushFn = fn; }

export const isInboxProvider = (p) => INBOX_PROVIDERS.includes(String(p || '').toLowerCase());

async function graph(path, token, { method = 'GET', body } = {}) {
  const sep = path.includes('?') ? '&' : '?';
  const r = await graphFetch(`${GRAPH}${path}${sep}access_token=${encodeURIComponent(token)}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const e = new Error(j?.error?.message || `Meta respondeu ${r.status}`);
    e.code = j?.error?.code; e.subcode = j?.error?.error_subcode;
    throw e;
  }
  return j;
}

/**
 * Cria (ou reativa) a conexão do chat de uma Página ou Instagram.
 * Quem conectou e os donos/admins da empresa entram como atendentes.
 */
export async function ensureInboxConnection(organizationId, asset, userId) {
  const provider = asset.kind === 'instagram_account' ? 'instagram' : 'messenger';
  const name = `${provider === 'instagram' ? 'Instagram' : 'Facebook'} · ${asset.external_name || asset.external_id}`.slice(0, 255);
  let conn = (await query(`SELECT id FROM connections WHERE organization_id = $1 AND meta_page_pk = $2 LIMIT 1`, [organizationId, asset.id])).rows[0];
  if (conn) {
    await query(`UPDATE connections SET name = $2, provider = $3, status = 'inbox', updated_at = NOW() WHERE id = $1`, [conn.id, name, provider]);
    return { id: conn.id, created: false };
  }
  conn = (await query(
    `INSERT INTO connections (user_id, organization_id, name, provider, status, meta_page_pk)
     VALUES ($1, $2, $3, $4, 'inbox', $5) RETURNING id`,
    [userId, organizationId, name, provider, asset.id]
  )).rows[0];
  await query(
    `INSERT INTO connection_members (connection_id, user_id, can_view, can_send)
     SELECT $1, u, true, true FROM (
       SELECT $3::uuid AS u
       UNION SELECT user_id FROM organization_members WHERE organization_id = $2 AND role IN ('owner', 'admin')
     ) x WHERE u IS NOT NULL
     ON CONFLICT (connection_id, user_id) DO NOTHING`,
    [conn.id, organizationId, userId]
  );
  return { id: conn.id, created: true };
}

/** Liga o chat para as Páginas que recebem mensagens e para o Instagram delas */
export async function syncInboxConnections(organizationId, userId) {
  const assets = (await query(
    `SELECT * FROM meta_pages WHERE organization_id = $1 AND kind IN ('facebook_page', 'instagram_account')`,
    [organizationId]
  )).rows;
  const pageMessages = new Map(assets.filter((a) => a.kind === 'facebook_page')
    .map((a) => [a.external_id, a.status === 'active' && (a.metadata?.subscribed_fields || []).includes('messages')]));
  const out = [];
  for (const a of assets) {
    const enabled = a.kind === 'facebook_page' ? pageMessages.get(a.external_id) : (a.status === 'active' && pageMessages.get(a.metadata?.page_id));
    if (enabled) out.push(await ensureInboxConnection(organizationId, a, userId));
    else await query(`UPDATE connections SET status = 'paused', updated_at = NOW() WHERE organization_id = $1 AND meta_page_pk = $2 AND status = 'inbox'`, [organizationId, a.id]);
  }
  return out;
}

async function profileName(provider, userExtId, token) {
  try {
    if (provider === 'instagram') {
      const p = await graph(`/${userExtId}?fields=name,username`, token);
      return p.name || (p.username ? `@${p.username}` : null);
    }
    const p = await graph(`/${userExtId}?fields=first_name,last_name`, token);
    return [p.first_name, p.last_name].filter(Boolean).join(' ') || null;
  } catch { return null; }
}

function describeMessage(m, postback) {
  if (postback) return { type: 'text', content: postback.title || postback.payload || '[Botão]', media: null };
  const att = (m.attachments || [])[0];
  const text = m.text || '';
  if (!att) return { type: 'text', content: text || (m.reply_to?.story ? '[Respondeu seu story]' : ''), media: null };
  const url = att.payload?.url || null;
  switch (att.type) {
    case 'image': return { type: 'image', content: text || '[Imagem]', media: url };
    case 'video': return { type: 'video', content: text || '[Vídeo]', media: url };
    case 'audio': return { type: 'audio', content: '[Áudio]', media: url };
    case 'file': return { type: 'document', content: text || '[Arquivo]', media: url };
    case 'story_mention': return { type: 'text', content: '[Mencionou você nos stories]', media: null };
    case 'share': case 'ig_reel': case 'reel': return { type: 'text', content: [text, '[Compartilhou um post]', url].filter(Boolean).join('\n'), media: null };
    default: return { type: 'text', content: text || `[${att.type}]`, media: null };
  }
}

/**
 * Avisos de mensagem da Meta: object 'page' (Messenger) ou 'instagram' (direct).
 * Devolve quantas mensagens foram gravadas.
 */
export async function handleInboxWebhook(body) {
  const provider = body?.object === 'instagram' ? 'instagram' : body?.object === 'page' ? 'messenger' : null;
  if (!provider) return { saved: 0 };
  const kind = provider === 'instagram' ? 'instagram_account' : 'facebook_page';
  let saved = 0;
  for (const entry of body.entry || []) {
    const events = entry.messaging || [];
    if (!events.length) continue;
    const conns = (await query(
      `SELECT c.id, c.organization_id, c.provider, mp.page_access_token, mp.external_id
         FROM connections c JOIN meta_pages mp ON mp.id = c.meta_page_pk
        WHERE mp.kind = $1 AND mp.external_id = $2 AND mp.status = 'active' AND c.status = 'inbox'`,
      [kind, String(entry.id)]
    )).rows;
    for (const conn of conns) {
      for (const ev of events) {
        const m = ev.message;
        if (!m && !ev.postback) continue; // leitura, entrega, reação
        if (m?.is_deleted) continue;
        const fromMe = !!m?.is_echo;
        const customer = String(fromMe ? ev.recipient?.id : ev.sender?.id || '');
        if (!customer || customer === conn.external_id) continue;
        const mid = m?.mid || ev.postback?.mid || `${provider}_${customer}_${ev.timestamp}`;
        const d = describeMessage(m || {}, ev.postback);
        if (!d.content && !d.media) continue;
        const remoteJid = `${PREFIX[provider]}:${customer}`;
        const at = ev.timestamp ? new Date(Number(ev.timestamp)) : new Date();

        // Eco de mensagem que a equipe mandou pelo chat: já está gravada
        if (fromMe && (await query(`SELECT 1 FROM chat_messages WHERE message_id = $1`, [mid])).rows[0]) continue;

        let conv = (await query(`SELECT id, contact_name FROM conversations WHERE connection_id = $1 AND remote_jid = $2 LIMIT 1`, [conn.id, remoteJid])).rows[0];
        if (!conv) {
          const name = (await profileName(provider, customer, conn.page_access_token)) || (provider === 'instagram' ? 'Instagram' : 'Facebook');
          conv = (await query(
            `INSERT INTO conversations (connection_id, remote_jid, contact_name, is_archived, unread_count, attendance_status, created_at, updated_at, last_message_at)
             VALUES ($1, $2, $3, false, 0, 'waiting', NOW(), NOW(), $4)
             ON CONFLICT (connection_id, remote_jid) WHERE connection_id IS NOT NULL DO UPDATE SET updated_at = NOW()
             RETURNING id, contact_name`,
            [conn.id, remoteJid, name, at]
          )).rows[0];
        }
        const ins = await query(
          `INSERT INTO chat_messages (conversation_id, message_id, from_me, content, message_type, media_url, sender_name, status, timestamp)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (message_id) WHERE message_id IS NOT NULL AND message_id NOT LIKE 'temp_%' DO NOTHING
           RETURNING id`,
          [conv.id, mid, fromMe, d.content, d.type, d.media, fromMe ? null : conv.contact_name, fromMe ? 'sent' : 'received', at]
        );
        if (!ins.rows[0]) continue;
        saved += 1;
        if (fromMe) {
          await query(`UPDATE conversations SET last_message_at = GREATEST(COALESCE(last_message_at, $2), $2), updated_at = NOW() WHERE id = $1`, [conv.id, at]);
          continue;
        }
        await query(
          `UPDATE conversations SET last_message_at = $2, unread_count = COALESCE(unread_count, 0) + 1, updated_at = NOW(),
                  attendance_status = CASE WHEN attendance_status = 'finished' THEN 'waiting' ELSE attendance_status END
            WHERE id = $1`,
          [conv.id, at]
        );
        if (pushFn) {
          Promise.resolve().then(() => pushFn(conn.organization_id, {
            title: `${conv.contact_name || 'Nova mensagem'} · ${provider === 'instagram' ? 'Instagram' : 'Messenger'}`,
            body: d.type === 'text' ? String(d.content).slice(0, 120) : d.content,
            url: `/chat?conversation=${conv.id}`,
            tag: `conv-${conv.id}`,
            connectionId: conn.id,
            data: { conversation_id: conv.id, type: 'new_message' },
          })).catch(() => {});
        }
      }
    }
  }
  return { saved };
}

function publicUrl(u) {
  if (!u) return u;
  if (/^https?:\/\//i.test(u)) return u;
  const base = String(process.env.WEBHOOK_BASE_URL || process.env.API_BASE_URL || '').replace(/\/$/, '');
  return base ? `${base}${u.startsWith('/') ? '' : '/'}${u}` : u;
}

/**
 * Envia pelo direct / Messenger. A Meta só aceita resposta até 24 h depois da
 * última mensagem do cliente; entre 24 h e 7 dias vai como atendimento humano.
 */
export async function sendInboxMessage(connection, to, content, messageType = 'text', mediaUrl = null) {
  try {
    const connId = connection.connection_id || connection.id;
    const row = (await query(
      `SELECT c.provider, mp.page_access_token, mp.kind, mp.external_id, mp.metadata
         FROM connections c JOIN meta_pages mp ON mp.id = c.meta_page_pk WHERE c.id = $1`,
      [connId]
    )).rows[0];
    if (!row?.page_access_token) return { success: false, error: 'Página sem acesso: conecte o Facebook de novo em Conectar Meta' };
    const recipient = String(to || '').replace(/^(ig|fb):/, '');
    const last = (await query(
      `SELECT MAX(m.timestamp) AS at FROM chat_messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.connection_id = $1 AND c.remote_jid = $2 AND m.from_me = false`,
      [connId, `${PREFIX[row.provider] || 'fb'}:${recipient}`]
    )).rows[0]?.at;
    const hours = last ? (Date.now() - new Date(last).getTime()) / HOUR : Infinity;
    if (hours > 24 * 7) return { success: false, error: 'O cliente não escreve há mais de 7 dias. A Meta só deixa responder depois que ele mandar uma nova mensagem.' };

    const type = String(messageType || 'text').toLowerCase();
    let message;
    if (type === 'text' || !mediaUrl) message = { text: String(content || '').slice(0, 2000) };
    else {
      const attType = type === 'image' || type === 'sticker' || type === 'gif' ? 'image' : type === 'video' || type === 'ptv' ? 'video' : type === 'audio' ? 'audio' : 'file';
      message = { attachment: { type: attType, payload: { url: publicUrl(mediaUrl), is_reusable: false } } };
    }
    const body = { recipient: { id: recipient }, message };
    if (hours > 24) { body.messaging_type = 'MESSAGE_TAG'; body.tag = 'HUMAN_AGENT'; }
    else body.messaging_type = 'RESPONSE';
    const pageId = row.kind === 'instagram_account' ? (row.metadata?.page_id || row.external_id) : row.external_id;
    const r = await graph(`/${pageId}/messages`, row.page_access_token, { method: 'POST', body });
    // Legenda de foto vai como segunda mensagem
    if (message.attachment && content && !/^\[.*\]$/.test(String(content).trim())) {
      await graph(`/${pageId}/messages`, row.page_access_token, { method: 'POST', body: { ...body, message: { text: String(content).slice(0, 2000) } } }).catch(() => {});
    }
    return { success: true, messageId: r.message_id || null };
  } catch (e) {
    if (e.code === 10 || e.subcode === 2018278) return { success: false, error: 'Fora do prazo da Meta para responder. Espere o cliente mandar uma nova mensagem.' };
    if (e.code === 190) return { success: false, error: 'A conexão com a Meta venceu. Conecte de novo em Conectar Meta.' };
    return { success: false, error: e.message };
  }
}

/** Atendentes de uma conexão do direct / Messenger */
export async function listInboxMembers(organizationId, connectionId) {
  const conn = (await query(`SELECT id FROM connections WHERE id = $1 AND organization_id = $2 AND provider = ANY($3)`, [connectionId, organizationId, INBOX_PROVIDERS])).rows[0];
  if (!conn) return null;
  return (await query(
    `SELECT u.id, u.name, u.email, om.role, (cm.user_id IS NOT NULL) AS member
       FROM organization_members om JOIN users u ON u.id = om.user_id
       LEFT JOIN connection_members cm ON cm.connection_id = $2 AND cm.user_id = u.id
      WHERE om.organization_id = $1 ORDER BY u.name`,
    [organizationId, connectionId]
  )).rows;
}

export async function setInboxMembers(organizationId, connectionId, userIds) {
  const members = await listInboxMembers(organizationId, connectionId);
  if (!members) return null;
  const valid = new Set(members.map((m) => m.id));
  const ids = [...new Set((userIds || []).filter((id) => valid.has(id)))];
  await query(`DELETE FROM connection_members WHERE connection_id = $1 AND NOT (user_id = ANY($2::uuid[]))`, [connectionId, ids]);
  if (ids.length) {
    await query(
      `INSERT INTO connection_members (connection_id, user_id, can_view, can_send)
       SELECT $1, unnest($2::uuid[]), true, true ON CONFLICT (connection_id, user_id) DO NOTHING`,
      [connectionId, ids]
    );
  }
  return listInboxMembers(organizationId, connectionId);
}
