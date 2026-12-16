// Junta conversas duplicadas do MESMO contato que ficaram separadas por causa do
// formato do número: com/sem 55 e, no Brasil, com/sem o 9º dígito do celular.
// (Ex.: a Meta entrega respostas como 551199998888, enquanto campanhas/templates
// salvavam em 5511999998888.)
//
// Nada é apagado: as mensagens e demais registros vão para a conversa que fica,
// e a duplicada é arquivada com o remote_jid marcado para não ser mais encontrada.
import { pool, query } from '../db.js';

/** Chave do contato: para números BR, DDD + 8 últimos dígitos; outros países, o número inteiro. */
export function phoneKey(raw) {
  const digits = String(raw || '').split('@')[0].replace(/\D/g, '');
  if (digits.length < 8) return null;
  let national = null;
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) national = digits.slice(2);
  else if (digits.length === 10 || digits.length === 11) national = digits; // salvo sem o 55
  if (!national) return digits;
  // Só remove o 9 de celulares no formato antigo (9 + 6..9). Assim um fixo como
  // 11 3234-5678 nunca é confundido com o celular 11 9 3234-5678.
  if (national.length === 11 && national[2] === '9' && /[6-9]/.test(national[3])) {
    national = national.slice(0, 2) + national.slice(3);
  }
  return `br:${national}`;
}

async function conversationIdColumns() {
  const r = await query(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'conversation_id' AND table_name <> 'conversations'`
  );
  return r.rows.map((x) => x.table_name);
}

/** Lista os grupos de conversas duplicadas nas conexões informadas. */
export async function findPhoneDuplicates(connectionIds) {
  if (!connectionIds?.length) return [];
  const r = await query(
    `SELECT c.id, c.connection_id, c.remote_jid, c.contact_phone, c.contact_name, c.last_message_at,
            (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id)::int AS messages
       FROM conversations c
      WHERE c.connection_id = ANY($1)
        AND COALESCE(c.is_group, false) = false
        AND COALESCE(c.remote_jid, '') NOT LIKE '%@g.us'
        AND COALESCE(c.remote_jid, '') NOT LIKE '%#merged:%'`,
    [connectionIds]
  );

  const groups = new Map();
  for (const row of r.rows) {
    const jid = String(row.remote_jid || '');
    // @lid não tem telefone no identificador: usa só o contact_phone
    const source = jid.includes('@lid') ? row.contact_phone : (row.contact_phone || jid);
    const key = phoneKey(source);
    if (!key) continue;
    const k = `${row.connection_id}|${key}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  }

  const out = [];
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    // Fica a conversa com a mensagem mais recente (é onde as respostas estão chegando)
    rows.sort((a, b) => new Date(b.last_message_at || 0) - new Date(a.last_message_at || 0));
    const [keep, ...merge] = rows;
    out.push({
      contact_name: keep.contact_name,
      keep: { id: keep.id, phone: keep.contact_phone || keep.remote_jid, messages: keep.messages },
      merge: merge.map((m) => ({ id: m.id, phone: m.contact_phone || m.remote_jid, messages: m.messages })),
    });
  }
  return out;
}

/** Junta um grupo numa transação. Retorna quantas mensagens foram movidas. */
async function mergeGroup(group, tables) {
  const client = await pool.connect();
  let moved = 0;
  try {
    await client.query('BEGIN');
    for (const dup of group.merge) {
      for (const table of tables) {
        await client.query('SAVEPOINT mv');
        try {
          const res = await client.query(
            `UPDATE "${table}" SET conversation_id = $1 WHERE conversation_id = $2`,
            [group.keep.id, dup.id]
          );
          if (table === 'chat_messages') moved += res.rowCount;
          await client.query('RELEASE SAVEPOINT mv');
        } catch (e) {
          // Ex.: tag já existente na conversa que fica (chave única) — mantém na arquivada.
          await client.query('ROLLBACK TO SAVEPOINT mv');
          console.warn(`[merge-duplicates] ${table}: ${e.message} (conversa ${dup.id})`);
        }
      }
      await client.query(
        `UPDATE conversations
            SET is_archived = true,
                remote_jid = COALESCE(remote_jid, '') || '#merged:' || $2,
                contact_phone = NULL,
                unread_count = 0,
                updated_at = NOW()
          WHERE id = $1`,
        [dup.id, group.keep.id]
      );
    }
    await client.query(
      `UPDATE conversations
          SET last_message_at = COALESCE((SELECT MAX(timestamp) FROM chat_messages WHERE conversation_id = $1), last_message_at),
              updated_at = NOW()
        WHERE id = $1`,
      [group.keep.id]
    );
    await client.query('COMMIT');
    return moved;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function mergePhoneDuplicates(connectionIds) {
  const groups = await findPhoneDuplicates(connectionIds);
  const tables = await conversationIdColumns();
  let merged = 0;
  let messagesMoved = 0;
  const errors = [];
  for (const g of groups) {
    try {
      messagesMoved += await mergeGroup(g, tables);
      merged += g.merge.length;
    } catch (e) {
      errors.push({ contact: g.contact_name, error: e.message });
      console.error('[merge-duplicates] falha ao juntar', g.keep.id, e.message);
    }
  }
  return { groups: groups.length, merged, messages_moved: messagesMoved, errors };
}
