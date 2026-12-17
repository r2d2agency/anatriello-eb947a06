// SmartRoute AI - Driver App routes (separate auth)
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from '../db.js';
import { logError } from '../logger.js';
import { ensureSmartRouteTables, ensureDefaultOccurrenceTypes } from './smartroute.js';
import {
  distanceMeters, getOperationSettings, computeCheckoutBlockers,
  logEvent, buildNavLink, effectivePodDocument,
} from '../lib/sr-journey.js';
import { resolveTemplatesForStop, ocrProductImage, cleanProduct, isoDate } from '../lib/sr-checklists.js';
import { createReturn, productNames } from '../lib/sr-returns.js';
import { splitDelivery, missingText } from '../lib/sr-redelivery.js';
import { notifyCustomers, notifySupervisor } from '../lib/sr-notify.js';
import { PlanError, spDate } from '../lib/sr-route-plan.js';
import { generatePodReceiptPDF } from '../lib/sr-pod-receipt.js';

const router = express.Router();

// Quando o mapa só achou a rua (ou nada), navega pelo endereço escrito
const stopNavLink = (s, settings) => buildNavLink({
  lat: s.pdv_lat, lng: s.pdv_lng, preferred: settings.preferred_nav_app,
  address: s.pdv_lat == null || s.geocode_precision === 'rua' ? [s.pdv_address, s.pdv_city].filter(Boolean).join(', ') : null,
});

router.use(async (req, res, next) => { try { await ensureSmartRouteTables(); next(); } catch (e) { next(e); } });

// Sem localização, mantém a última conhecida no mapa do supervisor
const setDriver = (id, status, lat, lng) => query(
  `UPDATE smartroute_drivers SET current_status=COALESCE($2,current_status), current_lat=COALESCE($3,current_lat), current_lng=COALESCE($4,current_lng),
     last_location_at=CASE WHEN $3::float8 IS NULL THEN last_location_at ELSE NOW() END WHERE id=$1`, [id, status ?? null, lat ?? null, lng ?? null]);

const authDriver = async (req, res, next) => {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return res.status(401).json({ error: 'Entre de novo no aplicativo' });
  let d;
  try {
    d = jwt.verify(h.replace('Bearer ', ''), process.env.JWT_SECRET);
  } catch { return res.status(401).json({ error: 'Entre de novo no aplicativo' }); }
  if (d.appType !== 'smartroute_driver') return res.status(403).json({ error: 'Token inválido' });
  try {
    // Motorista desativado no cadastro perde o acesso na hora, não só quando o token vence
    const ok = await query(`SELECT 1 FROM smartroute_drivers WHERE id=$1 AND organization_id=$2 AND active`, [d.driverId, d.organizationId]);
    if (!ok.rows[0]) return res.status(401).json({ error: 'Seu acesso foi desativado. Fale com o supervisor.' });
  } catch (e) { return next(e); }
  req.driverId = d.driverId;
  req.organizationId = d.organizationId;
  next();
};

// ============ LOGIN ============
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body || {};
    if (!login || !password) return res.status(400).json({ error: 'Login e senha obrigatórios' });
    const cleaned = String(login).replace(/\D/g, '');
    const isCpf = cleaned.length === 11;
    const d = await query(
      `SELECT * FROM smartroute_drivers WHERE active=true AND ${isCpf ? "regexp_replace(cpf, '\\D', '', 'g')=$1" : 'LOWER(email)=LOWER($1)'} AND password_hash IS NOT NULL`,
      [isCpf ? cleaned : String(login).trim()]
    );
    let drv = null;
    for (const row of d.rows) if (await bcrypt.compare(String(password), row.password_hash)) { drv = row; break; }
    if (!drv) return res.status(401).json({ error: 'CPF, e-mail ou senha incorretos' });
    const token = jwt.sign(
      { driverId: drv.id, organizationId: drv.organization_id, appType: 'smartroute_driver' },
      process.env.JWT_SECRET, { expiresIn: '30d' }
    );
    const { password_hash, ...safe } = drv;
    res.json({ token, driver: safe });
  } catch (e) { logError('smartroute.driver.login', e); res.status(500).json({ error: 'Erro no login' }); }
});

router.use(authDriver);

// Registro feito sem internet: chega depois, com a idade em milissegundos (não depende do relógio do celular) e um
// identificador. O mesmo envio repetido, quando a resposta se perde no caminho, só vale uma vez.
router.use(async (req, res, next) => {
  const age = Number(req.get('x-op-age'));
  req.at = new Date(Date.now() - (age > 0 ? Math.min(age, 7 * 864e5) : 0));
  req.offline = req.get('x-op-offline') === '1';
  const op = req.get('x-op-id') || '';
  if (req.method !== 'POST' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(op)) return next();
  try {
    const key = [req.driverId, op];
    const mine = await query(
      `INSERT INTO smartroute_driver_ops (driver_id, op_id) VALUES ($1,$2)
       ON CONFLICT (driver_id, op_id) DO UPDATE SET created_at=NOW() WHERE NOT smartroute_driver_ops.done AND smartroute_driver_ops.created_at < NOW() - INTERVAL '2 minutes'
       RETURNING op_id`, key);
    if (!mine.rows[0]) {
      const old = await query(`SELECT done FROM smartroute_driver_ops WHERE driver_id=$1 AND op_id=$2`, key);
      return old.rows[0]?.done ? res.json({ ok: true, repeated: true }) : res.status(503).json({ error: 'Ainda estamos gravando este registro.' });
    }
    const json = res.json.bind(res);
    res.json = (body) => {
      query(res.statusCode < 400 ? `UPDATE smartroute_driver_ops SET done=true WHERE driver_id=$1 AND op_id=$2` : `DELETE FROM smartroute_driver_ops WHERE driver_id=$1 AND op_id=$2`, key)
        .catch((e) => logError('sr.driver.op', e)).finally(() => json(body));
      return res;
    };
    next();
  } catch (e) { next(e); }
});

router.get('/me', async (req, res) => {
  const r = await query(
    `SELECT d.id, d.full_name, d.phone, d.email, d.cpf, d.current_status, v.plate, v.model
     FROM smartroute_drivers d LEFT JOIN smartroute_vehicles v ON v.id=d.vehicle_id
     WHERE d.id=$1`, [req.driverId]);
  res.json(r.rows[0] || {});
});

// O que o aplicativo mostra. As mesmas funções montam o pacote guardado no celular para usar sem internet.
// Hoje, e amanhã depois que a rota foi liberada (regra das 20h ou pelo supervisor)
async function myRoutes(driverId) {
  return (await query(
    `SELECT r.*, r.planned_date::text AS planned_date, r.planned_date > $2::date AS is_tomorrow, v.plate AS vehicle_plate
     FROM smartroute_routes r
     LEFT JOIN smartroute_vehicles v ON v.id=r.vehicle_id
     WHERE r.driver_id=$1 AND (r.planned_date=$2 OR (r.planned_date=$3 AND r.released_at IS NOT NULL)) AND r.status<>'cancelada'
     ORDER BY r.planned_date, r.created_at`, [driverId, spDate(), spDate(1)])).rows;
}

const STOP_FIELDS = `s.*, p.name AS pdv_name, p.address AS pdv_address, p.city AS pdv_city,
  p.lat AS pdv_lat, p.lng AS pdv_lng, p.geocode_precision, p.contact_name, p.contact_phone,
  p.delivery_window, p.delivery_window_start, p.delivery_window_end, p.notes AS pdv_notes, p.has_freezer,
  o.order_number, o.weight_kg, o.volume_m3, o.value_cents, o.items, o.notes AS order_notes, o.redelivery_of IS NOT NULL AS is_redelivery, o.return_id IS NOT NULL AS is_exchange`;

async function routeDetail(id, driverId) {
  const r = (await query(
    `SELECT r.*, r.planned_date > $3::date AS is_tomorrow FROM smartroute_routes r
      WHERE r.id=$1 AND r.driver_id=$2 AND (r.planned_date <= $3 OR r.released_at IS NOT NULL)`, [id, driverId, spDate()])).rows[0];
  if (!r) return null;
  const stops = await query(
    `SELECT ${STOP_FIELDS} FROM smartroute_route_stops s
     LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id
     LEFT JOIN smartroute_orders o ON o.id=s.order_id
     WHERE s.route_id=$1 ORDER BY s.sequence`, [id]);
  // As fotos ficam no detalhe da entrega; aqui só pesariam no celular
  return { ...r, stops: stops.rows.map(({ checkin_photo, signature_url, ...s }) => s) };
}

async function stopDetail(id, org, { photos = true } = {}) {
  const s = (await query(
    `SELECT ${STOP_FIELDS}, r.code AS route_code, r.status AS route_status, r.pod_require_document AS route_pod_require_document
     FROM smartroute_route_stops s
     LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id
     LEFT JOIN smartroute_orders o ON o.id=s.order_id
     LEFT JOIN smartroute_routes r ON r.id=s.route_id
     WHERE s.id=$1`, [id])).rows[0];
  if (!s) return null;
  const { checkin_photo, signature_url, ...stop } = s;
  const media = await query(
    `SELECT id, kind, ${photos ? 'url' : "'' AS url"}, lat, lng, taken_at FROM smartroute_stop_media WHERE stop_id=$1 ORDER BY taken_at`, [id]);
  const occ = await query(`SELECT * FROM smartroute_stop_occurrences WHERE stop_id=$1 ORDER BY created_at`, [id]);
  const settings = await getOperationSettings(org);
  return {
    ...stop,
    media: media.rows,
    occurrences: occ.rows,
    operation: settings,
    pod: effectivePodDocument(s, { pod_require_document: s.route_pod_require_document }, settings),
    nav_link: stopNavLink(s, settings),
  };
}

async function stopChecklist(id, org) {
  const { templates, items, ask_freezer } = await resolveTemplatesForStop(id, org);
  const responses = await query(`SELECT * FROM smartroute_stop_checklist_responses WHERE stop_id=$1`, [id]);
  const byItem = new Map(responses.rows.map((r) => [r.item_id, r]));
  const out = { templates, ask_freezer, items: items.map((it) => ({ ...it, response: byItem.get(it.id) || null })) };
  if (ask_freezer) {
    // Como a lista fica depois da resposta: o celular usa isso sem internet
    for (const v of [true, false]) {
      const x = await resolveTemplatesForStop(id, org, v);
      out[v ? 'if_yes' : 'if_no'] = { templates: x.templates, items: x.items.map((it) => ({ ...it, response: byItem.get(it.id) || null })) };
    }
  }
  return out;
}

async function occurrenceTypes(org) {
  await ensureDefaultOccurrenceTypes(org);
  return (await query(
    `SELECT code, label, require_photo, require_description FROM smartroute_occurrence_types WHERE organization_id=$1 AND active ORDER BY label`, [org])).rows;
}

const punchesOf = async (driverId, day) => (await query(
  `SELECT * FROM smartroute_driver_timeclock WHERE driver_id=$1 AND (punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date ORDER BY punched_at`, [driverId, day])).rows;

router.get('/my-routes', async (req, res) => {
  try { res.json(await myRoutes(req.driverId)); } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/routes/:id', async (req, res) => {
  try {
    const r = await routeDetail(req.params.id, req.driverId);
    if (!r) return res.status(404).json({ error: 'Rota não encontrada' });
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tudo o que o dia precisa, para o aplicativo continuar sem internet. A chave é o endereço de cada consulta.
router.get('/offline', async (req, res) => {
  try {
    const org = req.organizationId;
    const routes = await myRoutes(req.driverId);
    const files = { '/my-routes': routes, '/occurrence-types': await occurrenceTypes(org), '/timeclock/today': await punchesOf(req.driverId, spDate()),
      '/returns/mine': await myReturns(req.driverId), '/products': await productNames(org) };
    for (const x of routes.filter((r) => r.status !== 'concluida')) {
      const r = await routeDetail(x.id, req.driverId);
      if (!r) continue;
      files[`/routes/${x.id}`] = r;
      for (const s of r.stops) {
        files[`/stops/${s.id}`] = await stopDetail(s.id, org, { photos: false });
        if (!['concluida', 'nao_entregue'].includes(s.status)) files[`/stops/${s.id}/checklist`] = await stopChecklist(s.id, org);
      }
    }
    res.json({ files });
  } catch (e) { logError('sr.driver.offline', e); res.status(500).json({ error: e.message }); }
});

router.post('/routes/:id/start', async (req, res) => {
  try {
    const started = await query(
      `UPDATE smartroute_routes SET status='em_andamento', started_at=COALESCE(started_at,$4), updated_at=NOW()
       WHERE id=$1 AND driver_id=$2 AND planned_date <= $3 AND status NOT IN ('concluida','cancelada') RETURNING id, started_at=$4 AS first`, [req.params.id, req.driverId, spDate(), req.at]);
    if (!started.rows[0]) return res.status(409).json({ error: 'Esta rota não pode ser iniciada: ou é de outro dia, ou já terminou, ou passou para outra pessoa.' });
    await query(`UPDATE smartroute_drivers SET current_status='em_rota' WHERE id=$1`, [req.driverId]);
    await query(
      `INSERT INTO smartroute_events (organization_id, route_id, driver_id, event_type, event_data, lat, lng, created_at)
       VALUES ($1,$2,$3,'route_started',$4,$5,$6,$7)`,
      [req.organizationId, req.params.id, req.driverId, JSON.stringify(req.body || {}), req.body?.lat, req.body?.lng, req.at]);
    if (started.rows[0].first) void notifyCustomers(req.params.id, req.at);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============ JORNADA (Onda 1) ============
router.get('/journey/today', async (req, res) => {
  try {
    const today = spDate();
    const r = await query(
      `SELECT r.id, r.code, r.status, r.total_stops, r.completed_stops,
              r.total_distance_km, r.estimated_duration_min, r.started_at, r.ended_at,
              v.plate AS vehicle_plate, v.model AS vehicle_model,
              (SELECT COUNT(*) FROM smartroute_orders o
                JOIN smartroute_route_stops s2 ON s2.order_id=o.id
                WHERE s2.route_id=r.id) AS orders_count
       FROM smartroute_routes r
       LEFT JOIN smartroute_vehicles v ON v.id=r.vehicle_id
       WHERE r.driver_id=$1 AND r.planned_date=$2
       ORDER BY r.created_at`, [req.driverId, today]);
    const settings = await getOperationSettings(req.organizationId);
    res.json({ date: today, routes: r.rows, operation: settings });
  } catch (e) { logError('sr.driver.journey.today', e); res.status(500).json({ error: e.message }); }
});

router.post('/journey/start', async (req, res) => {
  try {
    const { route_id, vehicle_checklist } = req.body || {};
    if (route_id) {
      await query(
        `UPDATE smartroute_routes SET status='em_andamento',
           started_at=COALESCE(started_at,NOW()), updated_at=NOW()
         WHERE id=$1 AND driver_id=$2 AND planned_date <= $3`, [route_id, req.driverId, spDate()]);
    }
    await query(`UPDATE smartroute_drivers SET current_status='em_rota' WHERE id=$1`, [req.driverId]);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, routeId: route_id,
      eventType: 'journey_started', payload: { vehicle_checklist: vehicle_checklist || null },
    });
    res.json({ ok: true });
  } catch (e) { logError('sr.driver.journey.start', e); res.status(500).json({ error: e.message }); }
});

// Sem internet, a pessoa pode ter entregue antes de saber que o supervisor passou a rota para outra: vale o que ela fez
const hadRouteAt = async (req) => !!(await query(
  `SELECT 1 FROM smartroute_events e JOIN smartroute_route_stops s ON s.route_id=e.route_id
    WHERE s.id::text=$1 AND e.organization_id=$2 AND e.event_type='route_edited' AND e.event_data->>'de'=$3 AND e.created_at > $4 LIMIT 1`,
  [req.params.id, req.organizationId, req.driverId, req.at])).rows[0];

// Toda ação em uma entrega passa por aqui: só mexe quem está com a rota, com ela iniciada e a entrega em aberto
router.use('/stops/:id', async (req, res, next) => {
  try {
    const r = await query(
      `SELECT s.status, r.status AS route_status, r.driver_id
         FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id
        WHERE s.id::text=$1 AND r.organization_id=$2 AND (r.planned_date <= $3 OR r.released_at IS NOT NULL)`,
      [req.params.id, req.organizationId, spDate()]);
    const s = r.rows[0];
    if (!s) return res.status(404).json({ error: 'Esta entrega saiu da rota. Volte e atualize a lista.' });
    if (s.driver_id !== req.driverId && !(req.offline && await hadRouteAt(req))) return res.status(403).json({ error: 'Esta entrega passou para outra pessoa.' });
    if (req.method !== 'GET') {
      if (s.route_status !== 'em_andamento') return res.status(409).json({ error: s.route_status === 'concluida' ? 'Esta rota já foi concluída.' : 'Inicie a rota antes de mexer nas entregas.' });
      if (['concluida', 'nao_entregue'].includes(s.status)) return res.status(409).json({ error: 'Esta entrega já foi finalizada.', code: 'ja_finalizada' });
    }
    next();
  } catch (e) { next(e); }
});

router.post('/stops/:id/navigate', async (req, res) => {
  try {
    const { lat, lng } = req.body || {};
    const r = await query(
      `SELECT s.id, s.route_id, s.state, p.lat AS pdv_lat, p.lng AS pdv_lng, p.name AS pdv_name, p.address AS pdv_address, p.city AS pdv_city, p.geocode_precision
       FROM smartroute_route_stops s
       LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id
       WHERE s.id=$1`, [req.params.id]);
    const s = r.rows[0];
    if (!s) return res.status(404).json({ error: 'not found' });
    if (['PENDING', 'NAVIGATING'].includes(s.state || 'PENDING')) {
      await query(`UPDATE smartroute_route_stops SET state='NAVIGATING', updated_at=NOW() WHERE id=$1`, [s.id]);
    }
    const settings = await getOperationSettings(req.organizationId);
    const link = stopNavLink(s, settings);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, routeId: s.route_id, stopId: s.id,
      eventType: 'stop_navigate', payload: { preferred: settings.preferred_nav_app }, lat, lng,
    });
    res.json({ ok: true, link, pdv: { name: s.pdv_name, lat: s.pdv_lat, lng: s.pdv_lng } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/stops/:id/checkin', async (req, res) => {
  try {
    const { lat, lng, photo, accuracy } = req.body || {};
    const r = await query(
      `SELECT s.id, s.route_id, s.pdv_id, s.state, p.lat AS pdv_lat, p.lng AS pdv_lng, p.geocode_precision
       FROM smartroute_route_stops s
       LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id
       WHERE s.id=$1`, [req.params.id]);
    const s = r.rows[0];
    if (!s) return res.status(404).json({ error: 'Entrega não encontrada' });
    const settings = await getOperationSettings(req.organizationId);

    // Validação de distância
    let distance = null;
    let distanceOk = true;
    // Se o mapa só achou a rua (ou nada), a distância não prova que o motorista está no lugar errado.
    // Quando achou pelo número, costuma errar alguns quarteirões: aceita mais folga e aprende o lugar certo.
    const roughPlace = s.pdv_lat == null || s.geocode_precision === 'rua';
    const guessed = s.geocode_precision === 'numero';
    const max = settings.max_checkin_distance_m || 30;
    const slack = (guessed ? Math.max(max, 500) : max) + Math.min(Math.max(Number(accuracy) || 0, 0), 100);
    if (roughPlace) {
      distanceOk = true;
    } else if (s.pdv_lat != null && s.pdv_lng != null && lat != null && lng != null) {
      distance = distanceMeters({ lat, lng }, { lat: s.pdv_lat, lng: s.pdv_lng });
      distanceOk = distance != null && distance <= slack;
    } else if (s.pdv_lat != null && (lat == null || lng == null)) {
      distanceOk = false;
    }

    // Sem internet o celular já conferiu a distância; aqui só fica anotado
    if (!distanceOk && !req.offline) {
      await logEvent({
        organizationId: req.organizationId, driverId: req.driverId, at: req.at, routeId: s.route_id, stopId: s.id,
        eventType: 'stop_checkin_denied', payload: { distance_m: distance, max: settings.max_checkin_distance_m }, lat, lng,
      });
      if (distance == null) return res.status(422).json({ error: 'Não consegui ver onde você está. Ligue a localização do celular e tente de novo.' });
      return res.status(422).json({
        error: 'Você está longe do cliente.',
        distance_m: distance != null ? Math.round(distance) : null,
        max_distance_m: Math.round(slack),
      });
    }

    if (settings.require_facade_photo && !photo) {
      return res.status(422).json({ error: 'Foto da fachada é obrigatória para o check-in.' });
    }

    await query(
      `UPDATE smartroute_route_stops
         SET status='em_atendimento', state='CHECKED_IN',
             arrived_at=COALESCE(arrived_at,$7), checkin_at=COALESCE(checkin_at,$7),
             checkin_lat=$2, checkin_lng=$3, checkin_photo=$4,
             checkin_distance_m=$5, distance_ok=$6, updated_at=NOW()
       WHERE id=$1`, [s.id, lat, lng, photo || null, distance, distanceOk, req.at]);

    // A primeira visita ensina onde o cliente fica de verdade
    if ((roughPlace || guessed) && lat != null && lng != null) {
      await query(`UPDATE smartroute_pdvs SET lat=$2, lng=$3, geocode_precision='visita' WHERE id=$1`, [s.pdv_id, lat, lng]);
    }

    if (photo) {
      await query(
        `INSERT INTO smartroute_stop_media (organization_id, stop_id, kind, url, lat, lng, taken_at)
         VALUES ($1,$2,'facade',$3,$4,$5,$6)`,
        [req.organizationId, s.id, photo, lat, lng, req.at]);
    }

    await setDriver(req.driverId, 'em_pdv', ...(req.offline ? [] : [lat, lng]));
    await query(
      `INSERT INTO smartroute_events (organization_id, route_id, driver_id, stop_id, event_type, lat, lng, created_at)
       VALUES ($1,$2,$3,$4,'stop_checkin',$5,$6,$7)`,
      [req.organizationId, s.route_id, req.driverId, s.id, lat, lng, req.at]);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, routeId: s.route_id, stopId: s.id,
      eventType: 'stop_checkin', payload: { distance_m: distance }, lat, lng,
    });
    res.json({ ok: true, distance_m: distance != null ? Math.round(distance) : null });
  } catch (e) { logError('sr.driver.checkin', e); res.status(500).json({ error: e.message }); }
});

// Upload genérico de mídia associada à entrega
router.post('/stops/:id/media', async (req, res) => {
  try {
    const { kind, url, lat, lng, metadata } = req.body || {};
    if (!url || !kind) return res.status(400).json({ error: 'kind e url são obrigatórios' });
    const r = await query(
      `INSERT INTO smartroute_stop_media (organization_id, stop_id, kind, url, lat, lng, metadata, taken_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.organizationId, req.params.id, kind, url, lat ?? null, lng ?? null,
        JSON.stringify(metadata || {}), req.at]);
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tipos configurados pelo supervisor em Ocorrências & SLA
router.get('/occurrence-types', async (req, res) => {
  try { res.json(await occurrenceTypes(req.organizationId)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// Freezer: o motorista responde na primeira visita e o sistema guarda
router.post('/stops/:id/freezer', async (req, res) => {
  try {
    const v = req.body?.has_freezer;
    if (typeof v !== 'boolean') return res.status(400).json({ error: 'Responda sim ou não' });
    const r = await query(
      `UPDATE smartroute_pdvs p SET has_freezer=$2, updated_at=NOW() FROM smartroute_route_stops s
        WHERE s.id=$1 AND p.id=s.pdv_id AND p.has_freezer IS NULL RETURNING p.id, s.route_id`, [req.params.id, v]);
    if (r.rows[0]) {
      await logEvent({ organizationId: req.organizationId, driverId: req.driverId, at: req.at, routeId: r.rows[0].route_id, stopId: req.params.id,
        eventType: 'freezer_informed', payload: { has_freezer: v } });
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const savePhoto = async (req, photo) => (await query(
  `INSERT INTO smartroute_stop_media (organization_id, stop_id, kind, url, lat, lng, taken_at) VALUES ($1,$2,'photo',$3,$4,$5,$6) RETURNING id`,
  [req.organizationId, req.params.id, photo, req.body?.lat ?? null, req.body?.lng ?? null, req.at])).rows[0].id;

// Ocorrências ricas
router.post('/stops/:id/occurrence', async (req, res) => {
  try {
    const { type, description, severity, lat, lng, photo } = req.body || {};
    let media_ids = req.body?.media_ids || [];
    if (!type) return res.status(400).json({ error: 'type é obrigatório' });
    // Enriquecer a partir do catálogo (Onda 4): SLA e severidade padrão do tipo
    const catalog = await query(
      `SELECT code, label, severity, sla_target_min, require_photo, require_description
         FROM smartroute_occurrence_types
        WHERE organization_id=$1 AND code=$2 AND active=true LIMIT 1`,
      [req.organizationId, type]);
    const cat = catalog.rows[0] || {};
    const finalSeverity = severity || cat.severity || 'medium';
    const slaMin = cat.sla_target_min ?? null;
    if (cat.require_description && !description) {
      return res.status(400).json({ error: 'Descrição obrigatória para este tipo de ocorrência' });
    }
    if (cat.require_photo && !photo && !media_ids.length) {
      return res.status(400).json({ error: 'Foto obrigatória para este tipo de ocorrência' });
    }
    if (photo) media_ids = [await savePhoto(req, photo)];
    const r = await query(
      `INSERT INTO smartroute_stop_occurrences
         (organization_id, stop_id, driver_id, type, code, description, severity, lat, lng, media_ids,
          sla_target_min, sla_deadline_at, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
               CASE WHEN $11::int IS NOT NULL THEN $12::timestamptz + ($11 || ' minutes')::interval ELSE NULL END,
               'aberta', $12)
       RETURNING *`,
      [req.organizationId, req.params.id, req.driverId, type, cat.code || type,
       description || null, finalSeverity, lat ?? null, lng ?? null, media_ids, slaMin, req.at]);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, stopId: req.params.id,
      eventType: 'occurrence_added', payload: { type, severity: finalSeverity, sla_target_min: slaMin }, lat, lng,
    });
    void notifySupervisor(req.organizationId, { key: `ocorrencia:${r.rows[0].id}`, stopId: req.params.id, title: `Ocorrência: ${cat.label || type}`, detail: description });
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// Assinatura do cliente (registra como mídia kind=signature)
router.post('/stops/:id/signature', async (req, res) => {
  try {
    const { signature_url, receiver_name, lat, lng } = req.body || {};
    if (!signature_url) return res.status(400).json({ error: 'signature_url é obrigatório' });
    await query(
      `INSERT INTO smartroute_stop_media (organization_id, stop_id, kind, url, lat, lng, taken_at)
       VALUES ($1,$2,'signature',$3,$4,$5,$6)`,
      [req.organizationId, req.params.id, signature_url, lat ?? null, lng ?? null, req.at]);
    await query(
      `UPDATE smartroute_route_stops SET state='SIGNED',
         signature_url=$2, receiver_name=COALESCE($3,receiver_name), updated_at=NOW()
       WHERE id=$1`, [req.params.id, signature_url, receiver_name || null]);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, stopId: req.params.id,
      eventType: 'stop_signed', payload: { receiver_name: receiver_name || null }, lat, lng,
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============ CHECKLIST + OCR (Onda 2) ============
router.get('/stops/:id/checklist', async (req, res) => {
  try { res.json(await stopChecklist(req.params.id, req.organizationId)); }
  catch (e) { logError('sr.driver.checklist.get', e); res.status(500).json({ error: e.message }); }
});

function warnExpiry(org, stopId, itemId, p) {
  if (!isoDate(p.expires_at) || p.expires_at >= spDate()) return;
  void notifySupervisor(org, { key: `vencido:${stopId}:${itemId}:${p.expires_at}`, stopId, title: 'Produto vencido no cliente',
    detail: `${p.product || 'Produto'}${p.batch ? ` (lote ${p.batch})` : ''}, venceu em ${p.expires_at.split('-').reverse().join('/')}` });
}

async function readLater(req, url) {
  try {
    const p = await ocrProductImage(url);
    const r = await query(
      `UPDATE smartroute_stop_checklist_responses SET value = $3::jsonb || jsonb_strip_nulls(value), ocr_json=$3::jsonb
        WHERE stop_id=$1 AND item_id=$2 AND value->>'url'=$4 AND value->>'batch' IS NULL AND value->>'expires_at' IS NULL RETURNING value`,
      [req.params.id, req.params.itemId, JSON.stringify(p), url]);
    if (r.rows[0]) warnExpiry(req.organizationId, req.params.id, req.params.itemId, r.rows[0].value);
  } catch (e) { console.warn('[SmartRoute] foto do produto sem leitura:', e.message); }
}

router.post('/stops/:id/checklist/items/:itemId', async (req, res) => {
  try {
    const { media_ids, ocr_json, lat, lng } = req.body || {};
    let { value } = req.body || {};
    const it = await query(
      `SELECT i.template_id, i.required, i.field_type, i.label FROM smartroute_checklist_template_items i
         JOIN smartroute_checklist_templates t ON t.id=i.template_id WHERE i.id=$1 AND t.organization_id=$2`,
      [req.params.itemId, req.organizationId]
    );
    if (!it.rows[0]) return res.status(404).json({ error: 'Item não encontrado' });
    if (it.rows[0].field_type === 'ocr') {
      if (!value?.url) return res.status(400).json({ error: 'Tire a foto do produto' });
      value = { url: value.url, ...cleanProduct(value) };
    }
    const r = await query(
      `INSERT INTO smartroute_stop_checklist_responses
         (stop_id, template_id, item_id, value, media_ids, ocr_json, lat, lng, answered_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (stop_id, item_id) DO UPDATE SET
         value=EXCLUDED.value, media_ids=EXCLUDED.media_ids, ocr_json=EXCLUDED.ocr_json,
         lat=EXCLUDED.lat, lng=EXCLUDED.lng, answered_at=EXCLUDED.answered_at
       RETURNING *`,
      [req.params.id, it.rows[0].template_id, req.params.itemId,
        JSON.stringify(value ?? null), media_ids || [], ocr_json ? JSON.stringify(ocr_json) : null,
        lat ?? null, lng ?? null, req.at]
    );
    if (it.rows[0].field_type === 'ocr') {
      // Foto tirada sem internet chega sem leitura: a IA lê agora e completa só o que ficou vazio
      if (req.offline && !value.batch && !value.expires_at) void readLater(req, value.url);
      else warnExpiry(req.organizationId, req.params.id, req.params.itemId, value);
    }
    await query(
      `UPDATE smartroute_route_stops SET state=CASE
         WHEN state IN ('PENDING','NAVIGATING','ARRIVED','CHECKED_IN') THEN 'CHECKLIST_IN_PROGRESS'
         ELSE state END, updated_at=NOW() WHERE id=$1`, [req.params.id]);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, stopId: req.params.id,
      eventType: 'checklist_item_answered',
      payload: { item_id: req.params.itemId, label: it.rows[0].label, field_type: it.rows[0].field_type },
      lat, lng,
    });
    res.json(r.rows[0]);
  } catch (e) { logError('sr.driver.checklist.save', e); res.status(500).json({ error: e.message }); }
});

router.post('/stops/:id/ocr', async (req, res) => {
  try {
    const { image } = req.body || {};
    if (!image) return res.status(400).json({ error: 'Tire a foto do produto' });
    const parsed = await ocrProductImage(image);
    await query(
      `INSERT INTO smartroute_stop_ocr_results
         (organization_id, stop_id, product, brand, code, ean, batch, manufactured_at, expires_at, confidence, raw_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [req.organizationId, req.params.id, parsed.product, parsed.brand, parsed.code, parsed.ean, parsed.batch,
        parsed.manufactured_at, parsed.expires_at, parsed.confidence, JSON.stringify(parsed)]
    );
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at, stopId: req.params.id,
      eventType: 'ocr_extracted', payload: { confidence: parsed.confidence },
    });
    res.json({ parsed });
  } catch (e) { logError('sr.driver.ocr', e); res.status(503).json({ error: 'A leitura automática não funcionou agora' }); }
});

router.post('/stops/:id/checkout', async (req, res) => {
  try {
    const {
      lat, lng, signature_url, receiver_name, notes,
      receiver_document, receiver_document_type, delivered_items, partial_reason,
    } = req.body || {};

    // Entrega parcial: quantidade entregue de cada produto
    const items = (await query(`SELECT o.items FROM smartroute_route_stops s JOIN smartroute_orders o ON o.id=s.order_id WHERE s.id=$1`, [req.params.id])).rows[0]?.items;
    const split = splitDelivery(items, delivered_items);
    const why = String(partial_reason || '').trim().slice(0, 300);
    if (split && !why) return res.status(400).json({ error: 'Diga por que faltou produto' });

    // Grava assinatura recebida no mesmo payload (compat com fluxo antigo)
    if (signature_url) {
      await query(
        `INSERT INTO smartroute_stop_media (organization_id, stop_id, kind, url, lat, lng, taken_at)
         VALUES ($1,$2,'signature',$3,$4,$5,$6)`,
        [req.organizationId, req.params.id, signature_url, lat ?? null, lng ?? null, req.at]);
    }

    // Persiste documento do recebedor ANTES de validar bloqueios
    if (receiver_document || receiver_document_type) {
      const docClean = receiver_document ? String(receiver_document).replace(/\s+/g, '').slice(0, 32) : null;
      await query(
        `UPDATE smartroute_route_stops
           SET receiver_document = COALESCE($2, receiver_document),
               receiver_document_type = COALESCE($3, receiver_document_type),
               updated_at = NOW()
         WHERE id=$1`,
        [req.params.id, docClean, receiver_document_type || null]);
    }

    // Bloqueios
    const blockers = await computeCheckoutBlockers(req.params.id, req.organizationId);
    // Sem internet o celular já conferiu: a entrega aconteceu e não pode se perder
    if (blockers.length && !req.offline) {
      return res.status(422).json({ error: 'Pendências obrigatórias', blockers });
    }

    const s = await query(
      `UPDATE smartroute_route_stops
         SET status='concluida', state='COMPLETED',
             departed_at=$7, checkout_at=$7,
             checkout_lat=$2, checkout_lng=$3,
             partial=$8, partial_reason=$9, delivered_items=$10, missing_items=$11, redelivery_status=CASE WHEN $8 THEN 'aguardando' END,
             signature_url=COALESCE($4,signature_url),
             receiver_name=COALESCE($5,receiver_name),
             notes=COALESCE($6,notes),
             duration_ms = CASE WHEN checkin_at IS NOT NULL
               THEN GREATEST(0, EXTRACT(EPOCH FROM ($7::timestamptz - checkin_at)))*1000 ELSE duration_ms END,
             updated_at=NOW()
       WHERE id=$1 AND status NOT IN ('concluida','nao_entregue') RETURNING route_id, order_id, duration_ms`,
      [req.params.id, lat, lng, signature_url || null, receiver_name || null, notes || null, req.at,
        !!split, split ? why : null, split ? JSON.stringify(split.lines) : null, split ? JSON.stringify(split.missing) : null]);
    if (!s.rows[0]) return res.status(404).json({ error: 'not found' });

    if (s.rows[0].order_id) {
      await query(`UPDATE smartroute_orders SET status='entregue', updated_at=NOW() WHERE id=$1`, [s.rows[0].order_id]);
    }
    await query(
      `UPDATE smartroute_routes SET completed_stops = (
         SELECT COUNT(*) FROM smartroute_route_stops WHERE route_id=$1 AND status='concluida'
       ), updated_at=NOW() WHERE id=$1`, [s.rows[0].route_id]);
    await setDriver(req.driverId, 'em_rota', ...(req.offline ? [] : [lat, lng]));

    await query(
      `INSERT INTO smartroute_events (organization_id, route_id, driver_id, stop_id, event_type, lat, lng, created_at)
       VALUES ($1,$2,$3,$4,'stop_checkout',$5,$6,$7)`,
      [req.organizationId, s.rows[0].route_id, req.driverId, req.params.id, lat, lng, req.at]);
    await logEvent({
      organizationId: req.organizationId, driverId: req.driverId, at: req.at,
      routeId: s.rows[0].route_id, stopId: req.params.id,
      eventType: 'stop_checkout', payload: { duration_ms: s.rows[0].duration_ms, parcial: !!split, offline: req.offline, faltou: blockers }, lat, lng,
    });
    if (split) {
      void notifySupervisor(req.organizationId, { key: `parcial:${req.params.id}`, stopId: req.params.id, title: 'Entrega parcial', detail: `${why}. ${missingText(split.lines)}`, decide: true });
    }

    // Marca disponibilidade do comprovante PDF (URL relativa ao driver)
    const receiptUrl = `/api/smartroute/driver/stops/${req.params.id}/receipt.pdf`;
    await query(`UPDATE smartroute_route_stops SET receipt_url=$2 WHERE id=$1`, [req.params.id, receiptUrl]);

    res.json({ ok: true, duration_ms: s.rows[0].duration_ms, receipt_url: receiptUrl });
  } catch (e) {
    if (e instanceof PlanError) return res.status(e.status).json({ error: e.message });
    logError('sr.driver.checkout', e); res.status(500).json({ error: e.message }); }
});

// Comprovante de entrega em PDF (POD)
router.get('/stops/:id/receipt.pdf', async (req, res) => {
  try {
    const buf = await generatePodReceiptPDF(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="pod-${req.params.id}.pdf"`);
    res.send(buf);
  } catch (e) { logError('sr.driver.receipt', e); res.status(500).json({ error: e.message }); }
});

// Detalhe da entrega com mídias, ocorrências e link de navegação
router.get('/stops/:id', async (req, res) => {
  try { res.json(await stopDetail(req.params.id, req.organizationId)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// Não entregue: encerra a parada e abre uma ocorrência para o supervisor
router.post('/stops/:id/fail', async (req, res) => {
  try {
    const { type, reason, lat, lng, photo } = req.body || {};
    const text = String(reason || '').trim();
    if (!text) return res.status(400).json({ error: 'Conte por que não entregou' });
    const s = await query(
      `UPDATE smartroute_route_stops SET status='nao_entregue', state='EXCEPTION', departed_at=$5, checkout_at=$5,
              redelivery_status=CASE WHEN order_id IS NOT NULL THEN 'aguardando' END,
              checkout_lat=$3, checkout_lng=$4, notes=$2, updated_at=NOW()
       WHERE id=$1 AND status NOT IN ('concluida','nao_entregue') RETURNING route_id, order_id`, [req.params.id, text, lat ?? null, lng ?? null, req.at]);
    if (!s.rows[0]) return res.status(409).json({ error: 'Esta entrega já foi finalizada.', code: 'ja_finalizada' });
    if (s.rows[0].order_id) await query(`UPDATE smartroute_orders SET status='devolvido', updated_at=NOW() WHERE id=$1`, [s.rows[0].order_id]);
    const mediaIds = photo ? [await savePhoto(req, photo)] : [];
    await ensureDefaultOccurrenceTypes(req.organizationId);
    await query(
      `INSERT INTO smartroute_stop_occurrences (organization_id, stop_id, driver_id, type, code, description, severity, lat, lng, media_ids, sla_target_min, sla_deadline_at, status, created_at)
       SELECT $1,$2,$3,x.code,x.code,$5,COALESCE(t.severity,'medium'),$6,$7,$8,t.sla_target_min,$9::timestamptz + make_interval(mins => t.sla_target_min),'aberta',$9
         FROM (SELECT $4::text AS code) x LEFT JOIN smartroute_occurrence_types t ON t.organization_id=$1 AND t.code=x.code`,
      [req.organizationId, req.params.id, req.driverId, type || 'outro', `Não entregue: ${text}`, lat ?? null, lng ?? null, mediaIds, req.at]);
    void notifySupervisor(req.organizationId, { key: `falhou:${req.params.id}`, stopId: req.params.id, title: 'Não entregue', detail: `Motivo: ${text}`, decide: true });
    await setDriver(req.driverId, 'em_rota', ...(req.offline ? [] : [lat, lng]));
    await query(
      `INSERT INTO smartroute_events (organization_id, route_id, driver_id, stop_id, event_type, event_data, lat, lng, created_at)
       VALUES ($1,$2,$3,$4,'stop_failed',$5,$6,$7,$8)`,
      [req.organizationId, s.rows[0].route_id, req.driverId, req.params.id, JSON.stringify({ reason: text }), lat, lng, req.at]);
    await logEvent({ organizationId: req.organizationId, driverId: req.driverId, at: req.at, routeId: s.rows[0].route_id, stopId: req.params.id,
      eventType: 'stop_failed', payload: { reason: text }, lat, lng });
    res.json({ ok: true });
  } catch (e) { logError('sr.driver.fail', e); res.status(500).json({ error: e.message }); }
});

router.post('/routes/:id/finish', async (req, res) => {
  try {
    const r = await query(
      `UPDATE smartroute_routes r SET status='concluida', ended_at=COALESCE(ended_at,$3), updated_at=NOW()
       WHERE id=$1 AND driver_id=$2 AND status='em_andamento'
         AND NOT EXISTS (SELECT 1 FROM smartroute_route_stops s WHERE s.route_id=r.id AND s.status NOT IN ('concluida','nao_entregue'))
       RETURNING id`, [req.params.id, req.driverId, req.at]);
    if (!r.rows[0]) return res.status(409).json({ error: 'Ainda há entrega em aberto nesta rota.' });
    await setDriver(req.driverId, 'disponivel');
    await query(
      `INSERT INTO smartroute_events (organization_id, route_id, driver_id, event_type, created_at)
       VALUES ($1,$2,$3,'route_finished',$4)`, [req.organizationId, req.params.id, req.driverId, req.at]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/location', async (req, res) => {
  try {
    const { lat, lng } = req.body || {};
    if (lat == null || lng == null) return res.status(400).json({ error: 'Localização vazia' });
    await setDriver(req.driverId, null, lat, lng);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// Ponto, avarias e devoluções
// ============================================================

// -------- Timeclock --------
router.post('/timeclock/punch', async (req, res) => {
  try {
    const { kind, lat, lng, photo_url, notes } = req.body || {};
    if (!['entrada','pausa','retorno','saida'].includes(kind))
      return res.status(400).json({ error: 'kind inválido' });
    const last = await query(
      `SELECT kind FROM smartroute_driver_timeclock
        WHERE driver_id=$1 AND punched_at <= $2::timestamptz
          AND (punched_at AT TIME ZONE 'America/Sao_Paulo')::date=($2::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date ORDER BY punched_at DESC LIMIT 1`, [req.driverId, req.at]);
    if (last.rows[0]?.kind === kind) return res.status(409).json({ error: 'Esse registro já foi feito.', code: 'ja_finalizada' });
    const r = await query(
      `INSERT INTO smartroute_driver_timeclock (organization_id, driver_id, kind, lat, lng, photo_url, notes, punched_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.organizationId, req.driverId, kind, lat, lng, photo_url, notes, req.at]);
    const statusMap = { entrada:'disponivel', pausa:'pausa', retorno:'disponivel', saida:'offline' };
    await query(`UPDATE smartroute_drivers SET current_status=$2 WHERE id=$1`,
      [req.driverId, statusMap[kind]]);
    try {
      await logEvent({
        routeId: null, stopId: null, driverId: req.driverId, organizationId: req.organizationId, at: req.at,
        eventType: `timeclock_${kind}`, payload: { kind }, lat, lng,
      });
    } catch { /* noop */ }
    res.json(r.rows[0]);
  } catch (e) { logError('driver.timeclock.punch', e); res.status(500).json({ error: e.message }); }
});

router.get('/timeclock/today', async (req, res) => {
  try { res.json(await punchesOf(req.driverId, spDate())); } catch (e) { res.status(500).json({ error: e.message }); }
});

// -------- Avarias --------
router.post('/damages', async (req, res) => {
  try {
    const { stop_id, route_id, damage_type, severity, description, photos, lat, lng } = req.body || {};
    if (!damage_type) return res.status(400).json({ error: 'damage_type obrigatório' });
    if (!photos || !Array.isArray(photos) || !photos.length)
      return res.status(400).json({ error: 'Ao menos 1 foto é obrigatória' });
    const r = await query(
      `INSERT INTO smartroute_cargo_damages
        (organization_id, driver_id, route_id, stop_id, damage_type, severity, description, photos, lat, lng, created_at)
       VALUES ($1,$2,$3,$4,$5,COALESCE($6,'media'),$7,$8::jsonb,$9,$10,$11) RETURNING *`,
      [req.organizationId, req.driverId, route_id || null, stop_id || null,
       damage_type, severity, description || null, JSON.stringify(photos), lat, lng, req.at]);
    try {
      await logEvent({
        routeId: route_id || null, stopId: stop_id || null, driverId: req.driverId, at: req.at,
        organizationId: req.organizationId, eventType: 'cargo_damage',
        payload: { damage_type, severity, description, photos_count: photos.length }, lat, lng,
      });
    } catch { /* noop */ }
    res.json(r.rows[0]);
  } catch (e) { logError('driver.damages.create', e); res.status(500).json({ error: e.message }); }
});

router.get('/damages/mine', async (req, res) => {
  try {
    const r = await query(
      `SELECT * FROM smartroute_cargo_damages WHERE driver_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [req.driverId]);
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// -------- Devoluções e trocas --------
const myReturns = async (driverId) => (await query(
  `SELECT x.id, x.stop_id, x.kind, x.reason, x.items, x.replaced_now, x.needs_receipt, x.received_at, x.closed_at, x.created_at, p.name AS pdv_name
     FROM smartroute_delivery_returns x LEFT JOIN smartroute_pdvs p ON p.id=x.pdv_id WHERE x.driver_id=$1 ORDER BY x.created_at DESC LIMIT 60`, [driverId])).rows;

router.post('/returns', async (req, res) => {
  try {
    const b = req.body || {};
    const s = b.stop_id ? (await query(
      `SELECT s.id, s.route_id, s.pdv_id, r.driver_id FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id WHERE s.id::text=$1 AND r.organization_id=$2`,
      [String(b.stop_id), req.organizationId])).rows[0] : null;
    if (b.stop_id && (!s || (s.driver_id !== req.driverId && !req.offline))) return res.status(403).json({ error: 'Esta entrega não está mais na sua rota.' });
    if (b.kind && !s) return res.status(400).json({ error: 'Escolha o cliente' });
    const who = (await query(`SELECT full_name FROM smartroute_drivers WHERE id=$1`, [req.driverId])).rows[0]?.full_name;
    const r = await createReturn({ query }, req.organizationId, {
      kind: b.kind, driverId: req.driverId, routeId: s?.route_id, stopId: s?.id, pdvId: s?.pdv_id, items: b.items, reason: b.reason, note: b.note, photos: b.photos,
      receiver: b.receiver_name, replacedNow: b.replaced_now, lat: b.lat, lng: b.lng, at: req.at, by: who, strict: !!b.kind });
    await logEvent({
      routeId: s?.route_id || null, stopId: s?.id || null, driverId: req.driverId, at: req.at, organizationId: req.organizationId, eventType: 'delivery_return',
      payload: { kind: r.kind, reason: r.reason, items_count: r.items.length }, lat: b.lat, lng: b.lng,
    }).catch(() => {});
    res.json(r);
  } catch (e) {
    if (e instanceof PlanError) return res.status(e.status).json({ error: e.message });
    logError('driver.returns.create', e); res.status(500).json({ error: e.message });
  }
});

router.get('/returns/mine', async (req, res) => {
  try { res.json(await myReturns(req.driverId)); } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/products', async (req, res) => {
  try { res.json(await productNames(req.organizationId)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// O celular guardou um registro sem internet e o sistema não pôde aceitar: ninguém fica sem saber
router.post('/sync-problem', async (req, res) => {
  try {
    const { stop_id, what, error } = req.body || {};
    const text = `${String(what || 'Registro').slice(0, 300)}, feito sem internet às ${req.at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}, não entrou no sistema: ${String(error || '').slice(0, 300)}`;
    const s = stop_id ? (await query(
      `SELECT s.id, s.route_id FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id WHERE s.id::text=$1 AND r.organization_id=$2`,
      [String(stop_id), req.organizationId])).rows[0] : null;
    const who = (await query(`SELECT full_name FROM smartroute_drivers WHERE id=$1`, [req.driverId])).rows[0]?.full_name;
    if (s) {
      await query(`INSERT INTO smartroute_stop_occurrences (organization_id, stop_id, driver_id, type, code, description, severity, media_ids, status) VALUES ($1,$2,$3,'outro','outro',$4,'high','{}','aberta')`,
        [req.organizationId, s.id, req.driverId, `${who}: ${text}`]);
    }
    await query(`INSERT INTO smartroute_events (organization_id, route_id, driver_id, stop_id, event_type, event_data) VALUES ($1,$2,$3,$4,'sync_problem',$5)`,
      [req.organizationId, s?.route_id || null, req.driverId, s?.id || null, JSON.stringify({ text })]);
    void notifySupervisor(req.organizationId, { key: `sync:${req.driverId}:${Date.now()}`, stopId: s?.id, title: 'Registro do aplicativo não entrou', detail: `${who}: ${text}` });
    res.json({ ok: true });
  } catch (e) { logError('sr.driver.syncProblem', e); res.status(500).json({ error: e.message }); }
});

// -------- Consolidated history --------
router.get('/history', async (req, res) => {
  try {
    const [en, tc, dm, rt] = await Promise.all([
      query(`SELECT s.id, 'entrega'::text AS kind, CASE s.status WHEN 'concluida' THEN 'entregue' ELSE 'não entregue' END AS subtype,
                    s.checkout_at AS at, p.name AS description
             FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id
             WHERE r.driver_id=$1 AND s.status IN ('concluida','nao_entregue') AND s.checkout_at IS NOT NULL
             ORDER BY s.checkout_at DESC LIMIT 60`, [req.driverId]),
      query(`SELECT id, 'ponto'::text AS kind, kind AS subtype, punched_at AS at, NULL::text AS description
             FROM smartroute_driver_timeclock WHERE driver_id=$1
             ORDER BY punched_at DESC LIMIT 30`, [req.driverId]),
      query(`SELECT id, 'avaria'::text AS kind, damage_type AS subtype, created_at AS at, description
             FROM smartroute_cargo_damages WHERE driver_id=$1
             ORDER BY created_at DESC LIMIT 30`, [req.driverId]),
      query(`SELECT id, COALESCE(kind,'devolucao') AS kind, reason AS subtype, created_at AS at, (SELECT name FROM smartroute_pdvs WHERE id=smartroute_delivery_returns.pdv_id) AS description
             FROM smartroute_delivery_returns WHERE driver_id=$1
             ORDER BY created_at DESC LIMIT 30`, [req.driverId]),
    ]);
    const all = [...en.rows, ...tc.rows, ...dm.rows, ...rt.rows]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 100);
    res.json(all);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

export default router;


