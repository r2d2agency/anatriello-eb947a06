// Comentários do Instagram e da Página: chegam pelos avisos da Meta, a equipe
// responde, esconde ou resolve pelo sistema, e regras respondem sozinhas.
import { query } from '../db.js';

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v21.0'}`;
let graphFetch = (...a) => fetch(...a);
export function setCommentsFetch(fn) { graphFetch = fn; }

let ready = null;
export function ensureCommentsSchema() {
  if (!ready) {
    ready = (async () => {
      for (const sql of [
        `CREATE TABLE IF NOT EXISTS social_comments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          meta_page_pk UUID REFERENCES meta_pages(id) ON DELETE CASCADE,
          platform VARCHAR(20) NOT NULL,
          external_id TEXT NOT NULL,
          parent_external_id TEXT,
          media_external_id TEXT,
          media_permalink TEXT,
          media_caption TEXT,
          media_thumb TEXT,
          author_external_id TEXT,
          author_name TEXT,
          text TEXT,
          from_page BOOLEAN NOT NULL DEFAULT false,
          hidden BOOLEAN NOT NULL DEFAULT false,
          deleted BOOLEAN NOT NULL DEFAULT false,
          status VARCHAR(20) NOT NULL DEFAULT 'new',
          handled_by UUID REFERENCES users(id) ON DELETE SET NULL,
          handled_at TIMESTAMPTZ,
          auto_rule_id UUID,
          commented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (organization_id, platform, external_id)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_social_comments_list ON social_comments (organization_id, status, commented_at DESC) WHERE parent_external_id IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_social_comments_parent ON social_comments (organization_id, parent_external_id)`,
        `ALTER TABLE instagram_comment_automations ADD COLUMN IF NOT EXISTS platform VARCHAR(20)`,
        `ALTER TABLE instagram_comment_automations ADD COLUMN IF NOT EXISTS hits INTEGER NOT NULL DEFAULT 0`,
      ]) await query(sql);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

class CommentError extends Error {}

async function graph(path, token, params = {}, method = 'POST', json = null) {
  const qs = new URLSearchParams({ ...(method === 'GET' ? params : {}), access_token: token });
  const opts = method === 'GET' ? {} : json
    ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }
    : { method, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() };
  const r = await graphFetch(`${GRAPH}${path}?${qs}`, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const code = j?.error?.code;
    let msg = j?.error?.error_user_msg || j?.error?.message || `A Meta respondeu ${r.status}`;
    if (code === 190) msg = 'A conexão com a Meta venceu. Conecte de novo em Conectar Meta.';
    else if (code === 10 || code === 200 || code === 3) msg = 'Falta permissão para responder comentários. Conecte de novo em Conectar Meta.';
    throw new CommentError(msg);
  }
  return j;
}

const firstName = (n) => String(n || '').replace(/^@/, '').split(/\s+/)[0] || '';
export const fillTemplate = (t, c) => String(t || '').replace(/\{\s*nome\s*\}/gi, firstName(c.author_name)).trim();

/** Regra combina com o comentário? */
export function ruleMatches(rule, comment) {
  if (!rule.is_active) return false;
  if (rule.instagram_account_id && rule.instagram_account_id !== comment.meta_page_pk) return false;
  if (rule.platform && rule.platform !== comment.platform) return false;
  if (rule.settings?.media_id && rule.settings.media_id !== comment.media_external_id) return false;
  if (rule.trigger_type === 'keyword') {
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const text = norm(comment.text);
    const words = String(rule.trigger_value || '').split(',').map((w) => norm(w).trim()).filter(Boolean);
    if (!words.length || !words.some((w) => text.includes(w))) return false;
  }
  return true;
}

async function mediaInfo(platform, mediaId, token) {
  if (!mediaId || !token) return {};
  try {
    if (platform === 'instagram') {
      const m = await graph(`/${mediaId}`, token, { fields: 'caption,permalink,media_url,thumbnail_url,media_type' }, 'GET');
      return { permalink: m.permalink || null, caption: m.caption ? String(m.caption).slice(0, 300) : null, thumb: m.thumbnail_url || m.media_url || null };
    }
    const p = await graph(`/${mediaId}`, token, { fields: 'message,permalink_url,full_picture' }, 'GET');
    return { permalink: p.permalink_url || null, caption: p.message ? String(p.message).slice(0, 300) : null, thumb: p.full_picture || null };
  } catch { return {}; }
}

/** Grava um comentário em cada empresa que tem a conta ativa. Devolve as linhas novas. */
async function saveComment(asset, c) {
  const existing = await query(
    `SELECT media_permalink, media_caption, media_thumb FROM social_comments WHERE organization_id = $1 AND media_external_id = $2 AND media_permalink IS NOT NULL LIMIT 1`,
    [asset.organization_id, c.media_external_id]
  );
  const info = existing.rows[0]
    ? { permalink: existing.rows[0].media_permalink, caption: existing.rows[0].media_caption, thumb: existing.rows[0].media_thumb }
    : (c.parent_external_id ? {} : await mediaInfo(c.platform, c.media_external_id, asset.page_access_token));
  const r = await query(
    `INSERT INTO social_comments (organization_id, meta_page_pk, platform, external_id, parent_external_id, media_external_id,
        media_permalink, media_caption, media_thumb, author_external_id, author_name, text, from_page, status, commented_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (organization_id, platform, external_id) DO NOTHING
     RETURNING *`,
    [asset.organization_id, asset.id, c.platform, c.external_id, c.parent_external_id || null, c.media_external_id || null,
      info.permalink || null, info.caption || null, info.thumb || null, c.author_external_id || null, c.author_name || null,
      c.text || '', c.from_page, c.from_page ? 'done' : 'new', c.at || new Date()]
  );
  return r.rows[0] || null;
}

/** Responde em público (e/ou no privado) um comentário gravado */
export async function replyToComment(commentId, { text, privateText, userId = null, ruleId = null } = {}) {
  const c = (await query(
    `SELECT sc.*, mp.page_access_token, mp.external_id AS account_external_id, mp.kind, mp.metadata AS account_meta
       FROM social_comments sc JOIN meta_pages mp ON mp.id = sc.meta_page_pk WHERE sc.id = $1`,
    [commentId]
  )).rows[0];
  if (!c) throw new CommentError('Comentário não encontrado');
  if (!c.page_access_token) throw new CommentError('Conta sem acesso: conecte de novo em Conectar Meta.');
  const out = {};
  if (text) {
    const path = c.platform === 'instagram' ? `/${c.external_id}/replies` : `/${c.external_id}/comments`;
    const r = await graph(path, c.page_access_token, { message: String(text).slice(0, 2000) });
    out.reply_id = r.id;
    // Guarda a resposta já (o aviso da Meta que vier depois não duplica)
    await query(
      `INSERT INTO social_comments (organization_id, meta_page_pk, platform, external_id, parent_external_id, media_external_id,
          author_external_id, author_name, text, from_page, status, handled_by, auto_rule_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,'done',$10,$11)
       ON CONFLICT (organization_id, platform, external_id) DO NOTHING`,
      [c.organization_id, c.meta_page_pk, c.platform, r.id, c.parent_external_id || c.external_id, c.media_external_id,
        c.account_external_id, null, String(text).slice(0, 2000), userId, ruleId]
    );
  }
  if (privateText) {
    const pageId = c.kind === 'instagram_account' ? (c.account_meta?.page_id || c.account_external_id) : c.account_external_id;
    const r = await graph(`/${pageId}/messages`, c.page_access_token, {}, 'POST', { recipient: { comment_id: c.external_id }, message: { text: String(privateText).slice(0, 1000) } });
    out.private_message_id = r.message_id || null;
  }
  await query(
    `UPDATE social_comments SET status = 'replied', handled_by = COALESCE($2, handled_by), handled_at = NOW(), auto_rule_id = COALESCE($3, auto_rule_id) WHERE id = $1`,
    [commentId, userId, ruleId]
  );
  return out;
}

export async function hideComment(commentId, hidden) {
  const c = (await query(
    `SELECT sc.*, mp.page_access_token FROM social_comments sc JOIN meta_pages mp ON mp.id = sc.meta_page_pk WHERE sc.id = $1`, [commentId]
  )).rows[0];
  if (!c) throw new CommentError('Comentário não encontrado');
  await graph(`/${c.external_id}`, c.page_access_token, c.platform === 'instagram' ? { hide: String(!!hidden) } : { is_hidden: String(!!hidden) });
  await query(`UPDATE social_comments SET hidden = $2 WHERE id = $1`, [commentId, !!hidden]);
}

/** Respostas automáticas: a primeira regra que combina responde (uma vez por comentário) */
async function runRules(comment) {
  if (comment.from_page || comment.parent_external_id) return null;
  const rules = (await query(
    `SELECT * FROM instagram_comment_automations WHERE organization_id = $1 AND is_active = true ORDER BY created_at`,
    [comment.organization_id]
  )).rows;
  const rule = rules.find((r) => ruleMatches(r, comment));
  if (!rule) return null;
  const claim = await query(
    `INSERT INTO instagram_publications (organization_id, automation_id, instagram_account_id, external_media_id, external_comment_id, action, status)
     VALUES ($1,$2,$3,$4,$5,'auto_reply','running') ON CONFLICT DO NOTHING RETURNING id`,
    [comment.organization_id, rule.id, comment.meta_page_pk, comment.media_external_id, comment.external_id]
  );
  if (!claim.rows[0]) return null;
  try {
    const res = await replyToComment(comment.id, { text: fillTemplate(rule.reply_text, comment) || null, privateText: fillTemplate(rule.dm_text, comment) || null, ruleId: rule.id });
    if (rule.settings?.hide) await hideComment(comment.id, true).catch(() => {});
    await query(`UPDATE instagram_publications SET status = 'done', response_payload = $2::jsonb, updated_at = NOW() WHERE id = $1`, [claim.rows[0].id, JSON.stringify(res)]);
    await query(`UPDATE instagram_comment_automations SET hits = hits + 1 WHERE id = $1`, [rule.id]);
    return { rule_id: rule.id, ...res };
  } catch (e) {
    await query(`UPDATE instagram_publications SET status = 'failed', error_message = $2, updated_at = NOW() WHERE id = $1`, [claim.rows[0].id, e.message]);
    return { rule_id: rule.id, error: e.message };
  }
}

/** Avisos da Meta: comentários do Instagram (field comments) e da Página (field feed, item comment) */
export async function handleCommentsWebhook(body) {
  const platform = body?.object === 'instagram' ? 'instagram' : body?.object === 'page' ? 'facebook' : null;
  if (!platform) return { saved: 0, auto: 0 };
  await ensureCommentsSchema();
  const kind = platform === 'instagram' ? 'instagram_account' : 'facebook_page';
  let saved = 0, auto = 0;
  for (const entry of body.entry || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      let c = null;
      if (platform === 'instagram' && ch.field === 'comments' && v.id) {
        c = { external_id: String(v.id), parent_external_id: v.parent_id ? String(v.parent_id) : null, media_external_id: v.media?.id ? String(v.media.id) : null,
          author_external_id: v.from?.id ? String(v.from.id) : null, author_name: v.from?.username ? `@${v.from.username}` : null, text: v.text || '' };
        c.from_page = c.author_external_id === String(entry.id);
      } else if (platform === 'facebook' && ch.field === 'feed' && v.item === 'comment' && v.comment_id) {
        if (v.verb === 'remove') {
          await query(`UPDATE social_comments SET deleted = true WHERE platform = 'facebook' AND external_id = $1`, [String(v.comment_id)]);
          continue;
        }
        if (v.verb === 'hide' || v.verb === 'unhide') {
          await query(`UPDATE social_comments SET hidden = $2 WHERE platform = 'facebook' AND external_id = $1`, [String(v.comment_id), v.verb === 'hide']);
          continue;
        }
        if (v.verb === 'edited') {
          await query(`UPDATE social_comments SET text = $2 WHERE platform = 'facebook' AND external_id = $1`, [String(v.comment_id), v.message || '']);
          continue;
        }
        if (v.verb !== 'add') continue;
        const parent = v.parent_id && v.parent_id !== v.post_id ? String(v.parent_id) : null;
        c = { external_id: String(v.comment_id), parent_external_id: parent, media_external_id: v.post_id ? String(v.post_id) : null,
          author_external_id: v.from?.id ? String(v.from.id) : null, author_name: v.from?.name || null, text: v.message || '',
          at: v.created_time ? new Date(Number(v.created_time) * 1000) : null };
        c.from_page = c.author_external_id === String(entry.id);
      }
      if (!c) continue;
      c.platform = platform;
      const assets = (await query(
        `SELECT id, organization_id, page_access_token FROM meta_pages WHERE kind = $1 AND external_id = $2 AND status = 'active'`,
        [kind, String(entry.id)]
      )).rows;
      for (const a of assets) {
        const row = await saveComment(a, c);
        if (!row) continue;
        saved += 1;
        const r = await runRules(row);
        if (r && !r.error) auto += 1;
      }
    }
  }
  return { saved, auto };
}
