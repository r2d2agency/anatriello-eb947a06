// ============================================
// CRM CONDITION RULES (se... então... senão)
// ============================================
// Formato de crm_stage_automations.condition_rules:
//   { rules: [{ id, conditions: [{ id, join, variable, operator, value }], ...ação }],
//     else: { ...ação } }
//   ação: { action: 'default' | 'flow' | 'move' | 'none', flow_id, funnel_id, stage_id, owner }
//
// Vale a primeira regra atendida, de cima para baixo. Dentro da regra, "join"
// liga a condição à anterior, e o E é avaliado antes do OU.
// ============================================

import { query } from '../db.js';
import { validateOwner } from './crm-owner-assignment.js';

const RULE_ACTIONS = ['default', 'flow', 'move', 'none'];

function parse(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Regras da etapa. Converte o formato antigo (verdadeiro/falso) quando ainda não foi regravado. */
export function getConditionRules(config) {
  const saved = parse(config.condition_rules);
  if (saved) return { rules: saved.rules || [], else: saved.else || { action: 'default' } };

  const conditions = parse(config.conditions);
  if (!Array.isArray(conditions) || conditions.length === 0) {
    return { rules: [], else: { action: 'default' } };
  }
  const branch = (flowId, stageId) => {
    if (stageId && stageId !== config.stage_id) return { action: 'move', flow_id: null, funnel_id: null, stage_id: stageId };
    if (flowId) return { action: 'flow', flow_id: flowId, funnel_id: null, stage_id: null };
    return { action: 'default', flow_id: null, funnel_id: null, stage_id: null };
  };
  const join = config.condition_logic === 'or' ? 'or' : 'and';
  return {
    rules: [{
      id: 'r_1',
      conditions: conditions.map((c) => ({ ...c, join })),
      ...branch(config.condition_true_flow_id, config.condition_true_stage_id),
    }],
    else: branch(config.condition_false_flow_id, config.condition_false_stage_id),
  };
}

/** O formato antigo não guarda o funil do destino; a tela precisa dele. */
export async function getConditionRulesWithFunnels(config) {
  const result = getConditionRules(config);
  const missing = [...result.rules, result.else].filter((r) => r.action === 'move' && r.stage_id && !r.funnel_id);
  if (missing.length) {
    const stages = await query(`SELECT id, funnel_id FROM crm_stages WHERE id = ANY($1::uuid[])`, [missing.map((r) => r.stage_id)]);
    for (const r of missing) r.funnel_id = stages.rows.find((s) => s.id === r.stage_id)?.funnel_id || null;
  }
  return result;
}

/** Grupos de E separados por OU: basta um grupo inteiro verdadeiro. */
export function matchesConditions(conditions, test) {
  const groups = [];
  (conditions || []).forEach((c, i) => {
    if (i === 0 || c.join === 'or') groups.push([]);
    groups[groups.length - 1].push(c);
  });
  return groups.some((group) => group.every(test));
}

/** Retorna a ação que vale para o card e o rótulo dela, ou null se a etapa não tem regras. */
export function pickConditionRule(config, test) {
  const { rules, else: otherwise } = getConditionRules(config);
  if (!rules.length) return null;
  const index = rules.findIndex((r) => matchesConditions(r.conditions, test));
  return index >= 0
    ? { label: `Regra ${index + 1}`, ...rules[index] }
    : { label: 'Senão', ...otherwise };
}

/** Retorna a mensagem de erro, ou null se as regras podem ser salvas. */
export async function validateConditionRules(value, { stageId, organizationId, userId }) {
  if (!value || !Array.isArray(value.rules) || typeof value.else !== 'object' || !value.else) {
    return 'Regras de condição inválidas';
  }
  const entries = value.rules.map((r, i) => [`Regra ${i + 1}`, r]);
  if (value.rules.length) entries.push(['Senão', value.else]);

  for (const [label, rule] of entries) {
    if (label !== 'Senão') {
      if (!Array.isArray(rule?.conditions) || !rule.conditions.length || rule.conditions.some((c) => !c?.variable?.trim())) {
        return `${label}: escolha o campo em todas as condições`;
      }
    }
    if (!RULE_ACTIONS.includes(rule.action)) return `${label}: ação inválida`;
    if (rule.action === 'flow') {
      const flow = rule.flow_id && await query(
        `SELECT 1 FROM flows WHERE id = $1
            AND organization_id IN (SELECT organization_id FROM organization_members WHERE user_id = $2)`,
        [rule.flow_id, userId]
      );
      if (!flow?.rows[0]) return `${label}: escolha o fluxo`;
    }
    if (rule.action === 'move') {
      if (rule.stage_id === stageId) return `${label}: o destino não pode ser a própria etapa`;
      const stage = rule.stage_id && await query(
        `SELECT 1 FROM crm_stages s JOIN crm_funnels f ON f.id = s.funnel_id
          WHERE s.id = $1 AND f.organization_id = $2`,
        [rule.stage_id, organizationId]
      );
      if (!stage?.rows[0]) return `${label}: escolha o funil e a etapa de destino`;
      const ownerError = await validateOwner(rule.owner, organizationId);
      if (ownerError) return `${label}: ${ownerError}`;
    }
  }
  return null;
}
