// SmartRoute: organização das rotas criadas pelo romaneio.
//
// Um lugar só para: localizar clientes no mapa, calcular horários, escolher a melhor ordem e gravar
// mudanças. É usado pela importação, pela regra das 20h, pela tela Rotas do Dia e pela análise da IA.
//
// Regras: entrega já atendida ou em atendimento não sai do lugar; entrega fixada mantém a posição;
// cliente que não recebe no dia gera aviso, mas nunca é tirado da rota.
import { query, pool } from '../db.js';
import { logError } from '../logger.js';
import { notifyRoute } from './sr-notify.js';

const FUSO = 'America/Sao_Paulo';
const PADRAO_JANELA = { manha: [null, 12 * 60], tarde: [12 * 60, 18 * 60], noite: [18 * 60, 22 * 60] };
const PRIORITARIA = 8; // prioridade do pedido vai de 1 a 10; 5 é o normal

export const spDate = (dias = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(Date.now() + dias * 864e5));
export function spMinutes() {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' }).format(new Date()).split(':');
  return Number(h) * 60 + Number(m);
}

// Romaneio é emitido na véspera: a rota sai no dia seguinte. Domingo passa para segunda.
export function routeDateFor(romaneioDate) {
  if (!romaneioDate) return spDate(1);
  const d = new Date(`${romaneioDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const toMin = (t) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const normalize = (s) =>
  String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// ---------- Localização dos clientes ----------
const RUA = { r: 'Rua', av: 'Avenida', al: 'Alameda', rod: 'Rodovia', pca: 'Praça', tv: 'Travessa', est: 'Estrada' };

async function searchAddress(street, city, state) {
  const p = new URLSearchParams({ format: 'jsonv2', limit: '1', countrycodes: 'br', addressdetails: '1', street, city, state: state || '' });
  const r = await fetch(`https://nominatim.openstreetmap.org/search?${p}`, {
    headers: { 'User-Agent': 'AnatrielloSmartRoute/1.0' }, signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`mapa respondeu ${r.status}`);
  const hit = (await r.json())?.[0];
  // Só aceita se for mesmo na cidade do cliente
  if (!hit || !normalize(hit.display_name).includes(normalize(city))) return null;
  return { lat: Number(hit.lat), lng: Number(hit.lon), number: hit.address?.house_number || null };
}

const pausa = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

// { lat, lng, precision: 'numero' | 'rua' } ou null quando o mapa não conhece o endereço. Falha de rede gera erro.
async function locate({ address, city, state }) {
  if (!address || !city) return null;
  const first = String(address).split(',')[0].trim();
  const full = first.replace(/^([a-z]+)\.?\s+/i, (all, w) => (RUA[w.toLowerCase()] ? `${RUA[w.toLowerCase()]} ` : all));
  const m = full.match(/^(.*?)\s+(\d+)\s*[a-z]{0,2}$/i);
  const street = (m ? m[1] : full.replace(/\s+s\/?n$/i, '')).trim();
  if (m) {
    const hit = await searchAddress(`${m[2]} ${street}`, city, state);
    if (hit) return { lat: hit.lat, lng: hit.lng, precision: hit.number ? 'numero' : 'rua' };
    await pausa(1100);
  }
  const hit = await searchAddress(street, city, state);
  return hit ? { lat: hit.lat, lng: hit.lng, precision: 'rua' } : null;
}

async function locateMissing(routeId, org) {
  const r = await query(
    `SELECT DISTINCT p.id, p.address, p.city, p.state FROM smartroute_route_stops s JOIN smartroute_pdvs p ON p.id=s.pdv_id
      WHERE s.route_id=$1 AND p.organization_id=$2 AND (p.lat IS NULL OR p.lng IS NULL)
        AND (p.geocode_tried_at IS NULL OR p.geocode_tried_at < NOW() - INTERVAL '1 day')`, [routeId, org]);
  for (const p of r.rows) {
    let hit;
    try { hit = await locate(p); }
    catch (e) { console.warn('[SmartRoute] mapa indisponível:', e.message); return; } // tenta de novo na próxima
    await query(
      `UPDATE smartroute_pdvs SET geocode_tried_at=NOW(), lat=COALESCE($2,lat), lng=COALESCE($3,lng), geocode_precision=COALESCE($4,geocode_precision)
        WHERE id=$1 AND lat IS NULL`, [p.id, hit?.lat ?? null, hit?.lng ?? null, hit?.precision ?? null]);
    await pausa(1100); // o serviço público aceita 1 consulta por segundo
  }
}

// ---------- Distâncias ----------
function straightKm(a, b) {
  const rad = (v) => (v * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const matrixCache = new Map();
async function distances(points) {
  const key = points.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const saved = matrixCache.get(key);
  if (saved && (!saved.approx || Date.now() - saved.at < 300000)) return saved;
  const km = points.map((a) => points.map((b) => straightKm(a, b) * 1.3));
  // Na cidade a média é baixa; entre cidades o trecho é de rodovia
  const min = km.map((l) => l.map((d) => (Math.min(d, 10) / 30 + Math.max(0, d - 10) / 70) * 60));
  if (points.length < 2 || points.length > 100) return { km, min, approx: points.length > 100 };
  if (matrixCache.size >= 100) matrixCache.delete(matrixCache.keys().next().value);
  let result = { km, min, approx: true, at: Date.now() };
  try {
    const r = await fetch(`https://router.project-osrm.org/table/v1/driving/${key}?annotations=duration,distance`, { signal: AbortSignal.timeout(12000) });
    const j = r.ok ? await r.json() : null;
    if (!Array.isArray(j?.durations) || !Array.isArray(j?.distances)) throw new Error('sem resposta');
    result = {
      km: j.distances.map((l, i) => l.map((d, k) => (d == null ? km[i][k] : d / 1000))),
      min: j.durations.map((l, i) => l.map((d, k) => (d == null ? min[i][k] : d / 60))),
      approx: false,
    };
  } catch { /* fica com a estimativa em linha reta e tenta de novo em 5 minutos */ }
  matrixCache.set(key, result);
  return result;
}

// ---------- Carga da rota ----------
export async function loadPlan(routeId, org, db = pool) {
  const r = (await db.query(
    `SELECT r.*, r.planned_date::text AS day, d.full_name AS driver_name, v.plate AS vehicle_plate,
            COALESCE(r.depot_lat, dp.lat) AS start_lat, COALESCE(r.depot_lng, dp.lng) AS start_lng,
            (SELECT route_start_time FROM smartroute_org_operation_settings WHERE organization_id=$2) AS start_time
       FROM smartroute_routes r
       LEFT JOIN smartroute_drivers d ON d.id=r.driver_id
       LEFT JOIN smartroute_vehicles v ON v.id=r.vehicle_id
       LEFT JOIN LATERAL (SELECT lat, lng FROM smartroute_depots WHERE organization_id=$2 AND active=true AND (r.depot_id IS NULL OR id=r.depot_id)
                           ORDER BY is_default DESC, name LIMIT 1) dp ON true
      WHERE r.id=$1 AND r.organization_id=$2`, [routeId, org])).rows[0];
  if (!r) return null;
  const weekday = new Date(`${r.day}T12:00:00Z`).getUTCDay();
  const all = (await db.query(
    `SELECT s.id, s.sequence, s.status, s.eta_min, s.locked, s.pdv_id, p.name, p.address, p.city, p.lat, p.lng, p.geocode_precision,
            p.delivery_window, p.delivery_window_start, p.delivery_window_end, p.allowed_weekdays, p.service_time_min, p.notes AS pdv_notes,
            o.order_number, o.priority, o.value_cents, o.pdv_window
       FROM smartroute_route_stops s LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id LEFT JOIN smartroute_orders o ON o.id=s.order_id
      WHERE s.route_id=$1 ORDER BY s.sequence, s.created_at, s.id`, [routeId])).rows;

  const depot = num(r.start_lat) != null && num(r.start_lng) != null ? { lat: num(r.start_lat), lng: num(r.start_lng) } : null;
  const known = all.filter((s) => num(s.lat) != null && num(s.lng) != null);
  for (const s of all) {
    s.located = num(s.lat) != null && num(s.lng) != null;
    if (s.located) s.point = { lat: num(s.lat), lng: num(s.lng) };
    else {
      // Sem localização: calcula como se ficasse no meio dos clientes da mesma cidade
      const near = known.filter((k) => s.city && normalize(k.city) === normalize(s.city));
      const base = near.length ? near : known;
      s.point = base.length
        ? { lat: base.reduce((t, k) => t + num(k.lat), 0) / base.length, lng: base.reduce((t, k) => t + num(k.lng), 0) / base.length }
        : depot || { lat: 0, lng: 0 };
    }
    const kind = s.pdv_window && s.pdv_window !== 'qualquer' ? s.pdv_window : s.delivery_window;
    const [from, to] = PADRAO_JANELA[kind] || [null, null];
    s.from = toMin(s.delivery_window_start) ?? from;
    s.to = toMin(s.delivery_window_end) ?? to;
    s.service = num(s.service_time_min) ?? 15;
    s.urgent = Number(s.priority) >= PRIORITARIA;
    s.blocked_day = Array.isArray(s.allowed_weekdays) && s.allowed_weekdays.length > 0 && !s.allowed_weekdays.includes(weekday);
  }
  const done = all.filter((s) => s.status !== 'pendente');
  const open = all.filter((s) => s.status === 'pendente');
  const start = done.at(-1)?.point || depot || open[0]?.point || { lat: 0, lng: 0 };
  const points = [start, ...open.map((s) => s.point), depot || start]; // sai do CD e volta para ele
  const { km, min, approx } = await distances(points);
  return {
    route: r, weekday, done, open, km, min, approx, depot,
    startMin: done.length && r.day === spDate() ? spMinutes() : toMin(r.start_time) ?? 8 * 60,
  };
}

// Percorre a ordem (índices de plan.open) e devolve horários, quilômetros, atraso e custo
export function simulate(plan, order) {
  const { open, km, min } = plan;
  let clock = plan.startMin; let at = 0; let totalKm = 0; let late = 0; let penalty = 0;
  const stops = [];
  for (const i of order) {
    const s = open[i];
    clock += min[at][i + 1];
    totalKm += km[at][i + 1];
    if (s.from != null && clock < s.from) clock = s.from;
    const delay = s.to != null ? Math.max(0, clock - s.to) : 0;
    late += delay;
    if (s.urgent) penalty += (clock - Math.max(plan.startMin, s.from ?? 0)) * 3; // o quanto antes
    penalty += clock * 0.001;
    stops.push({ id: s.id, eta: Math.round(clock), late: Math.round(delay) });
    // Duas vendas do mesmo cliente são uma descarga só
    const before = order[stops.length - 2];
    if (before === undefined || !s.pdv_id || open[before].pdv_id !== s.pdv_id) clock += s.service;
    at = i + 1;
  }
  const back = open.length + 1;
  const end = clock + (order.length ? min[at][back] : 0);
  totalKm += order.length ? km[at][back] : 0;
  return { stops, km: totalKm, minutes: end - plan.startMin, late, cost: end - plan.startMin + late * 10 + penalty };
}

// Melhor ordem encontrada: parte de duas ordens iniciais e melhora trocando trechos até não ganhar mais
export function bestOrder(plan, { ignoreLocks = false } = {}) {
  const n = plan.open.length;
  const locks = new Map();
  if (!ignoreLocks) plan.open.forEach((s, i) => { if (s.locked) locks.set(i, i); }); // open já está na ordem atual
  const free = [...Array(n).keys()].filter((i) => !locks.has(i));
  const merge = (perm) => { let k = 0; return Array.from({ length: n }, (_, pos) => (locks.has(pos) ? locks.get(pos) : perm[k++])); };
  const cost = (perm) => simulate(plan, merge(perm)).cost;

  const nearest = []; const rest = new Set(free); let at = 0;
  while (rest.size) {
    const next = [...rest].reduce((a, b) => (plan.min[at][b + 1] < plan.min[at][a + 1] ? b : a));
    rest.delete(next); nearest.push(next); at = next + 1;
  }

  let best = null;
  for (let perm of [free, nearest]) {
    let c = cost(perm);
    for (let improved = true, turn = 0; improved && turn < 30; turn += 1) {
      improved = false;
      for (let i = 0; i < perm.length; i += 1) {
        for (let j = i + 1; j < perm.length; j += 1) { // inverte um trecho
          const t = [...perm.slice(0, i), ...perm.slice(i, j + 1).reverse(), ...perm.slice(j + 1)];
          const tc = cost(t);
          if (tc < c - 1e-6) { perm = t; c = tc; improved = true; }
        }
        for (let len = 1; len <= 3 && i + len <= perm.length; len += 1) { // muda um trecho de lugar
          const part = perm.slice(i, i + len); const others = [...perm.slice(0, i), ...perm.slice(i + len)];
          let move = null;
          for (let k = 0; k <= others.length; k += 1) {
            if (k === i) continue;
            const t = [...others.slice(0, k), ...part, ...others.slice(k)];
            const tc = cost(t);
            if (tc < c - 1e-6) { c = tc; move = t; }
          }
          if (move) { perm = move; improved = true; }
        }
      }
    }
    if (!best || c < best.c) best = { perm, c };
  }
  return merge(best.perm);
}

const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function planAlerts(plan, result) {
  const byId = new Map(result.stops.map((s) => [s.id, s]));
  const out = [];
  for (const s of plan.open) {
    const r = byId.get(s.id);
    if (s.blocked_day) out.push({ stop_id: s.id, type: 'dia', text: `${s.name}: o cadastro diz que não recebe neste dia da semana.` });
    if (r?.late > 0) out.push({ stop_id: s.id, type: 'atraso', text: `${s.name}: chegada às ${hhmm(r.eta)}, mas recebe só até ${hhmm(s.to)}.` });
    if (!s.located) out.push({ stop_id: s.id, type: 'mapa', text: `${s.name}: endereço não encontrado no mapa. A posição na rota é uma estimativa.` });
    else if (s.geocode_precision === 'rua') out.push({ stop_id: s.id, type: 'rua', text: `${s.name}: achei só a rua, não o número exato.` });
  }
  if (!plan.depot) out.push({ type: 'cd', text: 'Cadastre o Centro de Distribuição com endereço para calcular a saída.' });
  if (!plan.route.driver_id) out.push({ type: 'motorista', text: 'Rota sem motorista: ninguém vai recebê-la no aplicativo.' });
  return out;
}

// ---------- Gravação ----------
export class PlanError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function logRouteChange(client, { org, routeId, user, action, detail, from }) {
  await client.query(
    `INSERT INTO smartroute_events (organization_id, route_id, event_type, event_data) VALUES ($1,$2,'route_edited',$3)`,
    [org, routeId, JSON.stringify({ acao: action, quem: user?.name || user?.email || 'Sistema', user_id: user?.id || null, detalhe: detail || null, de: from || null })]);
}

// Trava a rota e confere se dá para mexer. fn recebe o cliente da transação.
export async function changeRoute(routeId, org, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = (await client.query(`SELECT * FROM smartroute_routes WHERE id=$1 AND organization_id=$2 FOR UPDATE`, [routeId, org])).rows[0];
    if (!r) throw new PlanError('Rota não encontrada', 404);
    if (['concluida', 'cancelada'].includes(r.status)) throw new PlanError('Esta rota já terminou e não pode mais ser alterada.');
    const out = await fn(client, r);
    await client.query('COMMIT');
    void notifyRoute(routeId);
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

// Grava horários, totais e avisos; com `order`, grava também a posição. Entregas já feitas ficam na frente.
async function writePlan(client, plan, order) {
  const result = simulate(plan, order);
  let seq = 0;
  for (const s of plan.done) { seq += 1; if (s.sequence !== seq) await client.query(`UPDATE smartroute_route_stops SET sequence=$2 WHERE id=$1`, [s.id, seq]); }
  for (const s of result.stops) {
    seq += 1;
    await client.query(`UPDATE smartroute_route_stops SET sequence=$2, eta_min=$3, updated_at=NOW() WHERE id=$1`, [s.id, seq, s.eta]);
  }
  const v = plan.route.vehicle_id
    ? (await client.query(`SELECT km_per_liter, fuel_price_per_liter FROM smartroute_vehicles WHERE id=$1`, [plan.route.vehicle_id])).rows[0] : null;
  const liters = num(v?.km_per_liter) > 0 ? result.km / num(v.km_per_liter) : null;
  const alerts = planAlerts(plan, result);
  // Com a rota na rua os totais seriam só do que falta: mantém os do planejamento
  const totals = plan.done.length ? '' : ', total_distance_km=$3, estimated_duration_min=$4, estimated_fuel_liters=$5, estimated_cost_brl=$6';
  await client.query(
    `UPDATE smartroute_routes SET plan_alerts=$2, total_stops=(SELECT COUNT(*) FROM smartroute_route_stops WHERE route_id=$1), updated_at=NOW()${totals} WHERE id=$1`,
    [plan.route.id, JSON.stringify(alerts), ...(totals ? [Math.round(result.km * 10) / 10, Math.round(result.minutes),
      liters && Math.round(liters * 100) / 100, liters && num(v.fuel_price_per_liter) ? Math.round(liters * num(v.fuel_price_per_liter) * 100) / 100 : null] : [])]);
  return { ...result, alerts };
}

/** Organiza a rota pela melhor ordem. release=true libera para o aplicativo do motorista. */
export async function organizeRoute(routeId, org, { user = null, reason = 'Organizou a rota', release = false, locateFirst = true } = {}) {
  if (locateFirst) await locateMissing(routeId, org);
  await loadPlan(routeId, org); // deixa as distâncias em memória antes de travar a rota
  return changeRoute(routeId, org, async (client) => {
    const plan = await loadPlan(routeId, org, client);
    const r = await writePlan(client, plan, bestOrder(plan));
    await client.query(`UPDATE smartroute_routes SET optimized_at=NOW(), released_at=CASE WHEN $2 THEN COALESCE(released_at,NOW()) ELSE released_at END WHERE id=$1`, [routeId, release]);
    await logRouteChange(client, { org, routeId, user, action: reason });
    return { sequenced: r.stops.length, total_km: Math.round(r.km * 10) / 10, estimated_duration_min: Math.round(r.minutes), alerts: r.alerts, approximate: plan.approx };
  });
}

/** Recalcula horários e avisos sem mexer na ordem. */
export async function refreshPlan(client, routeId, org) {
  const plan = await loadPlan(routeId, org, client);
  return writePlan(client, plan, plan.open.map((_, i) => i));
}

/** Ordem escolhida por uma pessoa. movedId fica fixada para a regra das 20h não desfazer. */
export async function reorderRoute(routeId, org, { stopIds, movedId = null, user, action = 'Mudou a ordem' }) {
  await loadPlan(routeId, org);
  return changeRoute(routeId, org, async (client) => {
    const plan = await loadPlan(routeId, org, client);
    const pos = new Map(plan.open.map((s, i) => [s.id, i]));
    const order = stopIds.filter((id) => pos.has(id)).map((id) => pos.get(id));
    const all = new Set([...pos.keys(), ...plan.done.map((s) => s.id)]);
    if (new Set(order).size !== plan.open.length || order.length !== plan.open.length || stopIds.some((id) => !all.has(id))) {
      throw new PlanError('A rota mudou enquanto você editava. Atualize a tela e tente de novo.', 409);
    }
    const r = await writePlan(client, plan, order);
    if (movedId && pos.has(movedId)) await client.query(`UPDATE smartroute_route_stops SET locked=true WHERE id=$1`, [movedId]);
    const moved = movedId && pos.has(movedId) ? plan.open[pos.get(movedId)] : null;
    await logRouteChange(client, { org, routeId, user, action,
      detail: moved ? `${moved.name}: ${plan.done.length + pos.get(movedId) + 1}ª para ${plan.done.length + order.indexOf(pos.get(movedId)) + 1}ª` : null });
    return { reordered: order.length, alerts: r.alerts };
  });
}

/** Depois de importar: localiza clientes novos e já deixa uma ordem sugerida. Roda em segundo plano. */
export async function prepareAfterImport(routeId, org, day) {
  // Importou depois das 20h (ou para hoje): a regra da noite já passou, então libera agora
  const late = day <= spDate() || (day === spDate(1) && spMinutes() >= 20 * 60);
  const { placeRedeliveries } = await import('./sr-redelivery.js');
  await placeRedeliveries(org, day).catch((e) => logError('smartroute.prepareAfterImport', e));
  return organizeRoute(routeId, org, { reason: late ? 'Organizou e liberou após a importação' : 'Sugeriu uma ordem após a importação', release: late })
    .catch((e) => logError('smartroute.prepareAfterImport', e));
}

/** Rotas de romaneio do dia que ainda não foram liberadas. `after` roda em cada uma (análise da IA). */
export async function organizeDay(date, reason, after) {
  // Reentrega que ficou sem rota ganha uma agora
  const { placeRedeliveries } = await import('./sr-redelivery.js');
  const waiting = await query(`SELECT DISTINCT organization_id AS org FROM smartroute_orders WHERE delivery_date=$1 AND COALESCE(redelivery_of,return_id) IS NOT NULL AND status='pendente' AND route_stop_id IS NULL`, [date]);
  for (const w of waiting.rows) await placeRedeliveries(w.org, date, { createMissing: true });
  const r = await query(
    `SELECT r.id, r.organization_id FROM smartroute_routes r
      WHERE r.planned_date=$1 AND r.status='planejada' AND r.released_at IS NULL AND COALESCE(r.is_template,false)=false AND r.romaneio_number IS NOT NULL
        AND EXISTS (SELECT 1 FROM smartroute_route_stops s WHERE s.route_id=r.id) ORDER BY r.created_at`, [date]);
  let ok = 0; let err = 0;
  for (const x of r.rows) {
    try { await organizeRoute(x.id, x.organization_id, { reason, release: true }); ok += 1; }
    catch (e) { err += 1; logError('smartroute.organizeDay', e); continue; }
    if (after) await after(x).catch((e) => console.warn('[SmartRoute] análise da IA não feita:', e.message));
  }
  return { ok, err };
}
