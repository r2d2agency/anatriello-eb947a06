// SmartRoute: devoluções e trocas.
//
// Cada registro é um caso que fica aberto até terminar tudo o que ele precisa:
//   1. o produto chegar ao depósito e alguém conferir;
//   2. na troca não feita na hora, o produto novo ser entregue (vira um pedido e entra sozinho em uma rota);
//   3. na devolução, alguém dizer se há desconto ou crédito e, havendo, marcar como feito.
// Quando não falta nada, o caso fecha sozinho (settleReturns é a única regra de fechamento).
import { query, pool } from '../db.js';
import { PlanError, routeDateFor, spDate, spMinutes } from './sr-route-plan.js';

const text = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const br = (d) => d.split('-').reverse().join('/');
const who = (user) => user?.name || user?.email || 'Sistema';
const entry = (quem, acao, detalhe, at) => JSON.stringify([{ at: (at ? new Date(at) : new Date()).toISOString(), quem, acao, detalhe: detalhe || null }]);

function cleanItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 100).map((i) => ({
    description: text(i?.description ?? i?.descricao, 200), qty: Number(i?.qty ?? i?.quantidade), unit: text(i?.unit, 20) || null,
  })).filter((i) => i.description && i.qty > 0 && i.qty <= 100000);
}

/** Abre o caso. `db` pode ser o cliente de uma transação. */
export async function createReturn(db, org, r) {
  const kind = r.kind === 'troca' ? 'troca' : 'devolucao';
  const items = cleanItems(r.items);
  const reason = text(r.reason);
  if (!reason) throw new PlanError('Escolha o motivo');
  if (!items.length && r.strict) throw new PlanError('Escolha o produto e a quantidade');
  const photos = (Array.isArray(r.photos) ? r.photos : []).filter((p) => typeof p === 'string' && p).slice(0, 6);
  return (await db.query(
    `INSERT INTO smartroute_delivery_returns
       (organization_id, driver_id, route_id, stop_id, pdv_id, kind, reason, note, items, photos, receiver_name, replaced_now, needs_receipt, finance, lat, lng, created_at, history)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15,$16,COALESCE($17,NOW()),$18::jsonb) RETURNING id, kind, reason, items, created_at`,
    [org, r.driverId, r.routeId || null, r.stopId || null, r.pdvId || null, kind, reason, text(r.note, 1000) || null, JSON.stringify(items), JSON.stringify(photos),
      text(r.receiver) || null, kind === 'troca' && !!r.replacedNow, r.needsReceipt !== false, kind === 'troca' ? 'nao' : null, r.lat ?? null, r.lng ?? null, r.at || null,
      entry(r.by || 'Motorista', kind === 'troca' ? (r.replacedNow ? 'Registrou a troca, feita na hora' : 'Registrou a troca') : 'Registrou a devolução', null, r.at)])).rows[0];
}

const REPLACED = `(x.kind<>'troca' OR x.replaced_now OR EXISTS (
  SELECT 1 FROM smartroute_orders o JOIN smartroute_route_stops s ON s.id=o.route_stop_id
   WHERE o.id=x.replacement_order_id AND s.status='concluida' AND (NOT COALESCE(s.partial,false) OR s.redelivery_status='devolvida')))`;

async function settleReturns(org) {
  await query(
    `UPDATE smartroute_delivery_returns x SET closed_at=NOW(), history=x.history || $2::jsonb
      WHERE x.organization_id=$1 AND x.closed_at IS NULL AND (x.received_at IS NOT NULL OR NOT x.needs_receipt) AND x.finance IN ('nao','feito') AND ${REPLACED}`,
    [org, entry('Sistema', 'Caso resolvido')]);
}

export async function countOpenReturns(org) {
  await settleReturns(org);
  return (await query(`SELECT COUNT(*)::int AS n FROM smartroute_delivery_returns WHERE organization_id=$1 AND closed_at IS NULL`, [org])).rows[0].n;
}

export async function listReturns(org, { closed = false, search = '' } = {}) {
  await settleReturns(org);
  const r = await query(
    `SELECT x.id, x.kind, x.reason, x.note, x.items, jsonb_array_length(COALESCE(x.photos,'[]'::jsonb)) AS photos, x.replaced_now, x.needs_receipt, x.received_at, x.received_by,
            x.destination, x.finance, x.closed_at, x.created_at, x.history, p.name, p.city, d.full_name AS driver_name,
            ${REPLACED} AS replaced, o.delivery_date::text AS replacement_date, s.status AS replacement_status, rt.planned_date::text AS replacement_route_date,
            GREATEST(0, (NOW() AT TIME ZONE 'America/Sao_Paulo')::date - (x.created_at AT TIME ZONE 'America/Sao_Paulo')::date) AS days_open
       FROM smartroute_delivery_returns x
       LEFT JOIN smartroute_pdvs p ON p.id=x.pdv_id LEFT JOIN smartroute_drivers d ON d.id=x.driver_id
       LEFT JOIN smartroute_orders o ON o.id=x.replacement_order_id LEFT JOIN smartroute_route_stops s ON s.id=o.route_stop_id LEFT JOIN smartroute_routes rt ON rt.id=s.route_id
      WHERE x.organization_id=$1 AND (x.closed_at IS NOT NULL)=$2
        AND ($3='' OR p.name ILIKE '%'||$3||'%' OR d.full_name ILIKE '%'||$3||'%' OR x.reason ILIKE '%'||$3||'%' OR x.items::text ILIKE '%'||$3||'%')
      ORDER BY CASE WHEN $2 THEN x.closed_at END DESC, x.created_at LIMIT 300`, [org, closed, text(search, 80).replace(/[%_\\]/g, '\\$&')]);
  return { next_day: routeDateFor(spDate()), items: r.rows };
}

export async function returnPhotos(id, org) {
  const r = (await query(`SELECT photos FROM smartroute_delivery_returns WHERE id::text=$1 AND organization_id=$2`, [id, org])).rows[0];
  if (!r) throw new PlanError('Registro não encontrado', 404);
  return r.photos || [];
}

/** Um passo do caso. Cada passo só vale uma vez: se outra pessoa já fez, avisa. */
export async function stepReturn(id, org, body, user) {
  const { action, date } = body;
  const note = text(body.note, 1000);
  let place = null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const x = (await client.query(`SELECT * FROM smartroute_delivery_returns WHERE id::text=$1 AND organization_id=$2 FOR UPDATE`, [id, org])).rows[0];
    if (!x) throw new PlanError('Registro não encontrado', 404);
    const save = (set, args, acao, detalhe) => client.query(
      `UPDATE smartroute_delivery_returns SET ${set ? `${set}, ` : ''}history=history || $2::jsonb WHERE id=$1`, [x.id, entry(who(user), acao, detalhe), ...args]);
    const only = (cond) => { if (!cond || (x.closed_at && action !== 'reabrir')) throw new PlanError('Outra pessoa já resolveu este passo. Atualize a tela.', 409); };

    if (action === 'receber') {
      only(x.needs_receipt && !x.received_at);
      if (!['descarte', 'estoque'].includes(body.destination)) throw new PlanError('Diga se o produto foi para descarte ou voltou ao estoque');
      await save('received_at=NOW(), received_by=$3, destination=$4', [who(user), body.destination], 'Conferiu o produto no depósito',
        [body.destination === 'descarte' ? 'Descarte' : 'Voltou ao estoque', note].filter(Boolean).join('. '));
    } else if (action === 'nao_chegou') {
      only(x.needs_receipt && !x.received_at);
      if (!note) throw new PlanError('Conte o que aconteceu com o produto');
      await save('needs_receipt=false', [], 'O produto não chegou ao depósito', note);
    } else if (action === 'produto_novo') {
      only(x.kind === 'troca' && !x.replaced_now && !x.replacement_order_id);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || Number.isNaN(Date.parse(date)) || date < spDate() || date > spDate(90)) throw new PlanError('Escolha uma data de hoje em diante');
      if (!x.pdv_id) throw new PlanError('Este registro está sem cliente');
      const o = (await client.query(
        `INSERT INTO smartroute_orders (organization_id, pdv_id, order_number, value_cents, items, delivery_date, status, notes, return_id, redelivery_driver_id, redelivery_attempt)
         SELECT $1,$2,(SELECT o.order_number FROM smartroute_route_stops s JOIN smartroute_orders o ON o.id=s.order_id WHERE s.id=$3),0,$4,$5,'pendente',$6,$7,$8,1 RETURNING id`,
        [org, x.pdv_id, x.stop_id, JSON.stringify(x.items || []), date, `Troca: entregar produto novo no lugar do devolvido. Motivo: ${x.reason}`, x.id, x.driver_id])).rows[0];
      await save('replacement_order_id=$3', [o.id], 'Marcou a entrega do produto novo', br(date));
      place = date;
    } else if (action === 'sem_troca') {
      only(x.kind === 'troca' && !x.replaced_now && !x.replacement_order_id);
      await save(`kind='devolucao', finance=NULL`, [], 'Desistiu da troca: virou devolução', note);
    } else if (action === 'financeiro') {
      only(x.finance == null);
      await save('finance=$3', [body.needed ? 'pendente' : 'nao'], body.needed ? 'Precisa de desconto ou crédito' : 'Não precisa de desconto', note);
    } else if (action === 'financeiro_feito') {
      only(x.finance === 'pendente');
      await save(`finance='feito'`, [], 'Desconto ou crédito feito', note);
    } else if (action === 'anotar') {
      if (!note) throw new PlanError('Escreva a anotação');
      await save('', [], 'Anotou', note);
    } else if (action === 'reabrir') {
      if (!x.closed_at) throw new PlanError('Este caso já está aberto', 409);
      await save(`closed_at=NULL, received_at=NULL, received_by=NULL, destination=NULL, finance=CASE WHEN kind='troca' THEN 'nao' END`, [], 'Reabriu o caso', note);
    } else throw new PlanError('Ação desconhecida');
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
  if (place) {
    const { placeRedeliveries } = await import('./sr-redelivery.js');
    await placeRedeliveries(org, place, { createMissing: place <= spDate() || (place === spDate(1) && spMinutes() >= 20 * 60), user });
  }
  await settleReturns(org);
  return { ok: true };
}

/** Nomes dos produtos que já passaram em romaneios, para achar rápido o que veio de uma entrega antiga. */
export async function productNames(org) {
  return (await query(
    `SELECT name FROM (SELECT DISTINCT trim(COALESCE(i->>'description', i->>'name', i->>'product')) AS name
       FROM smartroute_orders o CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.items)='array' THEN o.items ELSE '[]'::jsonb END) i
      WHERE o.organization_id=$1 AND o.created_at > NOW() - INTERVAL '365 days') n WHERE name <> '' ORDER BY name LIMIT 500`, [org])).rows.map((r) => r.name);
}
