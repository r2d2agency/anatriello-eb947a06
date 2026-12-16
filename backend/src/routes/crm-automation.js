import express from 'express';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logInfo, logError } from '../logger.js';
import { ensureCardActionsSchema, CARD_TRIGGERS, CARD_ACTIONS } from '../lib/crm-card-actions.js';
import { getConditionRulesWithFunnels, validateConditionRules } from '../lib/crm-condition-rules.js';
import { validateOwner } from '../lib/crm-owner-assignment.js';
import { validateNotifications } from '../lib/crm-notifications.js';

const router = express.Router();
router.use(authenticate);

// Helper: Get user's organization
async function getUserOrg(userId) {
  const result = await query(
    `SELECT om.organization_id, om.role 
     FROM organization_members om 
     WHERE om.user_id = $1 
     LIMIT 1`,
    [userId]
  );
  return result.rows[0];
}

// Helper: Check if user can manage CRM
function canManage(role) {
  return ['owner', 'admin', 'manager'].includes(role);
}

// ============================================
// STAGE AUTOMATIONS
// ============================================

// Get automation config for a stage
router.get('/stages/:stageId/automation', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT sa.*, f.name as flow_name, 
              ns.name as next_stage_name,
              ff.name as fallback_funnel_name,
              fs.name as fallback_stage_name
       FROM crm_stage_automations sa
       LEFT JOIN flows f ON f.id = sa.flow_id
       LEFT JOIN crm_stages ns ON ns.id = sa.next_stage_id
       LEFT JOIN crm_funnels ff ON ff.id = sa.fallback_funnel_id
       LEFT JOIN crm_stages fs ON fs.id = sa.fallback_stage_id
       WHERE sa.stage_id = $1`,
      [req.params.stageId]
    );

    const config = result.rows[0];
    if (!config) return res.json(null);
    res.json({ ...config, condition_rules: await getConditionRulesWithFunnels(config) });
  } catch (error) {
    logError('Error fetching stage automation:', error);
    res.status(500).json({ error: error.message });
  }
});

// Save automation config for a stage
router.put('/stages/:stageId/automation', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { 
      flow_id, 
      wait_hours, 
      next_stage_id, 
      fallback_funnel_id,
      fallback_stage_id,
      is_active,
      execute_immediately,
      schedule_days,
      schedule_start_time,
      schedule_end_time,
      conditions,
      condition_logic,
      condition_true_flow_id,
      condition_true_stage_id,
      condition_false_flow_id,
      condition_false_stage_id,
      // NEW: follow-up + timeout (event-driven)
      follow_up_minutes,
      follow_up_flow_id,
      timeout_hours,
      next_stage_on_timeout,
      outside_hours_flow_id,
      // Welcome message on stage entry
      welcome_message_enabled,
      welcome_message_text,
      welcome_message_delay_seconds,
      welcome_meta_template,
      // Copy / move card rules
      card_actions,
      // "Se... então..." rules and e-mail / external WhatsApp notifications
      condition_rules,
      notifications,
      // New owner when the card is moved for lack of reply
      no_reply_owner,
    } = req.body;

    if (card_actions !== undefined) {
      if (!Array.isArray(card_actions)) {
        return res.status(400).json({ error: 'Ações de card inválidas' });
      }
      for (const rule of card_actions) {
        if (!CARD_TRIGGERS.includes(rule?.trigger) || !CARD_ACTIONS.includes(rule?.action)) {
          return res.status(400).json({ error: 'Ação de card com gatilho ou tipo inválido' });
        }
        if (!rule.funnel_id || !rule.stage_id) {
          return res.status(400).json({ error: 'Escolha o funil e a etapa de destino em todas as ações de card' });
        }
        if (rule.stage_id === req.params.stageId) {
          return res.status(400).json({ error: 'O destino da ação de card não pode ser a própria etapa' });
        }
        const target = await query(
          `SELECT 1 FROM crm_stages s JOIN crm_funnels f ON f.id = s.funnel_id
            WHERE s.id = $1 AND s.funnel_id = $2 AND f.organization_id = $3`,
          [rule.stage_id, rule.funnel_id, org.organization_id]
        );
        if (!target.rows[0]) {
          return res.status(400).json({ error: 'Etapa de destino não encontrada no funil escolhido' });
        }
        const ownerError = await validateOwner(rule.owner, org.organization_id);
        if (ownerError) return res.status(400).json({ error: `Ação de card: ${ownerError}` });
      }
    }
    if (welcome_meta_template != null && (typeof welcome_meta_template !== 'object' || !welcome_meta_template.name)) {
      return res.status(400).json({ error: 'Template de boas-vindas inválido' });
    }
    const extraError =
      (condition_rules !== undefined && await validateConditionRules(condition_rules, {
        stageId: req.params.stageId, organizationId: org.organization_id, userId: req.userId,
      })) ||
      (notifications !== undefined && await validateNotifications(notifications, org.organization_id));
    if (extraError) return res.status(400).json({ error: extraError });
    const noReplyOwnerError = await validateOwner(no_reply_owner, org.organization_id);
    if (noReplyOwnerError) return res.status(400).json({ error: `Mover se não responder: ${noReplyOwnerError}` });
    await ensureCardActionsSchema();

    // Upsert automation
    const result = await query(
      `INSERT INTO crm_stage_automations 
       (stage_id, flow_id, wait_hours, next_stage_id, fallback_funnel_id, fallback_stage_id, is_active, execute_immediately, schedule_days, schedule_start_time, schedule_end_time, conditions, condition_logic, condition_true_flow_id, condition_true_stage_id, condition_false_flow_id, condition_false_stage_id, follow_up_minutes, follow_up_flow_id, timeout_hours, next_stage_on_timeout, outside_hours_flow_id, welcome_message_enabled, welcome_message_text, welcome_message_delay_seconds, card_actions, welcome_meta_template, condition_rules, notifications, no_reply_owner)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, COALESCE($26::jsonb, '[]'::jsonb), $27::jsonb, $29::jsonb, COALESCE($30::jsonb, '[]'::jsonb), $31::jsonb)
       ON CONFLICT (stage_id) 
       DO UPDATE SET
         flow_id = EXCLUDED.flow_id,
         wait_hours = EXCLUDED.wait_hours,
         next_stage_id = EXCLUDED.next_stage_id,
         fallback_funnel_id = EXCLUDED.fallback_funnel_id,
         fallback_stage_id = EXCLUDED.fallback_stage_id,
         is_active = EXCLUDED.is_active,
         execute_immediately = EXCLUDED.execute_immediately,
         schedule_days = EXCLUDED.schedule_days,
         schedule_start_time = EXCLUDED.schedule_start_time,
         schedule_end_time = EXCLUDED.schedule_end_time,
         conditions = EXCLUDED.conditions,
         condition_logic = EXCLUDED.condition_logic,
         condition_true_flow_id = EXCLUDED.condition_true_flow_id,
         condition_true_stage_id = EXCLUDED.condition_true_stage_id,
         condition_false_flow_id = EXCLUDED.condition_false_flow_id,
         condition_false_stage_id = EXCLUDED.condition_false_stage_id,
         follow_up_minutes = EXCLUDED.follow_up_minutes,
         follow_up_flow_id = EXCLUDED.follow_up_flow_id,
         timeout_hours = EXCLUDED.timeout_hours,
         next_stage_on_timeout = EXCLUDED.next_stage_on_timeout,
         outside_hours_flow_id = EXCLUDED.outside_hours_flow_id,
         welcome_message_enabled = EXCLUDED.welcome_message_enabled,
         welcome_message_text = EXCLUDED.welcome_message_text,
         welcome_message_delay_seconds = EXCLUDED.welcome_message_delay_seconds,
         card_actions = COALESCE($26::jsonb, crm_stage_automations.card_actions),
         welcome_meta_template = CASE WHEN $28::boolean THEN $27::jsonb ELSE crm_stage_automations.welcome_meta_template END,
         condition_rules = COALESCE($29::jsonb, crm_stage_automations.condition_rules),
         notifications = COALESCE($30::jsonb, crm_stage_automations.notifications),
         no_reply_owner = CASE WHEN $32::boolean THEN $31::jsonb ELSE crm_stage_automations.no_reply_owner END,
         updated_at = NOW()
       RETURNING *`,
      [
        req.params.stageId,
        flow_id || null,
        wait_hours || 24,
        next_stage_id || null,
        fallback_funnel_id || null,
        fallback_stage_id || null,
        is_active !== false,
        execute_immediately !== false,
        schedule_days ? JSON.stringify(schedule_days) : JSON.stringify([1,2,3,4,5]),
        schedule_start_time || '08:00',
        schedule_end_time || '18:00',
        conditions ? JSON.stringify(conditions) : '[]',
        condition_logic || 'and',
        condition_true_flow_id || null,
        condition_true_stage_id || null,
        condition_false_flow_id || null,
        condition_false_stage_id || null,
        follow_up_minutes ?? null,
        follow_up_flow_id || null,
        timeout_hours ?? null,
        next_stage_on_timeout || null,
        outside_hours_flow_id || null,
        welcome_message_enabled === true,
        welcome_message_text || null,
        Number.isFinite(Number(welcome_message_delay_seconds)) ? Number(welcome_message_delay_seconds) : 0,
        card_actions === undefined ? null : JSON.stringify(card_actions),
        welcome_meta_template ? JSON.stringify(welcome_meta_template) : null,
        welcome_meta_template !== undefined, // ausente no body = mantém o que está salvo
        condition_rules === undefined ? null : JSON.stringify(condition_rules),
        notifications === undefined ? null : JSON.stringify(notifications),
        no_reply_owner ? JSON.stringify(no_reply_owner) : null,
        no_reply_owner !== undefined, // ausente no body = mantém o que está salvo
      ]
    );

    res.json(result.rows[0]);
  } catch (error) {
    logError('Error saving stage automation:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete automation config for a stage
router.delete('/stages/:stageId/automation', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_stage_automations WHERE stage_id = $1`,
      [req.params.stageId]
    );

    res.json({ success: true });
  } catch (error) {
    logError('Error deleting stage automation:', error);
    res.status(500).json({ error: error.message });
  }
});

// Recent executions (success, skipped and errors) for a stage
router.get('/stages/:stageId/automation-logs', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT l.id, l.deal_id, l.action, l.details, l.created_at, d.title AS deal_title
         FROM crm_automation_logs l
         JOIN crm_deals d ON d.id = l.deal_id
         LEFT JOIN crm_deal_automations da ON da.id = l.deal_automation_id
        WHERE d.organization_id = $1
          AND COALESCE(l.details->>'stage_id', da.stage_id::text) = $2
        ORDER BY l.created_at DESC
        LIMIT 20`,
      [org.organization_id, req.params.stageId]
    );
    res.json(result.rows);
  } catch (error) {
    logError('Error fetching stage automation logs:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get all automations for a funnel
router.get('/funnels/:funnelId/automations', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT sa.*, s.name as stage_name, s.position, f.name as flow_name
       FROM crm_stage_automations sa
       JOIN crm_stages s ON s.id = sa.stage_id
       LEFT JOIN flows f ON f.id = sa.flow_id
       WHERE s.funnel_id = $1
       ORDER BY s.position`,
      [req.params.funnelId]
    );

    res.json(result.rows);
  } catch (error) {
    logError('Error fetching funnel automations:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// DEAL AUTOMATIONS
// ============================================

// Start automation for a deal
router.post('/deals/:dealId/start-automation', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    // Get deal and its current stage automation
    const dealResult = await query(
      `SELECT d.*, sa.*,
              dc.contact_id,
              (SELECT phone FROM contacts WHERE id = dc.contact_id) as contact_phone
       FROM crm_deals d
       LEFT JOIN crm_stage_automations sa ON sa.stage_id = d.stage_id AND sa.is_active = true
       LEFT JOIN crm_deal_contacts dc ON dc.deal_id = d.id AND dc.is_primary = true
       WHERE d.id = $1 AND d.organization_id = $2`,
      [req.params.dealId, org.organization_id]
    );

    if (!dealResult.rows[0]) {
      return res.status(404).json({ error: 'Deal not found' });
    }

    const deal = dealResult.rows[0];
    
    if (!deal.flow_id) {
      return res.status(400).json({ error: 'No automation configured for this stage' });
    }

    // Cancel any existing pending automations for this deal
    await query(
      `UPDATE crm_deal_automations 
       SET status = 'cancelled', updated_at = NOW()
       WHERE deal_id = $1 AND status IN ('pending', 'flow_sent', 'waiting')`,
      [req.params.dealId]
    );

    // Create new automation record (wait_hours can be decimal — e.g. 0.5 = 30min)
    const waitHours = Number(deal.wait_hours) || 24;
    const waitUntil = new Date(Date.now() + Math.round(waitHours * 3600 * 1000));

    const automationResult = await query(
      `INSERT INTO crm_deal_automations 
       (deal_id, stage_id, automation_id, status, flow_id, wait_until, contact_phone, next_stage_id)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)
       RETURNING *`,
      [
        req.params.dealId,
        deal.stage_id,
        deal.id, // automation config id
        deal.flow_id,
        waitUntil,
        deal.contact_phone,
        deal.next_stage_id
      ]
    );

    // Log the action
    await query(
      `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
       VALUES ($1, $2, 'automation_started', $3)`,
      [automationResult.rows[0].id, req.params.dealId, JSON.stringify({ flow_id: deal.flow_id, wait_hours: deal.wait_hours })]
    );

    res.json(automationResult.rows[0]);
  } catch (error) {
    logError('Error starting deal automation:', error);
    res.status(500).json({ error: error.message });
  }
});

// Cancel automation for a deal
router.post('/deals/:dealId/cancel-automation', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `UPDATE crm_deal_automations 
       SET status = 'cancelled', updated_at = NOW()
       WHERE deal_id = $1 AND status IN ('pending', 'flow_sent', 'waiting')
       RETURNING *`,
      [req.params.dealId]
    );

    if (result.rows.length > 0) {
      await query(
        `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
         VALUES ($1, $2, 'manual_cancel', '{}')`,
        [result.rows[0].id, req.params.dealId]
      );
    }

    res.json({ success: true, cancelled: result.rows.length });
  } catch (error) {
    logError('Error cancelling deal automation:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get automation status for a deal
router.get('/deals/:dealId/automation-status', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT da.*, f.name as flow_name, s.name as stage_name, ns.name as next_stage_name
       FROM crm_deal_automations da
       LEFT JOIN flows f ON f.id = da.flow_id
       LEFT JOIN crm_stages s ON s.id = da.stage_id
       LEFT JOIN crm_stages ns ON ns.id = da.next_stage_id
       WHERE da.deal_id = $1
       ORDER BY da.created_at DESC
       LIMIT 5`,
      [req.params.dealId]
    );

    res.json(result.rows);
  } catch (error) {
    logError('Error fetching deal automation status:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get automation logs for a deal
router.get('/deals/:dealId/automation-logs', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT * FROM crm_automation_logs
       WHERE deal_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.params.dealId]
    );

    res.json(result.rows);
  } catch (error) {
    logError('Error fetching automation logs:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// BULK OPERATIONS
// ============================================

// Start automation for multiple deals (bulk move to automated funnel)
router.post('/deals/bulk-start-automation', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { deal_ids, target_stage_id } = req.body;

    if (!deal_ids || !Array.isArray(deal_ids) || deal_ids.length === 0) {
      return res.status(400).json({ error: 'No deals provided' });
    }

    // Get target stage automation
    const automationResult = await query(
      `SELECT sa.*, s.funnel_id
       FROM crm_stage_automations sa
       JOIN crm_stages s ON s.id = sa.stage_id
       WHERE sa.stage_id = $1 AND sa.is_active = true`,
      [target_stage_id]
    );

    if (!automationResult.rows[0]) {
      return res.status(400).json({ error: 'No active automation for target stage' });
    }

    const automation = automationResult.rows[0];
    let started = 0;
    let failed = 0;

    for (const dealId of deal_ids) {
      try {
        // Move deal to target stage
        await query(
          `UPDATE crm_deals SET stage_id = $1, funnel_id = $2, updated_at = NOW()
           WHERE id = $3 AND organization_id = $4`,
          [target_stage_id, automation.funnel_id, dealId, org.organization_id]
        );

        // Get deal contact phone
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

        // Create new automation
        const waitHoursBulk = Number(automation.wait_hours) || 24;
        const waitUntil = new Date(Date.now() + Math.round(waitHoursBulk * 3600 * 1000));

        await query(
          `INSERT INTO crm_deal_automations 
           (deal_id, stage_id, automation_id, status, flow_id, wait_until, contact_phone, next_stage_id)
           VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)`,
          [dealId, target_stage_id, automation.id, automation.flow_id, waitUntil, contactPhone, automation.next_stage_id]
        );

        started++;
      } catch (err) {
        logError(`Failed to start automation for deal ${dealId}:`, err);
        failed++;
      }
    }

    res.json({ success: true, started, failed });
  } catch (error) {
    logError('Error in bulk start automation:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// FUNNEL ENTRY RULES (event-driven routing on lead_created)
// ============================================
router.get('/funnels/:funnelId/entry-rules', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const r = await query(
      `SELECT entry_rules FROM crm_funnels WHERE id = $1 AND organization_id = $2`,
      [req.params.funnelId, org.organization_id]
    );
    const raw = r.rows[0]?.entry_rules || [];
    res.json(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch (e) { logError('entry-rules get', e); res.status(500).json({ error: e.message }); }
});

router.put('/funnels/:funnelId/entry-rules', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Permission denied' });
    const rules = Array.isArray(req.body?.rules) ? req.body.rules : [];
    await query(
      `UPDATE crm_funnels SET entry_rules = $1::jsonb, updated_at = NOW()
       WHERE id = $2 AND organization_id = $3`,
      [JSON.stringify(rules), req.params.funnelId, org.organization_id]
    );
    res.json({ success: true, rules });
  } catch (e) { logError('entry-rules put', e); res.status(500).json({ error: e.message }); }
});

// Recent lead events for diagnostics
router.get('/lead-events', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const dealId = req.query.deal_id || null;
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const r = await query(
      `SELECT * FROM lead_events
       WHERE organization_id = $1 ${dealId ? 'AND deal_id = $2' : ''}
       ORDER BY created_at DESC LIMIT ${dealId ? '$3' : '$2'}`,
      dealId ? [org.organization_id, dealId, limit] : [org.organization_id, limit]
    );
    res.json(r.rows);
  } catch (e) { logError('lead-events list', e); res.status(500).json({ error: e.message }); }
});

export default router;
