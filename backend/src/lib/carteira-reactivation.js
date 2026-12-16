import { query } from '../db.js';
import { logProspectActivity, phoneKeySql } from './prospect-carteira.js';

// Contato que ficou "Sem resposta" volta para a fila do SDR depois deste prazo
export const SEM_RESPOSTA_RETRY_DAYS = 30;
// Quantas vezes o mesmo contato volta sozinho antes de ficar parado de vez
export const MAX_AUTO_RETRIES = 2;

const fmtDate = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** "Sem resposta" há 30 dias: volta para "Em contato" com próximo passo hoje. */
async function retrySemResposta() {
  const due = await query(
    `SELECT p.id, p.organization_id,
            (SELECT COUNT(*)::int FROM crm_prospect_activities a
              WHERE a.prospect_id = p.id AND a.type = 'reactivated') AS retries
       FROM crm_prospects p
      WHERE p.status = 'sem_resposta'
        AND COALESCE(p.status_changed_at, p.updated_at) <= NOW() - make_interval(days => $1::int)
      LIMIT 500`,
    [SEM_RESPOSTA_RETRY_DAYS]
  );
  let n = 0;
  for (const p of due.rows) {
    if (p.retries >= MAX_AUTO_RETRIES) continue;
    const r = await query(
      `UPDATE crm_prospects
          SET status = 'em_contato', status_changed_at = NOW(), next_action_at = NOW(),
              next_action_note = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'sem_resposta'
        RETURNING id`,
      [p.id, `Tentar de novo: ficou sem resposta há ${SEM_RESPOSTA_RETRY_DAYS} dias`]
    );
    if (!r.rows[0]) continue;
    await logProspectActivity({
      organizationId: p.organization_id, prospectId: p.id, type: 'reactivated',
      notes: `Voltou para a fila: ficou sem resposta há ${SEM_RESPOSTA_RETRY_DAYS} dias`,
    });
    await logProspectActivity({
      organizationId: p.organization_id, prospectId: p.id, type: 'status_change',
      fromValue: 'sem_resposta', toValue: 'em_contato',
    });
    n++;
  }
  return n;
}

/** Negociação perdida com data de volta: o contato entra de novo na Carteira do vendedor. */
async function reactivateLostDeals() {
  const due = await query(
    `SELECT d.id, d.organization_id, d.title, d.owner_id, d.lost_at, d.lost_reason,
            lr.name AS loss_reason_name, co.name AS company_name,
            ct.name AS contact_name, ct.phone AS contact_phone, ct.email AS contact_email
       FROM crm_deals d
       LEFT JOIN crm_loss_reasons lr ON lr.id = d.loss_reason_id
       LEFT JOIN crm_companies co ON co.id = d.company_id
       LEFT JOIN LATERAL (
         SELECT c.name, c.phone, c.email
           FROM crm_deal_contacts dc JOIN contacts c ON c.id = dc.contact_id
          WHERE dc.deal_id = d.id AND COALESCE(c.phone, '') <> ''
          ORDER BY dc.is_primary DESC NULLS LAST, dc.created_at ASC NULLS LAST
          LIMIT 1
       ) ct ON true
      WHERE d.status = 'lost' AND d.reactivate_at <= NOW() AND d.reactivated_at IS NULL
      LIMIT 200`
  );
  let n = 0;
  for (const d of due.rows) {
    const reason = [d.loss_reason_name, d.lost_reason].filter(Boolean).join('. ');
    const note = `Reativar: negociação "${d.title}" perdida em ${fmtDate(d.lost_at || new Date())}${reason ? ` (${reason})` : ''}`;

    if (!d.contact_phone) {
      await query(`UPDATE crm_deals SET reactivated_at = NOW() WHERE id = $1`, [d.id]);
      await query(
        `INSERT INTO crm_deal_history (deal_id, action, notes) VALUES ($1, 'reactivation', $2)`,
        [d.id, 'Não voltou para a Carteira: a negociação não tem contato com telefone']
      );
      continue;
    }

    const existing = await query(
      `SELECT id, status FROM crm_prospects
        WHERE organization_id = $1 AND ${phoneKeySql('phone')} = ${phoneKeySql('$2::text')}
        ORDER BY (converted_deal_id = $3) DESC NULLS LAST, updated_at DESC
        LIMIT 1`,
      [d.organization_id, d.contact_phone, d.id]
    );

    let prospectId = existing.rows[0]?.id;
    const fromStatus = existing.rows[0]?.status;
    if (prospectId) {
      await query(
        `UPDATE crm_prospects
            SET status = 'novo', status_changed_at = NOW(), next_action_at = NOW(), next_action_note = $2,
                responsible_user_id = COALESCE($3, responsible_user_id), lost_reason = NULL,
                converted_at = NULL, updated_at = NOW()
          WHERE id = $1`,
        [prospectId, note, d.owner_id]
      );
    } else {
      const ins = await query(
        `INSERT INTO crm_prospects
           (organization_id, name, phone, email, company_name, source, responsible_user_id, status,
            status_changed_at, next_action_at, next_action_note, created_by)
         VALUES ($1, $2, $3, $4, $5, 'Reativação', $6, 'novo', NOW(), NOW(), $7, $6)
         ON CONFLICT (carteira_id, phone) DO UPDATE
           SET status = 'novo', status_changed_at = NOW(), next_action_at = NOW(),
               next_action_note = EXCLUDED.next_action_note, converted_at = NULL, updated_at = NOW()
         RETURNING id`,
        [d.organization_id, d.contact_name || d.title, d.contact_phone, d.contact_email || null,
         d.company_name || null, d.owner_id, note]
      );
      prospectId = ins.rows[0].id;
    }

    await query(`UPDATE crm_deals SET reactivated_at = NOW() WHERE id = $1`, [d.id]);
    await query(
      `INSERT INTO crm_deal_history (deal_id, action, notes) VALUES ($1, 'reactivation', $2)`,
      [d.id, 'Contato voltou para a Carteira para nova abordagem']
    );
    await logProspectActivity({
      organizationId: d.organization_id, prospectId, type: 'reactivated', notes: note,
    });
    if (fromStatus && fromStatus !== 'novo') {
      await logProspectActivity({
        organizationId: d.organization_id, prospectId, type: 'status_change', fromValue: fromStatus, toValue: 'novo',
      });
    }
    n++;
  }
  return n;
}

export async function executeCarteiraReactivation() {
  const retried = await retrySemResposta();
  const reactivated = await reactivateLostDeals();
  if (retried || reactivated) {
    console.log(`[carteira] reativação: ${retried} sem resposta de volta, ${reactivated} perdidos de volta`);
  }
  return { retried, reactivated };
}
