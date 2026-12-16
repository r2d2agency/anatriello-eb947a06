import { query } from '../db.js';
import { logError } from '../logger.js';

/**
 * Tipos de tarefa por empresa (Solicitação, Correção, Bug, Ajuste, Melhoria...).
 * Cada empresa começa com os tipos padrão e edita no Gestor de Tarefas.
 * Excluir só arquiva: os cards antigos continuam mostrando o tipo.
 */
export const DEFAULT_TASK_TYPES = [
  { name: 'Solicitação', color: '#3b82f6' },
  { name: 'Correção', color: '#f97316' },
  { name: 'Bug', color: '#ef4444' },
  { name: 'Ajuste', color: '#eab308' },
  { name: 'Melhoria', color: '#10b981' },
];

let schemaReady = null;
export function ensureTaskTypesSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await query(`
        CREATE TABLE IF NOT EXISTS task_types (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL,
          name VARCHAR(60) NOT NULL,
          color VARCHAR(20) NOT NULL DEFAULT '#6366f1',
          position INT NOT NULL DEFAULT 0,
          client_visible BOOLEAN NOT NULL DEFAULT true,
          archived_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
      await query(`CREATE INDEX IF NOT EXISTS idx_task_types_org ON task_types(organization_id)`);
      // Sem nomes repetidos entre os tipos ativos da empresa
      await query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_task_types_org_name ON task_types(organization_id, LOWER(name)) WHERE archived_at IS NULL`);
      await query(`ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS type_id UUID`);
      await query(`CREATE INDEX IF NOT EXISTS idx_task_cards_type ON task_cards(type_id)`);
    })().catch((e) => {
      schemaReady = null;
      logError('[task-types] schema', e);
      throw e;
    });
  }
  return schemaReady;
}

/** Cria os tipos padrão na primeira vez que a empresa usa */
async function seed(orgId) {
  const has = await query(`SELECT 1 FROM task_types WHERE organization_id = $1 LIMIT 1`, [orgId]);
  if (has.rows[0]) return;
  // Duas abas abrindo juntas: o índice único segura nomes repetidos
  for (const [i, t] of DEFAULT_TASK_TYPES.entries()) {
    await query(
      `INSERT INTO task_types (organization_id, name, color, position) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [orgId, t.name, t.color, i]
    );
  }
}

export async function listTaskTypes(orgId, { clientOnly = false } = {}) {
  await ensureTaskTypesSchema();
  await seed(orgId);
  const r = await query(
    `SELECT id, name, color, position, client_visible FROM task_types
      WHERE organization_id = $1 AND archived_at IS NULL ${clientOnly ? 'AND client_visible = true' : ''}
      ORDER BY position, created_at`,
    [orgId]
  );
  return r.rows;
}

/** Devolve o id se o tipo é da empresa e está ativo (e liberado ao cliente, se pedido); senão null */
export async function validTaskTypeId(orgId, typeId, { clientOnly = false } = {}) {
  if (!typeId || !/^[0-9a-f-]{36}$/i.test(String(typeId))) return null;
  await ensureTaskTypesSchema();
  const r = await query(
    `SELECT id FROM task_types WHERE id = $1 AND organization_id = $2 AND archived_at IS NULL
       ${clientOnly ? 'AND client_visible = true' : ''}`,
    [typeId, orgId]
  );
  return r.rows[0]?.id || null;
}
