import express from 'express';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { getUserOrg } from './crm.js';
import {
  PROSPECT_STATUSES, ACTIVE_STATUSES, STATUS_LABELS, CHANNEL_LABELS, OUTCOME_LABELS,
  phoneKeySql, logProspectActivity, syncProspectConversations, stopProspectCadence, ensureDefaultCarteira,
} from '../lib/prospect-carteira.js';
import { enrollProspects, getCadenceOptions } from '../lib/prospect-cadence.js';

// Carteira do SDR: contatos que ainda não viraram negociação
const router = express.Router();
router.use(authenticate);

const isManager = (role) => ['owner', 'admin', 'manager'].includes(role);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TODAY_START = `(date_trunc('day', NOW() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')`;
const TOMORROW_START = `(${TODAY_START} + INTERVAL '1 day')`;
const ACTIVE_SQL = `p.status IN ('novo', 'em_contato', 'respondeu', 'qualificado')`;
const IN_CADENCE_SQL = `EXISTS (SELECT 1 FROM nurturing_enrollments ce WHERE ce.prospect_id = p.id AND ce.status = 'active')`;

// Grupos do "Meu dia" (um contato pode estar em mais de um)
const BUCKETS = {
  aguardando: `${ACTIVE_SQL} AND p.last_reply_at IS NOT NULL AND p.last_reply_at > COALESCE(p.last_contact_at, '-infinity'::timestamptz)`,
  atrasados: `${ACTIVE_SQL} AND p.next_action_at < ${TODAY_START}`,
  hoje: `${ACTIVE_SQL} AND p.next_action_at >= ${TODAY_START} AND p.next_action_at < ${TOMORROW_START}`,
  sem_proximo: `${ACTIVE_SQL} AND p.next_action_at IS NULL AND p.status <> 'novo' AND NOT ${IN_CADENCE_SQL}`,
  novos: `p.status = 'novo' AND p.next_action_at IS NULL AND NOT ${IN_CADENCE_SQL}`,
};

/**
 * CNPJ e empresa dos contatos da carteira:
 * - contatos antigos com CNPJ só nos campos extras ganham a coluna cnpj;
 * - quem tem CNPJ é ligado à empresa cadastrada com o mesmo CNPJ (segmento, histórico).
 * Roda uma vez por organização a cada início do servidor, e de novo depois de importar.
 */
const linkedOrgs = new Set();
export async function linkProspectCompanies(orgId, { force = false } = {}) {
  if (!force && linkedOrgs.has(orgId)) return;
  linkedOrgs.add(orgId);
  await query(
    `UPDATE crm_prospects p SET cnpj = left(regexp_replace((SELECT value FROM jsonb_each_text(p.custom_fields) WHERE key ILIKE '%cnpj%' AND value ~ '[0-9]' LIMIT 1), '[^0-9]', '', 'g'), 14)
      WHERE p.organization_id = $1 AND p.cnpj IS NULL AND jsonb_typeof(p.custom_fields) = 'object'
        AND EXISTS (SELECT 1 FROM jsonb_each_text(p.custom_fields) WHERE key ILIKE '%cnpj%' AND value ~ '[0-9]')`,
    [orgId]
  );
  await query(
    `UPDATE crm_prospects p SET company_id = c.id
       FROM crm_companies c
      WHERE p.organization_id = $1 AND p.company_id IS NULL AND COALESCE(p.cnpj, '') <> ''
        AND c.organization_id = $1 AND regexp_replace(COALESCE(c.cnpj, ''), '[^0-9]', '', 'g') = p.cnpj`,
    [orgId]
  );
}

async function loadOrg(req, res) {
  const org = await getUserOrg(req.userId);
  if (!org) {
    res.status(403).json({ error: 'Sem organização' });
    return null;
  }
  return org;
}

/**
 * Carteiras que a pessoa enxerga: gestor vê todas; os demais veem as carteiras abertas (sem membros),
 * as que participam e os contatos de que são responsáveis.
 */
function carteiraVisibility(org, userId, params) {
  if (isManager(org.role)) return null;
  params.push(userId);
  const u = '$' + params.length;
  return `(p.carteira_id IS NULL OR p.responsible_user_id = ${u} OR p.carteira_id IN (
    SELECT c.id FROM crm_carteiras c
    WHERE c.organization_id = p.organization_id
      AND (NOT EXISTS (SELECT 1 FROM crm_carteira_members m WHERE m.carteira_id = c.id)
           OR EXISTS (SELECT 1 FROM crm_carteira_members m WHERE m.carteira_id = c.id AND m.user_id = ${u}))))`;
}

/** Filtros comuns (carteira, responsável, situação, busca, origem) */
function buildFilter(org, userId, q) {
  const params = [org.organization_id];
  const where = ['p.organization_id = $1'];
  const vis = carteiraVisibility(org, userId, params);
  if (vis) where.push(vis);
  if (UUID_RE.test(q.carteira || '')) {
    params.push(q.carteira);
    where.push('p.carteira_id = $' + params.length);
  }
  const owner = q.owner || 'all';
  if (owner === 'me') {
    params.push(userId);
    where.push(`p.responsible_user_id = $${params.length}`);
  } else if (owner === 'none') {
    where.push('p.responsible_user_id IS NULL');
  } else if (UUID_RE.test(owner)) {
    params.push(owner);
    where.push(`p.responsible_user_id = $${params.length}`);
  }
  if (q.status === 'ativos') {
    where.push(ACTIVE_SQL);
  } else if (q.status && PROSPECT_STATUSES.includes(q.status)) {
    params.push(q.status);
    where.push(`p.status = $${params.length}`);
  }
  if (q.cadence === 'ativa') where.push(IN_CADENCE_SQL);
  if (q.cadence === 'fora') where.push(`NOT ${IN_CADENCE_SQL}`);
  if (q.source) {
    params.push(q.source);
    where.push(`p.source = $${params.length}`);
  }
  const like = (v) => `%${String(v).trim()}%`;
  if (q.name && String(q.name).trim()) {
    params.push(like(q.name));
    where.push(`p.name ILIKE $${params.length}`);
  }
  if (q.company && String(q.company).trim()) {
    params.push(like(q.company));
    const i = params.length;
    where.push(`(p.company_name ILIKE $${i} OR EXISTS (SELECT 1 FROM crm_companies fc WHERE fc.id = p.company_id AND (fc.name ILIKE $${i} OR fc.razao_social ILIKE $${i} OR fc.nome_fantasia ILIKE $${i})))`);
  }
  if (q.cnpj && String(q.cnpj).replace(/\D/g, '')) {
    params.push(`%${String(q.cnpj).replace(/\D/g, '')}%`);
    where.push(`p.cnpj LIKE $${params.length}`);
  }
  if (q.segment === 'none') {
    where.push(`NOT EXISTS (SELECT 1 FROM crm_companies sc WHERE sc.id = p.company_id AND sc.segment_id IS NOT NULL)`);
  } else if (UUID_RE.test(q.segment || '')) {
    params.push(q.segment);
    where.push(`EXISTS (SELECT 1 FROM crm_companies sc WHERE sc.id = p.company_id AND sc.segment_id = $${params.length})`);
  }
  if (q.state && /^[A-Za-z]{2}$/.test(String(q.state))) {
    params.push(String(q.state).toUpperCase());
    where.push(`upper(btrim(p.state)) = $${params.length}`);
  }
  if (q.city && String(q.city).trim()) {
    params.push(like(q.city));
    where.push(`p.city ILIKE $${params.length}`);
  }
  if (q.search && String(q.search).trim()) {
    const term = String(q.search).trim();
    params.push(`%${term}%`);
    const i = params.length;
    const digits = term.replace(/\D/g, '');
    let phoneCond = '';
    if (digits.length >= 4) {
      params.push(`%${digits}%`);
      phoneCond = ` OR p.phone LIKE $${params.length} OR p.cnpj LIKE $${params.length}`;
    }
    where.push(`(p.name ILIKE $${i} OR p.company_name ILIKE $${i} OR p.source ILIKE $${i} OR p.email ILIKE $${i}${phoneCond})`);
  }
  return { params, where };
}

const SELECT_FIELDS = `
  p.id, p.name, p.phone, p.email, p.company_name, p.source, p.city, p.state, p.is_company,
  p.cnpj, p.company_id, comp.name AS linked_company_name, seg.id AS segment_id, seg.name AS segment_name, seg.color AS segment_color,
  p.status, p.temperature, p.next_action_at, p.next_action_note, p.attempts,
  p.last_contact_at, p.last_reply_at, p.lost_reason, p.status_changed_at,
  p.converted_at, p.converted_deal_id, p.created_at, p.custom_fields,
  p.responsible_user_id, u.name AS responsible_name,
  p.carteira_id, car.name AS carteira_name, car.color AS carteira_color, car.default_funnel_id AS carteira_funnel_id,
  (SELECT COALESCE(json_agg(json_build_object(
            'prospect_id', o2.id, 'carteira_id', c2.id, 'name', c2.name, 'color', c2.color,
            'status', o2.status, 'responsible_name', u2.name) ORDER BY c2.name), '[]'::json)
     FROM crm_prospects o2
     JOIN crm_carteiras c2 ON c2.id = o2.carteira_id
     LEFT JOIN users u2 ON u2.id = o2.responsible_user_id
    WHERE o2.organization_id = p.organization_id AND o2.phone_key = p.phone_key AND o2.id <> p.id) AS other_carteiras,
  (${BUCKETS.aguardando}) AS awaiting_reply,
  (${ACTIVE_SQL} AND p.next_action_at < ${TODAY_START}) AS is_overdue,
  cad.enrollment_id AS cadence_enrollment_id, cad.cadence_name, cad.cadence_step, cad.cadence_total, cad.cadence_next_at`;

// Cadência ativa do contato, se houver
const JOINS = `
  LEFT JOIN users u ON u.id = p.responsible_user_id
  LEFT JOIN crm_carteiras car ON car.id = p.carteira_id
  LEFT JOIN crm_companies comp ON comp.id = p.company_id
  LEFT JOIN crm_segments seg ON seg.id = comp.segment_id
  LEFT JOIN LATERAL (
    SELECT e.id AS enrollment_id, s.name AS cadence_name, e.current_step AS cadence_step, e.next_step_at AS cadence_next_at,
           (SELECT COUNT(*)::int FROM nurturing_sequence_steps st WHERE st.sequence_id = e.sequence_id) AS cadence_total
    FROM nurturing_enrollments e
    JOIN nurturing_sequences s ON s.id = e.sequence_id
    WHERE e.prospect_id = p.id AND e.status = 'active'
    ORDER BY e.enrolled_at DESC
    LIMIT 1
  ) cad ON true`;

// Lista da carteira, com contagem por situação e pelos grupos do "Meu dia"
router.get('/', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    await syncProspectConversations(org.organization_id).catch((e) => console.error('[carteira] sync:', e.message));
    await linkProspectCompanies(org.organization_id).catch((e) => console.error('[carteira] link companies:', e.message));

    const { params, where } = buildFilter(org, req.userId, req.query);
    const baseWhere = where.join(' AND ');

    // Contagens por situação ignoram o filtro de situação, para os chips mostrarem o total de cada uma
    const noStatus = buildFilter(org, req.userId, { ...req.query, status: undefined });
    const counts = await query(
      `SELECT p.status, COUNT(*)::int AS n FROM crm_prospects p WHERE ${noStatus.where.join(' AND ')} GROUP BY p.status`,
      noStatus.params
    );
    const bucketCounts = await query(
      `SELECT ${Object.entries(BUCKETS).map(([k, sql]) => `COUNT(*) FILTER (WHERE ${sql})::int AS ${k}`).join(', ')}
       FROM crm_prospects p WHERE ${noStatus.where.join(' AND ')}`,
      noStatus.params
    );

    const bucket = BUCKETS[req.query.bucket] ? req.query.bucket : null;
    const listWhere = bucket ? `${baseWhere} AND ${BUCKETS[bucket]}` : baseWhere;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    // "Meu dia": quem respondeu primeiro, depois o mais atrasado
    const order = bucket
      ? `(${BUCKETS.aguardando}) DESC, p.next_action_at ASC NULLS LAST, p.last_reply_at DESC NULLS LAST, p.created_at ASC`
      : `p.created_at DESC`;

    const total = await query(`SELECT COUNT(*)::int AS n FROM crm_prospects p WHERE ${listWhere}`, params);
    const rows = await query(
      `SELECT ${SELECT_FIELDS}
       FROM crm_prospects p${JOINS}
       WHERE ${listWhere}
       ORDER BY ${order}
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    const statusCounts = Object.fromEntries(PROSPECT_STATUSES.map((s) => [s, 0]));
    for (const r of counts.rows) statusCounts[r.status] = r.n;

    res.json({
      items: rows.rows,
      total: total.rows[0].n,
      counts: statusCounts,
      buckets: bucketCounts.rows[0],
      can_manage: isManager(org.role),
    });
  } catch (error) {
    console.error('[carteira] list:', error);
    res.status(500).json({ error: error.message });
  }
});

async function getProspect(orgId, id) {
  if (!UUID_RE.test(id)) return null;
  const r = await query(
    `SELECT ${SELECT_FIELDS}
     FROM crm_prospects p${JOINS}
     WHERE p.id = $1 AND p.organization_id = $2`,
    [id, orgId]
  );
  return r.rows[0] || null;
}

function canWork(org, userId, prospect) {
  return isManager(org.role) || !prospect.responsible_user_id || prospect.responsible_user_id === userId;
}

// Cadências (sequências) e conexões disponíveis para a carteira
router.get('/opcoes-cadencia', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    res.json(await getCadenceOptions(org.organization_id));
  } catch (error) {
    console.error('[carteira] opcoes-cadencia:', error);
    res.status(500).json({ error: error.message });
  }
});

// ================= Carteiras (listas de trabalho com nome) =================
const COLOR_RE = /^#[0-9a-f]{6}$/i;

/** A pessoa pode usar esta carteira? Gestor sempre; os demais se ela é aberta ou se participam. */
async function canUseCarteira(org, userId, carteiraId) {
  const r = await query(
    `SELECT c.id,
            EXISTS (SELECT 1 FROM crm_carteira_members m WHERE m.carteira_id = c.id) AS has_members,
            EXISTS (SELECT 1 FROM crm_carteira_members m WHERE m.carteira_id = c.id AND m.user_id = $3) AS is_member
       FROM crm_carteiras c WHERE c.id = $1 AND c.organization_id = $2`,
    [carteiraId, org.organization_id, userId]
  );
  const c = r.rows[0];
  if (!c) return false;
  return isManager(org.role) || !c.has_members || c.is_member;
}

async function validateCarteiraBody(org, b, { partial = false } = {}) {
  const out = {};
  if (!partial || b.name !== undefined) {
    const name = b.name?.toString().trim();
    if (!name) return { error: 'Dê um nome para a carteira' };
    if (name.length > 120) return { error: 'Nome muito longo' };
    out.name = name;
  }
  if (b.description !== undefined) out.description = b.description?.toString().trim() || null;
  if (b.color !== undefined) {
    if (b.color && !COLOR_RE.test(b.color)) return { error: 'Cor inválida' };
    out.color = b.color || '#6366f1';
  }
  if (b.default_funnel_id !== undefined) {
    const fid = b.default_funnel_id || null;
    if (fid) {
      if (!UUID_RE.test(fid)) return { error: 'Funil inválido' };
      const ok = await query(`SELECT 1 FROM crm_funnels WHERE id = $1 AND organization_id = $2`, [fid, org.organization_id]);
      if (!ok.rows[0]) return { error: 'Funil não encontrado' };
    }
    out.default_funnel_id = fid;
  }
  let members;
  if (b.member_ids !== undefined) {
    members = Array.isArray(b.member_ids) ? [...new Set(b.member_ids.filter((id) => UUID_RE.test(id)))] : [];
    if (members.length) {
      const ok = await query(
        `SELECT user_id FROM organization_members WHERE organization_id = $1 AND user_id = ANY($2::uuid[])`,
        [org.organization_id, members]
      );
      if (ok.rows.length !== members.length) return { error: 'Alguma pessoa escolhida não faz parte da organização' };
    }
  }
  return { fields: out, members };
}

async function saveMembers(carteiraId, members) {
  if (members === undefined) return;
  await query(`DELETE FROM crm_carteira_members WHERE carteira_id = $1 AND NOT (user_id = ANY($2::uuid[]))`, [carteiraId, members]);
  for (const uid of members) {
    await query(
      `INSERT INTO crm_carteira_members (carteira_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [carteiraId, uid]
    );
  }
}

// Carteiras que a pessoa enxerga, com quem participa e quantos contatos tem
router.get('/carteiras', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    await ensureDefaultCarteira(org.organization_id);
    const r = await query(
      `SELECT c.id, c.name, c.description, c.color, c.is_default, c.default_funnel_id, f.name AS default_funnel_name,
              c.created_at,
              COALESCE((SELECT json_agg(json_build_object('user_id', m.user_id, 'name', u.name) ORDER BY u.name)
                          FROM crm_carteira_members m JOIN users u ON u.id = m.user_id
                         WHERE m.carteira_id = c.id), '[]'::json) AS members,
              (SELECT COUNT(*)::int FROM crm_prospects p WHERE p.carteira_id = c.id) AS total,
              (SELECT COUNT(*)::int FROM crm_prospects p WHERE p.carteira_id = c.id AND ${ACTIVE_SQL}) AS ativos,
              (SELECT COUNT(*)::int FROM crm_prospects p WHERE p.carteira_id = c.id AND p.responsible_user_id = $2 AND ${ACTIVE_SQL}) AS meus
         FROM crm_carteiras c
         LEFT JOIN crm_funnels f ON f.id = c.default_funnel_id
        WHERE c.organization_id = $1
          AND ($3::boolean
               OR NOT EXISTS (SELECT 1 FROM crm_carteira_members m WHERE m.carteira_id = c.id)
               OR EXISTS (SELECT 1 FROM crm_carteira_members m WHERE m.carteira_id = c.id AND m.user_id = $2)
               OR EXISTS (SELECT 1 FROM crm_prospects p WHERE p.carteira_id = c.id AND p.responsible_user_id = $2))
        ORDER BY c.is_default DESC, c.name ASC`,
      [org.organization_id, req.userId, isManager(org.role)]
    );
    res.json({ carteiras: r.rows, can_manage: isManager(org.role) });
  } catch (error) {
    console.error('[carteira] carteiras:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/carteiras', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    if (!isManager(org.role)) return res.status(403).json({ error: 'Só gestores criam carteiras' });
    await ensureDefaultCarteira(org.organization_id);
    const v = await validateCarteiraBody(org, req.body || {});
    if (v.error) return res.status(400).json({ error: v.error });
    const dup = await query(
      `SELECT 1 FROM crm_carteiras WHERE organization_id = $1 AND lower(name) = lower($2)`,
      [org.organization_id, v.fields.name]
    );
    if (dup.rows[0]) return res.status(409).json({ error: 'Já existe uma carteira com esse nome' });
    const r = await query(
      `INSERT INTO crm_carteiras (organization_id, name, description, color, default_funnel_id, created_by)
       VALUES ($1, $2, $3, COALESCE($4, '#6366f1'), $5, $6) RETURNING id`,
      [org.organization_id, v.fields.name, v.fields.description ?? null, v.fields.color ?? null,
       v.fields.default_funnel_id ?? null, req.userId]
    );
    await saveMembers(r.rows[0].id, v.members ?? []);
    res.status(201).json({ id: r.rows[0].id });
  } catch (error) {
    console.error('[carteira] criar carteira:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/carteiras/:cid', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    if (!isManager(org.role)) return res.status(403).json({ error: 'Só gestores editam carteiras' });
    if (!UUID_RE.test(req.params.cid)) return res.status(404).json({ error: 'Carteira não encontrada' });
    const cur = await query(`SELECT id FROM crm_carteiras WHERE id = $1 AND organization_id = $2`, [req.params.cid, org.organization_id]);
    if (!cur.rows[0]) return res.status(404).json({ error: 'Carteira não encontrada' });
    const v = await validateCarteiraBody(org, req.body || {}, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    if (v.fields.name) {
      const dup = await query(
        `SELECT 1 FROM crm_carteiras WHERE organization_id = $1 AND lower(name) = lower($2) AND id <> $3`,
        [org.organization_id, v.fields.name, req.params.cid]
      );
      if (dup.rows[0]) return res.status(409).json({ error: 'Já existe uma carteira com esse nome' });
    }
    const entries = Object.entries(v.fields);
    if (entries.length) {
      await query(
        `UPDATE crm_carteiras SET ${entries.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`,
        [req.params.cid, ...entries.map(([, val]) => val)]
      );
    }
    await saveMembers(req.params.cid, v.members);
    res.json({ ok: true });
  } catch (error) {
    console.error('[carteira] editar carteira:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/carteiras/:cid', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    if (!isManager(org.role)) return res.status(403).json({ error: 'Só gestores excluem carteiras' });
    if (!UUID_RE.test(req.params.cid)) return res.status(404).json({ error: 'Carteira não encontrada' });
    const cur = await query(
      `SELECT c.is_default, (SELECT COUNT(*)::int FROM crm_prospects p WHERE p.carteira_id = c.id) AS total
         FROM crm_carteiras c WHERE c.id = $1 AND c.organization_id = $2`,
      [req.params.cid, org.organization_id]
    );
    const c = cur.rows[0];
    if (!c) return res.status(404).json({ error: 'Carteira não encontrada' });
    if (c.is_default) return res.status(400).json({ error: 'A carteira Geral não pode ser excluída' });
    if (c.total > 0) {
      return res.status(400).json({ error: `Esta carteira tem ${c.total} ${c.total === 1 ? 'contato' : 'contatos'}. Mova os contatos para outra carteira antes de excluir.` });
    }
    await query(`DELETE FROM crm_carteiras WHERE id = $1`, [req.params.cid]);
    res.json({ ok: true });
  } catch (error) {
    console.error('[carteira] excluir carteira:', error);
    res.status(500).json({ error: error.message });
  }
});

// Mover contatos para outra carteira, ou copiar (o mesmo contato passa a estar nas duas)
router.post('/mover', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    const mode = req.body.mode === 'copy' ? 'copy' : 'move';
    const target = req.body.carteira_id;
    if (!UUID_RE.test(target || '')) return res.status(400).json({ error: 'Escolha a carteira' });
    if (!(await canUseCarteira(org, req.userId, target))) return res.status(403).json({ error: 'Você não participa desta carteira' });
    const ids = Array.isArray(req.body.prospect_ids) ? req.body.prospect_ids.filter((id) => UUID_RE.test(id)) : [];
    if (ids.length === 0) return res.status(400).json({ error: 'Escolha os contatos' });

    const tgt = await query(`SELECT name FROM crm_carteiras WHERE id = $1`, [target]);
    const targetName = tgt.rows[0].name;
    const rows = await query(
      `SELECT p.*, c.name AS carteira_name FROM crm_prospects p LEFT JOIN crm_carteiras c ON c.id = p.carteira_id
        WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[])`,
      [org.organization_id, ids]
    );
    let done = 0, alreadyThere = 0, notAllowed = 0;
    for (const p of rows.rows) {
      if (p.carteira_id === target) { alreadyThere++; continue; }
      if (mode === 'move' && !canWork(org, req.userId, p)) { notAllowed++; continue; }
      const exists = await query(
        `SELECT 1 FROM crm_prospects WHERE carteira_id = $1 AND (phone = $2 OR phone_key = $3) LIMIT 1`,
        [target, p.phone, p.phone_key]
      );
      if (exists.rows[0]) { alreadyThere++; continue; }

      if (mode === 'move') {
        await query(`UPDATE crm_prospects SET carteira_id = $1, updated_at = NOW() WHERE id = $2`, [target, p.id]);
        await logProspectActivity({
          organizationId: org.organization_id, prospectId: p.id, userId: req.userId, type: 'carteira',
          fromValue: p.carteira_name, toValue: targetName,
        });
      } else {
        const ins = await query(
          `INSERT INTO crm_prospects
             (organization_id, carteira_id, name, phone, email, company_name, source, city, state, address, zip_code,
              is_company, custom_fields, created_by, responsible_user_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (carteira_id, phone) DO NOTHING
           RETURNING id`,
          [org.organization_id, target, p.name, p.phone, p.email, p.company_name, p.source, p.city, p.state,
           p.address, p.zip_code, p.is_company, JSON.stringify(p.custom_fields || {}), req.userId,
           isManager(org.role) ? null : req.userId]
        );
        if (!ins.rows[0]) { alreadyThere++; continue; }
        await logProspectActivity({
          organizationId: org.organization_id, prospectId: ins.rows[0].id, userId: req.userId, type: 'carteira',
          fromValue: p.carteira_name, toValue: targetName, notes: `Copiado da carteira ${p.carteira_name || ''}`.trim(),
        });
      }
      done++;
    }
    res.json({ mode, done, already_there: alreadyThere, not_allowed: notAllowed });
  } catch (error) {
    console.error('[carteira] mover:', error);
    res.status(500).json({ error: error.message });
  }
});

// Painel do gestor: números por SDR e por origem no período
router.get('/painel', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    if (!isManager(org.role)) return res.status(403).json({ error: 'Só gestores veem o painel' });
    await syncProspectConversations(org.organization_id).catch(() => {});
    const days = [7, 15, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;

    const metrics = (groupExpr, labelExpr) => query(
      `SELECT ${groupExpr} AS key, ${labelExpr} AS label,
              COUNT(*) FILTER (WHERE ${ACTIVE_SQL})::int AS ativos,
              COUNT(*) FILTER (WHERE ${IN_CADENCE_SQL})::int AS em_cadencia,
              COUNT(*) FILTER (WHERE ${BUCKETS.aguardando})::int AS aguardando,
              COUNT(*) FILTER (WHERE ${BUCKETS.atrasados})::int AS atrasados,
              COUNT(*) FILTER (WHERE ${BUCKETS.sem_proximo})::int AS sem_proximo,
              COALESCE(SUM(act.contacts), 0)::int AS contatos,
              COUNT(*) FILTER (WHERE act.contacts > 0)::int AS contatados,
              COUNT(*) FILTER (WHERE act.replies > 0)::int AS responderam,
              COUNT(*) FILTER (WHERE p.converted_at >= NOW() - make_interval(days => $2))::int AS convertidos,
              COUNT(*) FILTER (WHERE p.status = 'sem_interesse' AND p.status_changed_at >= NOW() - make_interval(days => $2))::int AS sem_interesse,
              COUNT(*) FILTER (WHERE p.status = 'sem_resposta' AND p.status_changed_at >= NOW() - make_interval(days => $2))::int AS sem_resposta
       FROM crm_prospects p
       LEFT JOIN users u ON u.id = p.responsible_user_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE a.type = 'contact') AS contacts,
                COUNT(*) FILTER (WHERE a.type = 'reply' OR (a.type = 'contact' AND a.outcome IN ('respondeu', 'interessado'))) AS replies
         FROM crm_prospect_activities a
         WHERE a.prospect_id = p.id AND a.created_at >= NOW() - make_interval(days => $2)
       ) act ON true
       WHERE p.organization_id = $1 AND ($3::uuid IS NULL OR p.carteira_id = $3::uuid)
       GROUP BY 1, 2
       ORDER BY 2 NULLS LAST`,
      [org.organization_id, days, UUID_RE.test(req.query.carteira || '') ? req.query.carteira : null]
    );

    const byUser = await metrics('p.responsible_user_id', 'u.name');
    const bySource = await metrics(`COALESCE(NULLIF(p.source, ''), '(sem origem)')`, `COALESCE(NULLIF(p.source, ''), '(sem origem)')`);
    const sum = (rows) => rows.reduce((acc, r) => {
      for (const [k, v] of Object.entries(r)) if (typeof v === 'number') acc[k] = (acc[k] || 0) + v;
      return acc;
    }, {});

    res.json({
      days,
      total: sum(byUser.rows),
      by_user: byUser.rows.map((r) => ({ ...r, label: r.label || 'Sem responsável' })),
      by_source: bySource.rows
        .filter((r) => r.contatados > 0 || r.ativos > 0 || r.convertidos > 0)
        .sort((a, b) => b.contatados - a.contatados || b.ativos - a.ativos)
        .slice(0, 15),
    });
  } catch (error) {
    console.error('[carteira] painel:', error);
    res.status(500).json({ error: error.message });
  }
});

// Colocar contatos numa cadência (sequência de mensagens que para quando respondem)
router.post('/cadencia', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    const ids = Array.isArray(req.body.prospect_ids) ? req.body.prospect_ids.filter((id) => UUID_RE.test(id)) : [];
    if (ids.length === 0) return res.status(400).json({ error: 'Escolha os contatos' });
    if (!UUID_RE.test(req.body.sequence_id || '')) return res.status(400).json({ error: 'Escolha a cadência' });
    if (req.body.connection_id && !UUID_RE.test(req.body.connection_id)) return res.status(400).json({ error: 'Conexão inválida' });

    const rows = await query(
      `SELECT id, name, phone, email, company_name, source, city, status, responsible_user_id
       FROM crm_prospects WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
      [org.organization_id, ids]
    );
    const allowed = rows.rows.filter((p) => canWork(org, req.userId, p));
    const notAllowed = rows.rows.length - allowed.length;

    const result = await enrollProspects({
      organizationId: org.organization_id, userId: req.userId,
      sequenceId: req.body.sequence_id, connectionId: req.body.connection_id || null,
      prospects: allowed,
    });
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({ ...result, not_allowed: notAllowed });
  } catch (error) {
    console.error('[carteira] cadencia:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/:id/cadencia/parar', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    const prospect = await getProspect(org.organization_id, req.params.id);
    if (!prospect) return res.status(404).json({ error: 'Contato não encontrado' });
    if (!canWork(org, req.userId, prospect)) return res.status(403).json({ error: 'Este contato é de outro responsável' });
    const stopped = await stopProspectCadence({ organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId, reason: 'manual' });
    res.json({ stopped, prospect: await getProspect(org.organization_id, prospect.id) });
  } catch (error) {
    console.error('[carteira] parar cadencia:', error);
    res.status(500).json({ error: error.message });
  }
});

// Detalhe: dados, histórico de contatos e a conversa do WhatsApp, se houver
router.get('/:id', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    const prospect = await getProspect(org.organization_id, req.params.id);
    if (!prospect) return res.status(404).json({ error: 'Contato não encontrado' });

    const activities = await query(
      `SELECT a.id, a.type, a.channel, a.outcome, a.from_value, a.to_value, a.notes, a.created_at, u.name AS user_name
       FROM crm_prospect_activities a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.prospect_id = $1
       ORDER BY a.created_at DESC
       LIMIT 200`,
      [prospect.id]
    );
    const conv = await query(
      `SELECT c.id
       FROM conversations c
       JOIN connections cn ON cn.id = c.connection_id
       WHERE cn.organization_id = $1
         AND COALESCE(c.is_group, false) = false
         AND ${phoneKeySql("COALESCE(c.contact_phone, split_part(c.remote_jid, '@', 1))")} = ${phoneKeySql('$2')}
       ORDER BY c.last_message_at DESC NULLS LAST
       LIMIT 1`,
      [org.organization_id, prospect.phone]
    );

    res.json({
      prospect,
      activities: activities.rows,
      conversation_id: conv.rows[0]?.id || null,
      can_edit: canWork(org, req.userId, prospect),
      can_manage: isManager(org.role),
    });
  } catch (error) {
    console.error('[carteira] detail:', error);
    res.status(500).json({ error: error.message });
  }
});

function parseDate(value) {
  if (value === null || value === '') return null;
  if (value === undefined) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

// Registrar um contato feito (mensagem, ligação...) e o próximo passo
router.post('/:id/contato', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    const prospect = await getProspect(org.organization_id, req.params.id);
    if (!prospect) return res.status(404).json({ error: 'Contato não encontrado' });
    if (prospect.status === 'convertido') return res.status(400).json({ error: 'Este contato já virou negociação' });
    if (!canWork(org, req.userId, prospect)) return res.status(403).json({ error: 'Este contato é de outro responsável' });

    const channel = CHANNEL_LABELS[req.body.channel] ? req.body.channel : 'other';
    const outcome = OUTCOME_LABELS[req.body.outcome] ? req.body.outcome : null;
    const notes = req.body.notes?.toString().trim() || null;
    const nextAt = parseDate(req.body.next_action_at);
    if (nextAt === undefined && req.body.next_action_at !== undefined) {
      return res.status(400).json({ error: 'Data do próximo passo inválida' });
    }
    const nextNote = req.body.next_action_note?.toString().trim() || null;

    let status = prospect.status;
    if (outcome === 'sem_interesse') {
      if (!notes && !req.body.lost_reason) return res.status(400).json({ error: 'Informe o motivo de não ter interesse' });
      status = 'sem_interesse';
    } else if (outcome === 'interessado') {
      status = 'qualificado';
    } else if (outcome === 'respondeu') {
      if (['novo', 'em_contato', 'sem_resposta'].includes(status)) status = 'respondeu';
    } else if (['novo', 'sem_resposta'].includes(status)) {
      status = 'em_contato';
    }
    if (req.body.status && PROSPECT_STATUSES.includes(req.body.status) && req.body.status !== 'convertido') {
      status = req.body.status;
    }
    const finished = !ACTIVE_STATUSES.includes(status);
    const lostReason = status === 'sem_interesse' ? (req.body.lost_reason?.toString().trim() || notes) : null;
    const isReply = outcome === 'respondeu' || outcome === 'interessado';

    await query(
      `UPDATE crm_prospects SET
         attempts = attempts + 1,
         last_contact_at = NOW(),
         last_reply_at = CASE WHEN $8 THEN GREATEST(COALESCE(last_reply_at, '-infinity'::timestamptz), NOW() - INTERVAL '1 second') ELSE last_reply_at END,
         status_changed_at = CASE WHEN status <> $2 THEN NOW() ELSE status_changed_at END,
         status = $2,
         next_action_at = $3,
         next_action_note = $4,
         lost_reason = COALESCE($5, lost_reason),
         responsible_user_id = COALESCE(responsible_user_id, $6),
         temperature = COALESCE($7, temperature),
         updated_at = NOW()
       WHERE id = $1`,
      [prospect.id, status, finished ? null : (nextAt ?? null), finished ? null : nextNote, lostReason,
       req.userId, ['frio', 'morno', 'quente'].includes(req.body.temperature) ? req.body.temperature : null, isReply]
    );

    await logProspectActivity({
      organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId,
      type: 'contact', channel, outcome, notes,
    });
    if (status !== prospect.status) {
      await logProspectActivity({
        organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId,
        type: 'status_change', fromValue: prospect.status, toValue: status,
      });
    }
    // Respondeu ou saiu da prospecção: a cadência para
    if (isReply || !['novo', 'em_contato'].includes(status)) {
      await stopProspectCadence({
        organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId,
        reason: isReply ? 'replied' : 'status',
      });
    }
    if (!prospect.responsible_user_id) {
      const me = await query('SELECT name FROM users WHERE id = $1', [req.userId]);
      await logProspectActivity({
        organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId,
        type: 'assigned', toValue: me.rows[0]?.name || null,
      });
    }

    res.json({ prospect: await getProspect(org.organization_id, prospect.id) });
  } catch (error) {
    console.error('[carteira] contato:', error);
    res.status(500).json({ error: error.message });
  }
});

// Alterar situação, temperatura, próximo passo, responsável ou adicionar nota
router.patch('/:id', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    const prospect = await getProspect(org.organization_id, req.params.id);
    if (!prospect) return res.status(404).json({ error: 'Contato não encontrado' });
    if (!canWork(org, req.userId, prospect)) return res.status(403).json({ error: 'Este contato é de outro responsável' });

    const sets = [];
    const params = [prospect.id];
    const add = (sql, value) => { params.push(value); sets.push(sql.replace('?', `$${params.length}`)); };
    const b = req.body || {};

    let status = prospect.status;
    if (b.status !== undefined) {
      if (!PROSPECT_STATUSES.includes(b.status) || b.status === 'convertido') return res.status(400).json({ error: 'Situação inválida' });
      if (prospect.status === 'convertido') return res.status(400).json({ error: 'Este contato já virou negociação' });
      if (b.status === 'sem_interesse' && !b.lost_reason?.toString().trim() && !prospect.lost_reason) {
        return res.status(400).json({ error: 'Informe o motivo de não ter interesse' });
      }
      status = b.status;
      if (status !== prospect.status) {
        add('status = ?', status);
        sets.push('status_changed_at = NOW()');
      }
    }
    if (b.lost_reason !== undefined) add('lost_reason = ?', b.lost_reason?.toString().trim() || null);
    if (b.temperature !== undefined) {
      if (b.temperature !== null && !['frio', 'morno', 'quente'].includes(b.temperature)) return res.status(400).json({ error: 'Temperatura inválida' });
      add('temperature = ?', b.temperature);
    }
    if (b.next_action_at !== undefined) {
      const d = parseDate(b.next_action_at);
      if (d === undefined) return res.status(400).json({ error: 'Data do próximo passo inválida' });
      add('next_action_at = ?', d);
    }
    if (b.next_action_note !== undefined) add('next_action_note = ?', b.next_action_note?.toString().trim() || null);
    if (!ACTIVE_STATUSES.includes(status) && status !== prospect.status) {
      sets.push('next_action_at = NULL');
    }
    for (const field of ['name', 'email', 'company_name', 'source', 'city', 'state']) {
      if (b[field] !== undefined) {
        if (field === 'name' && !b.name?.toString().trim()) return res.status(400).json({ error: 'Nome é obrigatório' });
        add(`${field} = ?`, b[field]?.toString().trim() || null);
      }
    }
    if (b.cnpj !== undefined) {
      const cnpj = String(b.cnpj || '').replace(/\D/g, '');
      if (cnpj && cnpj.length !== 14) return res.status(400).json({ error: 'CNPJ precisa ter 14 números' });
      add('cnpj = ?', cnpj || null);
      // Liga de novo à empresa com esse CNPJ
      params.push(org.organization_id, cnpj || '-');
      sets.push(`company_id = (SELECT c.id FROM crm_companies c WHERE c.organization_id = $${params.length - 1} AND regexp_replace(COALESCE(c.cnpj, ''), '[^0-9]', '', 'g') = $${params.length} LIMIT 1)`);
    }

    let newOwnerName = null;
    let ownerChanged = false;
    if (b.responsible_user_id !== undefined) {
      const target = b.responsible_user_id || null;
      const selfTake = target === req.userId && !prospect.responsible_user_id;
      if (!isManager(org.role) && !selfTake) {
        return res.status(403).json({ error: 'Só gestores podem trocar o responsável' });
      }
      if (target) {
        const member = await query(
          `SELECT u.name FROM organization_members om JOIN users u ON u.id = om.user_id
           WHERE om.organization_id = $1 AND om.user_id = $2`,
          [org.organization_id, target]
        );
        if (!member.rows[0]) return res.status(400).json({ error: 'Usuário não faz parte da organização' });
        newOwnerName = member.rows[0].name;
      }
      if (target !== prospect.responsible_user_id) {
        add('responsible_user_id = ?', target);
        ownerChanged = true;
      }
    }

    if (sets.length > 0) {
      sets.push('updated_at = NOW()');
      await query(`UPDATE crm_prospects SET ${sets.join(', ')} WHERE id = $1`, params);
    }

    const log = (data) => logProspectActivity({ organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId, ...data });
    if (status !== prospect.status) {
      await log({ type: 'status_change', fromValue: prospect.status, toValue: status, notes: status === 'sem_interesse' ? (b.lost_reason?.toString().trim() || null) : null });
    }
    if (status !== prospect.status && !['novo', 'em_contato'].includes(status)) {
      await stopProspectCadence({ organizationId: org.organization_id, prospectId: prospect.id, userId: req.userId, reason: 'status' });
    }
    if (ownerChanged) await log({ type: 'assigned', fromValue: prospect.responsible_name, toValue: newOwnerName });
    if (b.note?.toString().trim()) await log({ type: 'note', notes: b.note.toString().trim() });

    res.json({ prospect: await getProspect(org.organization_id, prospect.id) });
  } catch (error) {
    console.error('[carteira] update:', error);
    res.status(500).json({ error: error.message });
  }
});

// Distribuir contatos entre os SDRs (rodízio). Só gestores.
router.post('/distribuir', async (req, res) => {
  try {
    const org = await loadOrg(req, res);
    if (!org) return;
    if (!isManager(org.role)) return res.status(403).json({ error: 'Só gestores podem distribuir a carteira' });

    const userIds = Array.isArray(req.body.user_ids) ? [...new Set(req.body.user_ids.filter((id) => UUID_RE.test(id)))] : [];
    if (userIds.length === 0) return res.status(400).json({ error: 'Escolha pelo menos uma pessoa' });
    const members = await query(
      `SELECT u.id, u.name FROM organization_members om JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = $1 AND om.user_id = ANY($2::uuid[])`,
      [org.organization_id, userIds]
    );
    if (members.rows.length !== userIds.length) return res.status(400).json({ error: 'Alguma pessoa escolhida não faz parte da organização' });
    const names = Object.fromEntries(members.rows.map((m) => [m.id, m.name]));

    let ids;
    if (Array.isArray(req.body.prospect_ids) && req.body.prospect_ids.length > 0) {
      ids = req.body.prospect_ids.filter((id) => UUID_RE.test(id));
    } else if (req.body.only_unassigned) {
      const r = await query(
        `SELECT id FROM crm_prospects WHERE organization_id = $1 AND responsible_user_id IS NULL
           AND status IN ('novo', 'em_contato', 'respondeu', 'qualificado')
           AND ($2::uuid IS NULL OR carteira_id = $2::uuid)
         ORDER BY created_at ASC`,
        [org.organization_id, UUID_RE.test(req.body.carteira_id || '') ? req.body.carteira_id : null]
      );
      ids = r.rows.map((x) => x.id);
    } else {
      return res.status(400).json({ error: 'Escolha os contatos' });
    }

    const current = await query(
      `SELECT p.id, p.status, u.name AS owner_name FROM crm_prospects p
       LEFT JOIN users u ON u.id = p.responsible_user_id
       WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[]) AND p.status <> 'convertido'
       ORDER BY p.created_at ASC`,
      [org.organization_id, ids]
    );

    const perUser = Object.fromEntries(userIds.map((id) => [id, 0]));
    let i = 0;
    for (const p of current.rows) {
      const target = userIds[i % userIds.length];
      i++;
      await query(`UPDATE crm_prospects SET responsible_user_id = $1, updated_at = NOW() WHERE id = $2`, [target, p.id]);
      await logProspectActivity({
        organizationId: org.organization_id, prospectId: p.id, userId: req.userId,
        type: 'assigned', fromValue: p.owner_name, toValue: names[target],
      });
      perUser[target]++;
    }

    res.json({
      assigned: current.rows.length,
      per_user: userIds.map((id) => ({ user_id: id, name: names[id], count: perUser[id] })),
    });
  } catch (error) {
    console.error('[carteira] distribuir:', error);
    res.status(500).json({ error: error.message });
  }
});

export { STATUS_LABELS };
export default router;
