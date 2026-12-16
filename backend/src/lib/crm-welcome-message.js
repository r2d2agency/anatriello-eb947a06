// ============================================
// CRM STAGE WELCOME MESSAGE
// ============================================
// Sends an automatic message to the lead when the deal enters a configured
// Kanban column, using only the responsible seller's default connection:
// free text on UAZAPI, approved template on Meta Cloud API. Persists the
// message in chat history and logs the action in crm_automation_logs.
// ============================================

import { query } from '../db.js';
import { logInfo, logError } from '../logger.js';
import * as whatsappProvider from './whatsapp-provider.js';
import { sendMetaTemplate } from './meta-template-send.js';
import { logAutomation } from './crm-card-actions.js';
import { ensureContactConversation } from './crm-conversation.js';

// Envios em andamento (card:etapa): o atraso configurável abre espaço para envio duplicado
const inFlight = new Set();

/**
 * Replace {variable} / {{variable}} tokens in a template string.
 */
export function renderTemplate(template, vars) {
  if (!template) return '';
  return String(template).replace(/\{\{?\s*([\w.]+)\s*\}?\}/g, (_m, path) => {
    const parts = String(path).split('.');
    let cur = vars;
    for (const p of parts) {
      if (cur == null || typeof cur !== 'object') return '';
      cur = cur[p];
    }
    return cur == null ? '' : String(cur);
  });
}

/**
 * Resolve the connection to use for the welcome message.
 * REGRA ESTRITA (definida pelo cliente):
 *   - Usa SOMENTE a conexão PADRÃO do vendedor responsável
 *     (connection_members.is_default = true).
 *   - A conexão precisa ser UAZAPI ou Meta e estar conectada.
 *   - SEM fallback para funil/organização — se o vendedor não tiver
 *     conexão padrão ativa, a mensagem NÃO é enviada.
 */
export async function resolveConnection(deal, organizationId) {
  const assignedTo = deal.owner_id || null;
  if (!assignedTo) {
    logError('[welcome-msg] deal sem vendedor responsável (owner_id) — não enviado');
    return { connection: null, source: null, reason: 'no_assigned_user' };
  }

  const sellerConn = await query(
    `SELECT c.*
       FROM connections c
       JOIN connection_members cm ON cm.connection_id = c.id
      WHERE c.organization_id = $1
        AND cm.user_id = $2
        AND cm.is_default = true
        AND cm.can_send = true
        AND c.status = 'connected'
        AND (
              LOWER(COALESCE(c.provider, '')) IN ('uazapi', 'meta')
              OR c.uazapi_url IS NOT NULL
            )
      ORDER BY (LOWER(COALESCE(c.provider, '')) = 'meta')
      LIMIT 1`,
    [organizationId, assignedTo]
  );

  if (sellerConn.rows[0]) {
    return { connection: sellerConn.rows[0], source: 'seller_default' };
  }

  logError(
    `[welcome-msg] vendedor ${assignedTo} não possui conexão PADRÃO ativa (UAZAPI ou Meta) — mensagem não enviada (sem fallback).`
  );
  return { connection: null, source: null, reason: 'no_default_connection' };
}

/** Card, contato principal e variáveis disponíveis nos textos das automações da etapa. */
export async function loadDealMessageContext(dealId, stageId) {
  const dealRes = await query(
    `SELECT d.*, co.name AS company_name, s.name AS stage_name,
            f.name AS funnel_name, u.name AS seller_name, u.email AS seller_email
       FROM crm_deals d
       LEFT JOIN crm_companies co ON co.id = d.company_id
       LEFT JOIN crm_stages s    ON s.id  = $2
       LEFT JOIN crm_funnels f   ON f.id  = s.funnel_id
       LEFT JOIN users u         ON u.id  = d.owner_id
      WHERE d.id = $1`,
    [dealId, stageId]
  );
  const deal = dealRes.rows[0];
  if (!deal) return null;

  const contactRes = await query(
    `SELECT c.name, c.phone, c.email
       FROM contacts c
       JOIN crm_deal_contacts dc ON dc.contact_id = c.id
      WHERE dc.deal_id = $1 AND dc.is_primary = true
      ORDER BY dc.created_at ASC
      LIMIT 1`,
    [dealId]
  );
  const contact = contactRes.rows[0] || {};

  let customFields = {};
  try {
    customFields = typeof deal.custom_fields === 'string'
      ? JSON.parse(deal.custom_fields || '{}')
      : (deal.custom_fields || {});
  } catch (e) { customFields = {}; }

  const firstName = (contact.name || '').split(' ')[0] || '';
  const vars = {
    nome: contact.name || '',
    name: contact.name || '',
    first_name: firstName,
    primeiro_nome: firstName,
    telefone: contact.phone || '',
    phone: contact.phone || '',
    email: contact.email || '',
    deal_title: deal.title || '',
    deal_value: deal.value || 0,
    deal_stage_name: deal.stage_name || '',
    deal_funnel_name: deal.funnel_name || '',
    company_name: deal.company_name || '',
    empresa: deal.company_name || '',
    vendedor: deal.seller_name || '',
    seller_name: deal.seller_name || '',
    vendedor_email: deal.seller_email || '',
    ...customFields,
  };
  return { deal, contact, vars };
}

/** Só dígitos, com 55 nos números brasileiros digitados sem DDI. */
export function toWhatsAppNumber(value) {
  const digits = String(value).replace(/\D/g, '');
  const hasCountryCode = String(value).trim().startsWith('+');
  return !hasCountryCode && (digits.length === 10 || digits.length === 11) ? `55${digits}` : digits;
}

/** Envia um template aprovado da Meta com as variáveis do card. */
export function sendCrmTemplate({ connection, phone, template, vars, contact, company }) {
  return sendMetaTemplate({
    metaToken: connection.meta_token,
    metaPhoneNumberId: connection.meta_phone_number_id,
    toPhone: toWhatsAppNumber(phone),
    templateName: template.name,
    language: template.language,
    components: template.components,
    paramValues: Object.fromEntries(
      Object.entries(template.params || {}).map(([k, v]) => [k, renderTemplate(v, vars)])
    ),
    contact: { name: contact.name, phone: contact.phone || phone, email: contact.email, company },
  });
}

/**
 * Persist the outbound message in chat history so it shows up in the
 * conversation panel for the lead.
 */
async function persistChatMessage({ connectionId, phone, contactName, content, externalMessageId }) {
  try {
    const convId = await ensureContactConversation(connectionId, phone, contactName);

    await query(
      `INSERT INTO chat_messages
         (conversation_id, message_id, from_me, content, message_type, sender_name, status, timestamp)
       VALUES ($1, $2, true, $3, 'text', 'Fluxo', 'sent', NOW())
       ON CONFLICT DO NOTHING`, // mesmo marcador do flow-executor: o eco do webhook não duplica
      [convId, externalMessageId || `flow_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`, content]
    );
    await query(
      `UPDATE conversations SET last_message_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [convId]
    );
    return convId;
  } catch (err) {
    logError('[welcome-msg] falha ao persistir mensagem no chat', err);
    return null;
  }
}

/**
 * Try to send the configured welcome message for a deal that just entered
 * the given stage. Returns true if a message was sent, false otherwise.
 *
 * Idempotent guard: at most one welcome message per (deal_id, stage_id)
 * — uses crm_automation_logs.action = 'welcome_message_sent' as the marker.
 */
export async function sendStageWelcomeMessage(dealId, stageId, organizationId) {
  const key = `${dealId}:${stageId}`;
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  try {
    // 1) Load config
    const cfgRes = await query(
      `SELECT * FROM crm_stage_automations
        WHERE stage_id = $1 AND is_active = true`,
      [stageId]
    );
    const cfg = cfgRes.rows[0];
    if (!cfg || !cfg.welcome_message_enabled) return false;
    const text = (cfg.welcome_message_text || '').trim();
    const template = cfg.welcome_meta_template?.name ? cfg.welcome_meta_template : null;
    if (!text && !template) return false;

    // 2) Idempotency — only one welcome per (deal, stage)
    const already = await query(
      `SELECT 1 FROM crm_automation_logs
        WHERE deal_id = $1
          AND action = 'welcome_message_sent'
          AND details->>'stage_id' = $2
        LIMIT 1`,
      [dealId, stageId]
    );
    if (already.rows[0]) {
      logInfo(`[welcome-msg] deal ${dealId} já recebeu mensagem nesta etapa, ignorando.`);
      return false;
    }

    // 3) Load deal + contact
    const context = await loadDealMessageContext(dealId, stageId);
    if (!context) return false;
    const { deal, contact, vars } = context;
    const phone = contact.phone;
    if (!phone) {
      logInfo(`[welcome-msg] deal ${dealId} sem telefone — nada a enviar.`);
      await logAutomation(dealId, 'welcome_message_skipped', { stage_id: stageId, reason: 'Card sem telefone de contato principal' });
      return false;
    }

    // 4) Resolve connection
    const { connection, source, reason } = await resolveConnection(deal, organizationId);
    if (!connection) {
      logError(`[welcome-msg] sem conexão padrão do vendedor (deal ${dealId}) — motivo=${reason}`);
      await query(
        `INSERT INTO crm_automation_logs (deal_id, action, details)
         VALUES ($1, 'welcome_message_skipped', $2)`,
        [
          dealId,
          JSON.stringify({
            stage_id: stageId,
            reason: reason || 'no_connection',
            assigned_to: deal.owner_id || null,
            seller_name: deal.seller_name || null,
            requirement: 'Conexão padrão (UAZAPI ou Meta) do vendedor responsável',
          }),
        ]
      );
      return false;
    }

    // Meta só aceita template aprovado fora da janela de 24h; UAZAPI usa o texto livre
    const isMeta = whatsappProvider.detectProvider(connection) === 'meta';
    if (isMeta ? !template : !text) {
      await logAutomation(dealId, 'welcome_message_skipped', {
        stage_id: stageId,
        connection_id: connection.id,
        reason: isMeta ? 'meta_template_missing' : 'welcome_text_missing',
      });
      return false;
    }

    // 5) Render template
    let rendered = renderTemplate(text, vars);

    // 6) Optional delay (small, bounded — runs inline)
    const delay = Math.max(0, Math.min(60, Number(cfg.welcome_message_delay_seconds || 0)));
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay * 1000));
    }

    // 7) Send
    let sendResult;
    if (isMeta) {
      const { metaMessageId, readable } = await sendCrmTemplate({
        connection, phone, template, vars, contact, company: deal.company_name,
      });
      rendered = `📋 ${readable}`;
      sendResult = { success: true, messageId: metaMessageId };
    } else {
      sendResult = await whatsappProvider.sendMessage(connection, phone, rendered, 'text', null);
    }

    const success = !!(sendResult && (sendResult.success || sendResult.messageId));

    // 8) Persist into chat history (best-effort)
    if (success) {
      await persistChatMessage({
        connectionId: connection.id,
        phone,
        contactName: contact.name,
        content: rendered,
        externalMessageId: sendResult.messageId || null,
      });
    }

    // 9) Audit log
    await query(
      `INSERT INTO crm_automation_logs (deal_id, action, details)
       VALUES ($1, $2, $3)`,
      [
        dealId,
        success ? 'welcome_message_sent' : 'welcome_message_failed',
        JSON.stringify({
          stage_id: stageId,
          connection_id: connection.id,
          connection_name: connection.name || connection.instance_name || null,
          connection_source: source,
          assigned_to: deal.owner_id || null,
          seller_name: deal.seller_name || null,
          phone,
          preview: rendered.slice(0, 280),
          error: success ? null : (sendResult?.error || 'unknown'),
        }),
      ]
    );

    if (success) {
      logInfo(`[welcome-msg] ✅ enviada para deal ${dealId} via ${source} (${connection.id})`);
    } else {
      logError(`[welcome-msg] ❌ falha ao enviar para deal ${dealId}: ${sendResult?.error}`);
    }
    return success;
  } catch (err) {
    logError('[welcome-msg] erro inesperado', err);
    await logAutomation(dealId, 'welcome_message_failed', { stage_id: stageId, error: err.message });
    return false;
  } finally {
    inFlight.delete(key);
  }
}