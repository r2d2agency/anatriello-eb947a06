import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { query } from '../db.js';
import * as uazapiProvider from './uazapi-provider.js';

/**
 * Anexos do chat vindos da UAZAPI.
 *
 * A UAZAPI devolve um link TEMPORÁRIO (…/files/…). Guardar esse link no chat fazia
 * imagem, planilha, vídeo etc. sumirem depois de um tempo. Aqui o arquivo é copiado
 * para /uploads e o chat passa a apontar para a nossa cópia.
 */

const MAX_BYTES = (Number(process.env.UAZAPI_MEDIA_MAX_MB) || 300) * 1024 * 1024;
const FILE_TIMEOUT_MS = Number(process.env.UAZAPI_FILE_TIMEOUT_MS) || 180000;
// Espaço que nunca é ocupado: disco cheio derruba o sistema inteiro, inclusive o login
const MIN_FREE_BYTES = (Number(process.env.UAZAPI_MEDIA_MIN_FREE_MB) || 2048) * 1024 * 1024;
const uploadsDir = () => path.join(process.cwd(), 'uploads');

const EXT_BY_MIME = {
  'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/3gpp': '.3gp', 'video/webm': '.webm',
  'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/mp4': '.m4a', 'audio/wav': '.wav',
  'audio/webm': '.webm', 'audio/aac': '.aac',
  'application/pdf': '.pdf', 'application/zip': '.zip', 'text/plain': '.txt', 'text/csv': '.csv',
  'application/msword': '.doc', 'application/vnd.ms-excel': '.xls', 'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
};
// Abririam como página dentro do nosso domínio
const UNSAFE_EXT = new Set(['.html', '.htm', '.xhtml', '.svg', '.xml', '.js', '.mjs']);

const cleanMime = (m) => String(m || '').split(';')[0].trim().toLowerCase();
const isGenericMime = (m) => !m || m === 'application/octet-stream' || m === 'binary/octet-stream';

function extensionFor(mime, filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(ext) && !UNSAFE_EXT.has(ext)) return ext;
  return EXT_BY_MIME[mime] || '.bin';
}

/** Nome do documento guardado no texto da mensagem: "[Documento: x.xlsx]" ou "x.xlsx" */
export function filenameFromContent(content) {
  const c = String(content || '').trim();
  const m = c.match(/^\[Documento:\s*(.+)\]$/i);
  if (m) return m[1].trim();
  return /^[^\n]{1,200}\.[A-Za-z0-9]{1,8}$/.test(c) ? c : null;
}

/** Link da própria UAZAPI, que vence */
export function isTemporaryUazapiUrl(url, baseUrl) {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (/(^|\.)uazapi\.com$/i.test(u.hostname)) return true;
  if (!baseUrl) return false;
  try {
    const raw = String(baseUrl);
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).host === u.host;
  } catch { return false; }
}

async function hasFreeSpace() {
  const dir = uploadsDir();
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    const s = await fs.promises.statfs(dir);
    return s.bavail * s.bsize > MIN_FREE_BYTES;
  } catch { return true; }
}

// `source` é um iterável (não um stream já aberto): um stream sem ouvinte que
// falhasse antes do pipeline viraria exceção solta e derrubaria o servidor.
async function writeUpload(source, ext) {
  const dir = uploadsDir();
  if (!(await hasFreeSpace())) throw new Error('Pouco espaço em disco no servidor');
  const name = `uazapi_${Date.now()}_${crypto.randomUUID()}${ext}`;
  const file = path.join(dir, name);
  const temp = `${file}.part`;
  let size = 0;
  try {
    await pipeline(
      source,
      async function* limit(chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > MAX_BYTES) throw new Error('Arquivo acima do limite');
          yield chunk;
        }
      },
      fs.createWriteStream(temp, { flags: 'wx' })
    );
    if (!size) throw new Error('Arquivo vazio');
    await fs.promises.rename(temp, file);
  } catch (error) {
    await fs.promises.unlink(temp).catch(() => {});
    throw error;
  }
  const base = String(process.env.API_BASE_URL || '').trim().replace(/\/+$/, '');
  return `${base}/uploads/${name}`;
}

/** Copia para /uploads o que a UAZAPI devolveu (link, bytes ou base64). Lança se não der. */
async function storeDownload(connection, dl, mimetype, filename) {
  const known = cleanMime(dl.mimetype);
  let mime = isGenericMime(known) ? cleanMime(mimetype) : known;

  if (dl.buffer || dl.base64) {
    const buf = dl.buffer || Buffer.from(String(dl.base64).replace(/^data:[^,]*,/, ''), 'base64');
    return { url: await writeUpload([buf], extensionFor(mime, filename)), mimetype: mime || 'application/octet-stream' };
  }

  const rawBase = String(connection.uazapi_url || '');
  const url = new URL(dl.url, /^https?:\/\//i.test(rawBase) ? rawBase : `https://${rawBase}`);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Link de arquivo inválido');
  // Sem o token da instância: o link já é público e pode estar em outro endereço
  const res = await fetch(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
  const got = cleanMime(res.headers.get('content-type'));
  const errorPage = (got === 'text/html' || got === 'application/json') && got !== mime;
  if (!res.ok || !res.body || errorPage || Number(res.headers.get('content-length')) > MAX_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Link do arquivo indisponível (HTTP ${res.status})`);
  }
  if (isGenericMime(mime)) mime = got;
  return { url: await writeUpload(res.body, extensionFor(mime, filename)), mimetype: mime || 'application/octet-stream' };
}

/**
 * Pede o arquivo à UAZAPI pelo id da mensagem e guarda a cópia.
 * Nunca lança: devolve { success, url, mimetype } ou { success: false, error }.
 */
export async function saveUazapiMedia({ connection, messageId, mimetype = null, filename = null }) {
  let error = 'Falha ao baixar mídia da UAZAPI';
  // O plano B traz o arquivo inteiro na memória: não serve para vídeo
  const attempts = cleanMime(mimetype).startsWith('video/') ? [false] : [false, true];
  for (const asBase64 of attempts) {
    try {
      const dl = await uazapiProvider.downloadMedia(connection.uazapi_url, connection.uazapi_token, messageId, { asBase64 });
      if (!dl?.success) { error = dl?.error || error; continue; }
      return { success: true, ...(await storeDownload(connection, dl, mimetype, filename)) };
    } catch (e) {
      error = e?.message || error;
    }
  }
  console.warn('[UAZAPI] mídia não salva:', messageId, error);
  return { success: false, error };
}

const MEDIA_TYPES = ['image', 'video', 'audio', 'ptt', 'document', 'sticker'];
const MAX_ATTEMPTS = 5;
let sweeping = false;

/**
 * Salva aos poucos o que ainda aponta para o link temporário ou falhou ao baixar
 * (últimos 30 dias, mais novas primeiro, porque os links delas ainda podem valer).
 */
export async function rescueUazapiMedia({ limit = 40 } = {}) {
  if (sweeping || String(process.env.UAZAPI_MEDIA_RESCUE || '').toLowerCase() === 'off') return { checked: 0, saved: 0 };
  sweeping = true;
  let saved = 0;
  try {
    if (!(await hasFreeSpace())) {
      console.warn('[UAZAPI] pouco espaço em disco: recuperação de anexos antigos parada');
      return { checked: 0, saved: 0 };
    }
    const { rows } = await query(
      `SELECT m.id, m.message_id, m.content, m.media_mimetype, c.uazapi_url, c.uazapi_token
         FROM chat_messages m
         JOIN conversations conv ON conv.id = m.conversation_id
         JOIN connections c ON c.id = conv.connection_id
        WHERE m.timestamp > NOW() - INTERVAL '30 days'
          AND m.timestamp < NOW() - INTERVAL '3 minutes'
          AND m.message_type = ANY($1)
          AND COALESCE(m.is_deleted, false) = false
          AND m.message_id IS NOT NULL AND m.message_id !~ '^(temp_|flow_|camp_|wa_)'
          AND c.provider = 'uazapi' AND c.status = 'connected' AND c.uazapi_url IS NOT NULL AND c.uazapi_token IS NOT NULL
          AND (m.media_url ~* '^https?://([a-z0-9-]+\\.)*uazapi\\.com/'
               OR (m.media_url LIKE 'http%' AND split_part(m.media_url, '/', 3) = split_part(regexp_replace(c.uazapi_url, '^https?://', ''), '/', 1))
               OR (m.media_url IS NULL AND m.media_status IN ('failed', 'pending')))
          AND COALESCE(m.media_attempts, 0) < ${MAX_ATTEMPTS}
          AND (m.media_checked_at IS NULL OR m.media_checked_at < NOW() - COALESCE(m.media_attempts, 0) * INTERVAL '1 hour')
        ORDER BY m.timestamp DESC
        LIMIT $2`,
      [MEDIA_TYPES, limit]
    );
    // Um por vez, para não disputar memória e banco com o atendimento
    for (const m of rows) {
      await query(`UPDATE chat_messages SET media_attempts = COALESCE(media_attempts, 0) + 1, media_checked_at = NOW() WHERE id = $1`, [m.id]);
      const r = await saveUazapiMedia({ connection: m, messageId: m.message_id, mimetype: m.media_mimetype, filename: filenameFromContent(m.content) });
      if (r.success) {
        await query(`UPDATE chat_messages SET media_url = $1, media_mimetype = COALESCE($2, media_mimetype), media_status = 'ready' WHERE id = $3`, [r.url, r.mimetype, m.id]);
        saved += 1;
      } else {
        await query(`UPDATE chat_messages SET media_status = 'failed' WHERE id = $1 AND media_url IS NULL`, [m.id]);
      }
    }
    if (rows.length) console.log(`[UAZAPI] anexos salvos: ${saved} de ${rows.length}`);
    return { checked: rows.length, saved };
  } finally {
    sweeping = false;
  }
}
