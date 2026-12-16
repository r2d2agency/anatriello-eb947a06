// ============================================
// CRM CARD ACTIONS (copiar / mover card)
// ============================================
// Regras configuradas por etapa em crm_stage_automations.card_actions:
//   [{ id, trigger: 'stage_enter' | 'deal_won',
//      action: 'copy' | 'move', funnel_id, stage_id,
//      owner }]   responsável no destino (ver crm-owner-assignment.js)
//
// Toda execução (sucesso, ignorada ou erro) é gravada em crm_automation_logs,
// que alimenta o painel "Últimas execuções" do editor de etapa.
// ============================================

import { pool, query } from '../db.js';
import { logInfo, logError } from '../logger.js';
import { assignOwner } from './crm-owner-assignment.js';

export const CARD_TRIGGERS = ['stage_enter', 'deal_won'];
export const CARD_ACTIONS = ['copy', 'move'];

let schemaPromise = null;

/** Garante as colunas usadas aqui (idempotente; tenta de novo se falhar). */
export function ensureCardActionsSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await query(`ALTER TABLE crm_stage_automations ADD COLUMN IF NOT EXISTS card_actions JSONB DEFAULT '[]'::jsonb`);
      await query(`ALTER TABLE crm_stage_automations ADD COLUMN IF NOT EXISTS welcome_meta_template JSONB`);
      await query(`ALTER TABLE crm_stage_automations ADD COLUMN IF NOT EXISTS condition_rules JSONB`);
      await query(`ALTER TABLE crm_stage_automations ADD COLUMN IF NOT EXISTS notifications JSONB DEFAULT '[]'::jsonb`);
      await query(`ALTER TABLE crm_stage_automations ADD COLUMN IF NOT EXISTS no_reply_owner JSONB`);
      await query(`CREATE TABLE IF NOT EXISTS crm_owner_rotations (
        stage_id UUID NOT NULL REFERENCES crm_stages(id) ON DELETE CASCADE,
        rule_key TEXT NOT NULL,
        last_user_id UUID,
        PRIMARY KEY (stage_id, rule_key)
      )`);
      await query(`ALTER TABLE organization_members ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true`);
      await query(`ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS copied_from_deal_id UUID REFERENCES crm_deals(id) ON DELETE SET NULL`);
      await query(`ALTER TABLE crm_deals ADD COLUMN IF NOT EXISTS copied_to_stage_id UUID`);
      await query(`CREATE INDEX IF NOT EXISTS idx_crm_deals_copied_from ON crm_deals(copied_from_deal_id) WHERE copied_from_deal_id IS NOT NULL`);
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

function parseCardActions(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Grava no log de automações sem nunca derrubar quem chamou. */
export async function logAutomation(dealId, action, details, dealAutomationId = null) {
  try {
    await query(
      `INSERT INTO crm_automation_logs (deal_automation_id, deal_id, action, details)
       VALUES ($1, $2, $3, $4)`,
      [dealAutomationId, dealId, action, JSON.stringify(details || {})]
    );
  } catch (err) {
    logError('[card-actions] falha ao gravar log', err);
  }
}

function addHistory(client, dealId, action, fromValue, toValue, notes) {
  return client.query(
    `INSERT INTO crm_deal_history (deal_id, action, from_value, to_value, notes)
     VALUES ($1, $2, $3, $4, $5)`,
    [dealId, action, fromValue, toValue, notes]
  );
}

/**
 * Executa uma regra dentro de uma transação. Retorna { target, skipped?, newDealId?, owner }.
 * "owner" traz os dados da troca de responsável para o log.
 * O lock na linha do card evita cópia duplicada quando duas chamadas chegam juntas.
 */
export async function applyRule(rule, dealId, stageId, organizationId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const deal = (await client.query(
      `SELECT * FROM crm_deals WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [dealId, organizationId]
    )).rows[0];
    if (!deal) throw new Error('Card não encontrado');

    const stage = (await client.query(
      `SELECT s.id, s.name, s.funnel_id, f.name AS funnel_name
         FROM crm_stages s
         JOIN crm_funnels f ON f.id = s.funnel_id
        WHERE s.id = $1 AND f.organization_id = $2`,
      [rule.stage_id, organizationId]
    )).rows[0];
    if (!stage) throw new Error('A etapa de destino não existe mais. Edite a automação e escolha outra.');

    const target = `${stage.funnel_name} / ${stage.name}`;
    const skip = async (reason) => {
      await client.query('ROLLBACK');
      return { target, skipped: reason };
    };

    if (deal.stage_id !== stageId) return await skip('O card já saiu desta coluna');

    const position = Number((await client.query(
      `SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM crm_deals
        WHERE stage_id = $1 AND organization_id = $2`,
      [stage.id, organizationId]
    )).rows[0].pos);

    const ownerFor = (id) => assignOwner(client, {
      owner: rule.owner, dealId: id, stageId, ruleKey: String(rule.id || 'else'), organizationId,
    });

    if (rule.action === 'move') {
      await client.query(
        `UPDATE crm_deals
            SET funnel_id = $1, stage_id = $2, position = $3, last_activity_at = NOW(), updated_at = NOW()
          WHERE id = $4`,
        [stage.funnel_id, stage.id, position, dealId]
      );
      const from = (await client.query(`SELECT name FROM crm_stages WHERE id = $1`, [stageId])).rows[0];
      await addHistory(client, dealId, 'stage_changed', from?.name || null, target, 'Movido pela automação da etapa');
      const owner = await ownerFor(dealId);
      await client.query('COMMIT');
      return { target, owner };
    }

    const existing = await client.query(
      `SELECT 1 FROM crm_deals WHERE copied_from_deal_id = $1 AND copied_to_stage_id = $2 LIMIT 1`,
      [dealId, stage.id]
    );
    if (existing.rows[0]) return await skip('Este card já foi copiado para esse destino');

    // A cópia nasce aberta; tarefas, anexos e propostas ficam só no card original.
    const copy = (await client.query(
      `INSERT INTO crm_deals
         (organization_id, funnel_id, stage_id, position, company_id, owner_id, group_id, title, value,
          probability, expected_close_date, description, tags, custom_fields, created_by, status,
          copied_from_deal_id, copied_to_stage_id)
       SELECT organization_id, $2::uuid, $3::uuid, $4::int, company_id, owner_id, group_id, title, value,
              probability, expected_close_date, description, tags, custom_fields, created_by, 'open',
              id, $3::uuid
         FROM crm_deals WHERE id = $1
       RETURNING id`,
      [dealId, stage.funnel_id, stage.id, position]
    )).rows[0];

    await client.query(
      `INSERT INTO crm_deal_contacts (deal_id, contact_id, is_primary, role)
       SELECT $2::uuid, contact_id, is_primary, role FROM crm_deal_contacts WHERE deal_id = $1`,
      [dealId, copy.id]
    );
    await addHistory(client, copy.id, 'created', null, deal.title, 'Cópia criada pela automação da etapa');
    await addHistory(client, dealId, 'automation_copied', null, target, null);
    const owner = await ownerFor(copy.id);
    await client.query('COMMIT');

    return { target, newDealId: copy.id, owner };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Dados que dependem de tabelas/colunas opcionais: uma falha não desfaz a cópia. */
async function copyOptionalData(fromId, toId) {
  const statements = [
    `UPDATE crm_deals n SET lead_source_id = o.lead_source_id FROM crm_deals o WHERE o.id = $1 AND n.id = $2`,
    `UPDATE crm_deals n SET source = o.source FROM crm_deals o WHERE o.id = $1 AND n.id = $2`,
    `INSERT INTO crm_deal_segments (deal_id, segment_id)
     SELECT $2::uuid, segment_id FROM crm_deal_segments WHERE deal_id = $1`,
    `INSERT INTO crm_deal_items
       (organization_id, deal_id, catalog_item_id, category_name, item_type, name, code, description,
        unit, recurrence, quantity, unit_price, discount_percent, created_by)
     SELECT organization_id, $2::uuid, catalog_item_id, category_name, item_type, name, code, description,
            unit, recurrence, quantity, unit_price, discount_percent, created_by
       FROM crm_deal_items WHERE deal_id = $1`,
  ];
  const errors = [];
  for (const sql of statements) {
    try {
      await query(sql, [fromId, toId]);
    } catch (err) {
      errors.push(err.message);
    }
  }
  return errors;
}

/**
 * Executa as ações de card da etapa para um gatilho.
 *
 * ctx.only       'copy' | 'move' para executar só um tipo
 * ctx.visited    etapas já percorridas nesta cadeia (impede loop A → B → A)
 * ctx.cardsOnly  no destino, executa só ações de card (sem mensagens/fluxos)
 *
 * Retorna true se o card foi movido para outra etapa.
 */
export async function runCardActions(dealId, stageId, organizationId, trigger, ctx = {}) {
  let rules;
  try {
    await ensureCardActionsSchema();
    const cfg = await query(
      `SELECT card_actions FROM crm_stage_automations WHERE stage_id = $1 AND is_active = true`,
      [stageId]
    );
    rules = parseCardActions(cfg.rows[0]?.card_actions).filter((r) => r?.trigger === trigger);
  } catch (err) {
    logError('[card-actions] falha ao carregar regras', err);
    await logAutomation(dealId, 'card_action_failed', { stage_id: stageId, trigger, error: err.message });
    return false;
  }

  // Cópias antes de movimentações: depois de mover, o card já não está nesta etapa.
  const ordered = ['copy', 'move']
    .filter((action) => !ctx.only || ctx.only === action)
    .flatMap((action) => rules.filter((r) => r.action === action));

  const visited = [...(ctx.visited || []), stageId];

  for (const rule of ordered) {
    const details = { stage_id: stageId, trigger, card_action: rule.action, to_stage_id: rule.stage_id };
    try {
      if (visited.includes(rule.stage_id)) {
        await logAutomation(dealId, 'card_action_skipped', {
          ...details,
          reason: 'Destino já percorrido nesta sequência (evita loop entre etapas)',
        });
        continue;
      }

      const result = await applyRule(rule, dealId, stageId, organizationId);
      if (result.skipped) {
        await logAutomation(dealId, 'card_action_skipped', { ...details, target: result.target, reason: result.skipped });
        continue;
      }

      if (rule.action === 'copy') {
        const warnings = await copyOptionalData(dealId, result.newDealId);
        await logAutomation(dealId, 'card_copied', {
          ...details,
          target: result.target,
          new_deal_id: result.newDealId,
          ...result.owner,
          ...(warnings.length ? { warnings } : {}),
        });
      } else {
        await logAutomation(dealId, 'card_moved', { ...details, target: result.target, ...result.owner });
      }
      logInfo(`[card-actions] ${rule.action} deal=${dealId} -> ${result.target}`);

      // O card que chegou ao destino também dispara as automações de lá.
      // Sem await: uma mensagem com atraso no destino não pode travar a tela.
      enterStage(result.newDealId || dealId, rule.stage_id, organizationId, { visited, cardsOnly: ctx.cardsOnly })
        .catch((err) => logError('[card-actions] automação do destino falhou', err));

      if (rule.action === 'move') return true;
    } catch (err) {
      logError(`[card-actions] ${rule.action} falhou para deal ${dealId}`, err);
      await logAutomation(dealId, 'card_action_failed', { ...details, error: err.message });
    }
  }
  return false;
}

async function enterStage(dealId, stageId, organizationId, ctx) {
  if (ctx.cardsOnly) {
    return runCardActions(dealId, stageId, organizationId, 'stage_enter', ctx);
  }
  // import dinâmico: crm-automation-scheduler importa este módulo
  const { onDealStageChanged } = await import('../crm-automation-scheduler.js');
  return onDealStageChanged(dealId, stageId, organizationId, ctx);
}
