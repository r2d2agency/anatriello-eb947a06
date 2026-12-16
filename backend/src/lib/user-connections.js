import { query } from '../db.js';

// Mesma ordem de prioridade do getUserOrg do crm.js (owner > admin > demais,
// vínculo mais antigo como desempate) -- precisa ser igual entre os arquivos.
export async function getUserOrganization(userId) {
  const result = await query(
    `SELECT om.organization_id, om.role
     FROM organization_members om
     WHERE om.user_id = $1
     ORDER BY (CASE WHEN om.role = 'owner' THEN 0 WHEN om.role = 'admin' THEN 1 ELSE 2 END), om.created_at ASC
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] || null;
}

/**
 * Conexões que o usuário acessa no chat. Regra única para a lista de conexões,
 * as conversas e o menu:
 *   1. conexões marcadas no cadastro do usuário (se ele também está em grupo de
 *      acesso, só as que o grupo libera; owner/admin não têm esse corte);
 *   2. conexões dos grupos de acesso dele;
 *   3. nada marcado e sem grupo: nenhuma, inclusive para owner/admin. É a regra
 *      da Anatriello: muita gente da organização só usa RH, ponto ou rotas e não
 *      pode passar a ler conversas de clientes.
 */
export async function getUserConnections(userId) {
  const userOrg = await getUserOrganization(userId);
  const isAdmin = ['owner', 'admin'].includes(userOrg?.role);

  const direct = await query(
    `SELECT DISTINCT connection_id FROM connection_members WHERE user_id = $1`,
    [userId]
  );
  const directIds = direct.rows.map((r) => r.connection_id);
  if (directIds.length > 0 && isAdmin) return directIds;

  const groups = await query(
    `SELECT access_group_id FROM access_group_members WHERE user_id = $1`,
    [userId]
  );
  if (groups.rows.length > 0) {
    const groupConns = await query(
      `SELECT DISTINCT connection_id FROM access_group_connections WHERE access_group_id = ANY($1)`,
      [groups.rows.map((r) => r.access_group_id)]
    );
    const groupIds = groupConns.rows.map((r) => r.connection_id);
    return directIds.length > 0 ? groupIds.filter((id) => directIds.includes(id)) : groupIds;
  }

  return directIds;
}
