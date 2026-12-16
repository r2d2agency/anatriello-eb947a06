// ============================================
// CRM STAGE NOTIFICATIONS (e-mail e WhatsApp externo)
// ============================================
// Regras em crm_stage_automations.notifications:
//   [{ id, channel: 'email' | 'whatsapp', trigger: 'stage_enter' | 'deal_won', to,
//      subject, message, connection_id, meta_template }]
//
// "to" aceita vários destinos separados por vírgula e variáveis ({email}, {telefone}).
// Cada notificação sai uma única vez por card e fica registrada em crm_automation_logs.
// ============================================

import { query } from '../db.js';
import { logError } from '../logger.js';
import * as whatsappProvider from './whatsapp-provider.js';
import { getSmtpConfig } from '../email-scheduler.js';
import { ensureCardActionsSchema, logAutomation, CARD_TRIGGERS } from './crm-card-actions.js';
import { loadDealMessageContext, renderTemplate, resolveConnection, sendCrmTemplate, toWhatsAppNumber } from './crm-welcome-message.js';

const inFlight = new Set();
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const splitTargets = (text) => [...new Set(String(text || '').split(/[,;\n]/).map((t) => t.trim()).filter(Boolean))];
const toHtml = (text) => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/\r?\n/g, '<br>');

/** Retorna a mensagem de erro, ou null se as notificações podem ser salvas. */
export async function validateNotifications(list, organizationId) {
  if (!Array.isArray(list)) return 'Notificações inválidas';
  for (const n of list) {
    if (!n?.id || !['email', 'whatsapp'].includes(n.channel) || !CARD_TRIGGERS.includes(n.trigger)) {
      return 'Notificação com canal ou gatilho inválido';
    }
    if (!splitTargets(n.to).length) return 'Informe o destinatário da notificação';
    if (n.channel === 'email' && (!n.subject?.trim() || !n.message?.trim())) return 'Escreva o assunto e a mensagem do e-mail';
    if (n.channel === 'whatsapp' && !n.message?.trim() && !n.meta_template?.name) return 'Escreva a mensagem da notificação no WhatsApp';
    if (n.connection_id) {
      const conn = await query(`SELECT 1 FROM connections WHERE id = $1 AND organization_id = $2`, [n.connection_id, organizationId]);
      if (!conn.rows[0]) return 'A conexão escolhida na notificação não existe mais';
    }
  }
  return null;
}

async function queueEmails(n, context, organizationId, details) {
  const { deal, vars } = context;
  // SMTP pessoal do vendedor, se houver; senão o da organização
  if (!(await getSmtpConfig(deal.owner_id, organizationId))) return { skipped: 'SMTP não configurado' };

  const targets = splitTargets(renderTemplate(n.to, vars));
  const valid = targets.filter((t) => EMAIL.test(t));
  if (!valid.length) return { skipped: targets.length ? `E-mail inválido: ${targets.join(', ')}` : 'Card sem e-mail para este destinatário' };

  const subject = renderTemplate(n.subject, vars).replace(/[\r\n]+/g, ' ').slice(0, 500);
  const message = renderTemplate(n.message, vars);
  for (const to of valid) {
    await query(
      `INSERT INTO email_queue
         (organization_id, sender_user_id, to_email, subject, body_html, body_text, context_type, context_id, variables)
       VALUES ($1, $2, $3, $4, $5, $6, 'crm_automation', $7, $8)`,
      [organizationId, deal.owner_id, to, subject, toHtml(message), message, deal.id,
       JSON.stringify({ stage_id: details.stage_id, notification_id: n.id })]
    );
  }
  return { sent: valid, invalid: targets.filter((t) => !EMAIL.test(t)) };
}

async function sendWhatsApp(n, context, organizationId) {
  const { deal, contact, vars } = context;
  let connection;
  if (n.connection_id) {
    connection = (await query(
      `SELECT * FROM connections WHERE id = $1 AND organization_id = $2 AND status = 'connected'`,
      [n.connection_id, organizationId]
    )).rows[0];
    if (!connection) return { skipped: 'A conexão escolhida está desconectada' };
  } else {
    const resolved = await resolveConnection(deal, organizationId);
    if (!resolved.connection) return { skipped: resolved.reason };
    connection = resolved.connection;
  }

  // Meta só entrega template para quem não falou com o número nas últimas 24h
  const isMeta = whatsappProvider.detectProvider(connection) === 'meta';
  if (isMeta ? !n.meta_template?.name : !n.message?.trim()) {
    return { skipped: isMeta ? 'notification_template_missing' : 'notification_text_missing' };
  }

  const targets = splitTargets(renderTemplate(n.to, vars));
  const result = { sent: [], invalid: [], errors: [] };
  for (const target of targets) {
    const phone = toWhatsAppNumber(target);
    if (phone.length < 10 || phone.length > 15) {
      result.invalid.push(target);
      continue;
    }
    try {
      if (isMeta) {
        await sendCrmTemplate({ connection, phone: target, template: n.meta_template, vars, contact, company: deal.company_name });
      } else {
        const r = await whatsappProvider.sendMessage(connection, phone, renderTemplate(n.message, vars), 'text', null);
        if (!r?.success && !r?.messageId) throw new Error(r?.error || 'Falha no envio');
      }
      result.sent.push(phone);
    } catch (err) {
      result.errors.push(`${phone}: ${err.message}`);
    }
  }
  if (!targets.length) result.skipped = 'Card sem telefone para este destinatário';
  return result;
}

async function runNotification(n, dealId, stageId, organizationId, context) {
  const key = `${dealId}:${n.id}`;
  if (inFlight.has(key)) return;
  inFlight.add(key);
  const details = { stage_id: stageId, trigger: n.trigger, channel: n.channel, notification_id: n.id };
  try {
    const already = await query(
      `SELECT 1 FROM crm_automation_logs
        WHERE deal_id = $1 AND action IN ('notification_queued', 'notification_sent')
          AND details->>'notification_id' = $2
        LIMIT 1`,
      [dealId, n.id]
    );
    if (already.rows[0]) return;

    const result = n.channel === 'email'
      ? await queueEmails(n, context, organizationId, details)
      : await sendWhatsApp(n, context, organizationId);

    if (result.sent?.length) {
      await logAutomation(dealId, n.channel === 'email' ? 'notification_queued' : 'notification_sent', {
        ...details,
        target: result.sent.join(', '),
        ...(result.invalid?.length ? { reason: `Destino inválido ignorado: ${result.invalid.join(', ')}` } : {}),
        ...(result.errors?.length ? { error: result.errors.join('; ') } : {}),
      });
    } else if (result.errors?.length) {
      await logAutomation(dealId, 'notification_failed', { ...details, error: result.errors.join('; ') });
    } else {
      await logAutomation(dealId, 'notification_skipped', {
        ...details,
        reason: result.skipped || `Destino inválido: ${result.invalid.join(', ')}`,
      });
    }
  } catch (err) {
    logError('[crm-notification] falha', err);
    await logAutomation(dealId, 'notification_failed', { ...details, error: err.message });
  } finally {
    inFlight.delete(key);
  }
}

/** Envia as notificações da etapa para um gatilho. Nunca lança erro. */
export async function runStageNotifications(dealId, stageId, organizationId, trigger) {
  try {
    await ensureCardActionsSchema();
    const cfg = await query(
      `SELECT notifications FROM crm_stage_automations WHERE stage_id = $1 AND is_active = true`,
      [stageId]
    );
    const list = (cfg.rows[0]?.notifications || []).filter((n) => n.trigger === trigger);
    if (!list.length) return;

    // Carregado uma vez e antes de qualquer envio: o card pode mudar de etapa no meio
    const context = await loadDealMessageContext(dealId, stageId);
    if (!context) return;
    for (const n of list) {
      await runNotification(n, dealId, stageId, organizationId, context);
    }
  } catch (err) {
    logError('[crm-notification] falha ao carregar notificações', err);
    await logAutomation(dealId, 'notification_failed', { stage_id: stageId, trigger, error: err.message });
  }
}
