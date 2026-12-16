import { pool, query } from './db.js';
import { logInfo, logError } from './logger.js';
import { emitLeadEvent, processPendingLeadEvents } from './lib/event-bus.js';
import { sendStageWelcomeMessage } from './lib/crm-welcome-message.js';
import { runCardActions, applyRule, logAutomation } from './lib/crm-card-actions.js';
import { pickConditionRule } from './lib/crm-condition-rules.js';
import { assignOwner } from './lib/crm-owner-assignment.js';
import { runStageNotifications } from './lib/crm-notifications.js';
import { ensureContactConversation, findReplySince } from './lib/crm-conversation.js';
import { executeFlow } from './lib/flow-executor.js';

let schemaPromise = null;

/**
 * Prepara crm_deal_automations. Na primeira execução (quando next_attempt_at ainda
 * não existe) cancela a fila antiga: ela ficou parada por erro e, se fosse
 * processada agora, enviaria WhatsApp atrasado para vários clientes de uma vez.
 */
function ensureAutomationSchema() {
  if (!schemaPromise) {
    schemaPromise = query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_attribute
           WHERE attrelid = 'crm_deal_automations'::regclass
             AND attname = 'next_attempt_at' AND NOT attisdropped
        ) THEN
          -- impedia registrar o mesmo status duas vezes para o mesmo card/etapa
          ALTER TABLE crm_deal_automations
            DROP CONSTRAINT IF EXISTS crm_deal_automations_deal_id_stage_id_status_key;
          ALTER TABLE crm_deal_automations ADD COLUMN next_attempt_at TIMESTAMP WITH TIME ZONE;
          UPDATE crm_deal_automations SET status = 'cancelled', updated_at = NOW()
           WHERE status IN ('pending', 'flow_sent', 'waiting');
        END IF;
      END $$;
    `).catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

// Registra a falha do fluxo uma única vez por motivo: o agendador tenta de novo
// a cada 2 minutos e encheria o log com a mesma linha.
async function logFlowFailure(automation, error) {
  try {
    const already = await query(
      `SELECT 1 FROM crm_automation_logs
        WHERE deal_automation_id = $1 AND action = 'flow_failed' AND details->>'error' = $2
        LIMIT 1`,
      [automation.id, error]
    );
    if (already.rows[0]) return;
  } catch (e) {
    logError('[CRM-Auto] falha ao consultar log', e);
    return;
  }
  await logAutomation(automation.deal_id, 'flow_failed', {
    stage_id: automation.stage_id,
    flow_id: automation.flow_id,
    error,
  }, automation.id);
}

// Execute flow for a deal automation
// Helper: Get next business day/time respecting schedule
function getNextBusinessDateTime(scheduleDays, startTime, endTime) {
  const now = new Date();
  // Convert to São Paulo timezone
  const spNow = new Date(now.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const toRealTime = (spDate) => new Date(spDate.getTime() + (now.getTime() - spNow.getTime()));
  const currentDay = spNow.getDay(); // 0=Sun, 1=Mon...
  const currentHour = spNow.getHours();
  const currentMinute = spNow.getMinutes();
  const currentTimeStr = `${String(currentHour).padStart(2, '0')}:${String(currentMinute).padStart(2, '0')}`;

  const days = scheduleDays || [1, 2, 3, 4, 5]; // Default Mon-Fri
  const start = startTime || '08:00';
  const end = endTime || '18:00';

  // Check if current time is within schedule
  if (days.includes(currentDay) && currentTimeStr >= start && currentTimeStr < end) {
    return null; // Can execute now
  }

  // Find next valid time
  for (let offset = 0; offset <= 7; offset++) {
    const checkDay = (currentDay + offset) % 7;
    if (days.includes(checkDay)) {
      if (offset === 0 && currentTimeStr < start) {
        // Today but before start time - schedule for start time today
        const scheduled = new Date(spNow);
        const [h, m] = start.split(':').map(Number);
        scheduled.setHours(h, m, 0, 0);
        return toRealTime(scheduled);
      }
      if (offset > 0) {
        // Future day - schedule for start time
        const scheduled = new Date(spNow);
        scheduled.setDate(scheduled.getDate() + offset);
        const [h, m] = start.split(':').map(Number);
        scheduled.setHours(h, m, 0, 0);
        return toRealTime(scheduled);
      }
    }
  }
  return null;
}

/**
 * Dispara um fluxo para o card. Retorna:
 *   { status: 'sent', sessionId }
 *   { status: 'deferred', until }            fora do horário ou sem conexão
 *   { status: 'failed' }                     motivo gravado no log da etapa
 * Não altera o status da automação; isso é responsabilidade de quem chama.
 */
async function executeFlowForDeal(automation, organizationId, { skipScheduleCheck = false, fireOutsideHours = false } = {}) {
  try {
    const scheduleConfig = skipScheduleCheck ? { rows: [] } : await query(
      `SELECT schedule_days, schedule_start_time, schedule_end_time, outside_hours_flow_id
       FROM crm_stage_automations WHERE id = $1`,
      [automation.automation_id]
    );

    if (scheduleConfig.rows[0]) {
      const cfg = scheduleConfig.rows[0];
      const scheduleDays = typeof cfg.schedule_days === 'string' ? JSON.parse(cfg.schedule_days) : cfg.schedule_days;
      const nextTime = getNextBusinessDateTime(scheduleDays, cfg.schedule_start_time, cfg.schedule_end_time);

      if (nextTime) {
        if (fireOutsideHours && cfg.outside_hours_flow_id) {
          // Marca antes de enviar: no máximo um aviso por card/etapa, mesmo se falhar
          const claim = await query(
            `UPDATE crm_deal_automations SET outside_hours_sent_at = NOW()
              WHERE id = $1 AND outside_hours_sent_at IS NULL RETURNING id`,
            [automation.id]
          );
          if (claim.rows[0]) {
            const result = await executeFlowForDeal(
              { ...automation, flow_id: cfg.outside_hours_flow_id },
              organizationId,
              { skipScheduleCheck: true }
            );
            if (result.status === 'sent') {
              await logAutomation(automation.deal_id, 'outside_hours_flow_triggered',
                { stage_id: automation.stage_id, flow_id: cfg.outside_hours_flow_id }, automation.id);
            }
          }
        }
        logInfo(`Automation ${automation.id} rescheduled to ${nextTime.toISOString()} (business hours)`);
        return { status: 'deferred', until: nextTime };
      }
    }

    // ============================================================
    // HIERARQUIA DE SELEÇÃO DE CONEXÃO (envio automático Kanban)
    // 1) Conexão do vendedor responsável (owner_id via connection_members)
    // 2) Conexão configurada no funil (crm_funnels.connection_id)
    // 3) Fallback: qualquer conexão ativa da organização
    // ------------------------------------------------------------
    // Logs sempre indicam qual estratégia foi usada e alertam quando
    // o vendedor responsável não tem conexão ativa vinculada.
    // ============================================================
    const dealOwnerResult = await query(
      `SELECT d.owner_id AS assigned_to, u.name as assigned_name
         FROM crm_deals d
         LEFT JOIN users u ON u.id = d.owner_id
        WHERE d.id = $1`,
      [automation.deal_id]
    );
    const assignedTo = dealOwnerResult.rows[0]?.assigned_to || null;
    const assignedName = dealOwnerResult.rows[0]?.assigned_name || null;

    let connectionResult = { rows: [] };
    let connectionSource = null;

    // 1) Conexão do vendedor responsável
    if (assignedTo) {
      // Busca a conexão do funil para usar como preferência (caso o vendedor também tenha acesso)
      const funnelConnRes = await query(
        `SELECT f.connection_id
           FROM crm_stages s
           JOIN crm_funnels f ON f.id = s.funnel_id
          WHERE s.id = $1`,
        [automation.stage_id]
      );
      const funnelConnectionId = funnelConnRes.rows[0]?.connection_id || null;

      // Prioridade ao escolher a conexão do vendedor:
      //   (a) Conexão padrão do vendedor (connection_members.is_default = true)
      //   (b) Conexão do funil, se o vendedor tiver acesso a ela
      //   (c) Qualquer conexão dele com can_send (mais antiga primeiro)
      connectionResult = await query(
        `SELECT c.*
              , cm.is_default
           FROM connections c
           JOIN connection_members cm ON cm.connection_id = c.id
          WHERE c.organization_id = $1
            AND cm.user_id = $2
            AND cm.can_send = true
            AND c.status = 'connected'
          ORDER BY cm.is_default DESC, (c.id = $3) DESC, cm.created_at ASC
          LIMIT 1`,
        [organizationId, assignedTo, funnelConnectionId]
      );
      if (connectionResult.rows[0]) {
        if (connectionResult.rows[0].is_default) {
          connectionSource = 'user_default';
        } else if (funnelConnectionId && connectionResult.rows[0].id === funnelConnectionId) {
          connectionSource = 'assigned_user_funnel_match';
        } else {
          connectionSource = 'assigned_user';
        }
      } else {
        logError(
          `[CRM-Auto] ⚠️ Vendedor responsável (${assignedName || assignedTo}) ` +
          `do deal ${automation.deal_id} não possui conexão ativa vinculada. ` +
          `Caindo para fallback (funil/organização).`
        );
      }
    } else {
      logInfo(`[CRM-Auto] Deal ${automation.deal_id} sem vendedor responsável — usando funil/organização.`);
    }

    // 2) Conexão do funil
    if (!connectionResult.rows[0]) {
      connectionResult = await query(
        `SELECT c.* FROM connections c
           JOIN crm_funnels f ON f.connection_id = c.id
           JOIN crm_stages s ON s.funnel_id = f.id
          WHERE s.id = $2 AND c.organization_id = $1 AND c.status = 'connected'
          LIMIT 1`,
        [organizationId, automation.stage_id]
      );
      if (connectionResult.rows[0]) {
        connectionSource = 'funnel_default';
      }
    }

    // 3) Qualquer conexão ativa da org
    if (!connectionResult.rows[0]) {
      connectionResult = await query(
        `SELECT * FROM connections
          WHERE organization_id = $1 AND status = 'connected'
          ORDER BY created_at DESC LIMIT 1`,
        [organizationId]
      );
      if (connectionResult.rows[0]) {
        connectionSource = 'org_fallback';
      }
    }

    if (!connectionResult.rows[0]) {
      logError(
        `[CRM-Auto] ❌ Nenhuma conexão ativa encontrada para org ${organizationId} ` +
        `(deal ${automation.deal_id}, vendedor=${assignedName || 'sem responsável'})`
      );
      await logFlowFailure(automation, 'Nenhuma conexão de WhatsApp ativa');
      return { status: 'deferred', until: new Date(Date.now() + 10 * 60 * 1000), noConnection: true };
    }

    const connection = connectionResult.rows[0];

    // Log de auditoria — qual conexão será usada e por qual motivo
    logInfo(
      `[CRM-Auto] ✅ Disparo deal=${automation.deal_id} ` +
      `vendedor=${assignedName || 'n/a'} (${assignedTo || 'sem assigned_to'}) ` +
      `→ conexão=${connection.name || connection.instance_name || connection.id} ` +
      `[id=${connection.id}] origem=${connectionSource}`
    );

    // Registrar no log da automação para auditoria via UI
    try {
      await query(
        `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
         VALUES ($1, $2, 'connection_selected', $3)`,
        [
          automation.id,
          automation.deal_id,
          JSON.stringify({
            connection_id: connection.id,
            connection_name: connection.name || connection.instance_name || null,
            source: connectionSource,
            assigned_to: assignedTo,
            assigned_name: assignedName,
            warning: ['funnel_default', 'org_fallback'].includes(connectionSource) && assignedTo
              ? 'Vendedor responsável sem conexão vinculada — usado fallback'
              : null,
          }),
        ]
      );
    } catch (logErr) {
      // Não bloqueia execução se o log falhar
      logError(`[CRM-Auto] Falha ao gravar log de seleção de conexão: ${logErr.message}`);
    }

    // Get flow data
    const flowResult = await query(
      `SELECT * FROM flows WHERE id = $1`,
      [automation.flow_id]
    );

    if (!flowResult.rows[0]) {
      logError(`Flow ${automation.flow_id} not found`);
      await logFlowFailure(automation, 'Fluxo não encontrado');
      return { status: 'failed' };
    }

    const flow = flowResult.rows[0];

    // Get contact data for variables
    const contactResult = await query(
      `SELECT c.name, c.phone, c.email
       FROM contacts c
       JOIN crm_deal_contacts dc ON dc.contact_id = c.id
       WHERE dc.deal_id = $1 AND dc.is_primary = true`,
      [automation.deal_id]
    );

    const contact = contactResult.rows[0] || {};

    // Get deal data for additional variables
    const dealResult = await query(
      `SELECT d.*, co.name as company_name, s.name as stage_name, f.name as funnel_name
       FROM crm_deals d
       LEFT JOIN crm_companies co ON co.id = d.company_id
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       LEFT JOIN crm_funnels f ON f.id = d.funnel_id
       WHERE d.id = $1`,
      [automation.deal_id]
    );

    const deal = dealResult.rows[0] || {};

    const conversationId = await ensureContactConversation(connection.id, automation.contact_phone, contact.name);

    if (!conversationId) {
      logError(`No conversation could be created for deal ${automation.deal_id}`);
      await logFlowFailure(automation, 'Card sem telefone de contato principal');
      return { status: 'failed' };
    }

    // Parse deal custom_fields and inject as variables
    let dealCustomFields = {};
    try {
      dealCustomFields = typeof deal.custom_fields === 'string'
        ? JSON.parse(deal.custom_fields || '{}')
        : (deal.custom_fields || {});
    } catch (e) {
      dealCustomFields = {};
    }

    // Create flow session with deal variables + custom fields
    const variables = {
      ...dealCustomFields,
      nome: contact.name || '',
      telefone: contact.phone || automation.contact_phone || '',
      email: contact.email || '',
      deal_title: deal.title || '',
      deal_value: deal.value || 0,
      deal_status: deal.status || '',
      deal_stage_id: deal.stage_id || '',
      deal_stage_name: deal.stage_name || '',
      deal_funnel_id: deal.funnel_id || '',
      deal_funnel_name: deal.funnel_name || '',
      deal_company_name: deal.company_name || '',
      deal_source: deal.source || '',
      deal_probability: deal.probability || 0,
      company_name: deal.company_name || '',
      // CRM specific
      deal_id: automation.deal_id,
      automation_id: automation.id,
      custom_fields: dealCustomFields,
    };

    const execution = await executeFlow(automation.flow_id, conversationId, 'start', variables);
    if (!execution?.success) {
      await logFlowFailure(automation, execution?.error || 'Falha ao executar o fluxo');
      return { status: 'failed' };
    }

    const sessionResult = await query(
      `SELECT id FROM flow_sessions
        WHERE conversation_id = $1 AND flow_id = $2
        ORDER BY started_at DESC LIMIT 1`,
      [conversationId, automation.flow_id]
    );

    // Log the action
    await query(
      `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
       VALUES ($1, $2, 'flow_triggered', $3)`,
      [automation.id, automation.deal_id, JSON.stringify({ 
        flow_id: automation.flow_id,
        flow_name: flow.name,
        contact_phone: automation.contact_phone
      })]
    );

    logInfo(`Flow ${flow.name} triggered for deal ${automation.deal_id}`);
    return { status: 'sent', sessionId: sessionResult.rows[0]?.id || null };
  } catch (error) {
    logError('Error executing flow for deal:', error);
    await logFlowFailure(automation, error.message);
    return { status: 'failed' };
  }
}

/**
 * Processa uma automação pendente. A reserva (pending → processing) garante que duas
 * execuções do agendador não enviem o mesmo fluxo. Falha é definitiva: o fluxo pode
 * ter enviado parte das mensagens e repetir duplicaria o envio.
 */
async function processPendingAutomation(automation) {
  const claim = await query(
    `UPDATE crm_deal_automations
        SET status = 'processing', flow_sent_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND status = 'pending' RETURNING id`,
    [automation.id]
  );
  if (!claim.rows[0]) return 'skipped';

  const result = await executeFlowForDeal(automation, automation.organization_id, { fireOutsideHours: true });

  if (result.status === 'sent') {
    // Os prazos contam a partir do envio, não da entrada na coluna
    await query(
      `UPDATE crm_deal_automations da
          SET status = 'flow_sent', flow_session_id = $2, updated_at = NOW(),
              wait_until = NOW() + COALESCE((SELECT wait_hours FROM crm_stage_automations WHERE id = da.automation_id), 24) * INTERVAL '1 hour',
              follow_up_due_at = (SELECT NOW() + follow_up_minutes * INTERVAL '1 minute'
                                    FROM crm_stage_automations
                                   WHERE id = da.automation_id AND follow_up_minutes > 0)
        WHERE da.id = $1 AND da.status = 'processing'`,
      [automation.id, result.sessionId]
    );
    return 'sent';
  }

  const tooOld = Date.now() - new Date(automation.created_at).getTime() > 24 * 3600 * 1000;
  if (result.status === 'deferred' && !(result.noConnection && tooOld)) {
    await query(
      `UPDATE crm_deal_automations
          SET status = 'pending', flow_sent_at = NULL, next_attempt_at = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'processing'`,
      [automation.id, result.until]
    );
    return 'deferred';
  }

  await query(
    `UPDATE crm_deal_automations SET status = 'failed', flow_sent_at = NULL, updated_at = NOW()
      WHERE id = $1 AND status = 'processing'`,
    [automation.id]
  );
  return 'failed';
}

/** Cancela automações de cards que já saíram da etapa ou foram encerrados. */
async function cancelStaleAutomations() {
  await query(
    `UPDATE crm_deal_automations da
        SET status = 'cancelled', updated_at = NOW()
       FROM crm_deals d
      WHERE d.id = da.deal_id
        AND da.status IN ('pending', 'flow_sent', 'waiting')
        AND (d.stage_id IS DISTINCT FROM da.stage_id
             OR d.status IN ('lost', 'paused')
             OR (d.status = 'won' AND da.status <> 'pending'))`
  );
}

/** Troca o responsável no "mover se não responder". Uma falha aqui não impede a movimentação. */
async function assignNoReplyOwner(owner, automation, organizationId) {
  if (!owner) return {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await assignOwner(client, {
      owner, dealId: automation.deal_id, stageId: automation.stage_id, ruleKey: 'no_reply', organizationId,
    });
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logError('[CRM-Auto] falha ao trocar o responsável', err);
    return { owner_warning: `Responsável não alterado: ${err.message}` };
  } finally {
    client.release();
  }
}

// Move deal to next stage (timeout) — now emits no_reply_timeout event
async function moveDealToNextStage(automation) {
  try {
    // Get automation config for next stage info (incl. new next_stage_on_timeout)
    const configResult = await query(
      `SELECT sa.*, s.funnel_id
       FROM crm_stage_automations sa
       JOIN crm_stages s ON s.id = sa.stage_id
       WHERE sa.stage_id = $1`,
      [automation.stage_id]
    );

    const config = configResult.rows[0];
    // Priority: explicit next_stage_on_timeout > automation's next_stage_id > fallback funnel
    let nextStageId =
      config?.next_stage_on_timeout || automation.next_stage_id || null;
    let nextFunnelId = null;

    if (!nextStageId && config?.fallback_funnel_id && config?.fallback_stage_id) {
      nextStageId = config.fallback_stage_id;
      nextFunnelId = config.fallback_funnel_id;
    }

    if (!nextStageId) {
      logInfo(`No next stage configured for deal ${automation.deal_id}, marking as completed`);
      await query(
        `UPDATE crm_deal_automations SET status = 'completed', updated_at = NOW() WHERE id = $1`,
        [automation.id]
      );
      return false;
    }

    // Look up org for the event bus
    const dealOrg = await query(
      `SELECT organization_id FROM crm_deals WHERE id = $1`,
      [automation.deal_id]
    );
    const organizationId = dealOrg.rows[0]?.organization_id;

    // Mark current automation as moved BEFORE the event so reactors don't double-fire
    const claim = await query(
      `UPDATE crm_deal_automations
       SET status = 'moved', moved_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status IN ('flow_sent', 'waiting') RETURNING id`,
      [automation.id]
    );
    if (!claim.rows[0]) return false;

    // Antes de mover: as mensagens da etapa de destino já saem pelo novo responsável
    const ownerResult = await assignNoReplyOwner(config?.no_reply_owner, automation, organizationId);

    await query(
      `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
       VALUES ($1, $2, 'timeout_move', $3)`,
      [automation.id, automation.deal_id, JSON.stringify({
        from_stage_id: automation.stage_id,
        to_stage_id: nextStageId,
        to_funnel_id: nextFunnelId,
        ...ownerResult,
      })]
    );

    // Emit no_reply_timeout — the event handler does the actual stage move
    // and emits stage_changed (which queues the next automation).
    if (organizationId) {
      await emitLeadEvent({
        organizationId,
        dealId: automation.deal_id,
        contactPhone: automation.contact_phone,
        eventType: 'no_reply_timeout',
        payload: {
          from_stage_id: automation.stage_id,
          to_stage_id: nextStageId,
          to_funnel_id: nextFunnelId,
        },
        source: 'scheduler',
      });
    } else {
      // Fallback: legacy direct move when org cannot be resolved
      const updateFields = nextFunnelId
        ? `stage_id = $1, funnel_id = $2, last_activity_at = NOW(), updated_at = NOW()`
        : `stage_id = $1, last_activity_at = NOW(), updated_at = NOW()`;
      const updateParams = nextFunnelId
        ? [nextStageId, nextFunnelId, automation.deal_id]
        : [nextStageId, automation.deal_id];
      await query(
        `UPDATE crm_deals SET ${updateFields} WHERE id = $${updateParams.length}`,
        updateParams
      );
    }

    logInfo(`Deal ${automation.deal_id} moved from ${automation.stage_id} → ${nextStageId} (timeout)`);
    return true;
  } catch (error) {
    logError('Error moving deal to next stage:', error);
    return false;
  }
}

// Trigger a follow-up flow for a deal automation (without moving stages)
async function triggerFollowUp(automation, organizationId) {
  try {
    const cfg = await query(
      `SELECT follow_up_flow_id FROM crm_stage_automations WHERE id = $1`,
      [automation.automation_id]
    );
    const followUpFlowId = cfg.rows[0]?.follow_up_flow_id || automation.flow_id;
    if (!followUpFlowId) return false;

    // Reserva antes de enviar, para não repetir o follow-up em execuções simultâneas
    const claim = await query(
      `UPDATE crm_deal_automations SET follow_up_sent_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND follow_up_sent_at IS NULL AND status IN ('flow_sent', 'waiting') RETURNING id`,
      [automation.id]
    );
    if (!claim.rows[0]) return false;

    const result = await executeFlowForDeal({ ...automation, flow_id: followUpFlowId }, organizationId);
    if (result.status === 'deferred') {
      await query(
        `UPDATE crm_deal_automations SET follow_up_sent_at = NULL, follow_up_due_at = $2 WHERE id = $1`,
        [automation.id, result.until]
      );
    }
    if (result.status !== 'sent') return false;

    await query(
      `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
       VALUES ($1, $2, 'follow_up_sent', $3)`,
      [automation.id, automation.deal_id, JSON.stringify({ flow_id: followUpFlowId })]
    );

    await emitLeadEvent({
      organizationId,
      dealId: automation.deal_id,
      contactPhone: automation.contact_phone,
      eventType: 'follow_up_sent',
      payload: { flow_id: followUpFlowId },
      source: 'scheduler',
    });
    return true;
  } catch (err) {
    logError('Error triggering follow-up:', err);
    return false;
  }
}

// Check for incoming messages that should stop automation.
// Retorna false se a checagem falhou: nesse caso ninguém deve ser movido por "sem resposta".
async function checkForResponses() {
  try {
    const activeAutomations = await query(
      `SELECT da.*, d.organization_id
         FROM crm_deal_automations da
         JOIN crm_deals d ON d.id = da.deal_id
        WHERE da.status IN ('flow_sent', 'waiting')
          AND da.contact_phone IS NOT NULL`
    );

    for (const automation of activeAutomations.rows) {
      const messageId = await findReplySince(
        automation.organization_id,
        automation.contact_phone,
        automation.flow_sent_at || automation.created_at
      );
      if (!messageId) continue;

      // Direto no banco: o evento é assíncrono e o timeout roda logo em seguida
      await query(
        `UPDATE crm_deal_automations
            SET status = 'responded', responded_at = NOW(), updated_at = NOW()
          WHERE id = $1`,
        [automation.id]
      );
      await logAutomation(automation.deal_id, 'message_received',
        { stage_id: automation.stage_id, source: 'incoming_message' }, automation.id);
      await emitLeadEvent({
        organizationId: automation.organization_id,
        dealId: automation.deal_id,
        contactPhone: automation.contact_phone,
        eventType: 'lead_replied',
        payload: { source: 'incoming_message', message_id: messageId },
        source: 'scheduler',
      });
      logInfo(`Automation stopped for deal ${automation.deal_id} - contact responded`);
    }
    return true;
  } catch (error) {
    logError('Error checking for responses:', error);
    return false;
  }
}

// Process due follow-ups (intermediate message before timeout)
async function processFollowUps() {
  try {
    const due = await query(
      `SELECT da.*, d.organization_id
       FROM crm_deal_automations da
       JOIN crm_deals d ON d.id = da.deal_id
       WHERE da.status IN ('flow_sent', 'waiting')
         AND da.follow_up_sent_at IS NULL
         AND da.follow_up_due_at IS NOT NULL
         AND da.follow_up_due_at <= NOW()
       ORDER BY da.follow_up_due_at ASC
       LIMIT 50`
    );
    for (const automation of due.rows) {
      await triggerFollowUp(automation, automation.organization_id);
      await new Promise((r) => setTimeout(r, 300));
    }
    return due.rows.length;
  } catch (err) {
    logError('Error processing follow-ups:', err);
    return 0;
  }
}

 function getConditionFieldValue(dealData, variable) {
   if (!variable) return undefined;
 
   const normalizedVariable = String(variable).trim();
   const normalizedLower = normalizedVariable.toLowerCase();
   if (!normalizedVariable) return undefined;
 
   // 1. Direct match (case sensitive first for performance)
   if (Object.prototype.hasOwnProperty.call(dealData, normalizedVariable)) {
     return dealData[normalizedVariable];
   }
 
   // 2. Case-insensitive match in top-level
   for (const key of Object.keys(dealData)) {
     if (key.toLowerCase() === normalizedLower) return dealData[key];
   }
 
   // 3. Handle prefixes "custom_fields." or "custom_fields:"
   for (const sep of ['custom_fields.', 'custom_fields:']) {
     if (normalizedLower.startsWith(sep)) {
       const rawKey = normalizedVariable.slice(sep.length);
       const rawKeyLower = rawKey.toLowerCase();
       
       // Check top-level again with rawKey
       if (Object.prototype.hasOwnProperty.call(dealData, rawKey)) return dealData[rawKey];
       for (const key of Object.keys(dealData)) {
         if (key.toLowerCase() === rawKeyLower) return dealData[key];
       }
 
       // Check inside custom_fields
       const cf = dealData.custom_fields || {};
       if (Object.prototype.hasOwnProperty.call(cf, rawKey)) return cf[rawKey];
       for (const key of Object.keys(cf)) {
         if (key.toLowerCase() === rawKeyLower) return cf[key];
       }
       return undefined;
     }
   }
 
   // 4. Case-insensitive match inside custom_fields (if not already found)
   const cf = dealData.custom_fields || {};
   if (Object.prototype.hasOwnProperty.call(cf, normalizedVariable)) return cf[normalizedVariable];
   for (const key of Object.keys(cf)) {
     if (key.toLowerCase() === normalizedLower) return cf[key];
   }
 
   // 5. Nested path access (e.g. "metadata.source")
   const parts = normalizedVariable.split('.');
   let current = dealData;
   for (const part of parts) {
     if (current === null || current === undefined || typeof current !== 'object') {
       return undefined;
     }
     // Try case-sensitive then case-insensitive for the part
     if (Object.prototype.hasOwnProperty.call(current, part)) {
       current = current[part];
     } else {
       const foundKey = Object.keys(current).find(k => k.toLowerCase() === part.toLowerCase());
       if (foundKey) {
         current = current[foundKey];
       } else {
         return undefined;
       }
     }
   }
 
   return current;
 }

// Main execution function
export async function executeCRMAutomations() {
  logInfo('🤖 [CRM-AUTOMATION] Starting execution...');

  const stats = {
    events_dispatched: 0,
    pending_processed: 0,
    flows_triggered: 0,
    follow_ups_sent: 0,
    timeouts_processed: 0,
    deals_moved: 0,
    responses_detected: 0,
    errors: 0
  };

  try {
    // Sem isto a fila antiga não foi cancelada: nada pode ser enviado
    await ensureAutomationSchema();

    // 0. Drain any pending lead events (safety net for failed inline dispatches)
    stats.events_dispatched = await processPendingLeadEvents(100);

    // 1. Check for responses first (to stop automations) — emits lead_replied
    const responsesChecked = await checkForResponses();
    await cancelStaleAutomations();

    // 2. Process pending automations (trigger flows + queue follow-up timer)
    const pendingAutomations = await query(
      `SELECT da.*, d.organization_id
       FROM crm_deal_automations da
       JOIN crm_deals d ON d.id = da.deal_id
       WHERE da.status = 'pending'
         AND da.flow_id IS NOT NULL
         AND (da.next_attempt_at IS NULL OR da.next_attempt_at <= NOW())
       ORDER BY da.created_at ASC
       LIMIT 50`
    );

    for (const automation of pendingAutomations.rows) {
      stats.pending_processed++;

      const outcome = await processPendingAutomation(automation);
      if (outcome === 'sent') stats.flows_triggered++;
      if (outcome === 'failed') stats.errors++;

      await new Promise(resolve => setTimeout(resolve, 500));
    }

    if (!responsesChecked) {
      stats.errors++;
      return stats;
    }

    // 3. Process due follow-ups
    stats.follow_ups_sent = await processFollowUps();

    // 4. Process timeouts (move deals to next stage via no_reply_timeout event)
    const timedOutAutomations = await query(
      `SELECT da.*, d.organization_id,
              COALESCE(sa.timeout_hours * 3600, EXTRACT(EPOCH FROM (NOW() - da.flow_sent_at))) as elapsed
       FROM crm_deal_automations da
       JOIN crm_deals d ON d.id = da.deal_id
       LEFT JOIN crm_stage_automations sa ON sa.id = da.automation_id
       WHERE da.status IN ('flow_sent', 'waiting')
         AND (
           da.wait_until < NOW()
           OR (sa.timeout_hours IS NOT NULL
               AND da.flow_sent_at IS NOT NULL
               AND da.flow_sent_at + (sa.timeout_hours || ' hours')::interval < NOW())
         )
       ORDER BY da.wait_until ASC NULLS LAST
       LIMIT 50`
    );

    for (const automation of timedOutAutomations.rows) {
      stats.timeouts_processed++;
      const moved = await moveDealToNextStage(automation);
      if (moved) stats.deals_moved++;
      await new Promise(resolve => setTimeout(resolve, 300));
    }

    logInfo('🤖 [CRM-AUTOMATION] Execution complete:', stats);
    return stats;
  } catch (error) {
    logError('🤖 [CRM-AUTOMATION] Execution error:', error);
    throw error;
  }
}

// Parse a possibly-formatted number (handles "R$ 65.000,00", "65,000.00", "65 mil" → fails gracefully)
function parseNumeric(v) {
  if (v === null || v === undefined) return NaN;
  if (typeof v === 'number') return v;
  let s = String(v).trim();
  if (!s) return NaN;
  // Strip currency symbols / spaces / letters
  s = s.replace(/[^\d,.\-]/g, '');
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    // Whichever comes last is the decimal separator
    if (lastComma > lastDot) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    // Only comma present: treat as decimal if 1-2 digits after, otherwise thousands
    const after = s.length - lastComma - 1;
    if (after === 1 || after === 2) {
      s = s.replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : NaN;
}

// Evaluate a single condition rule against deal data
function evaluateConditionRule(dealData, rule) {
  const rawFieldValue = getConditionFieldValue(dealData, rule.variable);
  const fieldValue = String(rawFieldValue ?? '').toLowerCase().trim();
  const compareValue = String(rule.value ?? '').toLowerCase().trim();
  const op = String(rule.operator || '').toLowerCase();

  const numField = parseNumeric(rawFieldValue);
  const numCompare = parseNumeric(rule.value);

  let result;
  switch (op) {
    case 'equals': case 'equal': case '=': case '==':
      // If both are numeric, compare numerically (handles "65000" vs 65000)
      result = (!isNaN(numField) && !isNaN(numCompare))
        ? numField === numCompare
        : fieldValue === compareValue;
      break;
    case 'not_equals': case 'not_equal': case '!=':
      result = (!isNaN(numField) && !isNaN(numCompare))
        ? numField !== numCompare
        : fieldValue !== compareValue;
      break;
     case 'contains':
       // If user writes "sim ou nao", check for either
       if (compareValue.includes(' ou ')) {
         const options = compareValue.split(' ou ').map(s => s.trim()).filter(Boolean);
         result = options.some(opt => fieldValue.includes(opt));
       } else if (compareValue.includes(',')) {
         const options = compareValue.split(',').map(s => s.trim()).filter(Boolean);
         result = options.some(opt => fieldValue.includes(opt));
       } else {
         result = fieldValue.includes(compareValue);
       }
       break;
    case 'not_contains': result = !fieldValue.includes(compareValue); break;
    case 'starts_with': result = fieldValue.startsWith(compareValue); break;
    case 'ends_with': result = fieldValue.endsWith(compareValue); break;
    case 'is_empty': result = fieldValue === ''; break;
    case 'is_not_empty': result = fieldValue !== ''; break;
    case 'greater_than': case 'gt': case '>':
      result = !isNaN(numField) && !isNaN(numCompare) && numField > numCompare; break;
    case 'greater_than_or_equal': case 'gte': case '>=':
      result = !isNaN(numField) && !isNaN(numCompare) && numField >= numCompare; break;
    case 'less_than': case 'lt': case '<':
      result = !isNaN(numField) && !isNaN(numCompare) && numField < numCompare; break;
    case 'less_than_or_equal': case 'lte': case '<=':
      result = !isNaN(numField) && !isNaN(numCompare) && numField <= numCompare; break;
    default: result = false;
  }

  logInfo(`[CRM-AUTOMATION] cond ${rule.variable} (${op}) ${rule.value} → raw="${rawFieldValue}" num=${numField} vs ${numCompare} = ${result}`);
  return result;
}

// Trigger automation when a deal enters a new stage
// ctx é usado internamente para encadear etapas (ver lib/crm-card-actions.js)
export async function onDealStageChanged(dealId, newStageId, organizationId, ctx = {}) {
  try {
     // A chamada pode chegar atrasada (ex.: regra de entrada do funil já moveu o card)
     const current = await query(`SELECT stage_id FROM crm_deals WHERE id = $1`, [dealId]);
     if (current.rows[0]?.stage_id !== newStageId) return;

     // Cópias primeiro: não dependem de mensagem, fluxo ou conexão de WhatsApp.
     await runCardActions(dealId, newStageId, organizationId, 'stage_enter', { ...ctx, only: 'copy' });

     // Avisos por e-mail/WhatsApp externo. Sem await: um envio lento não segura o card.
     runStageNotifications(dealId, newStageId, organizationId, 'stage_enter');

     // Welcome message on stage entry (independent of flow_id).
     // Fired BEFORE the conditional routing logic so that even stages
     // without a flow can greet the lead automatically.
     try {
       await sendStageWelcomeMessage(dealId, newStageId, organizationId);
     } catch (welcomeErr) {
       logError('[CRM-Auto] welcome message error', welcomeErr);
     }

     // Se a ação moveu o card, as automações do destino assumem daqui em diante.
     if (await runCardActions(dealId, newStageId, organizationId, 'stage_enter', { ...ctx, only: 'move' })) {
       return;
     }

     // Check if new stage has automation (fetch even if not execute_immediately to handle conditional routing)
     const automationConfig = await query(
       `SELECT * FROM crm_stage_automations 
        WHERE stage_id = $1 AND is_active = true`,
       [newStageId]
     );
 
     if (!automationConfig.rows[0]) {
       return; // No automation for this stage
     }
 
     const config = automationConfig.rows[0];
     const executeImmediately = config.execute_immediately === true;

    // Get deal data + custom fields for condition evaluation
    const dealResult = await query(
      `SELECT d.*, s.name as stage_name, f.name as funnel_name, co.name as company_name
       FROM crm_deals d
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       LEFT JOIN crm_funnels f ON f.id = d.funnel_id
       LEFT JOIN crm_companies co ON co.id = d.company_id
       WHERE d.id = $1`,
      [dealId]
    );
    const deal = dealResult.rows[0] || {};

    // Build deal data map for condition evaluation
    let customFields = {};
    try {
      customFields = typeof deal.custom_fields === 'string'
        ? JSON.parse(deal.custom_fields || '{}')
        : (deal.custom_fields || {});
    } catch (e) { customFields = {}; }

    const dealData = {
      deal_title: deal.title || '',
      deal_value: deal.value || 0,
      deal_status: deal.status || '',
      deal_stage_name: deal.stage_name || '',
      deal_funnel_name: deal.funnel_name || '',
      deal_company_name: deal.company_name || '',
      deal_source: deal.source || '',
      deal_probability: deal.probability || 0,
      custom_fields: customFields,
      ...customFields,
    };

    let effectiveFlowId = config.flow_id;
    const effectiveNextStageId = config.next_stage_id;

    // Regras "se... então...": vale a primeira atendida; sem nenhuma, vale o "senão"
    const rule = pickConditionRule(config, (c) => evaluateConditionRule(dealData, c));
    if (rule) {
      const details = { stage_id: newStageId, rule: rule.label, rule_action: rule.action };

      if (rule.action === 'move') {
        const visited = [...(ctx.visited || []), newStageId];
        if (visited.includes(rule.stage_id)) {
          await logAutomation(dealId, 'card_action_skipped', {
            ...details,
            reason: `${rule.label}: destino já percorrido nesta sequência (evita loop entre etapas)`,
          });
          return;
        }
        // Move na hora: a nova etapa processa as próprias automações (ex.: boas-vindas)
        const result = await applyRule(rule, dealId, newStageId, organizationId);
        await logAutomation(dealId, result.skipped ? 'card_action_skipped' : 'card_moved', {
          ...details,
          target: result.target,
          reason: result.skipped || rule.label,
          ...result.owner,
        });
        if (result.skipped) return;
        return onDealStageChanged(dealId, rule.stage_id, organizationId, { ...ctx, visited });
      }

      await logAutomation(dealId, 'condition_matched', { ...details, reason: rule.label });
      if (rule.action === 'flow') effectiveFlowId = rule.flow_id;
      if (rule.action === 'none') {
        await query(
          `UPDATE crm_deal_automations SET status = 'cancelled', updated_at = NOW()
            WHERE deal_id = $1 AND status IN ('pending', 'flow_sent', 'waiting')`,
          [dealId]
        );
        return;
      }
    }

    // Get contact phone for the deal
    const contactResult = await query(
      `SELECT c.phone FROM crm_deal_contacts dc
       JOIN contacts c ON c.id = dc.contact_id
       WHERE dc.deal_id = $1 AND dc.is_primary = true`,
      [dealId]
    );

    const contactPhone = contactResult.rows[0]?.phone;

    // Cancel existing automations
    await query(
      `UPDATE crm_deal_automations 
       SET status = 'cancelled', updated_at = NOW()
       WHERE deal_id = $1 AND status IN ('pending', 'flow_sent', 'waiting')`,
      [dealId]
    );

    if (!executeImmediately) return; // "Executar ao entrar na etapa" desligado

    // Sem fluxo, só há o que acompanhar se existir destino para "sem resposta"
    const hasTimeoutTarget = effectiveNextStageId || config.next_stage_on_timeout || config.fallback_stage_id;
    if (!effectiveFlowId && !hasTimeoutTarget) return;

    // Create new automation with resolved flow/stage
    // wait_hours is stored as decimal hours (e.g. 0.5 = 30min)
    const waitHours = Number(config.wait_hours) || 24;
    const waitUntil = new Date(Date.now() + Math.round(waitHours * 3600 * 1000));

    await query(
      `INSERT INTO crm_deal_automations 
       (deal_id, stage_id, automation_id, status, flow_id, wait_until, contact_phone, next_stage_id)
       VALUES ($1, $2, $3, $8, $4, $5, $6, $7)`,
      [dealId, newStageId, config.id, effectiveFlowId, waitUntil, contactPhone, effectiveNextStageId,
       effectiveFlowId ? 'pending' : 'waiting']
    );

  } catch (error) {
    logError('Error triggering stage automation:', error);
    await logAutomation(dealId, 'automation_failed', { stage_id: newStageId, error: error.message });
  }
}
