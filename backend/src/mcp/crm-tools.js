import { query } from '../db.js';
import { phoneKeySql } from '../lib/prospect-carteira.js';

/**
 * Ferramentas do MCP do CRM. As leituras consultam o banco respeitando o que a pessoa vê na tela;
 * as ações passam pelas mesmas rotas da tela (ctx.api), com as mesmas regras e automações.
 */

export class ToolError extends Error {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIA = '🤖 via Claude';

const fmt = (d) => (d ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null);
const daysSince = (d) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400e3) : null);
const num = (v) => (v === null || v === undefined ? 0 : Number(v));
const clampLimit = (v, def, max) => Math.min(Math.max(parseInt(v, 10) || def, 1), max);

/** Data em ISO, "AAAA-MM-DD HH:mm" ou "AAAA-MM-DD" (9h), no horário de São Paulo */
export function parseWhen(value, field = 'data') {
  if (!value) return null;
  const s = String(value).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T09:00:00-03:00`).toISOString();
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?$/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00-03:00`).toISOString();
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new ToolError(`${field} inválida: use AAAA-MM-DD ou AAAA-MM-DD HH:mm (horário de Brasília)`);
  return d.toISOString();
}

// ---------- visibilidade e resolução de nomes ----------

/** Mesma regra do Kanban: gestor vê tudo; supervisor vê o grupo; os demais, os próprios cards. */
function dealVis(ctx, alias, params) {
  if (ctx.isManager) return '';
  params.push(ctx.userId);
  const u = params.length;
  if (ctx.supervisedGroups.length) {
    params.push(ctx.supervisedGroups);
    return ` AND (${alias}.owner_id = $${u} OR ${alias}.group_id = ANY($${params.length}::uuid[]))`;
  }
  return ` AND ${alias}.owner_id = $${u}`;
}

async function resolveUser(ctx, value) {
  const v = (value ?? '').toString().trim();
  if (!v || ['eu', 'me', 'mim'].includes(v.toLowerCase())) return { id: ctx.userId, name: ctx.userName };
  const params = [ctx.orgId];
  let cond;
  if (UUID_RE.test(v)) { params.push(v); cond = 'u.id = $2'; } else { params.push(`%${v}%`); cond = '(u.name ILIKE $2 OR u.email ILIKE $2)'; }
  const r = await query(
    `SELECT u.id, u.name FROM organization_members om JOIN users u ON u.id = om.user_id
      WHERE om.organization_id = $1 AND ${cond} ORDER BY u.name LIMIT 6`,
    params
  );
  if (r.rows.length === 0) throw new ToolError(`Não achei ninguém da equipe com "${v}"`);
  if (r.rows.length > 1) {
    const exact = r.rows.find((x) => x.name?.toLowerCase() === v.toLowerCase());
    if (exact) return exact;
    throw new ToolError(`Mais de uma pessoa com "${v}": ${r.rows.map((x) => x.name).join(', ')}. Seja mais específico.`);
  }
  return r.rows[0];
}

async function resolveFunnel(ctx, value) {
  const v = (value ?? '').toString().trim();
  if (!v) return null;
  const params = [ctx.orgId, UUID_RE.test(v) ? v : `%${v}%`];
  const r = await query(
    `SELECT id, name FROM crm_funnels WHERE organization_id = $1 AND ${UUID_RE.test(v) ? 'id = $2' : 'name ILIKE $2'}
      ORDER BY (lower(name) = lower($2)) DESC, name LIMIT 6`,
    params
  );
  if (r.rows.length === 0) throw new ToolError(`Funil "${v}" não encontrado. Use listar_funis.`);
  const exact = r.rows.find((x) => x.name.toLowerCase() === v.toLowerCase());
  if (r.rows.length > 1 && !exact) throw new ToolError(`Mais de um funil com "${v}": ${r.rows.map((x) => x.name).join(', ')}`);
  return exact || r.rows[0];
}

async function visibleDeal(ctx, id) {
  if (!UUID_RE.test(id || '')) throw new ToolError('card_id inválido. Use buscar_cards para achar o id.');
  const params = [id, ctx.orgId];
  const vis = dealVis(ctx, 'd', params);
  const r = await query(
    `SELECT d.*, s.name AS stage_name, f.name AS funnel_name, u.name AS owner_name
       FROM crm_deals d
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       LEFT JOIN crm_funnels f ON f.id = d.funnel_id
       LEFT JOIN users u ON u.id = d.owner_id
      WHERE d.id = $1 AND d.organization_id = $2${vis}`,
    params
  );
  if (!r.rows[0]) throw new ToolError('Card não encontrado ou você não tem acesso a ele');
  return r.rows[0];
}

const viaNote = (ctx, dealId, text) => ctx.api('POST', `/api/crm/deals/${dealId}/history`, { action: 'note', notes: `${VIA}: ${text}` });

// Campos que mostram o que falta em cada card em aberto (iguais aos do Kanban)
const DEAL_SIGNALS = `
  (SELECT COUNT(*) FROM crm_tasks t WHERE t.deal_id = d.id AND t.status = 'pending')::int AS pending_tasks,
  (SELECT COUNT(*) FROM crm_tasks t WHERE t.deal_id = d.id AND t.status = 'pending' AND t.due_date < NOW())::int AS overdue_tasks,
  (SELECT MIN(t.due_date) FROM crm_tasks t WHERE t.deal_id = d.id AND t.status = 'pending' AND t.due_date >= NOW()) AS next_task_at,
  (SELECT COUNT(*) FROM google_calendar_events ge WHERE ge.crm_deal_id = d.id AND ge.event_start > NOW() AND ge.sync_status = 'synced')::int AS upcoming_meetings,
  (SELECT COUNT(*) FROM scheduled_messages sm
     JOIN conversations conv ON conv.id = sm.conversation_id
    WHERE sm.status = 'pending'
      AND EXISTS (SELECT 1 FROM crm_deal_contacts dc JOIN contacts cnt ON cnt.id = dc.contact_id
                   WHERE dc.deal_id = d.id
                     AND regexp_replace(COALESCE(cnt.phone, ''), '[^0-9]', '', 'g')
                         LIKE '%' || regexp_replace(conv.contact_phone, '[^0-9]', '', 'g') || '%'))::int AS scheduled_messages,
  (SELECT json_build_object('name', cnt.name, 'phone', cnt.phone) FROM crm_deal_contacts dc JOIN contacts cnt ON cnt.id = dc.contact_id
    WHERE dc.deal_id = d.id ORDER BY dc.is_primary DESC NULLS LAST LIMIT 1) AS contact`;

const DEAL_FROM = `
  FROM crm_deals d
  LEFT JOIN crm_stages s ON s.id = d.stage_id
  LEFT JOIN crm_funnels f ON f.id = d.funnel_id
  LEFT JOIN users u ON u.id = d.owner_id
  LEFT JOIN crm_companies co ON co.id = d.company_id`;

function slimDeal(d) {
  const reasons = [];
  if (d.status === 'open') {
    if (num(d.overdue_tasks) > 0) reasons.push(`${d.overdue_tasks} tarefa(s) atrasada(s)`);
    if (num(d.pending_tasks) === 0 && num(d.upcoming_meetings) === 0 && num(d.scheduled_messages) === 0) reasons.push('sem próximo passo');
    if (d.is_stale) reasons.push(`parado há ${daysSince(d.last_activity_at)} dias`);
  }
  return {
    card_id: d.id,
    titulo: d.title,
    valor: num(d.value),
    status: d.status,
    funil: d.funnel_name,
    etapa: d.stage_name,
    responsavel: d.owner_name || null,
    empresa: d.company_name || null,
    contato: d.contact || null,
    ultima_atividade: fmt(d.last_activity_at),
    dias_sem_atividade: daysSince(d.last_activity_at),
    tarefas_pendentes: d.pending_tasks !== undefined ? num(d.pending_tasks) : undefined,
    proxima_tarefa: d.next_task_at !== undefined ? fmt(d.next_task_at) : undefined,
    precisa_de_acao: reasons.length ? reasons : undefined,
  };
}

// ---------- ferramentas de leitura ----------

async function listarFunis(ctx) {
  const params = [ctx.orgId];
  const vis = dealVis(ctx, 'd', params);
  const r = await query(
    `SELECT f.id, f.name,
            COALESCE((SELECT json_agg(json_build_object(
                'etapa_id', s.id, 'nome', s.name, 'final', COALESCE(s.is_final, false),
                'cards_abertos', (SELECT COUNT(*) FROM crm_deals d WHERE d.stage_id = s.id AND d.status = 'open'${vis}),
                'parado_apos_horas', s.inactivity_hours) ORDER BY s.position)
              FROM crm_stages s WHERE s.funnel_id = f.id), '[]'::json) AS etapas
       FROM crm_funnels f WHERE f.organization_id = $1 ORDER BY f.name`,
    params
  );
  return { funis: r.rows.map((f) => ({ funil_id: f.id, nome: f.name, etapas: f.etapas })) };
}

async function dealFilters(ctx, args, params) {
  let where = `d.organization_id = $1`;
  where += dealVis(ctx, 'd', params);
  const funnel = await resolveFunnel(ctx, args.funil);
  if (funnel) { params.push(funnel.id); where += ` AND d.funnel_id = $${params.length}`; }
  if (args.responsavel) {
    const u = await resolveUser(ctx, args.responsavel);
    params.push(u.id); where += ` AND d.owner_id = $${params.length}`;
  }
  return { where, funnel };
}

async function listarCardsParados(ctx, args) {
  const params = [ctx.orgId];
  const { where } = await dealFilters(ctx, args, params);
  const limite = clampLimit(args.limite, 30, 200);
  let stale;
  if (args.dias !== undefined && args.dias !== null && args.dias !== '') {
    const dias = Math.max(parseInt(args.dias, 10) || 0, 0);
    params.push(dias);
    stale = `d.last_activity_at < NOW() - make_interval(days => $${params.length}::int)`;
  } else {
    stale = `d.last_activity_at < NOW() - make_interval(hours => COALESCE(s.inactivity_hours, 72))`;
  }
  const r = await query(
    `SELECT d.*, s.name AS stage_name, f.name AS funnel_name, u.name AS owner_name, co.name AS company_name, true AS is_stale,
            ${DEAL_SIGNALS}
       ${DEAL_FROM}
      WHERE ${where} AND d.status = 'open' AND ${stale}
      ORDER BY d.last_activity_at ASC
      LIMIT ${limite + 1}`,
    params
  );
  const more = r.rows.length > limite;
  return {
    criterio: args.dias ? `sem atividade há mais de ${args.dias} dias` : 'passou do limite de tempo da etapa (ou 3 dias, se a etapa não tiver limite)',
    total_mostrado: Math.min(r.rows.length, limite),
    tem_mais: more,
    cards: r.rows.slice(0, limite).map(slimDeal),
  };
}

async function cardsPrecisamAcao(ctx, args) {
  const params = [ctx.orgId];
  const { where } = await dealFilters(ctx, args, params);
  const limite = clampLimit(args.limite, 50, 200);
  const r = await query(
    `SELECT * FROM (
       SELECT d.*, s.name AS stage_name, f.name AS funnel_name, u.name AS owner_name, co.name AS company_name,
              (s.inactivity_hours IS NOT NULL AND d.last_activity_at < NOW() - make_interval(hours => s.inactivity_hours)) AS is_stale,
              ${DEAL_SIGNALS}
         ${DEAL_FROM}
        WHERE ${where} AND d.status = 'open'
     ) x
     WHERE x.overdue_tasks > 0 OR x.is_stale
        OR (x.pending_tasks = 0 AND x.upcoming_meetings = 0 AND x.scheduled_messages = 0)
     ORDER BY x.overdue_tasks DESC, x.last_activity_at ASC`,
    params
  );
  const tipo = args.tipo || 'todos';
  const all = r.rows.map(slimDeal);
  const has = (c, s) => (c.precisa_de_acao || []).some((x) => x.includes(s));
  const filtered = all.filter((c) =>
    tipo === 'sem_proximo_passo' ? has(c, 'sem próximo passo')
      : tipo === 'tarefa_atrasada' ? has(c, 'atrasada')
        : tipo === 'parado' ? has(c, 'parado')
          : true
  );
  return {
    contagem: {
      precisam_de_acao: all.length,
      sem_proximo_passo: all.filter((c) => has(c, 'sem próximo passo')).length,
      com_tarefa_atrasada: all.filter((c) => has(c, 'atrasada')).length,
      parados: all.filter((c) => has(c, 'parado')).length,
    },
    tem_mais: filtered.length > limite,
    cards: filtered.slice(0, limite),
  };
}

async function tarefasAtrasadas(ctx, args) {
  const params = [ctx.orgId];
  let where = `t.organization_id = $1 AND t.status = 'pending' AND t.due_date < NOW()`;
  if (!ctx.isManager) {
    params.push(ctx.userId); where += ` AND t.assigned_to = $${params.length}`;
  } else if (args.responsavel) {
    const u = await resolveUser(ctx, args.responsavel);
    params.push(u.id); where += ` AND t.assigned_to = $${params.length}`;
  }
  const limite = clampLimit(args.limite, 50, 200);
  const r = await query(
    `SELECT t.id, t.title, t.type, t.priority, t.due_date, t.deal_id, d.title AS deal_title, u.name AS assigned_name
       FROM crm_tasks t
       LEFT JOIN crm_deals d ON d.id = t.deal_id
       LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${where}
      ORDER BY t.due_date ASC
      LIMIT ${limite + 1}`,
    params
  );
  return {
    total_mostrado: Math.min(r.rows.length, limite),
    tem_mais: r.rows.length > limite,
    tarefas: r.rows.slice(0, limite).map((t) => ({
      tarefa_id: t.id, titulo: t.title, tipo: t.type, prioridade: t.priority,
      vencimento: fmt(t.due_date), dias_de_atraso: daysSince(t.due_date),
      responsavel: t.assigned_name, card_id: t.deal_id, card: t.deal_title,
    })),
  };
}

async function buscarCards(ctx, args) {
  const texto = (args.texto ?? '').toString().trim();
  if (texto.length < 2) throw new ToolError('Informe pelo menos 2 letras para buscar');
  const params = [ctx.orgId];
  let where = `d.organization_id = $1` + dealVis(ctx, 'd', params);
  params.push(`%${texto}%`);
  const t = params.length;
  const digits = texto.replace(/\D/g, '');
  let phone = '';
  if (digits.length >= 4) { params.push(`%${digits}%`); phone = ` OR regexp_replace(COALESCE(cnt.phone, ''), '[^0-9]', '', 'g') LIKE $${params.length}`; }
  where += ` AND (d.title ILIKE $${t} OR co.name ILIKE $${t} OR EXISTS (
      SELECT 1 FROM crm_deal_contacts dc JOIN contacts cnt ON cnt.id = dc.contact_id
       WHERE dc.deal_id = d.id AND (cnt.name ILIKE $${t}${phone})))`;
  const status = args.status && args.status !== 'todos' ? ({ aberto: 'open', ganho: 'won', perdido: 'lost', pausado: 'paused' }[args.status] || args.status) : null;
  if (status) { params.push(status); where += ` AND d.status = $${params.length}`; }
  const limite = clampLimit(args.limite, 20, 100);
  const r = await query(
    `SELECT d.*, s.name AS stage_name, f.name AS funnel_name, u.name AS owner_name, co.name AS company_name, ${DEAL_SIGNALS}
       ${DEAL_FROM}
      WHERE ${where}
      ORDER BY (d.status = 'open') DESC, d.last_activity_at DESC
      LIMIT ${limite}`,
    params
  );
  return { encontrados: r.rows.length, cards: r.rows.map(slimDeal) };
}

async function lastMessages(ctx, phone, n) {
  if (!phone || n <= 0) return [];
  const conv = await query(
    `SELECT c.id FROM conversations c JOIN connections cn ON cn.id = c.connection_id
      WHERE cn.organization_id = $1 AND COALESCE(c.is_group, false) = false
        AND ${phoneKeySql("COALESCE(c.contact_phone, split_part(c.remote_jid, '@', 1))")} = ${phoneKeySql('$2::text')}
      ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1`,
    [ctx.orgId, phone]
  );
  if (!conv.rows[0]) return [];
  const msgs = await query(
    `SELECT from_me, content, message_type, timestamp FROM chat_messages
      WHERE conversation_id = $1 ORDER BY timestamp DESC LIMIT $2`,
    [conv.rows[0].id, n]
  );
  return msgs.rows.reverse().map((m) => ({
    quem: m.from_me ? 'nós' : 'contato',
    quando: fmt(m.timestamp),
    texto: m.content || `(${m.message_type})`,
  }));
}

async function verCard(ctx, args) {
  await visibleDeal(ctx, args.card_id);
  const d = await ctx.api('GET', `/api/crm/deals/${args.card_id}`);
  const primary = (d.contacts || []).find((c) => c.is_primary) || (d.contacts || [])[0];
  const n = args.mensagens === undefined ? 10 : clampLimit(args.mensagens, 10, 50);
  return {
    card_id: d.id,
    titulo: d.title,
    valor: num(d.value),
    status: d.status,
    funil: d.funnel_name,
    etapa: d.stage_name,
    responsavel: d.owner_name,
    empresa: d.company_name,
    descricao: d.description || undefined,
    motivo_perda: d.lost_reason || undefined,
    criado_em: fmt(d.created_at),
    ultima_atividade: fmt(d.last_activity_at),
    campos: d.custom_fields && Object.keys(d.custom_fields).length ? d.custom_fields : undefined,
    contatos: (d.contacts || []).map((c) => ({ nome: c.name, telefone: c.phone, principal: !!c.is_primary })),
    tarefas_pendentes: (d.tasks || []).filter((t) => t.status === 'pending').map((t) => ({
      tarefa_id: t.id, titulo: t.title, vencimento: fmt(t.due_date), responsavel: t.assigned_to_name,
      atrasada: !!t.due_date && new Date(t.due_date) < new Date(),
    })),
    historico: (d.history || []).slice(0, 20).map((h) => ({
      quando: fmt(h.created_at), quem: h.user_name || 'sistema', acao: h.action,
      de: h.from_value || undefined, para: h.to_value || undefined, nota: h.notes || undefined,
    })),
    ultimas_mensagens_whatsapp: await lastMessages(ctx, primary?.phone, n),
  };
}

async function resumoFunil(ctx, args) {
  const params = [ctx.orgId];
  const funnel = await resolveFunnel(ctx, args.funil);
  let fWhere = '';
  if (funnel) { params.push(funnel.id); fWhere = ` AND f.id = $${params.length}`; }
  const vis = dealVis(ctx, 'd', params);
  const r = await query(
    `SELECT f.id, f.name,
            COALESCE((SELECT json_agg(x ORDER BY x.posicao) FROM (
               SELECT s.position AS posicao, s.name AS etapa,
                      COUNT(d.id) FILTER (WHERE d.status = 'open')::int AS abertos,
                      COALESCE(SUM(d.value) FILTER (WHERE d.status = 'open'), 0)::float AS valor_aberto,
                      COUNT(d.id) FILTER (WHERE d.status = 'open' AND s.inactivity_hours IS NOT NULL
                                          AND d.last_activity_at < NOW() - make_interval(hours => s.inactivity_hours))::int AS parados
                 FROM crm_stages s
                 LEFT JOIN crm_deals d ON d.stage_id = s.id${vis}
                WHERE s.funnel_id = f.id
                GROUP BY s.id, s.position, s.name) x), '[]'::json) AS etapas,
            (SELECT json_build_object(
                'ganhos', COUNT(*) FILTER (WHERE d.status = 'won' AND d.won_at >= NOW() - INTERVAL '30 days'),
                'valor_ganho', COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won' AND d.won_at >= NOW() - INTERVAL '30 days'), 0),
                'perdidos', COUNT(*) FILTER (WHERE d.status = 'lost' AND d.lost_at >= NOW() - INTERVAL '30 days'),
                'valor_perdido', COALESCE(SUM(d.value) FILTER (WHERE d.status = 'lost' AND d.lost_at >= NOW() - INTERVAL '30 days'), 0))
               FROM crm_deals d WHERE d.funnel_id = f.id${vis}) AS ultimos_30_dias
       FROM crm_funnels f
      WHERE f.organization_id = $1${fWhere}
      ORDER BY f.name`,
    params
  );
  return {
    funis: r.rows.map((f) => ({
      funil_id: f.id, funil: f.name,
      etapas: f.etapas.map(({ posicao, ...e }) => e),
      total_aberto: f.etapas.reduce((a, e) => a + e.abertos, 0),
      valor_aberto: f.etapas.reduce((a, e) => a + Number(e.valor_aberto), 0),
      ultimos_30_dias: f.ultimos_30_dias,
    })),
  };
}

// ---------- Carteira (SDR) ----------

const BUCKET_LABELS = {
  aguardando: 'Responderam e esperam retorno',
  atrasados: 'Próximo passo atrasado',
  hoje: 'Próximo passo hoje',
  sem_proximo: 'Contatados sem próximo passo',
  novos: 'Novos, ainda sem contato',
};
const STATUS_LABELS = {
  novo: 'Novo', em_contato: 'Em contato', respondeu: 'Respondeu', qualificado: 'Qualificado',
  sem_interesse: 'Sem interesse', sem_resposta: 'Sem resposta', convertido: 'Virou negociação',
};

function slimProspect(p) {
  return {
    contato_id: p.id,
    nome: p.name,
    telefone: p.phone,
    empresa: p.company_name || undefined,
    carteira: p.carteira_name || undefined,
    tambem_em: p.other_carteiras?.length ? p.other_carteiras.map((o) => `${o.name} (${STATUS_LABELS[o.status] || o.status})`) : undefined,
    situacao: STATUS_LABELS[p.status] || p.status,
    responsavel: p.responsible_name || null,
    tentativas: p.attempts,
    ultimo_contato: fmt(p.last_contact_at),
    respondeu_esperando_retorno: p.awaiting_reply || undefined,
    proximo_passo: p.next_action_at ? `${fmt(p.next_action_at)}${p.next_action_note ? ` · ${p.next_action_note}` : ''}` : undefined,
    cadencia: p.cadence_name ? `${p.cadence_name} (${Math.min(p.cadence_step || 0, p.cadence_total || 0)}/${p.cadence_total})` : undefined,
  };
}

async function resolveCarteiraParam(ctx, value) {
  const v = (value ?? '').toString().trim();
  if (!v || v.toLowerCase() === 'todas') return '';
  const data = await ctx.api('GET', '/api/crm/carteira/carteiras');
  const list = data.carteiras || [];
  const found = list.find((c) => c.id === v) || list.find((c) => c.name.toLowerCase() === v.toLowerCase())
    || list.filter((c) => c.name.toLowerCase().includes(v.toLowerCase()));
  const one = Array.isArray(found) ? (found.length === 1 ? found[0] : null) : found;
  if (!one) throw new ToolError(`Carteira "${v}" não encontrada. Carteiras: ${list.map((c) => c.name).join(', ')}`);
  return one.id;
}

async function ownerParam(ctx, value) {
  const v = (value ?? '').toString().trim().toLowerCase();
  if (!v || ['eu', 'me', 'mim'].includes(v)) return 'me';
  if (['todos', 'time', 'equipe', 'all'].includes(v)) return 'all';
  if (['sem', 'ninguem', 'ninguém', 'sem responsável', 'none'].includes(v)) return 'none';
  return (await resolveUser(ctx, value)).id;
}

const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null)).toString();

async function carteiraMeuDia(ctx, args) {
  const owner = await ownerParam(ctx, args.responsavel);
  const carteira = await resolveCarteiraParam(ctx, args.carteira);
  const n = clampLimit(args.limite_por_grupo, 10, 50);
  const head = await ctx.api('GET', `/api/crm/carteira?${qs({ owner, carteira, limit: 1 })}`);
  const grupos = {};
  for (const b of Object.keys(BUCKET_LABELS)) {
    const total = head.buckets?.[b] || 0;
    if (!total) continue;
    const list = await ctx.api('GET', `/api/crm/carteira?${qs({ owner, carteira, bucket: b, limit: n })}`);
    grupos[b] = { descricao: BUCKET_LABELS[b], total, contatos: list.items.map(slimProspect) };
  }
  return {
    de: owner === 'me' ? 'você' : owner === 'all' ? 'todo o time' : owner === 'none' ? 'sem responsável' : 'pessoa escolhida',
    resumo: Object.fromEntries(Object.keys(BUCKET_LABELS).map((b) => [b, head.buckets?.[b] || 0])),
    grupos,
  };
}

async function carteiraBuscar(ctx, args) {
  const texto = (args.texto ?? '').toString().trim();
  if (texto.length < 2) throw new ToolError('Informe pelo menos 2 letras para buscar');
  const carteira = await resolveCarteiraParam(ctx, args.carteira);
  const r = await ctx.api('GET', `/api/crm/carteira?${qs({ search: texto, status: '', carteira, limit: clampLimit(args.limite, 20, 100) })}`);
  return { encontrados: r.total, contatos: r.items.map(slimProspect) };
}

async function verContatoCarteira(ctx, args) {
  if (!UUID_RE.test(args.contato_id || '')) throw new ToolError('contato_id inválido. Use carteira_buscar.');
  const d = await ctx.api('GET', `/api/crm/carteira/${args.contato_id}`);
  return {
    ...slimProspect(d.prospect),
    origem: d.prospect.source || undefined,
    temperatura: d.prospect.temperature || undefined,
    pode_editar: d.can_edit,
    historico: (d.activities || []).slice(0, 20).map((a) => ({
      quando: fmt(a.created_at), quem: a.user_name || 'sistema', tipo: a.type,
      canal: a.channel || undefined, resultado: a.outcome || undefined,
      de: a.from_value || undefined, para: a.to_value || undefined, nota: a.notes || undefined,
    })),
    ultimas_mensagens_whatsapp: await lastMessages(ctx, d.prospect.phone, 10),
  };
}

// ---------- ações ----------

async function criarTarefa(ctx, args) {
  const deal = await visibleDeal(ctx, args.card_id);
  const titulo = (args.titulo ?? '').toString().trim();
  if (!titulo) throw new ToolError('Informe o título da tarefa');
  const due = parseWhen(args.vencimento, 'vencimento');
  if (!due) throw new ToolError('Informe o vencimento (AAAA-MM-DD ou AAAA-MM-DD HH:mm)');
  const assignee = args.responsavel ? await resolveUser(ctx, args.responsavel) : { id: deal.owner_id || ctx.userId };
  const tipos = ['task', 'call', 'email', 'meeting', 'follow_up', 'whatsapp'];
  const t = await ctx.api('POST', '/api/crm/tasks', {
    deal_id: deal.id,
    title: titulo,
    description: [args.descricao?.toString().trim(), `${VIA}`].filter(Boolean).join('\n\n'),
    type: tipos.includes(args.tipo) ? args.tipo : 'task',
    priority: ['low', 'medium', 'high'].includes(args.prioridade) ? args.prioridade : 'medium',
    due_date: due,
    assigned_to: assignee.id,
  });
  return { ok: true, tarefa_id: t.id, card: deal.title, titulo, vencimento: fmt(due) };
}

async function adicionarNota(ctx, args) {
  const deal = await visibleDeal(ctx, args.card_id);
  const texto = (args.texto ?? '').toString().trim();
  if (!texto) throw new ToolError('Informe o texto da nota');
  await viaNote(ctx, deal.id, texto);
  return { ok: true, card: deal.title };
}

async function moverCard(ctx, args) {
  const deal = await visibleDeal(ctx, args.card_id);
  const v = (args.etapa ?? '').toString().trim();
  if (!v) throw new ToolError('Informe a etapa');
  const stages = await query(`SELECT id, name FROM crm_stages WHERE funnel_id = $1 ORDER BY position`, [deal.funnel_id]);
  const stage = stages.rows.find((s) => s.id === v) || stages.rows.find((s) => s.name.toLowerCase() === v.toLowerCase())
    || (() => { const m = stages.rows.filter((s) => s.name.toLowerCase().includes(v.toLowerCase())); return m.length === 1 ? m[0] : null; })();
  if (!stage) throw new ToolError(`Etapa "${v}" não encontrada no funil ${deal.funnel_name}. Etapas: ${stages.rows.map((s) => s.name).join(', ')}`);
  if (stage.id === deal.stage_id) return { ok: true, card: deal.title, etapa: stage.name, observacao: 'O card já estava nessa etapa' };
  await ctx.api('POST', `/api/crm/deals/${deal.id}/move`, { stage_id: stage.id });
  await viaNote(ctx, deal.id, `moveu de ${deal.stage_name} para ${stage.name}`);
  return { ok: true, card: deal.title, de: deal.stage_name, para: stage.name };
}

async function marcarGanhoPerdido(ctx, args) {
  const deal = await visibleDeal(ctx, args.card_id);
  const resultado = (args.resultado ?? '').toString().toLowerCase();
  if (resultado === 'ganho') {
    await ctx.api('PUT', `/api/crm/deals/${deal.id}`, { status: 'won' });
    await viaNote(ctx, deal.id, 'marcou como ganho');
    return { ok: true, card: deal.title, status: 'ganho' };
  }
  if (resultado !== 'perdido') throw new ToolError('resultado deve ser "ganho" ou "perdido"');
  const reasons = (await ctx.api('GET', '/api/crm/config/loss-reasons')).filter((r) => r.is_active !== false);
  const m = (args.motivo ?? '').toString().trim();
  const reason = m && (reasons.find((r) => r.id === m) || reasons.find((r) => r.name.toLowerCase() === m.toLowerCase())
    || (() => { const f = reasons.filter((r) => r.name.toLowerCase().includes(m.toLowerCase())); return f.length === 1 ? f[0] : null; })());
  if (!reason) throw new ToolError(`Informe o motivo da perda. Motivos cadastrados: ${reasons.map((r) => r.name).join(', ') || '(nenhum)'}`);
  const dias = parseInt(args.voltar_carteira_dias, 10);
  await ctx.api('PUT', `/api/crm/deals/${deal.id}`, {
    status: 'lost', loss_reason_id: reason.id, lost_reason: args.detalhe?.toString().trim() || '',
    reactivate_in_days: Number.isFinite(dias) && dias > 0 ? dias : 0,
  });
  await viaNote(ctx, deal.id, `marcou como perdido (${reason.name})`);
  return { ok: true, card: deal.title, status: 'perdido', motivo: reason.name, volta_para_carteira_em_dias: dias > 0 ? dias : undefined };
}

async function trocarResponsavel(ctx, args) {
  const deal = await visibleDeal(ctx, args.card_id);
  if (!ctx.isManager && deal.owner_id !== ctx.userId) throw new ToolError('Só gestores ou o responsável atual podem trocar o responsável');
  const u = await resolveUser(ctx, args.responsavel);
  if (u.id === deal.owner_id) return { ok: true, card: deal.title, responsavel: u.name, observacao: 'Já era o responsável' };
  await ctx.api('PUT', `/api/crm/deals/${deal.id}`, { owner_id: u.id });
  await viaNote(ctx, deal.id, `trocou o responsável de ${deal.owner_name || 'ninguém'} para ${u.name}`);
  return { ok: true, card: deal.title, de: deal.owner_name, para: u.name };
}

async function carteiraRegistrarContato(ctx, args) {
  if (!UUID_RE.test(args.contato_id || '')) throw new ToolError('contato_id inválido. Use carteira_buscar.');
  const canais = { whatsapp: 'whatsapp', ligacao: 'call', 'ligação': 'call', call: 'call', email: 'email', 'e-mail': 'email', reuniao: 'meeting', 'reunião': 'meeting', meeting: 'meeting' };
  const resultados = { sem_resposta: 'sem_resposta', respondeu: 'respondeu', interessado: 'interessado', sem_interesse: 'sem_interesse', outro: 'outro' };
  const body = {
    channel: canais[(args.canal ?? '').toString().toLowerCase()] || 'other',
    outcome: resultados[args.resultado] || undefined,
    notes: [args.notas?.toString().trim(), `(${VIA})`].filter(Boolean).join(' '),
  };
  if (args.proximo_passo_em) {
    body.next_action_at = parseWhen(args.proximo_passo_em, 'proximo_passo_em');
    body.next_action_note = args.proximo_passo_nota?.toString().trim() || undefined;
  }
  if (body.outcome === 'sem_interesse') body.lost_reason = args.notas?.toString().trim() || undefined;
  const r = await ctx.api('POST', `/api/crm/carteira/${args.contato_id}/contato`, body);
  return { ok: true, contato: slimProspect(r.prospect) };
}

async function carteiraAgendarProximoPasso(ctx, args) {
  if (!UUID_RE.test(args.contato_id || '')) throw new ToolError('contato_id inválido. Use carteira_buscar.');
  const when = parseWhen(args.quando, 'quando');
  if (!when) throw new ToolError('Informe quando (AAAA-MM-DD ou AAAA-MM-DD HH:mm)');
  const r = await ctx.api('PATCH', `/api/crm/carteira/${args.contato_id}`, {
    next_action_at: when,
    next_action_note: args.nota?.toString().trim() || null,
    note: `${VIA}: próximo passo em ${fmt(when)}${args.nota ? ` (${args.nota})` : ''}`,
  });
  return { ok: true, contato: slimProspect(r.prospect) };
}

// ---------- catálogo ----------

const S = (props, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const int = (description) => ({ type: 'integer', description });
const RESP = str('Responsável: "eu", o nome da pessoa ou o id. Vazio = você (ou todos, para gestores, quando fizer sentido).');
const FUNIL = str('Nome ou id do funil (opcional)');
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export const TOOLS = [
  { name: 'listar_funis', title: 'Funis e etapas', annotations: READ,
    description: 'Lista os funis do CRM com as etapas, quantos cards abertos há em cada uma e o limite de tempo para considerar parado.',
    inputSchema: S({}), handler: listarFunis },
  { name: 'listar_cards_parados', title: 'Cards parados', annotations: READ,
    description: 'Cards em aberto sem atividade. Sem "dias", usa o limite de tempo de cada etapa (ou 3 dias). Mostra responsável, tarefas e o que falta.',
    inputSchema: S({ funil: FUNIL, dias: int('Sem atividade há mais de N dias (opcional)'), responsavel: str('Dono do card: "eu", nome ou id (opcional)'), limite: int('Máximo de cards (padrão 30)') }),
    handler: listarCardsParados },
  { name: 'cards_precisam_acao', title: 'Cards que precisam de ação', annotations: READ,
    description: 'Mesmo filtro "Precisa de ação" do Kanban: cards em aberto sem próximo passo (sem tarefa, reunião ou mensagem agendada), com tarefa atrasada ou parados além do limite da etapa.',
    inputSchema: S({ funil: FUNIL, responsavel: str('Dono do card: "eu", nome ou id (opcional)'), tipo: str('todos, sem_proximo_passo, tarefa_atrasada ou parado', { enum: ['todos', 'sem_proximo_passo', 'tarefa_atrasada', 'parado'] }), limite: int('Máximo de cards (padrão 50)') }),
    handler: cardsPrecisamAcao },
  { name: 'tarefas_atrasadas', title: 'Tarefas atrasadas', annotations: READ,
    description: 'Tarefas do CRM pendentes com vencimento passado. Quem não é gestor vê só as próprias.',
    inputSchema: S({ responsavel: str('Para gestores: de quem (opcional)'), limite: int('Máximo (padrão 50)') }),
    handler: tarefasAtrasadas },
  { name: 'buscar_cards', title: 'Buscar cards', annotations: READ,
    description: 'Busca negociações pelo título, empresa, nome ou telefone do contato. Use para achar o card_id.',
    inputSchema: S({ texto: str('O que buscar'), status: str('aberto, ganho, perdido, pausado ou todos (padrão todos)'), limite: int('Máximo (padrão 20)') }, ['texto']),
    handler: buscarCards },
  { name: 'ver_card', title: 'Ver card', annotations: READ,
    description: 'Detalhes de uma negociação: dados, contatos, tarefas pendentes, histórico e as últimas mensagens do WhatsApp do contato principal.',
    inputSchema: S({ card_id: str('Id do card'), mensagens: int('Quantas mensagens do WhatsApp trazer (padrão 10, 0 para nenhuma)') }, ['card_id']),
    handler: verCard },
  { name: 'resumo_funil', title: 'Resumo do funil', annotations: READ,
    description: 'Por etapa: cards abertos, valor e parados. Mais ganhos e perdidos dos últimos 30 dias.',
    inputSchema: S({ funil: str('Nome ou id do funil (vazio = todos)') }),
    handler: resumoFunil },
  { name: 'carteira_meu_dia', title: 'Carteira: Meu dia', annotations: READ,
    description: 'O dia do SDR na Carteira (contatos antes de virar negociação): quem respondeu e espera retorno, próximos passos atrasados e de hoje, contatados sem próximo passo e novos.',
    inputSchema: S({ responsavel: str('"eu" (padrão), "todos", "sem" (sem responsável) ou nome da pessoa'), carteira: str('Nome da carteira (vazio = todas)'), limite_por_grupo: int('Contatos por grupo (padrão 10)') }),
    handler: carteiraMeuDia },
  { name: 'carteira_buscar', title: 'Carteira: buscar contato', annotations: READ,
    description: 'Busca contatos da Carteira por nome, telefone, empresa ou origem. Use para achar o contato_id. Mostra se o contato também está em outra carteira.',
    inputSchema: S({ texto: str('O que buscar'), carteira: str('Nome da carteira (opcional)'), limite: int('Máximo (padrão 20)') }, ['texto']),
    handler: carteiraBuscar },
  { name: 'ver_contato_carteira', title: 'Carteira: ver contato', annotations: READ,
    description: 'Detalhes de um contato da Carteira: situação, próximo passo, histórico de tentativas e últimas mensagens do WhatsApp.',
    inputSchema: S({ contato_id: str('Id do contato da Carteira') }, ['contato_id']),
    handler: verContatoCarteira },

  { name: 'criar_tarefa', title: 'Criar tarefa', annotations: WRITE,
    description: 'Cria uma tarefa num card. Por padrão fica com o responsável do card. Datas no horário de Brasília.',
    inputSchema: S({ card_id: str('Id do card'), titulo: str('Título da tarefa'), vencimento: str('AAAA-MM-DD (9h) ou AAAA-MM-DD HH:mm'), responsavel: str('Quem faz: "eu", nome ou id (padrão: dono do card)'), descricao: str('Detalhes (opcional)'), tipo: str('task, call, email, meeting, follow_up ou whatsapp'), prioridade: str('low, medium ou high') }, ['card_id', 'titulo', 'vencimento']),
    handler: criarTarefa },
  { name: 'adicionar_nota', title: 'Adicionar nota', annotations: WRITE,
    description: 'Adiciona uma nota no histórico do card (fica marcada como feita via Claude).',
    inputSchema: S({ card_id: str('Id do card'), texto: str('Texto da nota') }, ['card_id', 'texto']),
    handler: adicionarNota },
  { name: 'mover_card', title: 'Mover card de etapa', annotations: WRITE,
    description: 'Move o card para outra etapa do mesmo funil. Dispara as automações da etapa, como na tela.',
    inputSchema: S({ card_id: str('Id do card'), etapa: str('Nome ou id da etapa') }, ['card_id', 'etapa']),
    handler: moverCard },
  { name: 'marcar_ganho_perdido', title: 'Marcar ganho ou perdido', annotations: WRITE,
    description: 'Marca o card como ganho ou perdido. Perdido exige um motivo cadastrado e pode voltar para a Carteira depois de N dias.',
    inputSchema: S({ card_id: str('Id do card'), resultado: str('ganho ou perdido', { enum: ['ganho', 'perdido'] }), motivo: str('Motivo da perda (nome de um motivo cadastrado)'), detalhe: str('Detalhe da perda (opcional)'), voltar_carteira_dias: int('Perdido: o contato volta para a Carteira daqui a N dias (30, 60, 90 ou 180)') }, ['card_id', 'resultado']),
    handler: marcarGanhoPerdido },
  { name: 'trocar_responsavel', title: 'Trocar responsável', annotations: WRITE,
    description: 'Passa o card para outra pessoa. Só gestores ou o responsável atual.',
    inputSchema: S({ card_id: str('Id do card'), responsavel: str('Nova pessoa: nome ou id') }, ['card_id', 'responsavel']),
    handler: trocarResponsavel },
  { name: 'carteira_registrar_contato', title: 'Carteira: registrar contato', annotations: WRITE,
    description: 'Registra uma tentativa de contato com alguém da Carteira e, se quiser, agenda o próximo passo.',
    inputSchema: S({ contato_id: str('Id do contato da Carteira'), canal: str('whatsapp, ligacao, email, reuniao ou outro'), resultado: str('sem_resposta, respondeu, interessado, sem_interesse ou outro', { enum: ['sem_resposta', 'respondeu', 'interessado', 'sem_interesse', 'outro'] }), notas: str('O que aconteceu (obrigatório se sem_interesse)'), proximo_passo_em: str('AAAA-MM-DD ou AAAA-MM-DD HH:mm (opcional)'), proximo_passo_nota: str('O que fazer no próximo passo (opcional)') }, ['contato_id', 'canal']),
    handler: carteiraRegistrarContato },
  { name: 'carteira_agendar_proximo_passo', title: 'Carteira: agendar próximo passo', annotations: WRITE,
    description: 'Marca a data e o que fazer no próximo passo de um contato da Carteira.',
    inputSchema: S({ contato_id: str('Id do contato da Carteira'), quando: str('AAAA-MM-DD ou AAAA-MM-DD HH:mm'), nota: str('O que fazer') }, ['contato_id', 'quando']),
    handler: carteiraAgendarProximoPasso },
];
