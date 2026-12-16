import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { query } from '../db.js';
import { logError } from '../logger.js';

/**
 * Social Mídia: produção e aprovação de posts (foto, carrossel, Reels) por cliente.
 *
 * Etapas (fixas, porque cada uma tem regra):
 *   requested → creating → internal_review → ready_for_client → client_review
 *   client_review → to_schedule (cliente aprovou) | adjust (pediu ajuste ou reprovou)
 *   adjust → internal_review (designer manda de novo)
 *   to_schedule → scheduled → published
 * O cliente só vê o post a partir de client_review.
 *
 * status = resposta do cliente para a versão atual: null (não enviado), pending, approved,
 * changes_requested, rejected.
 *
 * Cada passo vira um evento (quem, quando, de onde). A resposta do cliente guarda IP,
 * aparelho, navegador e uma impressão digital (hash) do que foi aprovado.
 */
export const SOCIAL_FORMATS = ['image', 'carousel', 'reels', 'story'];
export const SOCIAL_STATUSES = ['pending', 'approved', 'changes_requested', 'rejected'];
export const STAGES = ['requested', 'creating', 'internal_review', 'ready_for_client', 'client_review', 'adjust', 'to_schedule', 'scheduled', 'published'];
export const CLIENT_STAGES = ['client_review', 'adjust', 'to_schedule', 'scheduled', 'published'];
export const STAGE_LABEL = {
  requested: 'Solicitado',
  creating: 'Em criação',
  internal_review: 'Revisão interna',
  ready_for_client: 'Pronto para o cliente',
  client_review: 'Aguardando cliente',
  adjust: 'Ajuste',
  to_schedule: 'Para agendar',
  scheduled: 'Agendado',
  published: 'Publicado',
};

/** Movimentos manuais permitidos (o envio ao cliente e a resposta dele têm rota própria) */
export const MOVES = {
  requested: ['creating'],
  creating: ['internal_review', 'requested'],
  internal_review: ['ready_for_client', 'creating'],
  ready_for_client: ['creating', 'internal_review'],
  client_review: ['ready_for_client'],
  adjust: ['internal_review', 'creating'],
  to_schedule: ['scheduled'],
  scheduled: ['published', 'to_schedule'],
  published: ['scheduled'],
};
const NEEDS_MEDIA = ['internal_review', 'ready_for_client', 'client_review'];

export const DEFAULT_STORAGE_MB = Number(process.env.SOCIAL_STORAGE_DEFAULT_MB) || 5120;
const uploadsDir = path.join(process.cwd(), 'uploads');

let ready = null;
export function ensureSocialSchema() {
  if (!ready) {
    ready = (async () => {
      for (const sql of [
        `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS social_enabled BOOLEAN DEFAULT false`,
        `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS social_handle VARCHAR(60)`,
        `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS social_notified_at TIMESTAMPTZ`,
        `CREATE TABLE IF NOT EXISTS social_posts (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL,
          board_id UUID NOT NULL REFERENCES task_boards(id) ON DELETE CASCADE,
          created_by UUID,
          format VARCHAR(20) NOT NULL DEFAULT 'image',
          caption TEXT,
          scheduled_for TIMESTAMPTZ,
          status VARCHAR(20),
          client_note TEXT,
          answered_by_name VARCHAR(120),
          answered_at TIMESTAMPTZ,
          version INT NOT NULL DEFAULT 1,
          archived_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_social_posts_board ON social_posts(board_id, created_at DESC)`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS scheduled_done_at TIMESTAMPTZ`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS scheduled_done_by UUID`,
        `ALTER TABLE social_posts ALTER COLUMN status DROP NOT NULL`,
        `ALTER TABLE social_posts ALTER COLUMN status DROP DEFAULT`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS stage VARCHAR(30)`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS title VARCHAR(200)`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS brief TEXT`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS assigned_to UUID`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS requested_by_client VARCHAR(120)`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS internal_note TEXT`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS sent_to_client_at TIMESTAMPTZ`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS published_url TEXT`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS media_purged_at TIMESTAMPTZ`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS stage_changed_at TIMESTAMPTZ DEFAULT NOW()`,
        // Posts criados antes das etapas
        `UPDATE social_posts SET stage = CASE
            WHEN status = 'pending' THEN 'client_review'
            WHEN status = 'approved' AND scheduled_done_at IS NOT NULL THEN 'scheduled'
            WHEN status = 'approved' THEN 'to_schedule'
            WHEN status IN ('changes_requested', 'rejected') THEN 'adjust'
            ELSE 'creating' END
          WHERE stage IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_social_posts_assigned ON social_posts(assigned_to) WHERE archived_at IS NULL`,
        `CREATE TABLE IF NOT EXISTS social_post_media (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
          url TEXT NOT NULL,
          mimetype VARCHAR(100),
          position INT NOT NULL DEFAULT 0
        )`,
        `ALTER TABLE social_post_media ADD COLUMN IF NOT EXISTS size_bytes BIGINT DEFAULT 0`,
        `CREATE INDEX IF NOT EXISTS idx_social_post_media_post ON social_post_media(post_id)`,
        `CREATE TABLE IF NOT EXISTS social_post_versions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
          version INT NOT NULL,
          format VARCHAR(20),
          caption TEXT,
          media JSONB,
          status VARCHAR(20),
          client_note TEXT,
          answered_by_name VARCHAR(120),
          answered_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `ALTER TABLE social_post_versions ADD COLUMN IF NOT EXISTS size_bytes BIGINT DEFAULT 0`,
        // Categorias dos posts (cada empresa cria as suas)
        `CREATE TABLE IF NOT EXISTS social_categories (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          name VARCHAR(60) NOT NULL,
          color VARCHAR(20) NOT NULL DEFAULT '#6366f1',
          position INT NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_social_categories_name ON social_categories (organization_id, lower(name))`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES social_categories(id) ON DELETE SET NULL`,
        // Avisos automáticos (ver lib/social-rules.js)
        `CREATE TABLE IF NOT EXISTS social_rules (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          board_id UUID REFERENCES task_boards(id) ON DELETE CASCADE,
          trigger VARCHAR(20) NOT NULL,
          stage VARCHAR(30),
          days_before INT,
          notify VARCHAR(20) NOT NULL,
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          push BOOLEAN NOT NULL DEFAULT true,
          whatsapp BOOLEAN NOT NULL DEFAULT false,
          active BOOLEAN NOT NULL DEFAULT true,
          created_by UUID,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_social_rules_org ON social_rules (organization_id, trigger)`,
        `CREATE TABLE IF NOT EXISTS social_rule_runs (
          rule_id UUID NOT NULL REFERENCES social_rules(id) ON DELETE CASCADE,
          post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
          scheduled_for TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          PRIMARY KEY (rule_id, post_id, scheduled_for)
        )`,
        // Notas marcadas em cima da arte (do cliente e da equipe), por versão
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS marks JSONB NOT NULL DEFAULT '[]'`,
        `ALTER TABLE social_post_versions ADD COLUMN IF NOT EXISTS marks JSONB`,
        `CREATE INDEX IF NOT EXISTS idx_social_post_versions_post ON social_post_versions(post_id)`,
        // Publicação direta no Instagram / Página (conta ligada ao cliente e fila)
        `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS social_ig_page_pk UUID REFERENCES meta_pages(id) ON DELETE SET NULL`,
        `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS social_fb_page_pk UUID REFERENCES meta_pages(id) ON DELETE SET NULL`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_targets TEXT[]`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_at TIMESTAMPTZ`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_status VARCHAR(20)`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_error TEXT`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_result JSONB NOT NULL DEFAULT '{}'`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_started_at TIMESTAMPTZ`,
        `ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_by UUID`,
        `CREATE INDEX IF NOT EXISTS idx_social_posts_publish_due ON social_posts (publish_at) WHERE publish_status = 'queued'`,
        // Registro de tudo que acontece com o post (auditoria)
        `CREATE TABLE IF NOT EXISTS social_post_events (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          post_id UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
          version INT,
          action VARCHAR(40) NOT NULL,
          from_stage VARCHAR(30),
          to_stage VARCHAR(30),
          note TEXT,
          actor_user_id UUID,
          actor_name VARCHAR(160),
          client_name VARCHAR(255),
          ip VARCHAR(64),
          user_agent TEXT,
          device VARCHAR(20),
          os VARCHAR(60),
          browser VARCHAR(60),
          content_hash VARCHAR(64),
          extra JSONB,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_social_post_events_post ON social_post_events(post_id, created_at)`,
        // Limite de espaço por empresa
        `ALTER TABLE organizations ADD COLUMN IF NOT EXISTS social_storage_limit_mb INT`,
        `ALTER TABLE organizations ADD COLUMN IF NOT EXISTS social_auto_cleanup_days INT`,
        `ALTER TABLE organizations ADD COLUMN IF NOT EXISTS social_cleanup_ran_at TIMESTAMPTZ`,
        // Módulo pago: o superadmin liga por empresa. Quem já usava continua com ele ligado.
        `ALTER TABLE organizations ADD COLUMN IF NOT EXISTS social_module_enabled BOOLEAN`,
        `UPDATE organizations o SET social_module_enabled = EXISTS (
           SELECT 1 FROM task_boards b WHERE b.organization_id = o.id AND b.social_enabled = true
         ) WHERE o.social_module_enabled IS NULL`,
      ]) {
        await query(sql);
      }
    })().catch((e) => {
      ready = null;
      logError('[social] schema', e);
      throw e;
    });
  }
  return ready;
}

// ---------------- Aparelho / IP ----------------

export function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || req.headers['x-real-ip'] || req.socket?.remoteAddress || '';
  return String(ip).replace(/^::ffff:/, '').slice(0, 64) || null;
}

export function parseUserAgent(ua = '') {
  const s = String(ua);
  const device = /iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(s) ? 'tablet'
    : /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|Opera Mini|IEMobile/i.test(s) ? 'mobile'
      : s ? 'desktop' : null;
  const os = /Windows NT/i.test(s) ? 'Windows'
    : /iPhone|iPad|iPod/i.test(s) ? 'iOS'
      : /Android/i.test(s) ? 'Android'
        : /Mac OS X|Macintosh/i.test(s) ? 'macOS'
          : /CrOS/i.test(s) ? 'ChromeOS'
            : /Linux/i.test(s) ? 'Linux' : null;
  const browser = /Edg\//i.test(s) ? 'Edge'
    : /OPR\/|Opera/i.test(s) ? 'Opera'
      : /SamsungBrowser/i.test(s) ? 'Samsung Internet'
        : /CriOS|Chrome\//i.test(s) ? 'Chrome'
          : /FxiOS|Firefox\//i.test(s) ? 'Firefox'
            : /Safari\//i.test(s) ? 'Safari' : null;
  return { device, os, browser };
}

/** Impressão digital do que está sendo aprovado (formato + legenda + arquivos, na ordem) */
export function contentHash(post, media) {
  const payload = JSON.stringify({ f: post.format, c: post.caption || '', m: media.map((m) => m.url) });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

const recentStage = new Map();
export async function logEvent(postId, action, data = {}) {
  try {
    await query(
      `INSERT INTO social_post_events (post_id, version, action, from_stage, to_stage, note, actor_user_id, actor_name,
                                       client_name, ip, user_agent, device, os, browser, content_hash, extra)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [postId, data.version ?? null, action, data.from ?? null, data.to ?? null, data.note ?? null, data.userId ?? null,
       data.actorName ?? null, data.clientName ?? null, data.ip ?? null, data.userAgent ? String(data.userAgent).slice(0, 500) : null,
       data.device ?? null, data.os ?? null, data.browser ?? null, data.hash ?? null, data.extra ? JSON.stringify(data.extra) : null]
    );
    // Entrou numa etapa: avisos automáticos (uma vez, mesmo que dois eventos digam a mesma etapa)
    if (data.to && data.to !== data.from && action !== 'deleted') {
      const key = `${postId}:${data.to}`;
      const last = recentStage.get(key) || 0;
      if (Date.now() - last > 5000) {
        recentStage.set(key, Date.now());
        if (recentStage.size > 2000) recentStage.clear();
        const { onStageChange } = await import('./social-rules.js');
        onStageChange(postId, data.to, data.userId || null);
      }
    }
  } catch (e) {
    logError('[social] event', e);
  }
}

// ---------------- Leitura ----------------

/** Posts do quadro com mídias (e histórico/registro, se pedido) */
export async function loadPosts(boardId, { status, stage, ids, clientOnly = false, withHistory = false, limit = 500 } = {}) {
  await ensureSocialSchema();
  const params = [boardId];
  let where = 'p.board_id = $1 AND p.archived_at IS NULL';
  if (clientOnly) {
    params.push(CLIENT_STAGES);
    where += ` AND p.stage = ANY($${params.length}::text[])`;
  }
  if (status === 'to_schedule') {
    where += ` AND p.stage = 'to_schedule'`;
  } else if (status && status !== 'all') {
    params.push(status);
    where += ` AND p.status = $${params.length}`;
  }
  if (stage) {
    params.push(stage);
    where += ` AND p.stage = $${params.length}`;
  }
  if (ids) {
    params.push(ids);
    where += ` AND p.id = ANY($${params.length}::uuid[])`;
  }
  params.push(limit);
  const r = await query(
    `SELECT ${postFields(withHistory)}
       FROM social_posts p
      WHERE ${where}
      ORDER BY COALESCE(p.scheduled_for, p.created_at) DESC, p.created_at DESC
      LIMIT $${params.length}`,
    params
  );
  return r.rows;
}

export function postFields(withHistory) {
  return `p.id, p.board_id, p.format, p.caption, p.scheduled_for, p.status, p.client_note, p.answered_by_name, p.answered_at,
            p.version, p.created_at, p.updated_at, p.scheduled_done_at, p.stage, p.title, p.brief, p.assigned_to,
            p.requested_by_client, p.internal_note, p.sent_to_client_at, p.published_at, p.published_url, p.media_purged_at,
            p.stage_changed_at, p.marks, p.category_id,
            p.publish_targets, p.publish_at, p.publish_status, p.publish_error, p.publish_result,
            (SELECT json_build_object('id', c.id, 'name', c.name, 'color', c.color) FROM social_categories c WHERE c.id = p.category_id) AS category,
            (SELECT u.name FROM users u WHERE u.id = p.scheduled_done_by) AS scheduled_done_by_name,
            (SELECT u.name FROM users u WHERE u.id = p.assigned_to) AS assigned_name,
            COALESCE((SELECT json_agg(json_build_object('id', m.id, 'url', m.url, 'mimetype', m.mimetype, 'size', m.size_bytes) ORDER BY m.position)
                        FROM social_post_media m WHERE m.post_id = p.id), '[]') AS media
            ${withHistory ? `, COALESCE((SELECT json_agg(json_build_object('version', v.version, 'caption', v.caption, 'media', v.media,
                 'status', v.status, 'client_note', v.client_note, 'answered_by_name', v.answered_by_name, 'answered_at', v.answered_at,
                 'marks', COALESCE(v.marks, '[]'::jsonb))
                 ORDER BY v.version DESC) FROM social_post_versions v WHERE v.post_id = p.id), '[]') AS history,
               COALESCE((SELECT json_agg(json_build_object('id', e.id, 'version', e.version, 'action', e.action, 'from', e.from_stage,
                 'to', e.to_stage, 'note', e.note, 'actor', COALESCE(e.actor_name, eu.name), 'client_name', e.client_name, 'ip', e.ip,
                 'device', e.device, 'os', e.os, 'browser', e.browser, 'user_agent', e.user_agent, 'hash', e.content_hash,
                 'extra', e.extra, 'at', e.created_at) ORDER BY e.created_at)
                 FROM social_post_events e LEFT JOIN users eu ON eu.id = e.actor_user_id WHERE e.post_id = p.id), '[]') AS events` : ''}`;
}

/**
 * Notas marcadas na arte: um ponto (x, y de 0 a 1) numa imagem do post, com o texto.
 * by = 'client' (veio pelo link, faz parte da resposta) ou 'team' (interna, o cliente não vê).
 */
export const MAX_MARKS = 30;
export function cleanMarks(list, mediaCount, { by, author }) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const m of list) {
    if (out.length >= MAX_MARKS) break;
    if (!m || typeof m !== 'object') continue;
    const media = Number(m.media);
    const x = Number(m.x);
    const y = Number(m.y);
    const txt = String(m.text ?? '').trim().slice(0, 500);
    if (!Number.isInteger(media) || media < 0 || media >= mediaCount) continue;
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1) || !txt) continue;
    let id = typeof m.id === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(m.id) ? m.id : crypto.randomUUID().slice(0, 8);
    if (seen.has(id)) id = crypto.randomUUID().slice(0, 8);
    seen.add(id);
    out.push({
      id, media, x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, text: txt,
      by, author: author ? String(author).slice(0, 120) : null, at: new Date().toISOString(), done: m.done === true,
    });
  }
  return out;
}

/** O cliente só vê as notas que ele mesmo marcou */
export const clientMarks = (marks) => (Array.isArray(marks) ? marks.filter((m) => m.by === 'client') : []);

export async function socialCounts(boardId, { clientOnly = false } = {}) {
  await ensureSocialSchema();
  const r = await query(
    `SELECT status, stage, COUNT(*)::int AS n FROM social_posts
      WHERE board_id = $1 AND archived_at IS NULL ${clientOnly ? `AND stage = ANY($2::text[])` : ''}
      GROUP BY status, stage`,
    clientOnly ? [boardId, CLIENT_STAGES] : [boardId]
  );
  const out = { pending: 0, approved: 0, changes_requested: 0, rejected: 0, total: 0, to_schedule: 0, stages: {} };
  for (const s of STAGES) out.stages[s] = 0;
  for (const row of r.rows) {
    if (row.status && out[row.status] !== undefined) out[row.status] += row.n;
    if (row.stage) out.stages[row.stage] = (out.stages[row.stage] || 0) + row.n;
    out.total += row.n;
  }
  out.to_schedule = out.stages.to_schedule;
  out.pending = out.stages.client_review;
  return out;
}

// ---------------- Mídias e espaço ----------------

function localFile(url) {
  const name = path.basename(String(url || '').split(/[?#]/)[0]);
  if (!/\/uploads\//.test(String(url)) || !name) return null;
  return path.join(uploadsDir, name);
}

export function fileSize(url) {
  const f = localFile(url);
  try {
    return f && fs.existsSync(f) ? fs.statSync(f).size : 0;
  } catch {
    return 0;
  }
}

export async function saveMedia(postId, media) {
  await query(`DELETE FROM social_post_media WHERE post_id = $1`, [postId]);
  for (const [i, m] of media.entries()) {
    await query(
      `INSERT INTO social_post_media (post_id, url, mimetype, position, size_bytes) VALUES ($1, $2, $3, $4, $5)`,
      [postId, m.url, m.mimetype || null, i, fileSize(m.url)]
    );
  }
}

/** Confere formato x mídias. Devolve { error } ou { media } já limpas. allowEmpty para etapas sem arte ainda */
export function validateMedia(format, list, { allowEmpty = false } = {}) {
  const media = (Array.isArray(list) ? list : [])
    .filter((m) => m && /^(https?:\/\/[^\s]+|\/uploads\/[^\s]+)$/.test(String(m.url || '')))
    .map((m) => ({ url: String(m.url).slice(0, 2000), mimetype: String(m.mimetype || '').slice(0, 100) }))
    .slice(0, 20);
  const isVideo = (m) => m.mimetype.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(m.url);
  if (!SOCIAL_FORMATS.includes(format)) return { error: 'Formato inválido' };
  if (!media.length) return allowEmpty ? { media } : { error: 'Envie a imagem ou o vídeo do post' };
  if (format === 'image' && media.length !== 1) return { error: 'Post de foto tem uma imagem só. Para várias, use carrossel.' };
  if (format === 'carousel' && media.length < 2) return { error: 'Carrossel precisa de pelo menos 2 itens' };
  if (format === 'reels' && (media.length !== 1 || !isVideo(media[0]))) return { error: 'Reels precisa de um vídeo' };
  if (format === 'story' && media.length !== 1) return { error: 'Story tem uma imagem ou um vídeo só' };
  return { media };
}

export function stageNeedsMedia(stage) {
  return NEEDS_MEDIA.includes(stage);
}

/** Uso de espaço da empresa (arquivos dos posts e das versões antigas) */
export async function storageUsage(orgId) {
  await ensureSocialSchema();
  const used = await query(
    `SELECT COALESCE((SELECT SUM(m.size_bytes) FROM social_post_media m JOIN social_posts p ON p.id = m.post_id
                       WHERE p.organization_id = $1), 0)
          + COALESCE((SELECT SUM(v.size_bytes) FROM social_post_versions v JOIN social_posts p ON p.id = v.post_id
                       WHERE p.organization_id = $1), 0) AS used`,
    [orgId]
  );
  const org = await query(`SELECT social_storage_limit_mb, social_auto_cleanup_days FROM organizations WHERE id = $1`, [orgId]);
  const limitMb = org.rows[0]?.social_storage_limit_mb || DEFAULT_STORAGE_MB;
  const usedBytes = Number(used.rows[0].used) || 0;
  const limitBytes = limitMb * 1024 * 1024;
  return {
    used_bytes: usedBytes,
    limit_bytes: limitBytes,
    limit_mb: limitMb,
    percent: Math.min(100, Math.round((usedBytes / limitBytes) * 1000) / 10),
    over: usedBytes >= limitBytes,
    auto_cleanup_days: org.rows[0]?.social_auto_cleanup_days || null,
  };
}

/** Apaga do disco os arquivos do post (atual e versões antigas). O card, a legenda e o registro ficam. */
export async function purgePostMedia(postId) {
  const m = await query(`SELECT url FROM social_post_media WHERE post_id = $1`, [postId]);
  const v = await query(`SELECT media FROM social_post_versions WHERE post_id = $1`, [postId]);
  const urls = new Set(m.rows.map((r) => r.url));
  for (const row of v.rows) for (const x of row.media || []) urls.add(x.url);
  // Só apaga o arquivo se nenhum outro post usa o mesmo
  let freed = 0;
  for (const url of urls) {
    const other = await query(
      `SELECT 1 FROM social_post_media WHERE url = $1 AND post_id <> $2 LIMIT 1`,
      [url, postId]
    );
    if (other.rows[0]) continue;
    const f = localFile(url);
    try {
      if (f && fs.existsSync(f)) {
        freed += fs.statSync(f).size;
        fs.unlinkSync(f);
      }
    } catch (e) {
      logError('[social] apagar arquivo', e);
    }
  }
  await query(`DELETE FROM social_post_media WHERE post_id = $1`, [postId]);
  await query(`UPDATE social_post_versions SET media = '[]', size_bytes = 0 WHERE post_id = $1`, [postId]);
  await query(`UPDATE social_posts SET media_purged_at = NOW() WHERE id = $1`, [postId]);
  return freed;
}

/** Limpeza automática (se a empresa ligou): arquivos de posts publicados há mais de N dias. No máximo 1x por hora. */
export async function autoCleanup(orgId) {
  try {
    const org = await query(
      `SELECT social_auto_cleanup_days, social_cleanup_ran_at FROM organizations WHERE id = $1`,
      [orgId]
    );
    const o = org.rows[0];
    if (!o?.social_auto_cleanup_days) return 0;
    if (o.social_cleanup_ran_at && Date.now() - new Date(o.social_cleanup_ran_at).getTime() < 3600e3) return 0;
    await query(`UPDATE organizations SET social_cleanup_ran_at = NOW() WHERE id = $1`, [orgId]);
    const old = await query(
      `SELECT id FROM social_posts
        WHERE organization_id = $1 AND stage = 'published' AND media_purged_at IS NULL
          AND published_at < NOW() - ($2 || ' days')::interval
        LIMIT 200`,
      [orgId, String(o.social_auto_cleanup_days)]
    );
    let freed = 0;
    for (const row of old.rows) {
      freed += await purgePostMedia(row.id);
      await logEvent(row.id, 'media_purged', { note: `Limpeza automática (publicado há mais de ${o.social_auto_cleanup_days} dias)` });
    }
    return freed;
  } catch (e) {
    logError('[social] limpeza automática', e);
    return 0;
  }
}

/** O módulo Social Mídia está ligado para a empresa? */
export async function socialModuleEnabled(orgId) {
  if (!orgId) return false;
  await ensureSocialSchema();
  const r = await query(`SELECT social_module_enabled FROM organizations WHERE id = $1`, [orgId]);
  return r.rows[0]?.social_module_enabled === true;
}
