import express from 'express';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logError } from '../logger.js';
import { getUserOrg, canManage } from './task-boards.js';
import { ensureCommentsSchema, replyToComment, hideComment } from '../lib/social-comments.js';

/** Comentários do Instagram e da Página: lista, resposta, ocultar e respostas automáticas */
const router = express.Router();
router.use(authenticate);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v, max) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);

async function ctxFor(req, res) {
  const org = await getUserOrg(req.userId);
  if (!org) { res.status(403).json({ error: 'Sem organização' }); return null; }
  await ensureCommentsSchema();
  return org;
}

async function commentFor(req, res) {
  const org = await ctxFor(req, res);
  if (!org) return null;
  if (!UUID.test(req.params.id)) { res.status(404).json({ error: 'Comentário não encontrado' }); return null; }
  const c = (await query(`SELECT * FROM social_comments WHERE id = $1 AND organization_id = $2`, [req.params.id, org.organization_id])).rows[0];
  if (!c) { res.status(404).json({ error: 'Comentário não encontrado' }); return null; }
  return { org, comment: c };
}

const COMMENT_FIELDS = `c.id, c.platform, c.external_id, c.media_external_id, c.media_permalink, c.media_caption, c.media_thumb,
  c.author_name, c.text, c.hidden, c.deleted, c.status, c.handled_at, c.commented_at, c.auto_rule_id,
  (SELECT name FROM users u WHERE u.id = c.handled_by) AS handled_by_name,
  (SELECT name FROM instagram_comment_automations a WHERE a.id = c.auto_rule_id) AS auto_rule_name,
  mp.id AS account_id, mp.external_name AS account_name, mp.kind AS account_kind,
  COALESCE((SELECT json_agg(json_build_object('id', r.id, 'author_name', r.author_name, 'text', r.text, 'from_page', r.from_page,
      'at', r.commented_at, 'by', (SELECT name FROM users u WHERE u.id = r.handled_by), 'auto', r.auto_rule_id IS NOT NULL) ORDER BY r.commented_at)
    FROM social_comments r WHERE r.organization_id = c.organization_id AND r.parent_external_id = c.external_id AND r.deleted = false), '[]') AS replies`;

router.get('/', async (req, res) => {
  try {
    const org = await ctxFor(req, res);
    if (!org) return;
    const params = [org.organization_id];
    let where = `c.organization_id = $1 AND c.parent_external_id IS NULL AND c.from_page = false AND c.deleted = false`;
    const status = String(req.query.status || 'new');
    if (status === 'new') where += ` AND c.status = 'new'`;
    else if (status === 'handled') where += ` AND c.status IN ('replied', 'done')`;
    if (UUID.test(String(req.query.account || ''))) { params.push(req.query.account); where += ` AND c.meta_page_pk = $${params.length}`; }
    if (req.query.q) { params.push(`%${String(req.query.q).slice(0, 100)}%`); where += ` AND (c.text ILIKE $${params.length} OR c.author_name ILIKE $${params.length})`; }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const [rows, total, counts, accounts] = await Promise.all([
      query(`SELECT ${COMMENT_FIELDS} FROM social_comments c JOIN meta_pages mp ON mp.id = c.meta_page_pk WHERE ${where}
              ORDER BY c.commented_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
      query(`SELECT COUNT(*)::int AS n FROM social_comments c WHERE ${where}`, params),
      query(`SELECT COUNT(*) FILTER (WHERE status = 'new')::int AS new FROM social_comments
              WHERE organization_id = $1 AND parent_external_id IS NULL AND from_page = false AND deleted = false`, [org.organization_id]),
      query(`SELECT id, kind, external_name FROM meta_pages WHERE organization_id = $1 AND kind IN ('instagram_account', 'facebook_page') AND status = 'active' ORDER BY kind, external_name`, [org.organization_id]),
    ]);
    res.json({ comments: rows.rows, total: total.rows[0].n, new_count: counts.rows[0].new, accounts: accounts.rows, can_manage: canManage(org.role) });
  } catch (error) {
    logError('[comments] list', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/:id/reply', async (req, res) => {
  try {
    const ctx = await commentFor(req, res);
    if (!ctx) return;
    const reply = text(req.body?.text, 2000);
    const priv = text(req.body?.private_text, 1000);
    if (!reply && !priv) return res.status(400).json({ error: 'Escreva a resposta' });
    if (ctx.comment.deleted) return res.status(400).json({ error: 'O comentário foi apagado' });
    try {
      await replyToComment(ctx.comment.id, { text: reply, privateText: priv, userId: req.userId });
    } catch (e) {
      return res.status(502).json({ error: e.message });
    }
    res.json({ success: true });
  } catch (error) {
    logError('[comments] reply', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/:id/hide', async (req, res) => {
  try {
    const ctx = await commentFor(req, res);
    if (!ctx) return;
    try {
      await hideComment(ctx.comment.id, req.body?.hidden !== false);
    } catch (e) {
      return res.status(502).json({ error: e.message });
    }
    res.json({ success: true, hidden: req.body?.hidden !== false });
  } catch (error) {
    logError('[comments] hide', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/:id/status', async (req, res) => {
  try {
    const ctx = await commentFor(req, res);
    if (!ctx) return;
    const status = req.body?.status === 'new' ? 'new' : 'done';
    await query(`UPDATE social_comments SET status = $2, handled_by = $3, handled_at = NOW() WHERE id = $1`, [ctx.comment.id, status, status === 'new' ? null : req.userId]);
    res.json({ success: true, status });
  } catch (error) {
    logError('[comments] status', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Respostas automáticas ----------------

async function cleanRule(org, b) {
  const name = text(b.name, 120);
  if (!name) return { error: 'Dê um nome para a resposta automática' };
  const trigger = b.trigger_type === 'keyword' ? 'keyword' : 'any_comment';
  const words = text(b.trigger_value, 500);
  if (trigger === 'keyword' && !words) return { error: 'Escreva as palavras que disparam a resposta' };
  const reply = text(b.reply_text, 2000);
  const dm = text(b.dm_text, 1000);
  if (!reply && !dm) return { error: 'Escreva a resposta pública ou a mensagem no privado' };
  let account = null;
  if (b.instagram_account_id) {
    if (!UUID.test(String(b.instagram_account_id))) return { error: 'Conta inválida' };
    const a = await query(`SELECT id FROM meta_pages WHERE id = $1 AND organization_id = $2 AND kind IN ('instagram_account', 'facebook_page')`, [b.instagram_account_id, org.organization_id]);
    if (!a.rows[0]) return { error: 'Conta não encontrada nesta empresa' };
    account = b.instagram_account_id;
  }
  return {
    rule: {
      name, instagram_account_id: account, trigger_type: trigger, trigger_value: trigger === 'keyword' ? words : null,
      reply_text: reply, dm_text: dm, is_active: b.is_active !== false,
      settings: { hide: !!b.settings?.hide, media_id: text(b.settings?.media_id, 100) },
    },
  };
}

router.get('/rules', async (req, res) => {
  try {
    const org = await ctxFor(req, res);
    if (!org) return;
    const r = await query(
      `SELECT a.*, mp.external_name AS account_name, mp.kind AS account_kind FROM instagram_comment_automations a
         LEFT JOIN meta_pages mp ON mp.id = a.instagram_account_id WHERE a.organization_id = $1 ORDER BY a.created_at`,
      [org.organization_id]
    );
    res.json({ rules: r.rows });
  } catch (error) {
    logError('[comments] rules', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/rules', async (req, res) => {
  try {
    const org = await ctxFor(req, res);
    if (!org) return;
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores criam respostas automáticas' });
    const c = await cleanRule(org, req.body || {});
    if (c.error) return res.status(400).json({ error: c.error });
    const n = await query(`SELECT COUNT(*)::int AS n FROM instagram_comment_automations WHERE organization_id = $1`, [org.organization_id]);
    if (n.rows[0].n >= 50) return res.status(400).json({ error: 'Limite de 50 respostas automáticas' });
    const r = c.rule;
    const out = await query(
      `INSERT INTO instagram_comment_automations (organization_id, created_by, name, instagram_account_id, trigger_type, trigger_value, reply_text, dm_text, is_active, settings)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING *`,
      [org.organization_id, req.userId, r.name, r.instagram_account_id, r.trigger_type, r.trigger_value, r.reply_text, r.dm_text, r.is_active, JSON.stringify(r.settings)]
    );
    res.status(201).json(out.rows[0]);
  } catch (error) {
    logError('[comments] rule create', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/rules/:id', async (req, res) => {
  try {
    const org = await ctxFor(req, res);
    if (!org) return;
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores mudam respostas automáticas' });
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Não encontrada' });
    const cur = (await query(`SELECT * FROM instagram_comment_automations WHERE id = $1 AND organization_id = $2`, [req.params.id, org.organization_id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'Não encontrada' });
    const c = await cleanRule(org, { ...cur, ...req.body, settings: { ...(cur.settings || {}), ...(req.body?.settings || {}) } });
    if (c.error) return res.status(400).json({ error: c.error });
    const r = c.rule;
    const out = await query(
      `UPDATE instagram_comment_automations SET name = $2, instagram_account_id = $3, trigger_type = $4, trigger_value = $5, reply_text = $6,
              dm_text = $7, is_active = $8, settings = $9::jsonb, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [cur.id, r.name, r.instagram_account_id, r.trigger_type, r.trigger_value, r.reply_text, r.dm_text, r.is_active, JSON.stringify(r.settings)]
    );
    res.json(out.rows[0]);
  } catch (error) {
    logError('[comments] rule update', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/rules/:id', async (req, res) => {
  try {
    const org = await ctxFor(req, res);
    if (!org) return;
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores apagam respostas automáticas' });
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Não encontrada' });
    const r = await query(`DELETE FROM instagram_comment_automations WHERE id = $1 AND organization_id = $2 RETURNING id`, [req.params.id, org.organization_id]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Não encontrada' });
    res.json({ success: true });
  } catch (error) {
    logError('[comments] rule delete', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
