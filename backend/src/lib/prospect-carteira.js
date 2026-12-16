import { query } from '../db.js';

// Situações da carteira (antes de virar negociação)
export const PROSPECT_STATUSES = ['novo', 'em_contato', 'respondeu', 'qualificado', 'sem_interesse', 'sem_resposta', 'convertido'];
// Situações em que o SDR ainda está trabalhando o contato
export const ACTIVE_STATUSES = ['novo', 'em_contato', 'respondeu', 'qualificado'];

export const STATUS_LABELS = {
  novo: 'Novo',
  em_contato: 'Em contato',
  respondeu: 'Respondeu',
  qualificado: 'Qualificado',
  sem_interesse: 'Sem interesse',
  sem_resposta: 'Sem resposta',
  convertido: 'Virou negociação',
};

export const CHANNEL_LABELS = {
  whatsapp: 'WhatsApp',
  call: 'Ligação',
  email: 'E-mail',
  meeting: 'Reunião',
  other: 'Outro',
};

export const OUTCOME_LABELS = {
  sem_resposta: 'Não respondeu',
  respondeu: 'Respondeu',
  interessado: 'Interessado',
  sem_interesse: 'Sem interesse',
  outro: 'Outro',
};

/**
 * Chave de telefone para casar o prospect com a conversa do WhatsApp:
 * no Brasil usa DDD + 8 últimos dígitos, assim o nono dígito não atrapalha.
 */
export const phoneKeySql = (expr) =>
  `(CASE WHEN left(regexp_replace(COALESCE(${expr}, ''), '\\D', '', 'g'), 2) = '55'
          AND length(regexp_replace(COALESCE(${expr}, ''), '\\D', '', 'g')) IN (12, 13)
     THEN substring(regexp_replace(COALESCE(${expr}, ''), '\\D', '', 'g') from 3 for 2)
          || right(regexp_replace(COALESCE(${expr}, ''), '\\D', '', 'g'), 8)
     ELSE regexp_replace(COALESCE(${expr}, ''), '\\D', '', 'g') END)`;

/** A carteira "Geral" da organização (criada na primeira vez). */
export async function ensureDefaultCarteira(orgId) {
  const r = await query(`SELECT id FROM crm_carteiras WHERE organization_id = $1 AND is_default LIMIT 1`, [orgId]);
  if (r.rows[0]) return r.rows[0].id;
  await query(
    `INSERT INTO crm_carteiras (organization_id, name, is_default) VALUES ($1, 'Geral', true) ON CONFLICT DO NOTHING`,
    [orgId]
  );
  const again = await query(`SELECT id FROM crm_carteiras WHERE organization_id = $1 AND is_default LIMIT 1`, [orgId]);
  return again.rows[0].id;
}

/** Carteira escolhida ao cadastrar: vazia = Geral; de outra organização = undefined. */
export async function resolveCarteira(org, carteiraId) {
  if (!carteiraId) return ensureDefaultCarteira(org.organization_id);
  if (!/^[0-9a-f-]{36}$/i.test(carteiraId)) return undefined;
  const r = await query(`SELECT id FROM crm_carteiras WHERE id = $1 AND organization_id = $2`, [carteiraId, org.organization_id]);
  return r.rows[0]?.id;
}

export async function logProspectActivity({ organizationId, prospectId, userId = null, type, channel = null, outcome = null, fromValue = null, toValue = null, notes = null, createdAt = null }) {
  await query(
    `INSERT INTO crm_prospect_activities
       (organization_id, prospect_id, user_id, type, channel, outcome, from_value, to_value, notes, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, NOW()))`,
    [organizationId, prospectId, userId, type, channel, outcome, fromValue, toValue, notes, createdAt]
  );
}

export const CADENCE_STOP_REASONS = {
  replied: 'o contato respondeu',
  manual: 'parada manualmente',
  status: 'a situação do contato mudou',
  converted: 'virou negociação',
  replaced: 'entrou em outra cadência',
  send_failed: 'erro ao enviar',
  closed: 'o contato foi encerrado',
};

/** Para a cadência ativa do prospect, se houver. Devolve quantas parou. */
export async function stopProspectCadence({ organizationId, prospectId, reason, userId = null }) {
  const stopped = await query(
    `UPDATE nurturing_enrollments e
     SET status = 'exited', pause_reason = $3, next_step_at = NULL, updated_at = NOW()
     FROM nurturing_sequences s
     WHERE e.prospect_id = $1 AND e.organization_id = $2 AND e.status IN ('active', 'paused')
       AND s.id = e.sequence_id
     RETURNING s.name`,
    [prospectId, organizationId, reason]
  );
  for (const row of stopped.rows) {
    await logProspectActivity({
      organizationId, prospectId, userId, type: 'cadence', toValue: row.name,
      notes: `Cadência "${row.name}" parada: ${CADENCE_STOP_REASONS[reason] || reason}`,
    });
  }
  return stopped.rows.length;
}

const lastSync = new Map();

/**
 * Olha as conversas do WhatsApp da organização e atualiza a carteira:
 * mensagem nossa depois do último contato conta como tentativa, e
 * mensagem do contato depois disso marca "Respondeu".
 * Roda no máximo uma vez por minuto por organização.
 */
export async function syncProspectConversations(organizationId, { force = false } = {}) {
  const now = Date.now();
  if (!force && now - (lastSync.get(organizationId) || 0) < 60000) return { updated: 0 };
  lastSync.set(organizationId, now);

  const found = await query(
    `WITH p AS (
       SELECT id, status, created_at, last_contact_at, last_reply_at, ${phoneKeySql('phone')} AS k
       FROM crm_prospects
       WHERE organization_id = $1
         AND status IN ('novo', 'em_contato', 'respondeu', 'qualificado', 'sem_resposta')
     ),
     conv AS (
       SELECT c.id, ${phoneKeySql("COALESCE(c.contact_phone, split_part(c.remote_jid, '@', 1))")} AS k
       FROM conversations c
       JOIN connections cn ON cn.id = c.connection_id
       WHERE cn.organization_id = $1
         AND COALESCE(c.is_group, false) = false
         AND c.remote_jid NOT LIKE '%@g.us'
         AND c.last_message_at > NOW() - INTERVAL '180 days'
     ),
     m AS (
       SELECT conv.k,
              MAX(cm.timestamp) FILTER (WHERE cm.from_me = false) AS last_in,
              MAX(cm.timestamp) FILTER (WHERE cm.from_me = true) AS last_out
       FROM conv
       JOIN chat_messages cm ON cm.conversation_id = conv.id
       WHERE conv.k IN (SELECT k FROM p WHERE length(k) >= 8)
         AND cm.timestamp > NOW() - INTERVAL '180 days'
       GROUP BY conv.k
     )
     SELECT p.id, p.status, p.created_at, p.last_contact_at, p.last_reply_at, m.last_in, m.last_out
     FROM p JOIN m ON m.k = p.k
     WHERE (m.last_out > COALESCE(p.last_contact_at, p.created_at))
        OR (m.last_in > GREATEST(COALESCE(p.last_reply_at, p.created_at), p.created_at))`,
    [organizationId]
  );

  let updated = 0;
  for (const row of found.rows) {
    const createdAt = new Date(row.created_at);
    const lastContact = row.last_contact_at ? new Date(row.last_contact_at) : null;
    const lastReply = row.last_reply_at ? new Date(row.last_reply_at) : null;
    const lastOut = row.last_out ? new Date(row.last_out) : null;
    const lastIn = row.last_in ? new Date(row.last_in) : null;
    let status = row.status;
    let attemptsInc = 0;
    let newContact = null;
    let newReply = null;

    // Envio da cadência já registrado: o eco da mesma mensagem não conta de novo
    const sameAsRegistered = lastContact && lastOut && lastOut - lastContact < 120000;
    if (lastOut && lastOut > (lastContact || createdAt) && sameAsRegistered) {
      newContact = lastOut;
    } else if (lastOut && lastOut > (lastContact || createdAt)) {
      newContact = lastOut;
      if (['novo', 'em_contato', 'sem_resposta'].includes(status)) {
        attemptsInc = 1;
        if (status === 'novo') status = 'em_contato';
      }
      await logProspectActivity({
        organizationId, prospectId: row.id, type: 'contact', channel: 'whatsapp',
        notes: 'Mensagem enviada pelo WhatsApp', createdAt: lastOut,
      });
    }

    if (lastIn && lastIn > createdAt && lastIn > (lastReply || createdAt)) {
      newReply = lastIn;
      if (['novo', 'em_contato', 'sem_resposta'].includes(status)) status = 'respondeu';
      await logProspectActivity({
        organizationId, prospectId: row.id, type: 'reply', channel: 'whatsapp',
        notes: 'O contato respondeu no WhatsApp', createdAt: lastIn,
      });
    }

    await query(
      `UPDATE crm_prospects SET
         last_contact_at = COALESCE($2, last_contact_at),
         last_reply_at = COALESCE($3, last_reply_at),
         attempts = attempts + $4,
         status_changed_at = CASE WHEN status <> $5 THEN NOW() ELSE status_changed_at END,
         status = $5,
         updated_at = NOW()
       WHERE id = $1`,
      [row.id, newContact, newReply, attemptsInc, status]
    );
    if (status !== row.status) {
      await logProspectActivity({
        organizationId, prospectId: row.id, type: 'status_change',
        fromValue: row.status, toValue: status, notes: 'Atualizado pela conversa do WhatsApp',
      });
    }
    if (newReply) {
      await stopProspectCadence({ organizationId, prospectId: row.id, reason: 'replied' });
    }
    updated++;
  }
  return { updated };
}

function formatDateBR(d) {
  return new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Marca o prospect como convertido e leva o histórico da prospecção
 * para a negociação como uma nota.
 */
export async function carryProspectToDeal({ organizationId, prospect, dealId, userId }) {
  const acts = await query(
    `SELECT a.*, u.name AS user_name
     FROM crm_prospect_activities a
     LEFT JOIN users u ON u.id = a.user_id
     WHERE a.prospect_id = $1
     ORDER BY a.created_at ASC`,
    [prospect.id]
  );

  const lines = [`🎯 Histórico da prospecção`];
  const summary = [`Tentativas de contato: ${prospect.attempts || 0}`];
  if (prospect.temperature) summary.push(`Temperatura: ${prospect.temperature}`);
  if (prospect.source) summary.push(`Origem: ${prospect.source}`);
  lines.push(summary.join(' · '));

  const relevant = acts.rows.filter((a) => a.type !== 'status_change' || a.notes);
  for (const a of relevant.slice(-30)) {
    const parts = [formatDateBR(a.created_at)];
    if (a.user_name) parts.push(a.user_name);
    if (a.type === 'contact') parts.push(`${CHANNEL_LABELS[a.channel] || 'Contato'}${a.outcome ? ` – ${OUTCOME_LABELS[a.outcome] || a.outcome}` : ''}`);
    else if (a.type === 'reply') parts.push('Respondeu');
    else if (a.type === 'note') parts.push('Nota');
    else if (a.type === 'status_change') parts.push(`${STATUS_LABELS[a.from_value] || a.from_value} → ${STATUS_LABELS[a.to_value] || a.to_value}`);
    else if (a.type === 'assigned') parts.push(`Responsável: ${a.to_value || 'ninguém'}`);
    else if (a.type === 'cadence') parts.push('Cadência');
    else continue;
    lines.push(`• ${parts.join(' · ')}${a.notes ? `: ${a.notes}` : ''}`);
  }
  if (relevant.length > 30) lines.splice(2, 0, `(mostrando os 30 registros mais recentes de ${relevant.length})`);

  if (relevant.length > 0 || prospect.attempts > 0) {
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, notes) VALUES ($1, $2, 'note', $3)`,
      [dealId, userId, lines.join('\n')]
    );
  }

  await stopProspectCadence({ organizationId, prospectId: prospect.id, reason: 'converted', userId });
  await query(
    `UPDATE crm_prospects
     SET converted_at = NOW(), converted_deal_id = $1, status = 'convertido',
         status_changed_at = NOW(), next_action_at = NULL, updated_at = NOW()
     WHERE id = $2`,
    [dealId, prospect.id]
  );
  await logProspectActivity({
    organizationId, prospectId: prospect.id, userId, type: 'converted',
    fromValue: prospect.status, toValue: 'convertido', notes: 'Virou negociação',
  });
}
