// SmartRoute: o que fazer com o que não foi entregue (tudo ou só uma parte).
//
// O motorista encerra a parada e ela fica "aguardando" a decisão do supervisor: reentregar em uma data ou devolver.
// Reentregar cria um pedido novo só com o que faltou. Ele entra sozinho na rota de quem levou da primeira vez,
// assim que existir uma rota nesse dia; se até a regra das 20h não existir, o sistema cria uma rota de reentregas.
import { query, pool } from '../db.js';
import { logError } from '../logger.js';
import { createReturn } from './sr-returns.js';
import { PlanError, changeRoute, logRouteChange, organizeRoute, refreshPlan, routeDateFor, spDate, spMinutes } from './sr-route-plan.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const qtyOf = (it) => num(it.qty ?? it.quantity ?? 1);

/**
 * Compara o pedido com o que o motorista entregou. `delivered` traz uma quantidade por produto, na ordem do pedido.
 * Devolve null quando foi tudo entregue.
 */
export function splitDelivery(items, delivered) {
  if (!Array.isArray(delivered) || !Array.isArray(items) || !items.length) return null;
  if (delivered.length !== items.length) throw new PlanError('Os produtos deste pedido mudaram. Atualize a tela e confira de novo.');
  const lines = items.map((it, i) => {
    const qty = qtyOf(it); const got = Number(delivered[i]);
    if (!Number.isFinite(got) || got < 0 || got > qty) throw new PlanError(`Quantidade inválida: ${it.description || it.name || 'produto'}`);
    return { description: it.description || it.name || it.product || 'Produto', unit: it.unit || null, qty, delivered: got };
  });
  if (lines.every((l) => l.delivered === l.qty)) return null;
  if (lines.every((l) => l.delivered === 0)) throw new PlanError('Nada foi entregue. Use "Não entregue".');
  const missing = items.flatMap((it, i) => {
    const left = Math.round((lines[i].qty - lines[i].delivered) * 1000) / 1000;
    if (left <= 0) return [];
    const { quantity, ...rest } = it;
    return [{ ...rest, qty: left, ...(it.total_value != null ? { total_value: Math.round(num(it.total_value) * (left / lines[i].qty) * 100) / 100 } : {}) }];
  });
  return { lines, missing };
}

export const missingText = (lines) => (lines || []).filter((l) => l.delivered < l.qty)
  .map((l) => `${l.description}: entregou ${l.delivered} de ${l.qty}${l.unit ? ` ${l.unit}` : ''}`).join('; ');

/** Tudo o que espera decisão, do mais antigo para o mais novo. */
export async function pendingDecisions(org) {
  const r = await query(
    `SELECT s.id, s.status, s.partial, s.partial_reason, s.delivered_items, s.notes, s.checkout_at, r.planned_date::text AS planned_date,
            p.name, p.city, d.full_name AS driver_name, o.order_number, o.items, COALESCE(o.redelivery_attempt,1) AS attempt
       FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id JOIN smartroute_orders o ON o.id=s.order_id
       LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id LEFT JOIN smartroute_drivers d ON d.id=r.driver_id
      WHERE r.organization_id=$1 AND s.redelivery_status='aguardando' ORDER BY s.checkout_at`, [org]);
  return {
    next_day: routeDateFor(spDate()),
    items: r.rows.map(({ items, delivered_items, notes, partial_reason, ...s }) => ({
      ...s,
      reason: s.partial ? partial_reason : notes,
      missing: s.partial ? missingText(delivered_items) : `Pedido inteiro${items?.length ? ` (${items.length} ${items.length === 1 ? 'produto' : 'produtos'})` : ''}`,
    })),
  };
}

/** Reentregas marcadas para o dia que ainda não entraram em nenhuma rota. */
export async function waitingForRoute(org, date) {
  return (await query(
    `SELECT o.id, p.name, d.full_name AS driver_name FROM smartroute_orders o
       LEFT JOIN smartroute_pdvs p ON p.id=o.pdv_id LEFT JOIN smartroute_drivers d ON d.id=o.redelivery_driver_id
      WHERE o.organization_id=$1 AND o.delivery_date=$2 AND COALESCE(o.redelivery_of,o.return_id) IS NOT NULL AND o.status='pendente' AND o.route_stop_id IS NULL ORDER BY p.name`,
    [org, date])).rows;
}

export async function decideRedelivery(stopId, org, { action, date }, user) {
  if (!['reentregar', 'devolver'].includes(action)) throw new PlanError('Escolha reentregar ou devolver');
  if (action === 'reentregar') {
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(date || '') && !Number.isNaN(Date.parse(date));
    if (!valid || date < spDate() || date > spDate(90)) throw new PlanError('Escolha uma data de hoje em diante');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const s = (await client.query(
      `SELECT s.id, s.order_id, s.route_id, s.pdv_id, s.status, s.partial, s.missing_items, s.partial_reason, s.notes, s.redelivery_status, r.driver_id
         FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id
        WHERE s.id::text=$1 AND r.organization_id=$2 FOR UPDATE OF s`, [stopId, org])).rows[0];
    if (!s) throw new PlanError('Entrega não encontrada', 404);
    if (s.redelivery_status !== 'aguardando') throw new PlanError('Esta entrega já foi resolvida por outra pessoa.', 409);
    let orderId = null;
    const o = (await client.query(`SELECT * FROM smartroute_orders WHERE id=$1`, [s.order_id])).rows[0];
    const items = s.partial ? s.missing_items || [] : o?.items || [];
    if (action === 'reentregar') {
      if (!o) throw new PlanError('O pedido desta entrega foi apagado', 404);
      const full = num(o.value_cents);
      const value = s.partial ? Math.min(full, Math.round(items.reduce((t, i) => t + num(i.total_value), 0) * 100)) : full;
      const weight = s.partial ? (full ? num(o.weight_kg) * (value / full) : 0) : o.weight_kg;
      orderId = (await client.query(
        `INSERT INTO smartroute_orders (organization_id, pdv_id, order_number, weight_kg, volume_m3, value_cents, items, priority, delivery_date, status, notes,
                                        owner_user_id, redelivery_of, redelivery_driver_id, redelivery_attempt, return_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pendente',$10,$11,$12,$13,$14,$15) RETURNING id`,
        [org, o.pdv_id, o.order_number, weight, s.partial ? 0 : o.volume_m3, value, JSON.stringify(items), o.priority, date,
          `Reentrega. ${(s.partial ? s.partial_reason : s.notes) || ''}`.trim(), o.owner_user_id, s.id, s.driver_id, num(o.redelivery_attempt || 1) + 1, o.return_id])).rows[0].id;
      if (o.return_id) await client.query(`UPDATE smartroute_delivery_returns SET replacement_order_id=$2 WHERE id=$1`, [o.return_id, orderId]);
    } else if (o?.return_id) {
      // Era o produto novo de uma troca: o caso volta a pedir uma data, a não ser que uma parte já tenha ficado com o cliente
      if (!s.partial) await client.query(`UPDATE smartroute_delivery_returns SET replacement_order_id=NULL WHERE id=$1`, [o.return_id]);
    } else if (s.driver_id) {
      // O produto volta para o depósito: vira um caso, para alguém conferir. O que nem saiu de lá só passa pelo desconto
      const reason = (s.partial ? s.partial_reason : s.notes) || 'Não entregue';
      await createReturn(client, org, { kind: 'devolucao', driverId: s.driver_id, routeId: s.route_id, stopId: s.id, pdvId: s.pdv_id, reason, items,
        needsReceipt: !/^faltou no caminh/i.test(reason), by: user?.name || user?.email || 'Sistema' });
    }
    await client.query(
      `UPDATE smartroute_route_stops SET redelivery_status=$2, redelivery_order_id=$3, updated_at=NOW() WHERE id=$1`,
      [s.id, action === 'reentregar' ? 'reagendada' : 'devolvida', orderId]);
    await logRouteChange(client, { org, routeId: s.route_id, user, action: action === 'reentregar' ? 'Marcou reentrega' : 'Decidiu devolver',
      detail: action === 'reentregar' ? date.split('-').reverse().join('/') : null });
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
  if (action === 'devolver') return { ok: true };
  // Para hoje, ou depois das 20h para amanhã, a regra da noite não passa mais: resolve agora
  const late = date <= spDate() || (date === spDate(1) && spMinutes() >= 20 * 60);
  await placeRedeliveries(org, date, { createMissing: late, user });
  return { ok: true, waiting: (await waitingForRoute(org, date)).length > 0 };
}

/** Encaixa as reentregas do dia na rota de quem levou da primeira vez. createMissing cria a rota quando não há nenhuma. */
export async function placeRedeliveries(org, date, { createMissing = false, user = null } = {}) {
  const orders = (await query(
    `SELECT o.id, o.pdv_id, o.return_id, d.id AS driver_id, d.vehicle_id, p.name FROM smartroute_orders o
       LEFT JOIN smartroute_drivers d ON d.id=o.redelivery_driver_id AND d.active LEFT JOIN smartroute_pdvs p ON p.id=o.pdv_id
      WHERE o.organization_id=$1 AND o.delivery_date=$2 AND COALESCE(o.redelivery_of,o.return_id) IS NOT NULL AND o.status='pendente' AND o.route_stop_id IS NULL
      ORDER BY o.created_at`, [org, date])).rows;
  const touched = new Set();
  for (const o of orders) {
    try {
      let route = (await query(
        `SELECT id FROM smartroute_routes WHERE organization_id=$1 AND planned_date=$2 AND driver_id IS NOT DISTINCT FROM $3
            AND status IN ('planejada','em_andamento') AND COALESCE(is_template,false)=false ORDER BY created_at LIMIT 1`, [org, date, o.driver_id])).rows[0];
      if (!route && !createMissing) continue;
      if (!route) {
        route = (await query(
          `INSERT INTO smartroute_routes (organization_id, code, driver_id, vehicle_id, planned_date, status) VALUES ($1,$2,$3,$4,$5,'planejada') RETURNING id`,
          [org, `Reentregas ${date.slice(8)}/${date.slice(5, 7)}`, o.driver_id, o.vehicle_id, date])).rows[0];
      }
      await changeRoute(route.id, org, async (client) => {
        const free = (await client.query(`SELECT id FROM smartroute_orders WHERE id=$1 AND status='pendente' AND route_stop_id IS NULL FOR UPDATE`, [o.id])).rows[0];
        if (!free) return;
        const st = (await client.query(
          `INSERT INTO smartroute_route_stops (route_id, order_id, pdv_id, sequence)
           SELECT $1,$2,$3,COALESCE(MAX(sequence),0)+1 FROM smartroute_route_stops WHERE route_id=$1 RETURNING id`, [route.id, o.id, o.pdv_id])).rows[0];
        await client.query(`UPDATE smartroute_orders SET status='em_rota', route_stop_id=$2, updated_at=NOW() WHERE id=$1`, [o.id, st.id]);
        await refreshPlan(client, route.id, org);
        await logRouteChange(client, { org, routeId: route.id, user, action: o.return_id ? 'Entrou uma troca' : 'Entrou uma reentrega', detail: o.name });
      });
      touched.add(route.id);
    } catch (e) { logError('smartroute.placeRedeliveries', e); }
  }
  // Com a rota na rua a reentrega fica por último; antes disso, entra na melhor posição
  for (const id of touched) {
    const r = (await query(`SELECT status, released_at, romaneio_number FROM smartroute_routes WHERE id=$1`, [id])).rows[0];
    if (r?.status !== 'planejada') continue;
    const release = createMissing && !r.romaneio_number;
    if (release || r.released_at) await organizeRoute(id, org, { user, reason: 'Organizou com a reentrega', release }).catch((e) => logError('smartroute.placeRedeliveries', e));
  }
  return touched.size;
}

/** Tirou da rota uma reentrega ou troca: ela volta para a lista de decisões, para ninguém esquecer. Devolve true se era uma delas. */
export async function undoRedelivery(client, orderId) {
  const o = (await client.query(`DELETE FROM smartroute_orders WHERE id=$1 AND COALESCE(redelivery_of,return_id) IS NOT NULL RETURNING redelivery_of, return_id`, [orderId])).rows[0];
  if (o?.redelivery_of) await client.query(`UPDATE smartroute_route_stops SET redelivery_status='aguardando', redelivery_order_id=NULL WHERE id=$1`, [o.redelivery_of]);
  if (o?.return_id) {
    await client.query(`UPDATE smartroute_delivery_returns SET replacement_order_id=(SELECT order_id FROM smartroute_route_stops WHERE id=$2) WHERE id=$1`, [o.return_id, o.redelivery_of]);
  }
  return !!o;
}
