// SmartRoute: avisos automáticos no WhatsApp para motorista, cliente e supervisor.
//
// Nada sai sem uma conexão escolhida em Configurações > WhatsApp e sem o aviso ligado. Cada mensagem fica gravada antes
// de sair e só é enviada uma vez: se der erro, aparece na lista da tela e não é repetida sozinha.
// No modo teste, vale também a trava de cada conexão (tela Conexões).
import crypto from 'crypto';
import { query } from '../db.js';
import { logError } from '../logger.js';
import * as whatsapp from './whatsapp-provider.js';
import { toWhatsAppNumber } from './crm-welcome-message.js';
import { spDate, spMinutes } from './sr-route-plan.js';

export const DEFAULT_TEXTS = {
  motorista: 'Olá, {motorista}! Sua rota de {data} está pronta: {entregas} entregas, saída às {saida}.\nPrimeira parada: {primeira}.\nVeja no aplicativo: {link}',
  cliente: 'Olá! Aqui é da {empresa}. Seu pedido {pedido} saiu para entrega.\nPrevisão de chegada: {horario}.\nAcompanhe por aqui: {link}',
};
const ROUTE_WAIT_S = 120; // junta várias mudanças seguidas do supervisor em um aviso só

const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (all, k) => (vars[k] == null ? all : String(vars[k])));
const brDay = (d) => d.split('-').reverse().slice(0, 2).join('/');
const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const pause = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

/** Só celular brasileiro recebe WhatsApp com segurança. Devolve null para fixo, incompleto ou vazio. */
export function mobileNumber(value) {
  const n = toWhatsAppNumber(String(value || '').split(/[/,;]/)[0]);
  return /^55\d{2}9\d{8}$/.test(n) ? n : null;
}

export async function getWhatsappSettings(org) {
  const s = (await query(`SELECT * FROM smartroute_whatsapp_settings WHERE organization_id=$1`, [org])).rows[0] || {};
  return {
    connection_id: s.connection_id || null, driver_on: !!s.driver_on, customer_on: !!s.customer_on, supervisor_on: !!s.supervisor_on,
    supervisor_phones: s.supervisor_phones || '', site_url: s.site_url || '', texts: { ...DEFAULT_TEXTS, ...s.texts },
  };
}

/** Conexões que servem para avisos. A API oficial da Meta fica de fora: só entrega texto livre a quem falou nas últimas 24 horas. */
export async function usableConnections(org) {
  const r = await query(`SELECT * FROM connections WHERE organization_id=$1 ORDER BY name`, [org]);
  return r.rows.filter((c) => !['meta', 'meta_inbox'].includes(whatsapp.detectProvider(c)));
}

export async function saveWhatsappSettings(org, b) {
  const bad = (message) => Object.assign(new Error(message), { status: 400 });
  if (b.connection_id && !(await usableConnections(org)).some((c) => c.id === b.connection_id)) throw bad('Conexão não encontrada');
  if (!b.connection_id && (b.driver_on || b.customer_on || b.supervisor_on)) throw bad('Escolha a conexão que vai enviar os avisos');
  const phones = [...new Set(String(b.supervisor_phones || '').split(/[,;\n]/).map((p) => p.trim()).filter(Boolean))];
  const wrong = phones.filter((p) => !mobileNumber(p));
  if (wrong.length) throw bad(`Celular inválido: ${wrong.join(', ')}. Use DDD e número.`);
  if (b.supervisor_on && !phones.length) throw bad('Informe o celular de quem recebe os avisos de problema');
  const site = /^https?:\/\/[^\s/]+$/.test(b.site_url || '') ? b.site_url : null;
  // Texto igual ao padrão não é guardado: se o padrão melhorar, acompanha
  const texts = Object.fromEntries(Object.keys(DEFAULT_TEXTS)
    .map((k) => [k, String(b.texts?.[k] || '').trim().slice(0, 1000)]).filter(([k, v]) => v && v !== DEFAULT_TEXTS[k]));
  await query(
    `INSERT INTO smartroute_whatsapp_settings (organization_id, connection_id, driver_on, customer_on, supervisor_on, supervisor_phones, site_url, texts)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (organization_id) DO UPDATE SET connection_id=$2, driver_on=$3, customer_on=$4, supervisor_on=$5, supervisor_phones=$6,
       site_url=COALESCE($7, smartroute_whatsapp_settings.site_url), texts=$8, updated_at=NOW()`,
    [org, b.connection_id || null, !!b.driver_on, !!b.customer_on, !!b.supervisor_on, phones.join(', '), site, JSON.stringify(texts)]);
  return getWhatsappSettings(org);
}

// Sem celular válido a mensagem fica registrada como não enviada, para o supervisor corrigir o cadastro
async function enqueue(org, { kind, key, phone, name, message, routeId, stopId }) {
  const number = mobileNumber(phone);
  await query(
    `INSERT INTO smartroute_whatsapp_messages (organization_id, kind, key, phone, name, message, route_id, stop_id, status, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (organization_id, key) DO NOTHING`,
    [org, kind, key, number, name || null, message, routeId || null, stopId || null, number ? 'pendente' : 'erro', number ? null : 'Sem celular válido no cadastro']);
}

// ---------- Motorista ----------
/** Chame depois de qualquer mudança na rota. Só avisa se a rota liberada ficou mesmo diferente para quem dirige. */
export async function notifyRoute(routeId) {
  try {
    const r = await query(
      `UPDATE smartroute_routes r SET wa_check_at=NOW() + make_interval(secs => $2) FROM smartroute_whatsapp_settings w
        WHERE r.id=$1 AND w.organization_id=r.organization_id AND w.driver_on AND w.connection_id IS NOT NULL AND r.released_at IS NOT NULL RETURNING r.id`,
      [routeId, ROUTE_WAIT_S]);
    if (r.rows[0]) setTimeout(() => { void sendWhatsapp(); }, (ROUTE_WAIT_S + 1) * 1000).unref();
  } catch (e) { logError('smartroute.notifyRoute', e); }
}

async function checkRoutes() {
  const due = await query(`UPDATE smartroute_routes SET wa_check_at=NULL WHERE wa_check_at <= NOW() RETURNING id`);
  for (const { id } of due.rows) {
    const r = (await query(
      `SELECT r.id, r.organization_id AS org, r.planned_date::text AS day, r.driver_id, r.wa_driver_id, r.wa_order, d.full_name, d.phone,
              o.full_name AS old_name, o.phone AS old_phone,
              to_char((SELECT route_start_time FROM smartroute_org_operation_settings WHERE organization_id=r.organization_id), 'HH24:MI') AS saida
         FROM smartroute_routes r LEFT JOIN smartroute_drivers d ON d.id=r.driver_id LEFT JOIN smartroute_drivers o ON o.id=r.wa_driver_id
        WHERE r.id=$1 AND r.released_at IS NOT NULL AND r.planned_date >= $2 AND r.status IN ('planejada','em_andamento')`, [id, spDate()])).rows[0];
    if (!r) continue;
    const stops = (await query(
      `SELECT s.id, p.name FROM smartroute_route_stops s LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id WHERE s.route_id=$1 ORDER BY s.sequence`, [id])).rows;
    const order = crypto.createHash('md5').update([r.day, ...stops.map((s) => s.id)].join()).digest('hex');
    const same = r.driver_id === r.wa_driver_id;
    if (!stops.length || (same && order === r.wa_order)) continue;
    const s = await getWhatsappSettings(r.org);
    const data = r.day === spDate() ? `hoje (${brDay(r.day)})` : r.day === spDate(1) ? `amanhã (${brDay(r.day)})` : brDay(r.day);
    const link = `${s.site_url}/entregador/home`;
    const base = { kind: 'motorista', routeId: id };
    const stamp = Date.now();
    if (!same && r.wa_driver_id) {
      await enqueue(r.org, { ...base, key: `rota-saiu:${id}:${stamp}`, phone: r.old_phone, name: r.old_name,
        message: `${firstName(r.old_name)}, a rota de ${data} que estava com você passou para outra pessoa.` });
    }
    if (r.driver_id) {
      const vars = { motorista: firstName(r.full_name), data, entregas: stops.length, saida: r.saida || '08:00', primeira: stops[0].name || '', link };
      await enqueue(r.org, { ...base, key: `rota:${id}:${stamp}`, phone: r.phone, name: r.full_name,
        message: same
          ? `${vars.motorista}, sua rota de ${data} mudou: agora são ${stops.length} entregas. Confira a nova ordem no aplicativo: ${link}`
          : fill(s.texts.motorista, vars) });
    }
    await query(`UPDATE smartroute_routes SET wa_driver_id=driver_id, wa_order=$2 WHERE id=$1`, [id, order]);
  }
}

// ---------- Cliente ----------
/** O motorista iniciou a rota: avisa cada cliente com a previsão, já somando o atraso (ou adiantamento) da saída. */
export async function notifyCustomers(routeId, at = new Date()) {
  try {
    const r = (await query(
      `SELECT r.organization_id AS org, r.planned_date::text AS day, g.name AS empresa,
              to_char((SELECT route_start_time FROM smartroute_org_operation_settings WHERE organization_id=r.organization_id), 'HH24:MI') AS saida
         FROM smartroute_routes r JOIN organizations g ON g.id=r.organization_id WHERE r.id=$1`, [routeId])).rows[0];
    if (!r || r.day !== spDate() || Date.now() - at.getTime() > 60 * 60000) return; // início enviado muito depois: a previsão já não vale
    const s = await getWhatsappSettings(r.org);
    if (!s.customer_on || !s.connection_id) return;
    const [h, m] = (r.saida || '08:00').split(':').map(Number);
    const shift = spMinutes() - Math.round((Date.now() - at.getTime()) / 60000) - (h * 60 + m);
    const stops = (await query(
      `SELECT s.id, s.eta_min, s.pdv_id, p.name, p.contact_phone, o.id AS order_id, o.order_number
         FROM smartroute_route_stops s JOIN smartroute_orders o ON o.id=s.order_id JOIN smartroute_pdvs p ON p.id=s.pdv_id
        WHERE s.route_id=$1 AND s.status='pendente' AND s.eta_min IS NOT NULL ORDER BY s.sequence`, [routeId])).rows;
    const seen = new Set();
    for (const x of stops) {
      if (seen.has(x.pdv_id)) continue; // duas vendas do mesmo cliente, um aviso só
      seen.add(x.pdv_id);
      const token = (await query(`UPDATE smartroute_orders SET tracking_token=COALESCE(tracking_token,$2) WHERE id=$1 RETURNING tracking_token AS t`,
        [x.order_id, crypto.randomBytes(16).toString('hex')])).rows[0].t;
      const from = Math.max(0, Math.floor((x.eta_min + shift - 30) / 30) * 30);
      await enqueue(r.org, { kind: 'cliente', key: `cliente:${x.id}`, phone: x.contact_phone, name: x.name, routeId, stopId: x.id,
        message: fill(s.texts.cliente, { empresa: r.empresa, cliente: x.name, pedido: x.order_number || '', horario: `entre ${hhmm(from)} e ${hhmm(from + 60)}`, link: `${s.site_url}/track/${token}` })
          .replace(/ {2,}/g, ' ') });
    }
    void sendWhatsapp();
  } catch (e) { logError('smartroute.notifyCustomers', e); }
}

// ---------- Supervisor ----------
/** Só para problema. `stopId` completa cliente e motorista; `key` evita repetir o mesmo aviso. */
export async function notifySupervisor(org, { key, title, detail, stopId = null, decide = false }) {
  try {
    const s = await getWhatsappSettings(org);
    if (!s.supervisor_on || !s.connection_id) return;
    const x = stopId ? (await query(
      `SELECT p.name, p.city, d.full_name AS driver, o.order_number FROM smartroute_route_stops s JOIN smartroute_routes r ON r.id=s.route_id
         LEFT JOIN smartroute_pdvs p ON p.id=s.pdv_id LEFT JOIN smartroute_drivers d ON d.id=r.driver_id LEFT JOIN smartroute_orders o ON o.id=s.order_id
        WHERE s.id=$1 AND r.organization_id=$2`, [stopId, org])).rows[0] : null;
    const message = [`*${title}*`,
      x && `Cliente: ${[x.name, x.city].filter(Boolean).join(' · ')}${x.order_number ? ` (pedido ${x.order_number})` : ''}`,
      detail, x?.driver && `Motorista: ${x.driver}`,
      decide && `Decida se reentrega ou devolve: ${s.site_url}/smartroute/rotas-do-dia`].filter(Boolean).join('\n');
    for (const phone of s.supervisor_phones.split(',').map((p) => p.trim()).filter(Boolean)) {
      await enqueue(org, { kind: 'supervisor', key: `${key}:${mobileNumber(phone)}`, phone, name: 'Supervisor', message, stopId });
    }
    void sendWhatsapp();
  } catch (e) { logError('smartroute.notifySupervisor', e); }
}

// ---------- Envio ----------
let running = null; let again = false;
/** Uma fila só por servidor, com intervalo entre as mensagens para o WhatsApp não tratar o número como robô. */
export function sendWhatsapp({ gap = true } = {}) {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      await checkRoutes();
      // Parou no meio de um envio: não dá para saber se saiu, então não repete. Aviso velho também perde o sentido.
      await query(
        `UPDATE smartroute_whatsapp_messages SET status='erro', error=CASE status WHEN 'enviando' THEN 'O servidor reiniciou durante o envio' ELSE 'Passou da hora' END
          WHERE (status='enviando' AND created_at < NOW() - INTERVAL '10 minutes') OR (status='pendente' AND created_at < NOW() - INTERVAL '2 hours')`);
      for (;;) {
        const m = (await query(
          `UPDATE smartroute_whatsapp_messages SET status='enviando' WHERE id=(
             SELECT id FROM smartroute_whatsapp_messages WHERE status='pendente' ORDER BY (kind='cliente'), created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows[0];
        if (!m) break;
        const error = await deliver(m).catch((e) => e.message || 'Falha no envio');
        await query(`UPDATE smartroute_whatsapp_messages SET status=$2, error=$3, sent_at=CASE WHEN $2='enviado' THEN NOW() END WHERE id=$1`,
          [m.id, error ? 'erro' : 'enviado', error ? String(error).slice(0, 300) : null]);
        if (gap) await pause(4000 + Math.random() * 4000);
      }
    } catch (e) { logError('smartroute.sendWhatsapp', e); }
  })().finally(() => { running = null; if (again) { again = false; return sendWhatsapp({ gap }); } });
  return running;
}

async function deliver(m) {
  const s = await getWhatsappSettings(m.organization_id);
  if (!{ motorista: s.driver_on, cliente: s.customer_on, supervisor: s.supervisor_on }[m.kind]) return 'Este aviso foi desligado';
  if (m.kind === 'cliente') {
    const st = (await query(`SELECT status FROM smartroute_route_stops WHERE id=$1`, [m.stop_id])).rows[0];
    if (st?.status !== 'pendente') return 'A entrega já tinha começado';
  }
  return sendNow(m.organization_id, s.connection_id, m.phone, m.message);
}

// Devolve o motivo da falha, ou null quando saiu
async function sendNow(org, connectionId, phone, message) {
  const c = (await usableConnections(org)).find((x) => x.id === connectionId);
  if (!c) return 'Escolha a conexão em Configurações > WhatsApp';
  const r = await whatsapp.sendMessage(c, phone, message, 'text', null);
  return r?.success ? null : r?.error || 'O WhatsApp não aceitou a mensagem';
}

export async function sendTest(org, { connection_id, phone, kind, texts, site_url }) {
  const number = mobileNumber(phone);
  if (!number) return 'Informe um celular com DDD';
  const g = (await query(`SELECT name FROM organizations WHERE id=$1`, [org])).rows[0];
  const k = kind === 'motorista' ? 'motorista' : 'cliente';
  return sendNow(org, connection_id, number, `[TESTE] ${fill(String(texts?.[k] || DEFAULT_TEXTS[k]), {
    empresa: g?.name || '', cliente: 'Mercado Exemplo', pedido: '1234', horario: 'entre 09:30 e 10:30', motorista: 'Motorista',
    data: 'amanhã', entregas: 20, saida: '08:00', primeira: 'Mercado Exemplo', link: site_url || '' })}`);
}
