// Localização de conversas a partir do telefone do contato do card.
import { query } from '../db.js';

/** Formas em que o mesmo número BR pode estar salvo: com/sem 55 e com/sem o 9º dígito. */
export function phoneVariants(phone) {
  const digits = String(phone || '').split('@')[0].replace(/\D/g, '');
  if (!digits) return [];
  const national = digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  const nationals = [national];
  if (national.length === 11 && national[2] === '9') nationals.push(national.slice(0, 2) + national.slice(3));
  if (national.length === 10) nationals.push(`${national.slice(0, 2)}9${national.slice(2)}`);
  return [...new Set([digits, ...nationals, ...nationals.map((n) => `55${n}`)])];
}

/** Reaproveita a conversa existente do contato nesta conexão ou cria uma nova. */
export async function ensureContactConversation(connectionId, phone, name) {
  const variants = phoneVariants(phone);
  if (variants.length === 0) return null;

  const existing = await query(
    `SELECT id FROM conversations
      WHERE connection_id = $1
        AND COALESCE(is_group, false) = false
        AND (remote_jid = ANY($2::text[]) OR contact_phone = ANY($3::text[]))
      ORDER BY last_message_at DESC NULLS LAST
      LIMIT 1`,
    [connectionId, variants.map((v) => `${v}@s.whatsapp.net`), variants]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const digits = variants[0];
  const jidPhone = digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
  const created = await query(
    `INSERT INTO conversations
       (connection_id, remote_jid, contact_name, contact_phone, last_message_at, updated_at, attendance_status)
     VALUES ($1, $2, $3, $4, NOW(), NOW(), 'attending')
     RETURNING id`,
    [connectionId, `${jidPhone}@s.whatsapp.net`, name || digits, digits]
  );
  return created.rows[0].id;
}

/** Id da primeira mensagem recebida do contato depois de `since`, em qualquer conexão da organização. */
export async function findReplySince(organizationId, phone, since) {
  const variants = phoneVariants(phone);
  if (variants.length === 0) return null;
  const result = await query(
    `SELECT cm.id
       FROM conversations c
       JOIN connections conn ON conn.id = c.connection_id
       JOIN chat_messages cm ON cm.conversation_id = c.id
      WHERE conn.organization_id = $1
        AND COALESCE(c.is_group, false) = false
        AND (c.remote_jid = ANY($2::text[]) OR c.contact_phone = ANY($3::text[]))
        AND cm.from_me = false
        AND cm.timestamp > $4
      LIMIT 1`,
    [organizationId, variants.map((v) => `${v}@s.whatsapp.net`), variants, since]
  );
  return result.rows[0]?.id || null;
}
