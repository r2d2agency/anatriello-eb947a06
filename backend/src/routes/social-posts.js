import express from 'express';
import fs from 'fs';
import path from 'path';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logError } from '../logger.js';
import { getUserOrg, canManage } from './task-boards.js';
import {
  ensureSocialSchema, loadPosts, socialCounts, saveMedia, validateMedia, stageNeedsMedia, logEvent, contentHash,
  storageUsage, purgePostMedia, autoCleanup, fileSize, postFields, MOVES, STAGES, STAGE_LABEL, socialModuleEnabled, cleanMarks,
} from '../lib/social-posts.js';
import { notifyBoardClient } from '../lib/task-client-events.js';
import { cleanRule } from '../lib/social-rules.js';
import { PUBLISH_TARGETS, checkPublishable, boardAccounts, runDuePublications } from '../lib/social-publish.js';

/** Social Mídia (lado da equipe): produção, revisão, envio ao cliente e agendamento */
const router = express.Router();
router.use(authenticate);

// Só o superadmin passa sem o módulo (para configurar o limite de qualquer empresa)
router.use(async (req, res, next) => {
  try {
    const org = await getUserOrg(req.userId);
    if (org?.is_superadmin) return next();
    if (!org || !(await socialModuleEnabled(org.organization_id))) {
      return res.status(403).json({ error: 'O módulo Social Mídia não está ativo para a sua empresa', code: 'social_module_off' });
    }
    next();
  } catch (error) {
    logError('[social] module', error);
    res.status(500).json({ error: error.message });
  }
});

const uploadsDir = path.join(process.cwd(), 'uploads');
const UUID = /^[0-9a-f-]{36}$/i;

async function push(userIds, title, body, data = {}) {
  try {
    const { sendPushToUser } = await import('./push.js');
    for (const u of [...new Set(userIds.filter(Boolean))]) {
      await sendPushToUser(u, title, body, '/tarefas', data).catch(() => {});
    }
  } catch (e) {
    logError('[social] push', e);
  }
}

async function boardFor(req, res, boardId) {
  const org = await getUserOrg(req.userId);
  if (!org) { res.status(403).json({ error: 'Sem organização' }); return null; }
  await ensureSocialSchema();
  if (!UUID.test(String(boardId))) { res.status(404).json({ error: 'Quadro não encontrado' }); return null; }
  const r = await query(`SELECT * FROM task_boards WHERE id = $1 AND organization_id = $2`, [boardId, org.organization_id]);
  const board = r.rows[0];
  if (!board) { res.status(404).json({ error: 'Quadro não encontrado' }); return null; }
  const assigned = await query(
    `SELECT 1 FROM social_posts WHERE board_id = $1 AND assigned_to = $2 AND archived_at IS NULL LIMIT 1`,
    [board.id, req.userId]
  );
  // Quem tem post atribuído no quadro (designer) também entra
  if (!board.is_global && board.created_by !== req.userId && !canManage(org.role) && !assigned.rows[0]) {
    res.status(403).json({ error: 'Sem acesso a este quadro' });
    return null;
  }
  return { org, board };
}

async function postFor(req, res) {
  await ensureSocialSchema();
  if (!UUID.test(req.params.id)) { res.status(404).json({ error: 'Post não encontrado' }); return null; }
  const r = await query(`SELECT * FROM social_posts WHERE id = $1 AND archived_at IS NULL`, [req.params.id]);
  const post = r.rows[0];
  if (!post) { res.status(404).json({ error: 'Post não encontrado' }); return null; }
  const ctx = await boardFor(req, res, post.board_id);
  return ctx ? { ...ctx, post } : null;
}

async function actorName(userId) {
  const r = await query(`SELECT name FROM users WHERE id = $1`, [userId]);
  return r.rows[0]?.name || null;
}

/** Categoria da empresa: null (sem), o id, ou undefined (inválida) */
async function validCategory(orgId, id) {
  if (!id) return null;
  if (!UUID.test(String(id))) return undefined;
  const r = await query(`SELECT 1 FROM social_categories WHERE id = $1 AND organization_id = $2`, [id, orgId]);
  return r.rows[0] ? id : undefined;
}

async function validAssignee(orgId, userId) {
  if (!userId) return null;
  if (!UUID.test(String(userId))) return undefined;
  const r = await query(`SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2`, [orgId, userId]);
  return r.rows[0] ? userId : undefined;
}

const cleanDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const text = (v, max) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);

async function full(boardId, id) {
  const [p] = await loadPosts(boardId, { ids: [id], withHistory: true });
  return p;
}

/** Confere se cabe no espaço da empresa (só conta arquivos novos) */
async function fitsStorage(orgId, media, currentUrls = []) {
  const extra = media.filter((m) => !currentUrls.includes(m.url)).reduce((s, m) => s + fileSize(m.url), 0);
  if (!extra) return true;
  const u = await storageUsage(orgId);
  return u.used_bytes + extra <= u.limit_bytes;
}
const STORAGE_FULL = 'Limite de espaço do Social Mídia atingido. Libere espaço apagando arquivos de posts antigos.';

/** Muda a etapa com as regras de cada uma e registra */
async function changeStage(ctx, post, to, { note, userId, publishedUrl } = {}) {
  const sets = ['stage = $2', 'stage_changed_at = NOW()', 'updated_at = NOW()'];
  const params = [post.id, to];
  const add = (sql, v) => { params.push(v); sets.push(sql.replace('?', `$${params.length}`)); };
  if (to === 'scheduled' && post.stage === 'to_schedule') { sets.push('scheduled_done_at = NOW()'); add('scheduled_done_by = ?', userId); }
  if (to === 'to_schedule' && post.stage === 'scheduled') sets.push('scheduled_done_at = NULL', 'scheduled_done_by = NULL', "publish_status = CASE WHEN publish_status = 'publishing' THEN publish_status ELSE NULL END", 'publish_at = NULL');
  if (to === 'published') { sets.push('published_at = NOW()'); add('published_url = ?', text(publishedUrl, 2000)); }
  if (post.stage === 'published' && to === 'scheduled') sets.push('published_at = NULL', 'published_url = NULL');
  if (post.stage === 'client_review' && to === 'ready_for_client') sets.push('status = NULL', 'sent_to_client_at = NULL');
  if (to === 'creating' && note) add('internal_note = ?', note);
  if (to === 'internal_review') sets.push('internal_note = NULL');
  await query(`UPDATE social_posts SET ${sets.join(', ')} WHERE id = $1`, params);
  const backward = STAGES.indexOf(to) < STAGES.indexOf(post.stage) && to !== 'internal_review';
  await logEvent(post.id, backward ? 'returned' : 'moved', {
    version: post.version, from: post.stage, to, note, userId, actorName: await actorName(userId),
    extra: to === 'published' && publishedUrl ? { url: publishedUrl } : undefined,
  });
  // Avisos internos
  const who = await actorName(userId);
  const label = post.title || String(post.caption || '').split(/\r?\n/)[0].slice(0, 50) || 'post';
  if (to === 'internal_review') {
    await push([ctx.board.created_by].filter((u) => u !== userId), 'Post para revisar', `${who} mandou "${label}" para revisão interna`, { board_id: ctx.board.id });
  }
  if (to === 'creating' && post.assigned_to && post.assigned_to !== userId) {
    await push([post.assigned_to], backward ? 'Post voltou para você' : 'Post para criar', note ? `"${label}": ${note}` : `"${label}" está com você`, { board_id: ctx.board.id });
  }
}

// ---------------- Listagens ----------------

router.get('/boards/:boardId/posts', async (req, res) => {
  try {
    const ctx = await boardFor(req, res, req.params.boardId);
    if (!ctx) return;
    await autoCleanup(ctx.board.organization_id);
    const [posts, counts, storage] = await Promise.all([
      loadPosts(ctx.board.id, { status: req.query.status, withHistory: true }),
      socialCounts(ctx.board.id),
      storageUsage(ctx.board.organization_id),
    ]);
    res.json({ posts, counts, storage });
  } catch (error) {
    logError('[social] list', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Tela do módulo: posts de todos os clientes (ou de um), com a lista de clientes para o filtro.
 * Gestor vê tudo; os demais veem quadros gerais, os que criaram e os posts que estão com eles.
 */
router.get('/overview', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    await ensureSocialSchema();
    await autoCleanup(org.organization_id);
    const manager = canManage(org.role);
    const boards = await query(
      `SELECT b.id, b.name, b.client_name, b.social_enabled, b.social_handle, b.client_logo_url, b.is_global, b.created_by,
              b.client_portal_enabled, b.social_ig_page_pk, b.social_fb_page_pk,
              (SELECT external_name FROM meta_pages mp WHERE mp.id = b.social_ig_page_pk AND mp.status = 'active') AS social_ig_name,
              (SELECT external_name FROM meta_pages mp WHERE mp.id = b.social_fb_page_pk AND mp.status = 'active') AS social_fb_name,
              (SELECT COUNT(*)::int FROM social_posts p WHERE p.board_id = b.id AND p.archived_at IS NULL) AS post_count
         FROM task_boards b
        WHERE b.organization_id = $1
          AND ($2::boolean OR b.is_global OR b.created_by = $3
               OR EXISTS (SELECT 1 FROM social_posts p WHERE p.board_id = b.id AND p.assigned_to = $3 AND p.archived_at IS NULL))
        ORDER BY COALESCE(b.client_name, b.name)`,
      [org.organization_id, manager, req.userId]
    );
    const visible = boards.rows;
    // Só aparecem no filtro os clientes com Social Mídia ligado ou com posts
    const clients = visible.filter((b) => b.social_enabled || b.post_count > 0);
    const others = manager ? visible.filter((b) => !b.social_enabled && !b.post_count).map(({ id, name, client_name }) => ({ id, name, client_name })) : [];
    const boardId = UUID.test(String(req.query.board_id || '')) ? req.query.board_id : null;
    const mine = req.query.mine === '1';
    const ids = boardId ? clients.filter((b) => b.id === boardId).map((b) => b.id) : clients.map((b) => b.id);
    const params = [ids];
    let where = 'p.board_id = ANY($1::uuid[]) AND p.archived_at IS NULL';
    if (mine) { params.push(req.userId); where += ` AND p.assigned_to = $${params.length}`; }
    // Não-gestor só vê, dos quadros privados de outros, os posts que estão com ele
    if (!manager) {
      params.push(req.userId);
      where += ` AND (p.assigned_to = $${params.length} OR EXISTS (SELECT 1 FROM task_boards b WHERE b.id = p.board_id AND (b.is_global OR b.created_by = $${params.length})))`;
    }
    const posts = ids.length ? (await query(
      `SELECT ${postFields(true)} FROM social_posts p WHERE ${where}
        ORDER BY COALESCE(p.scheduled_for, p.created_at) DESC, p.created_at DESC LIMIT 800`,
      params
    )).rows : [];
    res.json({ clients, others, posts, storage: await storageUsage(org.organization_id), can_manage: manager });
  } catch (error) {
    logError('[social] overview', error);
    res.status(500).json({ error: error.message });
  }
});

/** Ligar/desligar o Social Mídia de um cliente (quadro) */
router.put('/boards/:boardId/social', async (req, res) => {
  try {
    const ctx = await boardFor(req, res, req.params.boardId);
    if (!ctx) return;
    if (!canManage(ctx.org.role)) return res.status(403).json({ error: 'Só administradores e gestores fazem isso' });
    const b = req.body || {};
    const sets = [];
    const params = [ctx.board.id];
    if (typeof b.enabled === 'boolean') { params.push(b.enabled); sets.push(`social_enabled = $${params.length}`); }
    if (b.handle !== undefined) { params.push(String(b.handle || '').replace(/[@\s]/g, '').slice(0, 60) || null); sets.push(`social_handle = $${params.length}`); }
    if (b.client_name !== undefined) { params.push(text(b.client_name, 255)); sets.push(`client_name = $${params.length}`); }
    for (const [key, col, kind] of [['instagram_asset_id', 'social_ig_page_pk', 'instagram_account'], ['facebook_asset_id', 'social_fb_page_pk', 'facebook_page']]) {
      if (b[key] === undefined) continue;
      let v = null;
      if (b[key]) {
        if (!UUID.test(String(b[key]))) return res.status(400).json({ error: 'Conta inválida' });
        const a = await query(`SELECT id FROM meta_pages WHERE id = $1 AND organization_id = $2 AND kind = $3`, [b[key], ctx.board.organization_id, kind]);
        if (!a.rows[0]) return res.status(400).json({ error: 'Conta não encontrada nesta empresa' });
        v = b[key];
      }
      params.push(v); sets.push(`${col} = $${params.length}`);
    }
    if (!sets.length) return res.status(400).json({ error: 'Nada para mudar' });
    const r = await query(`UPDATE task_boards SET ${sets.join(', ')} WHERE id = $1 RETURNING id, name, client_name, social_enabled, social_handle, social_ig_page_pk, social_fb_page_pk`, params);
    res.json(r.rows[0]);
  } catch (error) {
    logError('[social] board toggle', error);
    res.status(500).json({ error: error.message });
  }
});

/** "Minhas artes": o que está com o usuário em todos os clientes */
router.get('/mine', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    await ensureSocialSchema();
    const r = await query(
      `SELECT ${postFields(true)}, b.name AS board_name, b.client_name, b.social_handle, b.client_logo_url
         FROM social_posts p JOIN task_boards b ON b.id = p.board_id
        WHERE p.organization_id = $1 AND p.assigned_to = $2 AND p.archived_at IS NULL
          AND p.stage IN ('requested', 'creating', 'adjust', 'internal_review', 'ready_for_client')
        ORDER BY (p.stage = 'adjust') DESC, COALESCE(p.scheduled_for, p.created_at) ASC
        LIMIT 300`,
      [org.organization_id, req.userId]
    );
    res.json(r.rows);
  } catch (error) {
    logError('[social] mine', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Categorias e avisos automáticos (da empresa) ----------------

async function orgFor(req, res, { manage = false } = {}) {
  const org = await getUserOrg(req.userId);
  if (!org) { res.status(403).json({ error: 'Sem organização' }); return null; }
  await ensureSocialSchema();
  if (manage && !canManage(org.role)) { res.status(403).json({ error: 'Só gestores mudam isso' }); return null; }
  return org;
}
const COLOR = /^#[0-9a-f]{6}$/i;

router.get('/categories', async (req, res) => {
  try {
    const org = await orgFor(req, res);
    if (!org) return;
    const r = await query(
      `SELECT c.id, c.name, c.color, c.position,
              (SELECT COUNT(*)::int FROM social_posts p WHERE p.category_id = c.id AND p.archived_at IS NULL) AS posts
         FROM social_categories c WHERE c.organization_id = $1 ORDER BY c.position, lower(c.name)`,
      [org.organization_id]
    );
    res.json(r.rows);
  } catch (error) {
    logError('[social] categories', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/categories', async (req, res) => {
  try {
    const org = await orgFor(req, res, { manage: true });
    if (!org) return;
    const name = text(req.body?.name, 60);
    if (!name) return res.status(400).json({ error: 'Dê um nome à categoria' });
    const color = COLOR.test(req.body?.color || '') ? req.body.color : '#6366f1';
    const count = await query(`SELECT COUNT(*)::int AS n FROM social_categories WHERE organization_id = $1`, [org.organization_id]);
    if (count.rows[0].n >= 50) return res.status(400).json({ error: 'Limite de 50 categorias' });
    const r = await query(
      `INSERT INTO social_categories (organization_id, name, color, position) VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id, lower(name)) DO NOTHING RETURNING id, name, color, position`,
      [org.organization_id, name, color, count.rows[0].n]
    );
    if (!r.rows[0]) return res.status(409).json({ error: 'Já existe uma categoria com esse nome' });
    res.status(201).json({ ...r.rows[0], posts: 0 });
  } catch (error) {
    logError('[social] category create', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/categories/:id', async (req, res) => {
  try {
    const org = await orgFor(req, res, { manage: true });
    if (!org) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Categoria não encontrada' });
    const name = req.body?.name !== undefined ? text(req.body.name, 60) : undefined;
    if (name === null || name === '') return res.status(400).json({ error: 'Dê um nome à categoria' });
    const color = req.body?.color !== undefined ? (COLOR.test(req.body.color) ? req.body.color : undefined) : undefined;
    if (name) {
      const dup = await query(`SELECT 1 FROM social_categories WHERE organization_id = $1 AND lower(name) = lower($2) AND id <> $3`, [org.organization_id, name, req.params.id]);
      if (dup.rows[0]) return res.status(409).json({ error: 'Já existe uma categoria com esse nome' });
    }
    try {
      const r = await query(
        `UPDATE social_categories SET name = COALESCE($3, name), color = COALESCE($4, color)
          WHERE id = $1 AND organization_id = $2 RETURNING id, name, color, position`,
        [req.params.id, org.organization_id, name ?? null, color ?? null]
      );
      if (!r.rows[0]) return res.status(404).json({ error: 'Categoria não encontrada' });
      res.json(r.rows[0]);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Já existe uma categoria com esse nome' });
      throw e;
    }
  } catch (error) {
    logError('[social] category update', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/categories/:id', async (req, res) => {
  try {
    const org = await orgFor(req, res, { manage: true });
    if (!org) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Categoria não encontrada' });
    const r = await query(`DELETE FROM social_categories WHERE id = $1 AND organization_id = $2 RETURNING id`, [req.params.id, org.organization_id]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Categoria não encontrada' });
    res.json({ ok: true });
  } catch (error) {
    logError('[social] category delete', error);
    res.status(500).json({ error: error.message });
  }
});

const RULE_FIELDS = `r.id, r.board_id, r.trigger, r.stage, r.days_before, r.notify, r.user_id, r.push, r.whatsapp, r.active, r.created_at,
  (SELECT name FROM users WHERE id = r.user_id) AS user_name,
  (SELECT COALESCE(client_name, name) FROM task_boards WHERE id = r.board_id) AS board_name`;

/** Confere cliente e pessoa da regra (precisam ser da empresa) */
async function ruleRefs(orgId, rule) {
  if (rule.board_id) {
    if (!UUID.test(String(rule.board_id))) return 'Cliente inválido';
    const b = await query(`SELECT 1 FROM task_boards WHERE id = $1 AND organization_id = $2`, [rule.board_id, orgId]);
    if (!b.rows[0]) return 'Cliente inválido';
  }
  if (rule.notify === 'user') {
    if (!(await validAssignee(orgId, rule.user_id))) return 'Escolha quem recebe';
  }
  return null;
}

router.get('/rules', async (req, res) => {
  try {
    const org = await orgFor(req, res);
    if (!org) return;
    const r = await query(`SELECT ${RULE_FIELDS} FROM social_rules r WHERE r.organization_id = $1 ORDER BY r.created_at`, [org.organization_id]);
    res.json(r.rows);
  } catch (error) {
    logError('[social] rules', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/rules', async (req, res) => {
  try {
    const org = await orgFor(req, res, { manage: true });
    if (!org) return;
    const { rule, error } = cleanRule(req.body || {});
    if (error) return res.status(400).json({ error });
    const bad = await ruleRefs(org.organization_id, rule);
    if (bad) return res.status(400).json({ error: bad });
    const n = await query(`SELECT COUNT(*)::int AS n FROM social_rules WHERE organization_id = $1`, [org.organization_id]);
    if (n.rows[0].n >= 50) return res.status(400).json({ error: 'Limite de 50 avisos' });
    const ins = await query(
      `INSERT INTO social_rules (organization_id, board_id, trigger, stage, days_before, notify, user_id, push, whatsapp, active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [org.organization_id, rule.board_id, rule.trigger, rule.stage, rule.days_before, rule.notify, rule.user_id, rule.push, rule.whatsapp, rule.active, req.userId]
    );
    const r = await query(`SELECT ${RULE_FIELDS} FROM social_rules r WHERE r.id = $1`, [ins.rows[0].id]);
    res.status(201).json(r.rows[0]);
  } catch (error) {
    logError('[social] rule create', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/rules/:id', async (req, res) => {
  try {
    const org = await orgFor(req, res, { manage: true });
    if (!org) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Aviso não encontrado' });
    const cur = await query(`SELECT * FROM social_rules WHERE id = $1 AND organization_id = $2`, [req.params.id, org.organization_id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'Aviso não encontrado' });
    const { rule, error } = cleanRule({ ...cur.rows[0], ...(req.body || {}) });
    if (error) return res.status(400).json({ error });
    const bad = await ruleRefs(org.organization_id, rule);
    if (bad) return res.status(400).json({ error: bad });
    await query(
      `UPDATE social_rules SET board_id = $2, trigger = $3, stage = $4, days_before = $5, notify = $6, user_id = $7, push = $8, whatsapp = $9, active = $10
        WHERE id = $1`,
      [req.params.id, rule.board_id, rule.trigger, rule.stage, rule.days_before, rule.notify, rule.user_id, rule.push, rule.whatsapp, rule.active]
    );
    const r = await query(`SELECT ${RULE_FIELDS} FROM social_rules r WHERE r.id = $1`, [req.params.id]);
    res.json(r.rows[0]);
  } catch (error) {
    logError('[social] rule update', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/rules/:id', async (req, res) => {
  try {
    const org = await orgFor(req, res, { manage: true });
    if (!org) return;
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Aviso não encontrado' });
    const r = await query(`DELETE FROM social_rules WHERE id = $1 AND organization_id = $2 RETURNING id`, [req.params.id, org.organization_id]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Aviso não encontrado' });
    res.json({ ok: true });
  } catch (error) {
    logError('[social] rule delete', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Criar e planejar ----------------

router.post('/boards/:boardId/posts', async (req, res) => {
  try {
    const ctx = await boardFor(req, res, req.params.boardId);
    if (!ctx) return;
    const b = req.body || {};
    const format = b.format || 'image';
    const sendNow = b.send_now === true;
    let stage = sendNow ? 'client_review' : ['requested', 'creating', 'internal_review', 'ready_for_client'].includes(b.stage) ? b.stage : 'creating';
    const v = validateMedia(format, b.media, { allowEmpty: !stageNeedsMedia(stage) });
    if (v.error) return res.status(400).json({ error: v.error });
    const assignee = await validAssignee(ctx.board.organization_id, b.assigned_to);
    if (assignee === undefined) return res.status(400).json({ error: 'Responsável inválido' });
    const category = await validCategory(ctx.board.organization_id, b.category_id);
    if (category === undefined) return res.status(400).json({ error: 'Categoria inválida' });
    if (!(await fitsStorage(ctx.board.organization_id, v.media))) return res.status(413).json({ error: STORAGE_FULL });
    const title = text(b.title, 200);
    if (!title && !v.media.length && !text(b.caption, 2200)) return res.status(400).json({ error: 'Dê um título ao post' });
    const ins = await query(
      `INSERT INTO social_posts (organization_id, board_id, created_by, format, caption, scheduled_for, stage, title, brief,
                                 assigned_to, status, sent_to_client_at, category_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [ctx.board.organization_id, ctx.board.id, req.userId, format, text(b.caption, 2200), cleanDate(b.scheduled_for), stage,
       title, text(b.brief, 5000), assignee, sendNow ? 'pending' : null, sendNow ? new Date().toISOString() : null, category]
    );
    const post = ins.rows[0];
    await saveMedia(post.id, v.media);
    const who = await actorName(req.userId);
    await logEvent(post.id, 'created', { version: 1, to: stage, userId: req.userId, actorName: who });
    if (sendNow) {
      await logEvent(post.id, 'sent_to_client', { version: 1, from: 'creating', to: 'client_review', userId: req.userId, actorName: who, hash: contentHash(post, v.media) });
      if (ctx.board.social_enabled) await notifyBoardClient(ctx.board.id, 'Tem post novo para você aprovar no Social Mídia.', { path: '?aba=social' });
    }
    if (assignee && assignee !== req.userId) await push([assignee], 'Post para criar', `${who} passou "${title || 'um post'}" para você`, { board_id: ctx.board.id });
    res.status(201).json(await full(ctx.board.id, post.id));
  } catch (error) {
    logError('[social] create', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Planejar calendário: cria vários posts de uma vez (um por data/tema), já com responsável.
 * Se veio de um pedido (request_post_id), o pedido sai do quadro e fica registrado.
 */
router.post('/boards/:boardId/plan', async (req, res) => {
  try {
    const ctx = await boardFor(req, res, req.params.boardId);
    if (!ctx) return;
    const items = (Array.isArray(req.body?.items) ? req.body.items : []).slice(0, 60);
    if (!items.length) return res.status(400).json({ error: 'Adicione pelo menos um post no calendário' });
    const who = await actorName(req.userId);
    const created = [];
    const notify = new Set();
    // Posts do calendário pedido pelo cliente continuam aparecendo em "Meus pedidos" no link
    const reqRow = UUID.test(String(req.body?.request_post_id || ''))
      ? (await query(`SELECT requested_by_client FROM social_posts WHERE id = $1 AND board_id = $2 AND stage = 'requested'`, [req.body.request_post_id, ctx.board.id])).rows[0]
      : null;
    for (const it of items) {
      const title = text(it.title, 200);
      if (!title) return res.status(400).json({ error: 'Cada post do calendário precisa de um tema' });
      const assignee = await validAssignee(ctx.board.organization_id, it.assigned_to);
      if (assignee === undefined) return res.status(400).json({ error: 'Responsável inválido' });
      const format = ['image', 'carousel', 'reels', 'story'].includes(it.format) ? it.format : 'image';
      const category = await validCategory(ctx.board.organization_id, it.category_id);
      if (category === undefined) return res.status(400).json({ error: 'Categoria inválida' });
      const r = await query(
        `INSERT INTO social_posts (organization_id, board_id, created_by, format, scheduled_for, stage, title, brief, assigned_to, category_id, requested_by_client)
         VALUES ($1, $2, $3, $4, $5, 'creating', $6, $7, $8, $9, $10) RETURNING id`,
        [ctx.board.organization_id, ctx.board.id, req.userId, format, cleanDate(it.scheduled_for), title, text(it.brief, 5000), assignee, category, reqRow?.requested_by_client || null]
      );
      await logEvent(r.rows[0].id, 'created', { version: 1, to: 'creating', userId: req.userId, actorName: who, note: 'Calendário editorial' });
      created.push(r.rows[0].id);
      if (assignee && assignee !== req.userId) notify.add(assignee);
    }
    const reqId = req.body?.request_post_id;
    if (reqId && UUID.test(reqId)) {
      const rq = await query(
        `UPDATE social_posts SET archived_at = NOW() WHERE id = $1 AND board_id = $2 AND stage = 'requested' RETURNING id`,
        [reqId, ctx.board.id]
      );
      if (rq.rows[0]) await logEvent(reqId, 'planned', { userId: req.userId, actorName: who, note: `Virou ${created.length} post(s) no calendário`, extra: { posts: created } });
    }
    for (const u of notify) await push([u], 'Novos posts para criar', `${who} passou posts do calendário de ${ctx.board.client_name || ctx.board.name} para você`, { board_id: ctx.board.id });
    res.status(201).json({ created: created.length, ids: created });
  } catch (error) {
    logError('[social] plan', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Editar, mover, enviar ----------------

/**
 * Editar conteúdo. Se o cliente já respondeu e a arte/legenda mudou, a versão atual vai para o
 * histórico (com o registro da resposta) e começa a versão seguinte.
 */
router.put('/posts/:id', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    const { post, board } = ctx;
    const b = req.body || {};
    const format = b.format || post.format;
    const currentMedia = (await query(`SELECT url, mimetype, size_bytes FROM social_post_media WHERE post_id = $1 ORDER BY position`, [post.id])).rows;
    let media = null;
    if (b.media !== undefined || b.format !== undefined) {
      const v = validateMedia(format, b.media !== undefined ? b.media : currentMedia, { allowEmpty: !stageNeedsMedia(post.stage) });
      if (v.error) return res.status(400).json({ error: v.error });
      media = v.media;
      if (!(await fitsStorage(board.organization_id, media, currentMedia.map((m) => m.url)))) return res.status(413).json({ error: STORAGE_FULL });
    }
    const sameMedia = !media || JSON.stringify(media.map((m) => m.url)) === JSON.stringify(currentMedia.map((m) => m.url));
    const contentChanged = !sameMedia || (b.caption !== undefined && (text(b.caption, 2200) || null) !== (post.caption || null)) || (b.format !== undefined && b.format !== post.format);
    const answered = ['approved', 'changes_requested', 'rejected'].includes(post.status);
    const newVersion = contentChanged && (answered || b.new_version === true);
    // Mexer na arte depois de aprovada invalida a aprovação: volta para revisão interna
    const reopen = contentChanged && post.status === 'approved';
    let category;
    if (b.category_id !== undefined) {
      category = await validCategory(board.organization_id, b.category_id);
      if (category === undefined) return res.status(400).json({ error: 'Categoria inválida' });
    }
    let assignee;
    if (b.assigned_to !== undefined) {
      assignee = await validAssignee(board.organization_id, b.assigned_to);
      if (assignee === undefined) return res.status(400).json({ error: 'Responsável inválido' });
    }
    if (newVersion) {
      await query(
        `INSERT INTO social_post_versions (post_id, version, format, caption, media, status, client_note, answered_by_name, answered_at, size_bytes, marks)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [post.id, post.version, post.format, post.caption, JSON.stringify(currentMedia.map(({ url, mimetype }) => ({ url, mimetype }))),
         post.status, post.client_note, post.answered_by_name, post.answered_at,
         currentMedia.reduce((s, m) => s + Number(m.size_bytes || 0), 0), JSON.stringify(post.marks || [])]
      );
    }
    const sets = ['format = $2', 'updated_at = NOW()'];
    const params = [post.id, format];
    const set = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    if (b.caption !== undefined) set('caption', text(b.caption, 2200));
    if (b.title !== undefined) set('title', text(b.title, 200));
    if (b.brief !== undefined) set('brief', text(b.brief, 5000));
    if (b.scheduled_for !== undefined) set('scheduled_for', cleanDate(b.scheduled_for));
    if (assignee !== undefined) set('assigned_to', assignee);
    if (category !== undefined) set('category_id', category);
    if (newVersion) sets.push('version = version + 1', `marks = '[]'`, 'status = NULL', 'client_note = NULL', 'answered_by_name = NULL', 'answered_at = NULL');
    if (reopen) sets.push(`stage = 'internal_review'`, 'stage_changed_at = NOW()', 'scheduled_done_at = NULL', 'scheduled_done_by = NULL');
    await query(`UPDATE social_posts SET ${sets.join(', ')} WHERE id = $1`, params);
    if (media) await saveMedia(post.id, media);
    const who = await actorName(req.userId);
    if (newVersion) await logEvent(post.id, 'new_version', { version: post.version + 1, userId: req.userId, actorName: who, note: reopen ? 'Arte mudou depois de aprovada: volta para revisão interna' : null, from: post.stage, to: reopen ? 'internal_review' : post.stage });
    else if (contentChanged) await logEvent(post.id, 'edited', { version: post.version, userId: req.userId, actorName: who });
    if (assignee !== undefined && assignee !== post.assigned_to) {
      await logEvent(post.id, 'assigned', { version: post.version, userId: req.userId, actorName: who, extra: { to: assignee, name: assignee ? await actorName(assignee) : null } });
      if (assignee && assignee !== req.userId) await push([assignee], 'Post para você', `${who} passou "${post.title || 'um post'}" para você`, { board_id: board.id });
    }
    res.json(await full(board.id, post.id));
  } catch (error) {
    logError('[social] update', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Notas na arte (lado da equipe). Recebe a lista inteira:
 * - as notas do cliente não mudam de texto nem de lugar, só podem ser marcadas como resolvidas;
 * - as da equipe podem ser criadas, editadas e apagadas.
 */
router.put('/posts/:id/marks', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    const { post, board } = ctx;
    if (!Array.isArray(req.body?.marks)) return res.status(400).json({ error: 'Envie as notas' });
    const body = req.body.marks.filter((m) => m && typeof m === 'object');
    const current = Array.isArray(post.marks) ? post.marks : [];
    const sent = new Map(body.filter((m) => typeof m.id === 'string').map((m) => [m.id, m]));
    const fromClient = current.filter((m) => m.by === 'client')
      .map((m) => ({ ...m, done: sent.has(m.id) ? sent.get(m.id).done === true : m.done === true }));
    const clientIds = new Set(fromClient.map((m) => m.id));
    const oldTeam = new Map(current.filter((m) => m.by === 'team').map((m) => [m.id, m]));
    const mediaCount = (await query(`SELECT COUNT(*)::int AS n FROM social_post_media WHERE post_id = $1`, [post.id])).rows[0].n;
    const who = await actorName(req.userId);
    const team = cleanMarks(body.filter((m) => !clientIds.has(m.id)), mediaCount, { by: 'team', author: who })
      .slice(0, Math.max(0, 50 - fromClient.length))
      .map((m) => {
        const old = oldTeam.get(m.id);
        return old ? { ...m, author: old.author, at: old.at } : m;
      });
    const added = team.filter((m) => !oldTeam.has(m.id)).length;
    await query(`UPDATE social_posts SET marks = $2, updated_at = NOW() WHERE id = $1`, [post.id, JSON.stringify([...fromClient, ...team])]);
    if (added) {
      await logEvent(post.id, 'team_marks', { version: post.version, userId: req.userId, actorName: who, note: `${added} nota(s) na arte` });
      if (post.assigned_to && post.assigned_to !== req.userId) {
        await push([post.assigned_to], 'Notas na arte', `${who} marcou ${added} nota(s) em "${post.title || 'um post'}"`, { board_id: board.id });
      }
    }
    res.json(await full(board.id, post.id));
  } catch (error) {
    logError('[social] marks', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/posts/:id/move', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    const { post } = ctx;
    const to = req.body?.stage;
    const note = text(req.body?.note, 2000);
    if (!STAGES.includes(to)) return res.status(400).json({ error: 'Etapa inválida' });
    if (to === post.stage) return res.json(await full(ctx.board.id, post.id));
    if (!(MOVES[post.stage] || []).includes(to)) {
      return res.status(400).json({ error: `Não dá para ir de "${STAGE_LABEL[post.stage]}" para "${STAGE_LABEL[to]}"` });
    }
    const goingBack = (post.stage === 'internal_review' && to === 'creating') || (post.stage === 'ready_for_client' && to !== 'client_review')
      || (post.stage === 'adjust' && to === 'creating');
    if (goingBack && !note) return res.status(400).json({ error: 'Escreva o motivo para devolver' });
    if (stageNeedsMedia(to)) {
      const m = await query(`SELECT url, mimetype FROM social_post_media WHERE post_id = $1 ORDER BY position`, [post.id]);
      const v = validateMedia(post.format, m.rows);
      if (v.error) return res.status(400).json({ error: `Antes de seguir: ${v.error.toLowerCase()}` });
    }
    if (to === 'creating' && post.stage === 'requested') {
      const assignee = req.body?.assigned_to !== undefined ? await validAssignee(ctx.board.organization_id, req.body.assigned_to) : post.assigned_to;
      if (!assignee) return res.status(400).json({ error: 'Escolha quem vai criar' });
      if (assignee !== post.assigned_to) {
        await query(`UPDATE social_posts SET assigned_to = $2 WHERE id = $1`, [post.id, assignee]);
        post.assigned_to = assignee;
      }
    }
    await changeStage(ctx, post, to, { note, userId: req.userId, publishedUrl: req.body?.published_url });
    res.json(await full(ctx.board.id, post.id));
  } catch (error) {
    logError('[social] move', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Publicar no Instagram / Página ----------------

/** Contas do Instagram e Páginas conectadas da empresa (para ligar a cada cliente) */
router.get('/publish-accounts', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    const r = await query(
      `SELECT id, kind, external_name, external_id FROM meta_pages
        WHERE organization_id = $1 AND kind IN ('instagram_account', 'facebook_page') AND status = 'active'
        ORDER BY kind, external_name`,
      [org.organization_id]
    );
    res.json({ accounts: r.rows });
  } catch (error) {
    logError('[social] publish accounts', error);
    res.status(500).json({ error: error.message });
  }
});

/** Contas ligadas a um cliente (para o botão Publicar) */
router.get('/boards/:boardId/publish-accounts', async (req, res) => {
  try {
    const ctx = await boardFor(req, res, req.params.boardId);
    if (!ctx) return;
    const acc = await boardAccounts(ctx.board);
    const pick = (a) => (a && a.status === 'active' ? { id: a.id, name: a.external_name || a.external_id } : null);
    res.json({ instagram: pick(acc.instagram), facebook: pick(acc.facebook) });
  } catch (error) {
    logError('[social] board accounts', error);
    res.status(500).json({ error: error.message });
  }
});

/** Publicar agora ou agendar: o post aprovado entra na fila e o agendador publica */
router.post('/posts/:id/publish', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    const { post, board } = ctx;
    if (!['to_schedule', 'scheduled'].includes(post.stage)) return res.status(400).json({ error: 'Só posts aprovados pelo cliente podem ser publicados' });
    if (post.publish_status === 'publishing') return res.status(409).json({ error: 'Este post já está sendo publicado' });
    const targets = [...new Set((Array.isArray(req.body?.targets) ? req.body.targets : []).map(String))].filter((t) => PUBLISH_TARGETS.includes(t));
    if (!targets.length) return res.status(400).json({ error: 'Escolha onde publicar' });
    const accounts = await boardAccounts(board);
    const missing = targets.find((t) => !accounts[t] || accounts[t].status !== 'active');
    if (missing) return res.status(400).json({ error: `Ligue ${missing === 'instagram' ? 'o Instagram' : 'a Página do Facebook'} deste cliente em Social Mídia → Clientes` });
    const media = (await query(`SELECT url, mimetype FROM social_post_media WHERE post_id = $1 ORDER BY position`, [post.id])).rows;
    const problem = checkPublishable(post, media, targets);
    if (problem) return res.status(400).json({ error: problem });
    let at = new Date();
    if (req.body?.at) {
      at = new Date(req.body.at);
      if (Number.isNaN(at.getTime())) return res.status(400).json({ error: 'Data inválida' });
      if (at.getTime() < Date.now() - 60000) return res.status(400).json({ error: 'Escolha uma data no futuro' });
      if (at.getTime() > Date.now() + 75 * 86400000) return res.status(400).json({ error: 'Agende para no máximo 75 dias' });
    }
    if (post.stage === 'to_schedule') await changeStage(ctx, post, 'scheduled', { userId: req.userId });
    // Se mudou de destino, o que já foi publicado continua guardado e não repete
    await query(
      `UPDATE social_posts SET publish_targets = $2, publish_at = $3, publish_status = 'queued', publish_error = NULL, publish_by = $4, updated_at = NOW()
        WHERE id = $1`,
      [post.id, targets, at.toISOString(), req.userId]
    );
    const now = at.getTime() <= Date.now() + 1000;
    await logEvent(post.id, now ? 'publish_requested' : 'publish_scheduled', {
      version: post.version, userId: req.userId, actorName: await actorName(req.userId), extra: { targets, at: at.toISOString() },
    });
    if (now) runDuePublications().catch((e) => logError('[social] publish now', e));
    res.json(await full(board.id, post.id));
  } catch (error) {
    logError('[social] publish', error);
    res.status(500).json({ error: error.message });
  }
});

/** Tira da fila (o post continua em "Agendado") */
router.post('/posts/:id/publish/cancel', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    if (!['queued', 'failed'].includes(ctx.post.publish_status)) return res.status(400).json({ error: ctx.post.publish_status === 'publishing' ? 'Já está publicando' : 'Não há publicação marcada' });
    await query(`UPDATE social_posts SET publish_status = NULL, publish_at = NULL, publish_error = NULL, updated_at = NOW() WHERE id = $1`, [ctx.post.id]);
    await logEvent(ctx.post.id, 'publish_cancelled', { version: ctx.post.version, userId: req.userId, actorName: await actorName(req.userId) });
    res.json(await full(ctx.board.id, ctx.post.id));
  } catch (error) {
    logError('[social] publish cancel', error);
    res.status(500).json({ error: error.message });
  }
});

/** Atalho antigo: marcar/desmarcar agendado */
router.post('/posts/:id/scheduled', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    const done = req.body?.done !== false;
    const ok = done ? ctx.post.stage === 'to_schedule' : ctx.post.stage === 'scheduled';
    if (!ok) return res.status(400).json({ error: done ? 'Só posts aprovados podem ser marcados como agendados' : 'Este post não está agendado' });
    await changeStage(ctx, ctx.post, done ? 'scheduled' : 'to_schedule', { userId: req.userId });
    res.json(await full(ctx.board.id, ctx.post.id));
  } catch (error) {
    logError('[social] scheduled', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Enviar ao cliente de uma vez (a semana, a quinzena...): todos os "Pronto para o cliente"
 * escolhidos vão para aprovação, com um aviso só no WhatsApp.
 */
router.post('/boards/:boardId/send-to-client', async (req, res) => {
  try {
    const ctx = await boardFor(req, res, req.params.boardId);
    if (!ctx) return;
    if (!ctx.board.social_enabled) return res.status(400).json({ error: 'Ligue o Social Mídia no link do cliente antes de enviar' });
    const ids = Array.isArray(req.body?.post_ids) ? req.body.post_ids.filter((x) => UUID.test(String(x))) : null;
    const r = await query(
      `SELECT * FROM social_posts WHERE board_id = $1 AND stage = 'ready_for_client' AND archived_at IS NULL
         ${ids ? 'AND id = ANY($2::uuid[])' : ''}`,
      ids ? [ctx.board.id, ids] : [ctx.board.id]
    );
    if (!r.rows.length) return res.status(400).json({ error: 'Nenhum post pronto para enviar' });
    const who = await actorName(req.userId);
    for (const post of r.rows) {
      const media = (await query(`SELECT url FROM social_post_media WHERE post_id = $1 ORDER BY position`, [post.id])).rows;
      await query(
        `UPDATE social_posts SET stage = 'client_review', status = 'pending', sent_to_client_at = NOW(), stage_changed_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [post.id]
      );
      await logEvent(post.id, 'sent_to_client', { version: post.version, from: 'ready_for_client', to: 'client_review', userId: req.userId, actorName: who, hash: contentHash(post, media), extra: { batch: r.rows.length } });
    }
    const dates = r.rows.map((p) => p.scheduled_for).filter(Boolean).map((d) => new Date(d)).sort((a, b) => a - b);
    const fmt = (d) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
    const range = dates.length ? ` (${fmt(dates[0])}${dates.length > 1 ? ` a ${fmt(dates[dates.length - 1])}` : ''})` : '';
    const n = r.rows.length;
    const notified = await notifyBoardClient(ctx.board.id, `${n === 1 ? 'Tem 1 post' : `Tem ${n} posts`} do seu calendário${range} para aprovar no Social Mídia.`, { path: '?aba=social', force: true });
    res.json({ sent: n, notified: !!notified?.sent?.length });
  } catch (error) {
    logError('[social] send to client', error);
    res.status(500).json({ error: error.message });
  }
});

// Excluir: tira do quadro e apaga os arquivos (libera espaço). O registro fica.
router.delete('/posts/:id', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    const freed = await purgePostMedia(ctx.post.id);
    await query(`UPDATE social_posts SET archived_at = NOW() WHERE id = $1`, [ctx.post.id]);
    await logEvent(ctx.post.id, 'deleted', { userId: req.userId, actorName: await actorName(req.userId), extra: { freed_bytes: freed } });
    res.json({ ok: true, freed_bytes: freed });
  } catch (error) {
    logError('[social] delete', error);
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Espaço ----------------

router.get('/storage', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    await autoCleanup(org.organization_id);
    res.json(await storageUsage(org.organization_id));
  } catch (error) {
    logError('[social] storage', error);
    res.status(500).json({ error: error.message });
  }
});

/** O que dá para apagar para liberar espaço: publicados primeiro, depois os mais antigos e maiores */
router.get('/storage/candidates', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores liberam espaço' });
    await ensureSocialSchema();
    const r = await query(
      `SELECT p.id, p.title, p.caption, p.stage, p.format, p.published_at, p.created_at, p.scheduled_for,
              b.name AS board_name, b.client_name,
              (SELECT m.url FROM social_post_media m WHERE m.post_id = p.id ORDER BY m.position LIMIT 1) AS thumb,
              (SELECT m.mimetype FROM social_post_media m WHERE m.post_id = p.id ORDER BY m.position LIMIT 1) AS thumb_type,
              COALESCE((SELECT SUM(m.size_bytes) FROM social_post_media m WHERE m.post_id = p.id), 0)
                + COALESCE((SELECT SUM(v.size_bytes) FROM social_post_versions v WHERE v.post_id = p.id), 0) AS size_bytes
         FROM social_posts p JOIN task_boards b ON b.id = p.board_id
        WHERE p.organization_id = $1 AND p.media_purged_at IS NULL
        ORDER BY (p.stage = 'published') DESC, COALESCE(p.published_at, p.created_at) ASC
        LIMIT 200`,
      [org.organization_id]
    );
    res.json(r.rows.filter((x) => Number(x.size_bytes) > 0));
  } catch (error) {
    logError('[social] candidates', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/posts/:id/purge-media', async (req, res) => {
  try {
    const ctx = await postFor(req, res);
    if (!ctx) return;
    if (!canManage(ctx.org.role)) return res.status(403).json({ error: 'Só administradores e gestores liberam espaço' });
    const freed = await purgePostMedia(ctx.post.id);
    await logEvent(ctx.post.id, 'media_purged', { userId: req.userId, actorName: await actorName(req.userId), extra: { freed_bytes: freed } });
    res.json({ ok: true, freed_bytes: freed });
  } catch (error) {
    logError('[social] purge', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/storage/settings', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores mudam isso' });
    await ensureSocialSchema();
    const days = req.body?.auto_cleanup_days;
    const value = days === null || days === '' || days === 0 ? null : Math.max(7, Math.min(3650, parseInt(days, 10) || 0));
    await query(`UPDATE organizations SET social_auto_cleanup_days = $2 WHERE id = $1`, [org.organization_id, value]);
    res.json(await storageUsage(org.organization_id));
  } catch (error) {
    logError('[social] storage settings', error);
    res.status(500).json({ error: error.message });
  }
});

/** Superadmin: limite de espaço de uma empresa */
router.put('/storage/organizations/:orgId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org?.is_superadmin) return res.status(403).json({ error: 'Só o superadmin muda o limite' });
    await ensureSocialSchema();
    if (!UUID.test(req.params.orgId)) return res.status(404).json({ error: 'Empresa não encontrada' });
    const b = req.body || {};
    const sets = [];
    const params = [req.params.orgId];
    if (b.limit_mb !== undefined) {
      params.push(b.limit_mb === null || b.limit_mb === '' ? null : Math.max(100, Math.min(1024 * 1024, parseInt(b.limit_mb, 10) || 0)));
      sets.push(`social_storage_limit_mb = $${params.length}`);
    }
    if (typeof b.enabled === 'boolean') { params.push(b.enabled); sets.push(`social_module_enabled = $${params.length}`); }
    if (!sets.length) return res.status(400).json({ error: 'Nada para mudar' });
    const r = await query(`UPDATE organizations SET ${sets.join(', ')} WHERE id = $1 RETURNING id`, params);
    if (!r.rows[0]) return res.status(404).json({ error: 'Empresa não encontrada' });
    res.json({ ...(await storageUsage(req.params.orgId)), enabled: await socialModuleEnabled(req.params.orgId) });
  } catch (error) {
    logError('[social] storage limit', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/storage/organizations/:orgId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org?.is_superadmin) return res.status(403).json({ error: 'Só o superadmin vê isso' });
    if (!UUID.test(req.params.orgId)) return res.status(404).json({ error: 'Empresa não encontrada' });
    res.json({ ...(await storageUsage(req.params.orgId)), enabled: await socialModuleEnabled(req.params.orgId) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ---------------- Baixar arquivo ----------------

router.get('/media/:mediaId/download', async (req, res) => {
  try {
    await ensureSocialSchema();
    if (!UUID.test(req.params.mediaId)) return res.status(404).json({ error: 'Arquivo não encontrado' });
    const m = await query(
      `SELECT m.url, m.position, p.id AS post_id, p.board_id, p.scheduled_for, p.created_at,
              (SELECT COUNT(*) FROM social_post_media x WHERE x.post_id = p.id)::int AS total
         FROM social_post_media m JOIN social_posts p ON p.id = m.post_id WHERE m.id = $1`,
      [req.params.mediaId]
    );
    const row = m.rows[0];
    if (!row) return res.status(404).json({ error: 'Arquivo não encontrado' });
    const ctx = await boardFor(req, res, row.board_id);
    if (!ctx) return;
    const name = path.basename(String(row.url).split(/[?#]/)[0]);
    const local = path.join(uploadsDir, name);
    const ext = path.extname(name) || '';
    const slug = String(ctx.board.social_handle || ctx.board.client_name || ctx.board.name || 'post')
      .toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'post';
    const day = new Date(row.scheduled_for || row.created_at).toISOString().slice(0, 10);
    const nice = `${slug}-${day}${row.total > 1 ? `-${row.position + 1}` : ''}${ext}`;
    if (/\/uploads\//.test(row.url) && name && fs.existsSync(local)) return res.download(local, nice);
    // Arquivo fora deste servidor: manda o endereço para baixar direto
    res.json({ url: row.url, filename: nice });
  } catch (error) {
    logError('[social] download', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
