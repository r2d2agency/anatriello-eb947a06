import { query } from '../db.js';
import { logProspectActivity, stopProspectCadence, syncProspectConversations } from './prospect-carteira.js';

// Cadência da carteira: sequência de mensagens que para quando o contato responde.

// Janela de envio (horário de Brasília, sem horário de verão): seg a sex, 8h às 18h
const SP_OFFSET_MS = 3 * 3600e3;
const WINDOW_START_HOUR = 8;
const WINDOW_END_HOUR = 18;
// Espera depois da última mensagem antes de marcar "Sem resposta"
export const FINAL_WAIT_DAYS = 2;
// Falhas de envio seguidas antes de parar a cadência
export const MAX_SEND_FAILURES = 3;
// Relógio da cadência (substituível nos testes)
export const cadenceClock = { now: () => new Date() };

/** Primeira data dentro da janela de envio a partir de `date`. */
export function adjustToBusinessWindow(date) {
  const local = new Date(date.getTime() - SP_OFFSET_MS); // componentes UTC = horário de Brasília
  const setStart = () => local.setUTCHours(WINDOW_START_HOUR, 0, 0, 0);
  if (local.getUTCHours() >= WINDOW_END_HOUR) {
    local.setUTCDate(local.getUTCDate() + 1);
    setStart();
  } else if (local.getUTCHours() < WINDOW_START_HOUR) {
    setStart();
  }
  while (local.getUTCDay() === 0 || local.getUTCDay() === 6) {
    local.setUTCDate(local.getUTCDate() + 1);
    setStart();
  }
  return new Date(local.getTime() + SP_OFFSET_MS);
}

export function isInsideBusinessWindow(date = cadenceClock.now()) {
  return adjustToBusinessWindow(date).getTime() === date.getTime();
}

export function addDelay(from, value, unit) {
  const ms = unit === 'minutes' ? 60e3 : unit === 'hours' ? 3600e3 : 86400e3;
  return new Date(from.getTime() + (Number(value) || 0) * ms);
}

export function nextCadenceTime(value, unit, from = cadenceClock.now()) {
  return adjustToBusinessWindow(addDelay(from, value, unit));
}

/** Sequências que podem ser usadas na carteira (ativas, com mensagem de WhatsApp) e conexões. */
export async function getCadenceOptions(organizationId) {
  const sequences = await query(
    `SELECT s.id, s.name, s.description,
            COUNT(st.id)::int AS steps,
            COUNT(st.id) FILTER (WHERE st.channel = 'whatsapp')::int AS whatsapp_steps,
            (SELECT COUNT(*)::int FROM nurturing_enrollments e WHERE e.sequence_id = s.id AND e.prospect_id IS NOT NULL AND e.status = 'active') AS active_prospects
     FROM nurturing_sequences s
     LEFT JOIN nurturing_sequence_steps st ON st.sequence_id = s.id
     WHERE s.organization_id = $1 AND s.is_active = true
     GROUP BY s.id
     HAVING COUNT(st.id) FILTER (WHERE st.channel = 'whatsapp') > 0
     ORDER BY s.name`,
    [organizationId]
  );
  const steps = await query(
    `SELECT st.sequence_id, st.step_order, st.delay_value, st.delay_unit, st.channel, LEFT(st.whatsapp_content, 140) AS preview,
            (st.meta_template->>'name') AS template_name
     FROM nurturing_sequence_steps st
     JOIN nurturing_sequences s ON s.id = st.sequence_id
     WHERE s.organization_id = $1 AND s.is_active = true
     ORDER BY st.sequence_id, st.step_order`,
    [organizationId]
  );
  const connections = await query(
    `SELECT id, name, provider, status
     FROM connections
     WHERE organization_id = $1
     ORDER BY (status = 'connected') DESC, name`,
    [organizationId]
  );
  return {
    sequences: sequences.rows.map((s) => ({ ...s, step_list: steps.rows.filter((x) => x.sequence_id === s.id) })),
    connections: connections.rows,
  };
}

/** Coloca prospects numa cadência. Quem já está em outra cadência troca para esta. */
export async function enrollProspects({ organizationId, userId, sequenceId, connectionId, prospects }) {
  const seq = await query(
    `SELECT id, name FROM nurturing_sequences WHERE id = $1 AND organization_id = $2 AND is_active = true`,
    [sequenceId, organizationId]
  );
  if (!seq.rows[0]) return { error: 'Cadência não encontrada ou desativada' };
  const first = await query(
    `SELECT delay_value, delay_unit FROM nurturing_sequence_steps WHERE sequence_id = $1 ORDER BY step_order ASC LIMIT 1`,
    [sequenceId]
  );
  if (!first.rows[0]) return { error: 'A cadência não tem mensagens' };
  const wa = await query(
    `SELECT 1 FROM nurturing_sequence_steps WHERE sequence_id = $1 AND channel = 'whatsapp' LIMIT 1`,
    [sequenceId]
  );
  if (!wa.rows[0]) return { error: 'A cadência precisa ter pelo menos uma mensagem de WhatsApp' };
  if (connectionId) {
    const conn = await query(`SELECT provider FROM connections WHERE id = $1 AND organization_id = $2`, [connectionId, organizationId]);
    if (!conn.rows[0]) return { error: 'Conexão não encontrada' };
    // Número da API oficial: toda mensagem de WhatsApp precisa de template aprovado
    if (String(conn.rows[0].provider || '').toLowerCase() === 'meta') {
      const missing = await query(
        `SELECT step_order FROM nurturing_sequence_steps
         WHERE sequence_id = $1 AND channel = 'whatsapp' AND (meta_template IS NULL OR meta_template->>'name' IS NULL)
         ORDER BY step_order`,
        [sequenceId]
      );
      if (missing.rows.length > 0) {
        return { error: `Número da API oficial só envia template aprovado. Escolha um template na mensagem ${missing.rows.map((r) => r.step_order).join(', ')} da sequência.` };
      }
    }
  }

  const firstAt = nextCadenceTime(first.rows[0].delay_value, first.rows[0].delay_unit);
  let enrolled = 0;
  const skipped = [];
  for (const p of prospects) {
    if (!['novo', 'em_contato', 'sem_resposta'].includes(p.status)) {
      skipped.push({ id: p.id, name: p.name, reason: 'situação não permite cadência' });
      continue;
    }
    await stopProspectCadence({ organizationId, prospectId: p.id, reason: 'replaced', userId });
    await query(
      `INSERT INTO nurturing_enrollments
         (sequence_id, organization_id, contact_phone, contact_email, contact_name, current_step, status,
          next_step_at, variables, prospect_id, connection_id, enrolled_by)
       VALUES ($1, $2, $3, $4, $5, 0, 'active', $6, $7, $8, $9, $10)`,
      [
        sequenceId, organizationId, p.phone, p.email || null, p.name, firstAt.toISOString(),
        JSON.stringify({ empresa: p.company_name || '', origem: p.source || '', cidade: p.city || '' }),
        p.id, connectionId || null, userId,
      ]
    );
    // Quem estava "Sem resposta" volta a ser trabalhado
    if (p.status === 'sem_resposta') {
      await query(`UPDATE crm_prospects SET status = 'em_contato', status_changed_at = NOW(), updated_at = NOW() WHERE id = $1`, [p.id]);
      await logProspectActivity({ organizationId, prospectId: p.id, userId, type: 'status_change', fromValue: 'sem_resposta', toValue: 'em_contato' });
    }
    if (!p.responsible_user_id) {
      await query(`UPDATE crm_prospects SET responsible_user_id = $2 WHERE id = $1 AND responsible_user_id IS NULL`, [p.id, userId]);
    }
    await logProspectActivity({
      organizationId, prospectId: p.id, userId, type: 'cadence', toValue: seq.rows[0].name,
      notes: `Entrou na cadência "${seq.rows[0].name}"`,
    });
    enrolled++;
  }
  if (enrolled > 0) {
    await query(`UPDATE nurturing_sequences SET contacts_enrolled = contacts_enrolled + $2, updated_at = NOW() WHERE id = $1`, [sequenceId, enrolled]);
  }
  return { enrolled, skipped, first_send_at: firstAt.toISOString() };
}

/**
 * Antes de enviar um passo da cadência de um prospect.
 * Devolve { proceed: true, prospect } ou { proceed: false } quando já tratou o caso.
 */
export async function beforeProspectStep(enrollment) {
  await syncProspectConversations(enrollment.organization_id).catch(() => {});
  const r = await query(
    `SELECT id, status, last_reply_at, name, phone FROM crm_prospects WHERE id = $1`,
    [enrollment.prospect_id]
  );
  const p = r.rows[0];
  if (!p) {
    await query(`UPDATE nurturing_enrollments SET status = 'exited', pause_reason = 'closed', next_step_at = NULL, updated_at = NOW() WHERE id = $1`, [enrollment.id]);
    return { proceed: false };
  }
  const enrolledAt = new Date(enrollment.enrolled_at);
  if (p.last_reply_at && new Date(p.last_reply_at) > enrolledAt) {
    await stopProspectCadence({ organizationId: enrollment.organization_id, prospectId: p.id, reason: 'replied' });
    return { proceed: false };
  }
  if (!['novo', 'em_contato', 'sem_resposta'].includes(p.status)) {
    await stopProspectCadence({
      organizationId: enrollment.organization_id, prospectId: p.id,
      reason: p.status === 'convertido' ? 'converted' : 'status',
    });
    return { proceed: false };
  }
  const now = cadenceClock.now();
  if (!isInsideBusinessWindow(now)) {
    await query(`UPDATE nurturing_enrollments SET next_step_at = $2, updated_at = NOW() WHERE id = $1`, [enrollment.id, adjustToBusinessWindow(now)]);
    return { proceed: false };
  }
  return { proceed: true, prospect: p };
}

/** Depois de enviar um passo: conta a tentativa na carteira. */
export async function afterProspectStepSent(enrollment, step, sequenceName, content) {
  await query(
    `UPDATE crm_prospects SET
       attempts = attempts + 1,
       last_contact_at = NOW(),
       status_changed_at = CASE WHEN status IN ('novo', 'sem_resposta') THEN NOW() ELSE status_changed_at END,
       status = CASE WHEN status IN ('novo', 'sem_resposta') THEN 'em_contato' ELSE status END,
       updated_at = NOW()
     WHERE id = $1`,
    [enrollment.prospect_id]
  );
  const text = (content || '').replace(/\s+/g, ' ').trim();
  await logProspectActivity({
    organizationId: enrollment.organization_id, prospectId: enrollment.prospect_id, type: 'contact', channel: step.channel,
    notes: `Cadência "${sequenceName}", mensagem ${step.step_order}${text ? `: ${text.length > 160 ? `${text.slice(0, 160)}…` : text}` : ''}`,
  });
}

/** Cadência terminou sem resposta: marca "Sem resposta". */
export async function finishProspectCadence(enrollment, sequenceName) {
  const r = await query(
    `UPDATE crm_prospects SET status = 'sem_resposta', status_changed_at = NOW(), next_action_at = NULL, updated_at = NOW()
     WHERE id = $1 AND status IN ('novo', 'em_contato')
     RETURNING id`,
    [enrollment.prospect_id]
  );
  await logProspectActivity({
    organizationId: enrollment.organization_id, prospectId: enrollment.prospect_id, type: 'cadence', toValue: sequenceName,
    notes: `Cadência "${sequenceName}" terminou sem resposta`,
  });
  if (r.rows[0]) {
    await logProspectActivity({
      organizationId: enrollment.organization_id, prospectId: enrollment.prospect_id, type: 'status_change',
      fromValue: 'em_contato', toValue: 'sem_resposta',
    });
  }
}

/** Falhou o envio: tenta de novo em 1h; depois de algumas falhas, para e avisa o SDR. */
export async function handleProspectSendFailure(enrollment, error) {
  const fails = await query(
    `SELECT COUNT(*)::int AS n FROM nurturing_step_logs WHERE enrollment_id = $1 AND status = 'failed'`,
    [enrollment.id]
  );
  if (fails.rows[0].n >= MAX_SEND_FAILURES) {
    await stopProspectCadence({ organizationId: enrollment.organization_id, prospectId: enrollment.prospect_id, reason: 'send_failed' });
    await query(
      `UPDATE crm_prospects SET next_action_at = NOW(), next_action_note = $2, updated_at = NOW() WHERE id = $1`,
      [enrollment.prospect_id, `A cadência parou por erro ao enviar: ${String(error || '').slice(0, 200)}`]
    );
    return;
  }
  await query(
    `UPDATE nurturing_enrollments SET next_step_at = $2, updated_at = NOW() WHERE id = $1`,
    [enrollment.id, adjustToBusinessWindow(new Date(cadenceClock.now().getTime() + 3600e3))]
  );
}
