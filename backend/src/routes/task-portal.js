import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { query } from '../db.js';
import { logError } from '../logger.js';
import { ensureTaskTypesSchema, listTaskTypes, validTaskTypeId } from '../lib/task-types.js';
import { ensureSocialSchema, loadPosts, socialCounts, logEvent, contentHash, clientIp, parseUserAgent, cleanMarks, clientMarks } from '../lib/social-posts.js';

/**
 * Portal do cliente do Gestor de Tarefas (público, pelo link do quadro).
 * O cliente vê os cards do quadro nas colunas liberadas, abre pedidos com texto, imagens,
 * vídeos e arquivos, e comenta. Só a equipe muda etapa, prazo e responsável.
 */
const router = express.Router();

const uploadsDir = path.join(process.cwd(), 'uploads');
const ALLOWED = /^(image\/(jpeg|png|gif|webp|bmp|jfif|heic|heif)|video\/(mp4|webm|quicktime|ogg|x-m4v|3gpp)|application\/pdf|text\/plain|application\/(msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-excel|vnd\.ms-powerpoint|zip|x-zip-compressed))$/;
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try { fs.mkdirSync(uploadsDir, { recursive: true }); } catch (_) {}
      cb(null, uploadsDir);
    },
    filename: (_req, file, cb) => {
      const ext = (path.extname(file.originalname || '') || '.bin').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
      cb(null, `tarefa-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED.test(String(file.mimetype || '').toLowerCase())) return cb(null, true);
    cb(new Error('Tipo de arquivo não aceito. Envie imagens, vídeos, PDF, Word, Excel, PowerPoint, TXT ou ZIP.'));
  },
});

// Limite simples de envios por link (evita abuso do link público)
const hits = new Map();
function tooMany(token, max = 60) {
  const now = Date.now();
  const list = (hits.get(token) || []).filter((t) => t > now - 60_000);
  list.push(now);
  hits.set(token, list);
  return list.length > max;
}

const clean = (v, max) => (v === undefined || v === null ? '' : String(v)).trim().slice(0, max);

async function loadBoard(token) {
  if (!token || token.length < 20) return null;
  await ensureTaskTypesSchema();
  await ensureSocialSchema();
  const r = await query(
    `SELECT b.id, b.organization_id, b.name, b.client_name, b.created_by, b.client_logo_url, b.client_welcome,
            (b.social_enabled AND COALESCE(o.social_module_enabled, false)) AS social_enabled, b.social_handle, u.name AS team_name
       FROM task_boards b
       JOIN organizations o ON o.id = b.organization_id
       LEFT JOIN users u ON u.id = b.created_by
      WHERE b.client_portal_token = $1 AND b.client_portal_enabled = true`,
    [token]
  );
  return r.rows[0] || null;
}

async function visibleColumns(boardId) {
  const r = await query(
    `SELECT id, COALESCE(NULLIF(client_label, ''), name) AS name, color, position, is_done_column
       FROM task_board_columns
      WHERE board_id = $1 AND COALESCE(client_visible, true) = true
      ORDER BY position ASC`,
    [boardId]
  );
  return r.rows;
}

const CARD_FIELDS = `
  tc.id, tc.column_id, tc.title, tc.description, tc.priority, tc.due_date, tc.status, tc.completed_at,
  tc.client_requested, tc.requester_name, tc.requester_department, tc.created_at, tc.updated_at, tc.position,
  tc.type_id,
  (SELECT t.name FROM task_types t WHERE t.id = tc.type_id) AS type_name,
  (SELECT t.color FROM task_types t WHERE t.id = tc.type_id) AS type_color,
  tc.client_event_at, tc.client_event, tc.approval_status, tc.approval_note, tc.approval_requested_at, tc.approval_answered_at,
  (SELECT split_part(u.name, ' ', 1) FROM users u WHERE u.id = tc.assigned_to) AS responsible,
  (SELECT COUNT(*) FROM task_card_checklist_items i JOIN task_card_checklists cl ON cl.id = i.checklist_id WHERE cl.card_id = tc.id)::int AS checklist_total,
  (SELECT COUNT(*) FROM task_card_checklist_items i JOIN task_card_checklists cl ON cl.id = i.checklist_id WHERE cl.card_id = tc.id AND i.is_completed)::int AS checklist_done,
  (SELECT COUNT(*) FROM task_card_attachments a WHERE a.card_id = tc.id AND (a.client_visible OR a.from_client))::int AS attachment_count,
  (SELECT COUNT(*) FROM task_card_comments c WHERE c.card_id = tc.id AND (c.visibility = 'client' OR c.from_client))::int AS comment_count`;

async function visibleCard(board, cardId) {
  if (!/^[0-9a-f-]{36}$/i.test(cardId || '')) return null;
  const r = await query(
    `SELECT ${CARD_FIELDS}
       FROM task_cards tc
       JOIN task_board_columns col ON col.id = tc.column_id
      WHERE tc.id = $1 AND tc.board_id = $2 AND COALESCE(tc.client_visible, true) = true
        AND COALESCE(col.client_visible, true) = true`,
    [cardId, board.id]
  );
  return r.rows[0] || null;
}

async function notifyTeam(board, card, title, body) {
  try {
    const { sendPushToUser } = await import('./push.js');
    const users = [...new Set([board.created_by, card.assigned_to].filter(Boolean))];
    for (const u of users) {
      await sendPushToUser(u, title, body, '/tarefas', { card_id: card.id, board_id: board.id }).catch(() => {});
    }
  } catch (e) {
    logError('[task-portal] notify', e);
  }
}

// O quadro do cliente
router.get('/:token', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board) return res.status(404).json({ error: 'Link inválido ou desativado' });
    const columns = await visibleColumns(board.id);
    const cards = await query(
      `SELECT ${CARD_FIELDS}
         FROM task_cards tc
        WHERE tc.board_id = $1 AND COALESCE(tc.client_visible, true) = true
          AND tc.column_id = ANY($2::uuid[])
        ORDER BY tc.position ASC, tc.created_at DESC`,
      [board.id, columns.map((c) => c.id)]
    );
    res.json({
      board: {
        name: board.name,
        client_name: board.client_name,
        logo_url: board.client_logo_url,
        welcome: board.client_welcome,
        team_name: board.team_name,
        social_enabled: !!board.social_enabled,
        social_pending: board.social_enabled ? (await socialCounts(board.id, { clientOnly: true })).pending : 0,
      },
      types: await listTaskTypes(board.organization_id, { clientOnly: true }).then((l) => l.map(({ id, name, color }) => ({ id, name, color }))),
      columns,
      cards: cards.rows,
    });
  } catch (error) {
    logError('[task-portal] board', error);
    res.status(500).json({ error: 'Erro ao carregar' });
  }
});

// Um card: andamento, comentários para o cliente e anexos liberados
router.get('/:token/cards/:id', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board) return res.status(404).json({ error: 'Link inválido ou desativado' });
    const card = await visibleCard(board, req.params.id);
    if (!card) return res.status(404).json({ error: 'Card não encontrado' });
    const comments = await query(
      `SELECT c.id, c.content, c.created_at, c.from_client,
              CASE WHEN c.from_client THEN COALESCE(c.author_name, 'Cliente') ELSE COALESCE(u.name, 'Equipe') END AS author
         FROM task_card_comments c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.card_id = $1 AND (c.visibility = 'client' OR c.from_client)
        ORDER BY c.created_at ASC`,
      [card.id]
    );
    const attachments = await query(
      `SELECT id, file_url, file_name, file_type, file_size, from_client, created_at
         FROM task_card_attachments
        WHERE card_id = $1 AND (client_visible OR from_client)
        ORDER BY created_at ASC`,
      [card.id]
    );
    res.json({ ...card, comments: comments.rows, attachments: attachments.rows });
  } catch (error) {
    logError('[task-portal] card', error);
    res.status(500).json({ error: 'Erro ao carregar' });
  }
});

// Enviar arquivos (antes de abrir o pedido ou comentar)
router.post('/:token/upload', (req, res) => {
  upload.array('files', 10)(req, res, async (err) => {
    const files = req.files || [];
    const discard = () => files.forEach((f) => { try { fs.unlinkSync(f.path); } catch (_) {} });
    try {
      if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Arquivo maior que 100 MB' : err.message });
      const board = await loadBoard(req.params.token);
      if (!board) { discard(); return res.status(404).json({ error: 'Link inválido ou desativado' }); }
      if (tooMany(req.params.token)) { discard(); return res.status(429).json({ error: 'Muitos envios seguidos. Tente de novo em 1 minuto.' }); }
      if (!files.length) return res.status(400).json({ error: 'Nenhum arquivo enviado' });
      // Endereço completo do arquivo, para abrir tanto no portal quanto dentro do Gleego
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const base = String(process.env.API_BASE_URL || '').trim().replace(/\/+$/, '') || `${proto}://${req.get('host')}`;
      res.json({
        items: files.map((f) => ({
          url: `${base}/uploads/${path.basename(f.path)}`,
          filename: clean(f.originalname, 255) || path.basename(f.path),
          mimetype: f.mimetype,
          size: f.size,
        })),
      });
    } catch (e) {
      discard();
      logError('[task-portal] upload', e);
      res.status(500).json({ error: 'Erro ao enviar arquivos' });
    }
  });
});

const isOwnUpload = (url) => /^(https?:\/\/[^/]+)?\/uploads\/tarefa-[0-9]+-[0-9a-f]{16}\.[a-z0-9]{1,8}$/i.test(String(url || ''));

async function saveAttachments(cardId, list) {
  for (const a of (Array.isArray(list) ? list : []).slice(0, 10)) {
    if (!isOwnUpload(a?.url)) continue;
    await query(
      `INSERT INTO task_card_attachments (card_id, file_url, file_name, file_type, file_size, from_client, client_visible)
       VALUES ($1, $2, $3, $4, $5, true, true)`,
      [cardId, a.url, clean(a.filename, 255) || null, clean(a.mimetype, 100) || null, Number(a.size) || null]
    );
  }
}

// Nova solicitação do cliente: vira card na primeira coluna liberada
router.post('/:token/requests', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board) return res.status(404).json({ error: 'Link inválido ou desativado' });
    if (tooMany(req.params.token)) return res.status(429).json({ error: 'Muitos envios seguidos. Tente de novo em 1 minuto.' });
    const b = req.body || {};
    const title = clean(b.title, 500);
    const name = clean(b.requester_name, 120);
    if (!title) return res.status(400).json({ error: 'Escreva um título para o pedido' });
    if (!name) return res.status(400).json({ error: 'Informe seu nome' });
    const columns = await visibleColumns(board.id);
    const column = columns.find((c) => !c.is_done_column) || columns[0];
    if (!column) return res.status(400).json({ error: 'Este quadro ainda não está pronto para receber pedidos' });
    const pos = await query(`SELECT COALESCE(MIN(position), 1) - 1 AS p FROM task_cards WHERE column_id = $1`, [column.id]);
    const ins = await query(
      `INSERT INTO task_cards (organization_id, board_id, column_id, title, description, position, created_by,
                               priority, source_module, client_requested, client_visible, requester_name, requester_department)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'client_portal', true, true, $9, $10)
       RETURNING id, assigned_to`,
      [board.organization_id, board.id, column.id, title, clean(b.description, 10000) || null, pos.rows[0].p,
       board.created_by, ['low', 'medium', 'high', 'urgent'].includes(b.priority) ? b.priority : 'medium',
       name, clean(b.department, 120) || null]
    );
    const typeId = await validTaskTypeId(board.organization_id, b.type_id, { clientOnly: true });
    if (typeId) await query(`UPDATE task_cards SET type_id = $1 WHERE id = $2`, [typeId, ins.rows[0].id]);
    await saveAttachments(ins.rows[0].id, b.attachments);
    notifyTeam(board, ins.rows[0], `Novo pedido de ${board.client_name || name}`, title);
    res.status(201).json({ ok: true, id: ins.rows[0].id });
  } catch (error) {
    logError('[task-portal] request', error);
    res.status(500).json({ error: 'Erro ao registrar o pedido' });
  }
});

// Comentário (e arquivos) do cliente num card
router.post('/:token/cards/:id/comments', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board) return res.status(404).json({ error: 'Link inválido ou desativado' });
    if (tooMany(req.params.token)) return res.status(429).json({ error: 'Muitos envios seguidos. Tente de novo em 1 minuto.' });
    const card = await visibleCard(board, req.params.id);
    if (!card) return res.status(404).json({ error: 'Card não encontrado' });
    const content = clean(req.body?.content, 5000);
    const name = clean(req.body?.author_name, 120);
    const hasFiles = Array.isArray(req.body?.attachments) && req.body.attachments.length > 0;
    if (!content && !hasFiles) return res.status(400).json({ error: 'Escreva uma mensagem ou anexe um arquivo' });
    if (!name) return res.status(400).json({ error: 'Informe seu nome' });
    if (content) {
      await query(
        `INSERT INTO task_card_comments (card_id, user_id, content, visibility, from_client, author_name)
         VALUES ($1, NULL, $2, 'client', true, $3)`,
        [card.id, content, name]
      );
    }
    await saveAttachments(card.id, req.body?.attachments);
    await query(`UPDATE task_cards SET updated_at = NOW() WHERE id = $1`, [card.id]);
    const full = await query(`SELECT id, assigned_to FROM task_cards WHERE id = $1`, [card.id]);
    notifyTeam(board, full.rows[0], `${name} comentou em "${card.title}"`, content || 'Enviou arquivos');
    res.status(201).json({ ok: true });
  } catch (error) {
    logError('[task-portal] comment', error);
    res.status(500).json({ error: 'Erro ao enviar' });
  }
});

// Resposta do cliente a um pedido de aprovação
router.post('/:token/cards/:id/approval', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board) return res.status(404).json({ error: 'Link inválido ou desativado' });
    if (tooMany(req.params.token)) return res.status(429).json({ error: 'Muitos envios seguidos. Tente de novo em 1 minuto.' });
    const card = await visibleCard(board, req.params.id);
    if (!card) return res.status(404).json({ error: 'Card não encontrado' });
    if (card.approval_status !== 'pending') return res.status(400).json({ error: 'Este card não está aguardando aprovação' });
    const decision = req.body?.decision;
    if (!['approve', 'changes'].includes(decision)) return res.status(400).json({ error: 'Escolha aprovar ou pedir ajuste' });
    const name = clean(req.body?.author_name, 120);
    const note = clean(req.body?.note, 5000);
    if (!name) return res.status(400).json({ error: 'Informe seu nome' });
    if (decision === 'changes' && !note) return res.status(400).json({ error: 'Conte o que precisa ajustar' });
    await query(
      `UPDATE task_cards SET approval_status = $2, approval_answered_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [card.id, decision === 'approve' ? 'approved' : 'changes_requested']
    );
    const content = decision === 'approve' ? `✅ Aprovado${note ? `: ${note}` : ''}` : `✏️ Pediu ajuste: ${note}`;
    await query(
      `INSERT INTO task_card_comments (card_id, user_id, content, visibility, from_client, author_name)
       VALUES ($1, NULL, $2, 'client', true, $3)`,
      [card.id, content, name]
    );
    const full = await query(`SELECT id, assigned_to FROM task_cards WHERE id = $1`, [card.id]);
    notifyTeam(board, full.rows[0], decision === 'approve' ? `${name} aprovou "${card.title}"` : `${name} pediu ajuste em "${card.title}"`, note || 'Aprovado');
    res.json({ ok: true });
  } catch (error) {
    logError('[task-portal] approval', error);
    res.status(500).json({ error: 'Erro ao registrar a resposta' });
  }
});

// ---------- Social Mídia (aprovação de posts) ----------
const socialProfile = (board) => ({
  name: board.client_name || board.name,
  handle: board.social_handle || String(board.client_name || board.name || 'cliente').toLowerCase().normalize('NFD').replace(/[^a-z0-9._]/g, '').slice(0, 30) || 'cliente',
  avatar_url: board.client_logo_url,
});

router.get('/:token/social', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board || !board.social_enabled) return res.status(404).json({ error: 'Social Mídia não está ligado neste link' });
    const status = ['pending', 'approved', 'changes_requested', 'rejected'].includes(req.query.status) ? req.query.status : 'all';
    const [posts, counts, requests] = await Promise.all([
      loadPosts(board.id, { status, clientOnly: true }),
      socialCounts(board.id, { clientOnly: true }),
      // Pedidos feitos pelo link: o cliente acompanha desde "Recebido" (sem textos internos da equipe)
      query(
        `SELECT id, title, format, scheduled_for, created_at, stage, status, requested_by_client,
                COALESCE(brief, '') LIKE '📅%' AS is_calendar
           FROM social_posts WHERE board_id = $1 AND archived_at IS NULL AND requested_by_client IS NOT NULL
          ORDER BY created_at DESC LIMIT 100`,
        [board.id]
      ),
    ]);
    // O cliente não vê anotações internas nem quem é o responsável
    const safe = posts.map(({ internal_note, assigned_to, assigned_name, brief, marks, category, category_id, ...p }) => ({ ...p, marks: clientMarks(marks) }));
    res.json({ profile: socialProfile(board), posts: safe, counts, requests: requests.rows });
  } catch (error) {
    logError('[task-portal] social list', error);
    res.status(500).json({ error: 'Erro ao carregar os posts' });
  }
});

/** Dados do aparelho de quem respondeu, para o registro da aprovação */
function deviceInfo(req) {
  const ua = String(req.headers['user-agent'] || '').slice(0, 500);
  const d = req.body?.device && typeof req.body.device === 'object' ? req.body.device : {};
  const small = (v, n) => (v === undefined || v === null ? undefined : String(v).slice(0, n));
  return {
    ip: clientIp(req),
    userAgent: ua,
    ...parseUserAgent(ua),
    extra: {
      screen: small(d.screen, 20),
      timezone: small(d.timezone, 60),
      language: small(d.language, 20),
      platform: small(d.platform, 40),
      touch: typeof d.touch === 'boolean' ? d.touch : undefined,
    },
  };
}

router.post('/:token/social/:id/answer', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board || !board.social_enabled) return res.status(404).json({ error: 'Social Mídia não está ligado neste link' });
    if (tooMany(req.params.token)) return res.status(429).json({ error: 'Muitos envios seguidos. Tente de novo em 1 minuto.' });
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'Post não encontrado' });
    const decision = req.body?.decision;
    const map = { approve: 'approved', changes: 'changes_requested', reject: 'rejected' };
    if (!map[decision]) return res.status(400).json({ error: 'Escolha aprovar, ajustar ou reprovar' });
    const name = clean(req.body?.author_name, 120);
    const note = clean(req.body?.note, 5000);
    if (!name) return res.status(400).json({ error: 'Informe seu nome' });
    // Notas marcadas na imagem contam como motivo
    let marks = [];
    if (decision !== 'approve' && Array.isArray(req.body?.marks) && req.body.marks.length) {
      const n = (await query(`SELECT COUNT(*)::int AS n FROM social_post_media WHERE post_id = $1`, [req.params.id])).rows[0].n;
      marks = cleanMarks(req.body.marks, n, { by: 'client', author: name });
    }
    if (decision !== 'approve' && !note && !marks.length) return res.status(400).json({ error: 'Escreva o motivo ou marque na imagem' });
    const stage = decision === 'approve' ? 'to_schedule' : 'adjust';
    const r = await query(
      `UPDATE social_posts SET status = $3, client_note = $4, answered_by_name = $5, answered_at = NOW(),
              stage = $6, stage_changed_at = NOW(), updated_at = NOW(),
              marks = (SELECT COALESCE(jsonb_agg(m), '[]'::jsonb) FROM jsonb_array_elements(COALESCE(marks, '[]'::jsonb)) m WHERE m->>'by' <> 'client') || $7::jsonb
        WHERE id = $1 AND board_id = $2 AND archived_at IS NULL AND status = 'pending' AND stage = 'client_review'
        RETURNING *`,
      [req.params.id, board.id, map[decision], note || null, name, stage, JSON.stringify(marks)]
    );
    const post = r.rows[0];
    if (!post) return res.status(400).json({ error: 'Este post não está aguardando aprovação' });
    const media = (await query(`SELECT url FROM social_post_media WHERE post_id = $1 ORDER BY position`, [post.id])).rows;
    const dev = deviceInfo(req);
    await logEvent(post.id, { approve: 'client_approved', changes: 'client_changes', reject: 'client_rejected' }[decision], {
      version: post.version, from: 'client_review', to: stage, note: note || null,
      actorName: name, clientName: board.client_name || board.name, hash: contentHash(post, media), ...dev,
      ...(marks.length ? { extra: { ...dev.extra, marks: marks.map(({ media: i, x, y, text }) => ({ media: i, x, y, text })) } } : {}),
    });
    const label = { approve: 'aprovou', changes: 'pediu ajuste em', reject: 'reprovou' }[decision];
    const caption = post.title || String(post.caption || '').split(/\r?\n/)[0].slice(0, 60) || 'um post';
    const marksText = marks.length ? `${marks.length} nota(s) marcada(s) na imagem` : '';
    notifyTeam(board, { id: null, assigned_to: post.assigned_to }, `${name} ${label} "${caption}"`, [note, marksText].filter(Boolean).join(' · ') || 'Pronto para agendar');
    const [out] = await loadPosts(board.id, { ids: [post.id], clientOnly: true });
    const { internal_note, assigned_to, assigned_name, brief, marks: allMarks, category, category_id, ...safe } = out;
    res.json({ ...safe, marks: clientMarks(allMarks) });
  } catch (error) {
    logError('[task-portal] social answer', error);
    res.status(500).json({ error: 'Erro ao registrar a resposta' });
  }
});

/** O cliente pede um post ou um calendário editorial: cai em "Solicitado" para a equipe */
router.post('/:token/social/requests', async (req, res) => {
  try {
    const board = await loadBoard(req.params.token);
    if (!board || !board.social_enabled) return res.status(404).json({ error: 'Social Mídia não está ligado neste link' });
    if (tooMany(req.params.token)) return res.status(429).json({ error: 'Muitos envios seguidos. Tente de novo em 1 minuto.' });
    const b = req.body || {};
    const name = clean(b.author_name, 120);
    const title = clean(b.title, 200);
    if (!name) return res.status(400).json({ error: 'Informe seu nome' });
    if (!title) return res.status(400).json({ error: 'Conte o que você precisa' });
    const kind = b.kind === 'calendar' ? 'calendar' : 'post';
    const desired = b.desired_date && !Number.isNaN(new Date(b.desired_date).getTime()) ? new Date(b.desired_date).toISOString() : null;
    const brief = [kind === 'calendar' ? '📅 Pedido de calendário editorial' : null, clean(b.brief, 5000) || null].filter(Boolean).join('\n\n') || null;
    const ins = await query(
      `INSERT INTO social_posts (organization_id, board_id, created_by, format, stage, title, brief, scheduled_for, requested_by_client)
       VALUES ($1, $2, $3, $4, 'requested', $5, $6, $7, $8) RETURNING id`,
      [board.organization_id, board.id, board.created_by, ['image', 'carousel', 'reels', 'story'].includes(b.format) ? b.format : 'image',
       title, brief, desired, name]
    );
    await saveAttachmentsToPost(ins.rows[0].id, b.attachments);
    const dev = deviceInfo(req);
    await logEvent(ins.rows[0].id, 'client_requested', { version: 1, to: 'requested', actorName: name, clientName: board.client_name || board.name, note: kind === 'calendar' ? 'Calendário editorial' : null, ...dev });
    notifyTeam(board, { id: null, assigned_to: null }, `${board.client_name || name} pediu ${kind === 'calendar' ? 'um calendário editorial' : 'um post'}`, title);
    res.status(201).json({ ok: true, id: ins.rows[0].id });
  } catch (error) {
    logError('[task-portal] social request', error);
    res.status(500).json({ error: 'Erro ao registrar o pedido' });
  }
});

/** Referências que o cliente mandou no pedido viram mídia de rascunho do post */
async function saveAttachmentsToPost(postId, list) {
  const items = (Array.isArray(list) ? list : []).filter((a) => isOwnUpload(a?.url)).slice(0, 10);
  for (const [i, a] of items.entries()) {
    await query(
      `INSERT INTO social_post_media (post_id, url, mimetype, position, size_bytes) VALUES ($1, $2, $3, $4, $5)`,
      [postId, a.url, clean(a.mimetype, 100) || null, i, Number(a.size) || 0]
    );
  }
}

export default router;
