// Publicação dos posts do Social Mídia no Instagram e na Página do Facebook.
// O post aprovado é marcado para publicar (agora ou numa data); o agendador
// publica, guarda o link e move o card para "Publicado".
import { query } from '../db.js';
import { logEvent, ensureSocialSchema } from './social-posts.js';

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v21.0'}`;
export const PUBLISH_TARGETS = ['instagram', 'facebook'];
const KIND = { instagram: 'instagram_account', facebook: 'facebook_page' };

let graphFetch = (...a) => fetch(...a);
export function setPublishFetch(fn) { graphFetch = fn; }
let wait = (ms) => new Promise((r) => setTimeout(r, ms));
export function setPublishWait(fn) { wait = fn; }
let pushFn = async (userIds, title, body) => {
  const { sendPushToUser } = await import('../routes/push.js');
  for (const u of [...new Set(userIds.filter(Boolean))]) await sendPushToUser(u, title, body, '/social-midia').catch(() => {});
};
export function setPublishPush(fn) { pushFn = fn; }

export const ensurePublishSchema = () => ensureSocialSchema();

class PublishError extends Error {}

async function graph(path, token, params = {}, method = 'POST') {
  const body = new URLSearchParams({ ...params, access_token: token });
  const url = method === 'GET' ? `${GRAPH}${path}?${body}` : `${GRAPH}${path}`;
  const r = await graphFetch(url, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const code = j?.error?.code;
    let msg = j?.error?.error_user_msg || j?.error?.message || `A Meta respondeu ${r.status}`;
    if (code === 190) msg = 'A conexão com a Meta venceu. Conecte de novo em Conectar Meta.';
    else if (code === 10 || code === 200 || code === 3) msg = 'Falta permissão para publicar. Conecte de novo em Conectar Meta e aceite publicar posts.';
    else if (code === 9 || code === 4 || j?.error?.error_subcode === 2207042) msg = 'Limite de publicações da Meta atingido. Tente de novo mais tarde.';
    throw new PublishError(msg);
  }
  return j;
}

export function publicUrl(u) {
  if (!u) return u;
  if (/^https?:\/\//i.test(u)) return u;
  const base = String(process.env.WEBHOOK_BASE_URL || process.env.API_BASE_URL || '').replace(/\/$/, '');
  if (!base) throw new PublishError('Configure API_BASE_URL no servidor: a Meta precisa baixar as artes por um link público.');
  return `${base}${u.startsWith('/') ? '' : '/'}${u}`;
}

const isVideo = (m) => String(m.mimetype || '').startsWith('video/') || /\.(mp4|mov|m4v|webm)(\?|$)/i.test(m.url || '');
const isJpeg = (m) => /image\/jpe?g/i.test(m.mimetype || '') || (!m.mimetype && /\.jpe?g(\?|$)/i.test(m.url || ''));

/** Confere se o post pode ir para cada destino. Devolve o erro ou null */
export function checkPublishable(post, media, targets) {
  if (!media.length) return 'O post não tem arte.';
  if (post.media_purged_at) return 'Os arquivos deste post foram apagados.';
  if (targets.includes('instagram')) {
    if (media.some((m) => !isVideo(m) && !isJpeg(m))) return 'O Instagram só aceita imagens em JPG. Exporte a arte em JPG e troque no post.';
    if (post.format === 'reels' && !isVideo(media[0])) return 'Reels precisa de um vídeo.';
    if (post.format === 'story' && media.length !== 1) return 'Story tem uma imagem ou um vídeo só.';
    if (post.format === 'carousel' && (media.length < 2 || media.length > 10)) return 'No Instagram o carrossel tem de 2 a 10 itens.';
    if (String(post.caption || '').length > 2200) return 'A legenda passa de 2.200 caracteres, o limite do Instagram.';
  }
  if (targets.includes('facebook') && post.format === 'carousel' && media.some(isVideo)) return 'Carrossel com vídeo não vai para a Página do Facebook. Publique só no Instagram.';
  if (targets.includes('facebook') && post.format === 'story') return 'Story é publicado só no Instagram. Desmarque o Facebook.';
  return null;
}

/** Espera o Instagram terminar de processar o vídeo/carrossel */
async function waitContainer(id, token) {
  for (let i = 0; i < 60; i += 1) {
    const s = await graph(`/${id}`, token, { fields: 'status_code,status' }, 'GET');
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new PublishError(`O Instagram recusou o arquivo: ${s.status || s.status_code}`);
    await wait(5000);
  }
  throw new PublishError('O Instagram demorou demais para processar o vídeo. Tente de novo.');
}

async function publishInstagram(post, media, asset) {
  const ig = asset.external_id;
  const token = asset.page_access_token;
  const caption = post.caption || '';
  let creation;
  if (post.format === 'reels') {
    creation = (await graph(`/${ig}/media`, token, { media_type: 'REELS', video_url: publicUrl(media[0].url), caption, share_to_feed: 'true' })).id;
    await waitContainer(creation, token);
  } else if (post.format === 'story') {
    // Story não tem legenda
    const m = media[0];
    creation = (await graph(`/${ig}/media`, token, isVideo(m) ? { media_type: 'STORIES', video_url: publicUrl(m.url) } : { media_type: 'STORIES', image_url: publicUrl(m.url) })).id;
    if (isVideo(m)) await waitContainer(creation, token);
  } else if (post.format === 'carousel') {
    const children = [];
    for (const m of media) {
      const c = isVideo(m)
        ? (await graph(`/${ig}/media`, token, { media_type: 'VIDEO', video_url: publicUrl(m.url), is_carousel_item: 'true' })).id
        : (await graph(`/${ig}/media`, token, { image_url: publicUrl(m.url), is_carousel_item: 'true' })).id;
      if (isVideo(m)) await waitContainer(c, token);
      children.push(c);
    }
    creation = (await graph(`/${ig}/media`, token, { media_type: 'CAROUSEL', children: children.join(','), caption })).id;
    await waitContainer(creation, token);
  } else {
    creation = (await graph(`/${ig}/media`, token, { image_url: publicUrl(media[0].url), caption })).id;
  }
  const pub = await graph(`/${ig}/media_publish`, token, { creation_id: creation });
  let permalink = null;
  try { permalink = (await graph(`/${pub.id}`, token, { fields: 'permalink' }, 'GET')).permalink || null; } catch { /* sem link */ }
  return { id: pub.id, permalink };
}

async function publishFacebook(post, media, asset) {
  const page = asset.external_id;
  const token = asset.page_access_token;
  const message = post.caption || '';
  let id;
  let video = false;
  if (post.format === 'reels' || (media.length === 1 && isVideo(media[0]))) {
    id = (await graph(`/${page}/videos`, token, { file_url: publicUrl(media[0].url), description: message })).id;
    video = true;
  } else if (media.length === 1) {
    const r = await graph(`/${page}/photos`, token, { url: publicUrl(media[0].url), message });
    id = r.post_id || r.id;
  } else {
    const ids = [];
    for (const m of media) ids.push((await graph(`/${page}/photos`, token, { url: publicUrl(m.url), published: 'false' })).id);
    const params = { message };
    ids.forEach((fid, i) => { params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: fid }); });
    id = (await graph(`/${page}/feed`, token, params)).id;
  }
  let permalink = null;
  try {
    const p = (await graph(`/${id}`, token, { fields: 'permalink_url' }, 'GET')).permalink_url || null;
    permalink = p && p.startsWith('/') ? `https://www.facebook.com${p}` : p;
  } catch { /* sem link */ }
  if (!permalink && video) permalink = `https://www.facebook.com/${page}/videos/${id}`;
  return { id, permalink };
}

/** Contas ligadas ao cliente (quadro) */
export async function boardAccounts(board) {
  const ids = [board.social_ig_page_pk, board.social_fb_page_pk].filter(Boolean);
  const rows = ids.length ? (await query(
    `SELECT id, kind, external_id, external_name, page_access_token, status FROM meta_pages WHERE id = ANY($1::uuid[]) AND organization_id = $2`,
    [ids, board.organization_id]
  )).rows : [];
  return {
    instagram: rows.find((r) => r.id === board.social_ig_page_pk && r.kind === KIND.instagram) || null,
    facebook: rows.find((r) => r.id === board.social_fb_page_pk && r.kind === KIND.facebook) || null,
  };
}

/** Publica um post já marcado como 'publishing'. Cada destino publicado fica guardado, então tentar de novo não repete. */
export async function publishPost(postId) {
  const post = (await query(`SELECT * FROM social_posts WHERE id = $1`, [postId])).rows[0];
  if (!post) return { status: 'not_found' };
  // Saiu de "Agendado" (arte mudou, foi desmarcado...): não publica
  if (post.stage !== 'scheduled' || post.archived_at) {
    await query(`UPDATE social_posts SET publish_status = NULL, publish_at = NULL WHERE id = $1`, [postId]);
    return { status: 'cancelled' };
  }
  const board = (await query(`SELECT * FROM task_boards WHERE id = $1`, [post.board_id])).rows[0];
  const media = (await query(`SELECT url, mimetype FROM social_post_media WHERE post_id = $1 ORDER BY position`, [postId])).rows;
  const targets = (post.publish_targets || []).filter((t) => PUBLISH_TARGETS.includes(t));
  const result = { ...(post.publish_result || {}) };
  let error = null;
  try {
    const problem = checkPublishable(post, media, targets);
    if (problem) throw new PublishError(problem);
    const accounts = await boardAccounts(board);
    for (const t of targets) {
      if (result[t]?.id) continue;
      const acc = accounts[t];
      if (!acc || acc.status !== 'active' || !acc.page_access_token) throw new PublishError(`${t === 'instagram' ? 'Instagram' : 'Página do Facebook'} não está ligado a este cliente.`);
      result[t] = t === 'instagram' ? await publishInstagram(post, media, acc) : await publishFacebook(post, media, acc);
      result[t].at = new Date().toISOString();
      await query(`UPDATE social_posts SET publish_result = $2::jsonb WHERE id = $1`, [postId, JSON.stringify(result)]);
    }
  } catch (e) {
    error = e instanceof PublishError ? e.message : `Erro ao publicar: ${e.message}`;
  }
  const label = post.title || String(post.caption || '').split(/\r?\n/)[0].slice(0, 50) || 'post';
  if (error) {
    await query(`UPDATE social_posts SET publish_status = 'failed', publish_error = $2, publish_result = $3::jsonb, updated_at = NOW() WHERE id = $1`, [postId, error, JSON.stringify(result)]);
    await logEvent(postId, 'publish_failed', { version: post.version, note: error, actorName: 'Publicação automática', extra: { targets, done: Object.keys(result) } });
    await pushFn([post.publish_by, post.assigned_to, board?.created_by], 'Post não foi publicado', `"${label}": ${error}`).catch(() => {});
    return { status: 'failed', error, result };
  }
  const link = result.instagram?.permalink || result.facebook?.permalink || null;
  await query(
    `UPDATE social_posts SET publish_status = 'published', publish_error = NULL, publish_result = $2::jsonb,
            stage = 'published', stage_changed_at = NOW(), published_at = NOW(), published_url = COALESCE($3, published_url),
            scheduled_done_at = COALESCE(scheduled_done_at, NOW()), updated_at = NOW()
      WHERE id = $1`,
    [postId, JSON.stringify(result), link]
  );
  await logEvent(postId, 'moved', { version: post.version, from: post.stage, to: 'published', actorName: 'Publicação automática', extra: { url: link, targets } });
  await pushFn([post.publish_by, post.assigned_to], 'Post publicado', `"${label}" foi publicado${targets.length > 1 ? ' no Instagram e no Facebook' : targets[0] === 'instagram' ? ' no Instagram' : ' no Facebook'}`).catch(() => {});
  return { status: 'published', result };
}

/** Agendador: publica o que chegou na hora. Roda a cada minuto. */
let running = false;
export async function runDuePublications({ limit = 5 } = {}) {
  if (running) return { published: 0, failed: 0, skipped: true };
  running = true;
  try {
    await ensurePublishSchema();
    // Publicação que travou (servidor reiniciou no meio): volta para a fila; o que já saiu não repete
    await query(`UPDATE social_posts SET publish_status = 'queued' WHERE publish_status = 'publishing' AND publish_started_at < NOW() - INTERVAL '20 minutes'`);
    const due = (await query(
      `UPDATE social_posts SET publish_status = 'publishing', publish_started_at = NOW()
        WHERE id IN (SELECT id FROM social_posts WHERE publish_status = 'queued' AND publish_at <= NOW() AND archived_at IS NULL
                      ORDER BY publish_at LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id`,
      [limit]
    )).rows;
    let published = 0, failed = 0;
    for (const { id } of due) {
      const r = await publishPost(id);
      if (r.status === 'published') published += 1; else failed += 1;
    }
    return { published, failed };
  } finally {
    running = false;
  }
}
