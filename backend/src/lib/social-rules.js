import { query } from '../db.js';
import { logError } from '../logger.js';
import * as whatsappProvider from './whatsapp-provider.js';
import { toWhatsAppNumber } from './crm-welcome-message.js';

/**
 * Avisos automáticos do Social Mídia (regras criadas pelo gestor de cada empresa).
 *
 *   trigger 'stage': quando um post entra na etapa X, avisa alguém.
 *   trigger 'due':   N dias antes da data prevista, se o post ainda não foi aprovado, avisa alguém.
 *
 * Quem recebe: o responsável pelo post, o dono do quadro do cliente ou uma pessoa escolhida.
 * Por onde: notificação no celular (push) e/ou WhatsApp no número da pessoa.
 * Regra com board_id vale só para aquele cliente; sem board_id, para todos.
 */

export const RULE_STAGES = ['requested', 'creating', 'internal_review', 'ready_for_client', 'client_review', 'adjust', 'to_schedule', 'scheduled', 'published'];
const STAGE_LABEL = {
  requested: 'Solicitado', creating: 'Em criação', internal_review: 'Revisão interna', ready_for_client: 'Pronto para o cliente',
  client_review: 'Aguardando cliente', adjust: 'Ajuste', to_schedule: 'Para agendar', scheduled: 'Agendado', published: 'Publicado',
};
/** Etapas em que o post já está aprovado: o aviso de prazo não vale mais */
const DONE_STAGES = ['to_schedule', 'scheduled', 'published'];

let sendWhats = (connection, phone, text) => whatsappProvider.sendMessage(connection, phone, text, 'text');
let sendPush = async (userId, title, body, data) => {
  const { sendPushToUser } = await import('../routes/push.js');
  return sendPushToUser(userId, title, body, '/social-midia', data);
};
/** Para testes */
export function setRuleSenders({ whats, push } = {}) {
  if (whats) sendWhats = whats;
  if (push) sendPush = push;
}

const running = new Set();
/** Para testes: espera os avisos que ainda estão saindo */
export async function flushRules() {
  while (running.size) await Promise.allSettled([...running]);
}
const track = (p) => {
  running.add(p);
  p.finally(() => running.delete(p));
  return p;
};

export function cleanRule(b) {
  const trigger = b.trigger === 'due' ? 'due' : b.trigger === 'stage' ? 'stage' : null;
  if (!trigger) return { error: 'Escolha quando avisar' };
  const stage = trigger === 'stage' ? (RULE_STAGES.includes(b.stage) ? b.stage : null) : null;
  if (trigger === 'stage' && !stage) return { error: 'Escolha a etapa' };
  const days = trigger === 'due' ? Number.parseInt(b.days_before, 10) : null;
  if (trigger === 'due' && !(days >= 0 && days <= 30)) return { error: 'Dias antes: de 0 a 30' };
  const notify = ['assignee', 'board_owner', 'user'].includes(b.notify) ? b.notify : null;
  if (!notify) return { error: 'Escolha quem recebe' };
  const push = b.push !== false;
  const whatsapp = b.whatsapp === true;
  if (!push && !whatsapp) return { error: 'Escolha pelo menos um jeito de avisar' };
  return {
    rule: {
      trigger, stage, days_before: days, notify, push, whatsapp,
      user_id: notify === 'user' ? b.user_id || null : null,
      board_id: b.board_id || null,
      active: b.active !== false,
    },
  };
}

async function recipients(rule, post) {
  if (rule.notify === 'assignee') return post.assigned_to ? [post.assigned_to] : [];
  if (rule.notify === 'board_owner') return post.board_owner ? [post.board_owner] : [];
  return rule.user_id ? [rule.user_id] : [];
}

const postLabel = (p) => p.title || String(p.caption || '').split(/\r?\n/)[0].slice(0, 50) || 'post';
const dayLabel = (d) => new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });

async function deliver(rule, post, users, title, body) {
  let connection;
  for (const userId of [...new Set(users.filter(Boolean))]) {
    if (rule.push) {
      try { await sendPush(userId, title, body, { board_id: post.board_id, post_id: post.id }); } catch (e) { logError('[social-rules] push', e); }
    }
    if (rule.whatsapp) {
      try {
        if (connection === undefined) {
          const c = await query(
            `SELECT * FROM connections WHERE organization_id = $1 AND status = 'connected' ORDER BY created_at ASC LIMIT 1`,
            [post.organization_id]
          );
          connection = c.rows[0] && whatsappProvider.detectProvider(c.rows[0]) !== 'meta' ? c.rows[0] : null;
        }
        if (!connection) continue;
        const u = await query(`SELECT whatsapp_phone FROM users WHERE id = $1`, [userId]);
        const phone = toWhatsAppNumber(String(u.rows[0]?.whatsapp_phone || ''));
        if (phone.length < 10 || phone.length > 15) continue;
        await sendWhats(connection, phone, `*${title}*\n${body}`);
      } catch (e) {
        logError('[social-rules] whatsapp', e);
      }
    }
  }
}

async function postInfo(postId) {
  const r = await query(
    `SELECT p.id, p.organization_id, p.board_id, p.title, p.caption, p.stage, p.assigned_to, p.scheduled_for,
            b.created_by AS board_owner, COALESCE(b.client_name, b.name) AS client
       FROM social_posts p JOIN task_boards b ON b.id = p.board_id
      WHERE p.id = $1 AND p.archived_at IS NULL`,
    [postId]
  );
  return r.rows[0] || null;
}

/** O post entrou numa etapa: roda as regras dessa etapa (sem avisar quem fez a mudança) */
export function onStageChange(postId, to, actorUserId) {
  return track((async () => {
    try {
      const post = await postInfo(postId);
      if (!post || post.stage !== to) return;
      const rules = await query(
        `SELECT * FROM social_rules
          WHERE organization_id = $1 AND active = true AND trigger = 'stage' AND stage = $2
            AND (board_id IS NULL OR board_id = $3)`,
        [post.organization_id, to, post.board_id]
      );
      for (const rule of rules.rows) {
        const users = (await recipients(rule, post)).filter((u) => u !== actorUserId);
        if (!users.length) continue;
        const when = post.scheduled_for ? ` · previsto para ${dayLabel(post.scheduled_for)}` : '';
        await deliver(rule, post, users, `Social Mídia: ${STAGE_LABEL[to]}`, `"${postLabel(post)}" (${post.client}) entrou em ${STAGE_LABEL[to]}${when}`);
      }
    } catch (e) {
      logError('[social-rules] stage', e);
    }
  })());
}

/**
 * Avisos de prazo: posts com data prevista chegando e ainda não aprovados.
 * Cada regra avisa uma vez por post (se a data mudar, pode avisar de novo).
 */
export async function runDueRules() {
  try {
    const rules = await query(`SELECT * FROM social_rules WHERE active = true AND trigger = 'due'`);
    let sent = 0;
    for (const rule of rules.rows) {
      const posts = await query(
        `SELECT p.id, p.organization_id, p.board_id, p.title, p.caption, p.stage, p.assigned_to, p.scheduled_for,
                b.created_by AS board_owner, COALESCE(b.client_name, b.name) AS client
           FROM social_posts p JOIN task_boards b ON b.id = p.board_id
          WHERE p.organization_id = $1 AND p.archived_at IS NULL AND p.scheduled_for IS NOT NULL
            AND p.stage <> ALL($2::text[])
            AND p.scheduled_for > NOW() AND p.scheduled_for <= NOW() + make_interval(days => $3::int)
            AND ($4::uuid IS NULL OR p.board_id = $4)
            AND NOT EXISTS (SELECT 1 FROM social_rule_runs rr WHERE rr.rule_id = $5 AND rr.post_id = p.id AND rr.scheduled_for = p.scheduled_for)
          LIMIT 200`,
        [rule.organization_id, DONE_STAGES, rule.days_before, rule.board_id, rule.id]
      );
      for (const post of posts.rows) {
        await query(
          `INSERT INTO social_rule_runs (rule_id, post_id, scheduled_for) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [rule.id, post.id, post.scheduled_for]
        );
        const users = await recipients(rule, post);
        if (!users.length) continue;
        await deliver(rule, post, users, 'Social Mídia: prazo chegando',
          `"${postLabel(post)}" (${post.client}) é para ${dayLabel(post.scheduled_for)} e ainda está em ${STAGE_LABEL[post.stage] || post.stage}`);
        sent++;
      }
    }
    return { sent };
  } catch (e) {
    logError('[social-rules] due', e);
    return { error: e.message };
  }
}
