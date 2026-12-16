// ============================================
// CRM OWNER ASSIGNMENT (trocar o responsável ao mover/copiar o card)
// ============================================
// Campo "owner" das ações que movem ou copiam o card:
//   null                                          mantém o responsável atual
//   { mode: 'fixed', user_ids: [id] }             sempre a mesma pessoa
//   { mode: 'round_robin', user_ids: [id, ...] }  uma pessoa por card, em rodízio
//
// A vez do rodízio fica em crm_owner_rotations, uma fila por regra da etapa.
// ============================================

import { query } from '../db.js';

/** Retorna a mensagem de erro, ou null se a escolha pode ser salva. */
export async function validateOwner(owner, organizationId) {
  if (owner == null) return null;
  const ids = owner.user_ids;
  if (!['fixed', 'round_robin'].includes(owner.mode) || !Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    return 'escolha de responsável inválida';
  }
  if (owner.mode === 'fixed' && ids.length !== 1) return 'escolha o novo responsável';
  if (owner.mode === 'round_robin' && new Set(ids).size < 2) return 'escolha pelo menos 2 pessoas para o rodízio';

  const members = await query(
    `SELECT DISTINCT user_id::text FROM organization_members WHERE organization_id = $1 AND user_id::text = ANY($2::text[])`,
    [organizationId, ids]
  );
  return members.rows.length === new Set(ids).size ? null : 'um dos responsáveis escolhidos não faz mais parte da organização';
}

/**
 * Troca o responsável do card dentro da transação de `client`.
 * Retorna { owner_name } ou { owner_warning } para o log, ou {} se nada foi pedido.
 * Quem saiu da organização ou está inativo é pulado.
 */
export async function assignOwner(client, { owner, dealId, stageId, ruleKey, organizationId }) {
  if (!owner?.user_ids?.length) return {};
  const ids = owner.user_ids;

  const active = new Map((await client.query(
    `SELECT u.id, u.name FROM organization_members om JOIN users u ON u.id = om.user_id
      WHERE om.organization_id = $1 AND COALESCE(om.is_active, true) AND u.id::text = ANY($2::text[])`,
    [organizationId, ids]
  )).rows.map((u) => [u.id, u.name]));
  if (!active.size) return { owner_warning: 'Responsável não alterado: ninguém escolhido está ativo na organização' };

  let nextId = ids[0];
  if (owner.mode === 'round_robin') {
    await client.query(
      `INSERT INTO crm_owner_rotations (stage_id, rule_key) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [stageId, ruleKey]
    );
    // O lock faz cards simultâneos pegarem pessoas diferentes
    const last = (await client.query(
      `SELECT last_user_id FROM crm_owner_rotations WHERE stage_id = $1 AND rule_key = $2 FOR UPDATE`,
      [stageId, ruleKey]
    )).rows[0]?.last_user_id;
    const start = ids.indexOf(last) + 1;
    nextId = [...ids.slice(start), ...ids.slice(0, start)].find((id) => active.has(id));
    await client.query(
      `UPDATE crm_owner_rotations SET last_user_id = $3 WHERE stage_id = $1 AND rule_key = $2`,
      [stageId, ruleKey, nextId]
    );
  }

  const ownerName = active.get(nextId);
  const before = (await client.query(
    `SELECT d.owner_id, u.name FROM crm_deals d LEFT JOIN users u ON u.id = d.owner_id WHERE d.id = $1`,
    [dealId]
  )).rows[0];
  if (before?.owner_id !== nextId) {
    await client.query(`UPDATE crm_deals SET owner_id = $1, updated_at = NOW() WHERE id = $2`, [nextId, dealId]);
    await client.query(
      `INSERT INTO crm_deal_history (deal_id, action, from_value, to_value, notes)
       VALUES ($1, 'owner_changed', $2, $3, 'Responsável definido pela automação da etapa')`,
      [dealId, before?.name || 'Nenhum', ownerName]
    );
  }
  return { owner_name: ownerName };
}
