import express from 'express';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { onDealStageChanged } from '../crm-automation-scheduler.js';
import { emitLeadEvent } from '../lib/event-bus.js';
import { importCompanies, ensureImportIndexes } from '../lib/crm-company-import.js';
import { runCardActions } from '../lib/crm-card-actions.js';
import { runStageNotifications } from '../lib/crm-notifications.js';
import { logInfo, logError } from '../logger.js';
import { normalizeBrazilDateTime } from '../lib/timezone.js';
import { carryProspectToDeal, phoneKeySql, resolveCarteira } from '../lib/prospect-carteira.js';

const router = express.Router();
const publicRouter = express.Router();

// Public proposal routes must be registered before the authenticated router.
router.use('/public/proposals', publicRouter);
router.use(authenticate);

// Log history manually (for frontend actions like WhatsApp)
router.post('/deals/:id/history', async (req, res) => {
  try {
    const { action, from_value, to_value, notes } = req.body;
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value, notes)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [req.params.id, req.userId, action, from_value, to_value, notes]
    );
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ── Self-healing: ensure new company columns exist ──
(async () => {
  const cols = [
    { name: 'razao_social', type: 'VARCHAR(255)' },
    { name: 'nome_fantasia', type: 'VARCHAR(255)' },
    { name: 'inscricao_estadual', type: 'VARCHAR(30)' },
    { name: 'inscricao_municipal', type: 'VARCHAR(30)' },
    { name: 'porte', type: 'VARCHAR(50)' },
    { name: 'cnae', type: 'VARCHAR(255)' },
    { name: 'more_info', type: 'TEXT' },
  ];
  for (const col of cols) {
    try {
      await query(`ALTER TABLE crm_companies ADD COLUMN IF NOT EXISTS ${col.name} ${col.type}`);
    } catch (e) {
      // ignore if table doesn't exist yet or column already exists
    }
  }
  logInfo('[CRM] Self-healing company columns check complete');

  // Self-healing: funnel connection_id
  try {
    const hasFunnels = await query(`SELECT to_regclass('public.crm_funnels') IS NOT NULL AS exists`);
    if (hasFunnels.rows[0]?.exists) {
      await query(`ALTER TABLE crm_funnels ADD COLUMN IF NOT EXISTS connection_id UUID REFERENCES connections(id) ON DELETE SET NULL`);
    }
  } catch(e) {}

  // Self-healing: automation schedule + conditions columns
  try {
    const hasAutomations = await query(`SELECT to_regclass('public.crm_stage_automations') IS NOT NULL AS exists`);
    if (hasAutomations.rows[0]?.exists) {
      const autoCols = [
        { name: 'schedule_days', type: "JSONB DEFAULT '[1,2,3,4,5]'" },
        { name: 'schedule_start_time', type: "VARCHAR(5) DEFAULT '08:00'" },
        { name: 'schedule_end_time', type: "VARCHAR(5) DEFAULT '18:00'" },
        { name: 'conditions', type: "JSONB DEFAULT '[]'" },
        { name: 'condition_true_flow_id', type: "UUID REFERENCES flows(id) ON DELETE SET NULL" },
        { name: 'condition_true_stage_id', type: "UUID REFERENCES crm_stages(id) ON DELETE SET NULL" },
        { name: 'condition_false_flow_id', type: "UUID REFERENCES flows(id) ON DELETE SET NULL" },
        { name: 'condition_false_stage_id', type: "UUID REFERENCES crm_stages(id) ON DELETE SET NULL" },
        { name: 'condition_logic', type: "VARCHAR(5) DEFAULT 'and'" },
      ];
      for (const col of autoCols) {
        try { await query(`ALTER TABLE crm_stage_automations ADD COLUMN IF NOT EXISTS ${col.name} ${col.type}`); } catch(e) {}
      }
    }
  } catch(e) {}
  logInfo('[CRM] Self-healing funnel/automation columns check complete');
})();

// Some CRM/Intelligence tables/columns may not exist yet during partial deployments.
// Avoid 500s on dashboards by returning safe empty payloads when schema is missing.
function isMissingSchemaError(error) {
  return ['42P01', '42703'].includes(error?.code);
}

function closedAtSql(alias = 'd') {
  return `COALESCE(${alias}.won_at, ${alias}.lost_at)`;
}

// Helper: Get user's organization
function calculateItemTotal(quantity, unitPrice, discountPercent) {
  const gross = Number(quantity || 0) * Number(unitPrice || 0);
  const discount = gross * (Number(discountPercent || 0) / 100);
  return Math.round((gross - discount) * 100) / 100;
}

async function replaceProposalItems(proposalId, items) {
  if (!Array.isArray(items)) return;
  await query('DELETE FROM crm_proposal_items WHERE proposal_id = $1', [proposalId]);

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!item?.name) continue;
    const total = calculateItemTotal(item.quantity, item.unit_price, item.discount_percent);
    await query(
      `INSERT INTO crm_proposal_items
       (proposal_id, deal_item_id, category_name, item_type, name, code, description, unit, recurrence, quantity, unit_price, discount_percent, total, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        proposalId,
        item.deal_item_id || null,
        item.category_name || null,
        item.item_type || 'product',
        item.name,
        item.code || null,
        item.description || null,
        item.unit || 'un',
        item.recurrence || 'one_time',
        item.quantity || 1,
        item.unit_price || 0,
        item.discount_percent || 0,
        total,
        index,
      ]
    );
  }
}

async function getProposalBase(organizationId, proposalId) {
  const isToken = typeof proposalId === 'string' && proposalId.length >= 32 && /^[0-9a-f-]+$/i.test(proposalId);
  const filter = isToken ? 'p.public_token = $1' : 'p.id = $1';
  const params = [proposalId];
  if (organizationId) params.push(organizationId);
  const result = await query(
    `SELECT p.*, d.title AS deal_title, d.company_id, c.name AS company_name,
            COALESCE(NULLIF(dc.contact_name, ''), NULLIF(dc.contact_phone, ''), '') AS contact_name,
            dc.contact_phone, dc.contact_email
     FROM crm_proposals p
     JOIN crm_deals d ON d.id = p.deal_id
     LEFT JOIN crm_companies c ON c.id = d.company_id
     LEFT JOIN LATERAL (
       SELECT cnt.name AS contact_name, cnt.phone AS contact_phone, cnt.email AS contact_email
       FROM crm_deal_contacts dc2
       JOIN contacts cnt ON cnt.id = dc2.contact_id
       WHERE dc2.deal_id = d.id
       ORDER BY dc2.is_primary DESC, dc2.created_at ASC
       LIMIT 1
     ) dc ON true
     WHERE ${filter}${organizationId ? ' AND p.organization_id = $2' : ''}`,
    params
  );
  return result.rows[0];
}

export async function getUserOrg(userId) {
  const result = await query(
    `SELECT om.organization_id,
            CASE WHEN u.is_superadmin = true THEN 'owner' ELSE om.role END AS role,
            COALESCE(u.is_superadmin, false) AS is_superadmin
     FROM organization_members om
     LEFT JOIN users u ON u.id = om.user_id
     WHERE om.user_id = $1
     ORDER BY (CASE WHEN om.role = 'owner' THEN 0 WHEN om.role = 'admin' THEN 1 ELSE 2 END), om.created_at ASC
     LIMIT 1`,
    [userId]
  );
  if (result.rows[0]) return result.rows[0];
  // Superadmin without membership: fall back to first organization
  const sa = await query(
    `SELECT id FROM users WHERE id = $1 AND is_superadmin = true LIMIT 1`,
    [userId]
  );
  if (sa.rows[0]) {
    const anyOrg = await query(`SELECT id AS organization_id FROM organizations ORDER BY created_at ASC LIMIT 1`);
    if (anyOrg.rows[0]) {
      return { organization_id: anyOrg.rows[0].organization_id, role: 'owner', is_superadmin: true };
    }
  }
  return undefined;
}

// Helper: Deals currently require company_id (DB constraint). When UI treats company as optional,
// we create/reuse a single default company per organization.
async function ensureDefaultCompanyId(organizationId, createdByUserId) {
  const existing = await query(
    `SELECT id FROM crm_companies
     WHERE organization_id = $1 AND name = 'Sem empresa'
     ORDER BY created_at ASC
     LIMIT 1`,
    [organizationId]
  );

  if (existing.rows[0]?.id) return existing.rows[0].id;

  const created = await query(
    `INSERT INTO crm_companies (organization_id, name, created_by)
     VALUES ($1, 'Sem empresa', $2)
     RETURNING id`,
    [organizationId, createdByUserId]
  );
  return created.rows[0].id;
}

// Helper: Check if user can manage CRM (admin/owner/manager)
function canManage(role) {
  return ['owner', 'admin', 'manager'].includes(role);
}

// Helper: Get user's group IDs (for supervisor visibility)
async function getUserGroupIds(userId) {
  const result = await query(
    `SELECT group_id, is_supervisor FROM crm_user_group_members WHERE user_id = $1`,
    [userId]
  );
  return result.rows;
}

// ============================================
// USER GROUPS
// ============================================

// Get current user's groups
router.get('/groups/me', async (req, res) => {
  try {
    const result = await query(
      `SELECT g.id, g.name, g.description, m.is_supervisor
       FROM crm_user_group_members m
       JOIN crm_user_groups g ON g.id = m.group_id
       WHERE m.user_id = $1
       ORDER BY g.name`,
      [req.userId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching my groups:', error);
    res.status(500).json({ error: error.message });
  }
});

// List groups
router.get('/groups', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT g.*, 
        (SELECT COUNT(*) FROM crm_user_group_members WHERE group_id = g.id) as member_count
       FROM crm_user_groups g 
       WHERE g.organization_id = $1 
       ORDER BY g.name`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching groups:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create group
router.post('/groups', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, description } = req.body;
    const result = await query(
      `INSERT INTO crm_user_groups (organization_id, name, description)
       VALUES ($1, $2, $3) RETURNING *`,
      [org.organization_id, name, description]
    );
    // Log history for contact added
    const contactData = await query(`SELECT name FROM contacts WHERE id = $1`, [finalContactId]);
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, to_value) VALUES ($1, $2, 'contact_added', $3)`,
      [req.params.id, req.userId, contactData.rows[0]?.name || 'Contato']
    );

    // Log history if linked to a deal
    if (result.rows[0].deal_id) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, to_value) VALUES ($1, $2, 'task_completed', $3)`,
        [result.rows[0].deal_id, req.userId, result.rows[0].title]
      );
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating group:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update group
router.put('/groups/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, description } = req.body;
    const result = await query(
      `UPDATE crm_user_groups SET name = $1, description = $2, updated_at = NOW()
       WHERE id = $3 AND organization_id = $4 RETURNING *`,
      [name, description, req.params.id, org.organization_id]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating group:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete group
router.delete('/groups/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_user_groups WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting group:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get group members
router.get('/groups/:id/members', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT gm.*, u.name, u.email 
       FROM crm_user_group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching group members:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add member to group
router.post('/groups/:id/members', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { user_id, is_supervisor } = req.body;
    const result = await query(
      `INSERT INTO crm_user_group_members (group_id, user_id, is_supervisor)
       VALUES ($1, $2, $3)
       ON CONFLICT (group_id, user_id) DO UPDATE SET is_supervisor = $3
       RETURNING *`,
      [req.params.id, user_id, is_supervisor || false]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error adding group member:', error);
    res.status(500).json({ error: error.message });
  }
});

// Remove member from group
router.delete('/groups/:groupId/members/:userId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_user_group_members WHERE group_id = $1 AND user_id = $2`,
      [req.params.groupId, req.params.userId]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error removing group member:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// GROUP FUNNELS (link groups to specific funnels)
// ============================================

// Get funnels assigned to a group
router.get('/groups/:id/funnels', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT gf.funnel_id, f.name, f.color
       FROM crm_group_funnels gf
       JOIN crm_funnels f ON f.id = gf.funnel_id
       WHERE gf.group_id = $1
       ORDER BY f.name`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    if (isMissingSchemaError(error)) return res.json([]);
    console.error('Error fetching group funnels:', error);
    res.status(500).json({ error: error.message });
  }
});

// Set funnels for a group (replace all)
router.put('/groups/:id/funnels', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { funnel_ids } = req.body;
    
    // Delete existing
    await query(`DELETE FROM crm_group_funnels WHERE group_id = $1`, [req.params.id]);
    
    // Insert new
    if (funnel_ids && funnel_ids.length > 0) {
      const values = funnel_ids.map((fid, i) => `($1, $${i + 2})`).join(', ');
      await query(
        `INSERT INTO crm_group_funnels (group_id, funnel_id) VALUES ${values}
         ON CONFLICT DO NOTHING`,
        [req.params.id, ...funnel_ids]
      );
    }
    
    res.json({ success: true });
  } catch (error) {
    if (isMissingSchemaError(error)) return res.json({ success: true });
    console.error('Error setting group funnels:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// FUNNELS
// ============================================

// List funnels (filtered by user's group access if not admin)
router.get('/funnels', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    // Check if user is a designer (projetista) — they see all funnels
    let isDesignerUser = false;
    try {
      const designerCheck = await query(
        `SELECT 1 FROM crm_user_group_members gm
         JOIN crm_user_groups g ON g.id = gm.group_id
         WHERE gm.user_id = $1 AND g.organization_id = $2 AND LOWER(g.name) LIKE '%projeto%'
         LIMIT 1`,
        [req.userId, org.organization_id]
      );
      isDesignerUser = designerCheck.rows.length > 0;
    } catch (_) {}

    // Admins/owners/managers/designers see all funnels
    // If 'all=true' is passed, we show everything (used by Supervisor IA configuration)
    // We also check if the user is a Superadmin (is_superadmin)
    const isAdmin = canManage(org.role) || org.is_superadmin === true;

    if (isAdmin || isDesignerUser || req.query.all === 'true') {
      const result = await query(
        `SELECT f.*, 
          (SELECT COUNT(*) FROM crm_deals WHERE funnel_id = f.id AND status = 'open') as open_deals,
          (SELECT COALESCE(SUM(value), 0) FROM crm_deals WHERE funnel_id = f.id AND status = 'open') as total_value
         FROM crm_funnels f 
         WHERE f.organization_id = $1 AND f.is_active = true
         ORDER BY f.name`,
        [org.organization_id]
      );
      return res.json(result.rows);
    }

    // Regular users: check if crm_group_funnels table exists and filter
    try {
      const groupFunnels = await query(
        `SELECT DISTINCT gf.funnel_id 
         FROM crm_group_funnels gf
         JOIN crm_user_group_members gm ON gm.group_id = gf.group_id
         WHERE gm.user_id = $1`,
        [req.userId]
      );
      
      // If user has group funnel restrictions, filter
      if (groupFunnels.rows.length > 0) {
        const funnelIds = groupFunnels.rows.map(r => r.funnel_id);
        const placeholders = funnelIds.map((_, i) => `$${i + 2}`).join(', ');
        const result = await query(
          `SELECT f.*, 
            (SELECT COUNT(*) FROM crm_deals WHERE funnel_id = f.id AND status = 'open') as open_deals,
            (SELECT COALESCE(SUM(value), 0) FROM crm_deals WHERE funnel_id = f.id AND status = 'open') as total_value
           FROM crm_funnels f 
           WHERE f.organization_id = $1 AND f.is_active = true AND f.id IN (${placeholders})
           ORDER BY f.name`,
          [org.organization_id, ...funnelIds]
        );
        return res.json(result.rows);
      }
    } catch (e) {
      // crm_group_funnels table might not exist yet, fall through to show all
    }

    // No group restrictions or table doesn't exist: show all
    const result = await query(
      `SELECT f.*, 
        (SELECT COUNT(*) FROM crm_deals WHERE funnel_id = f.id AND status = 'open') as open_deals,
        (SELECT COALESCE(SUM(value), 0) FROM crm_deals WHERE funnel_id = f.id AND status = 'open') as total_value
       FROM crm_funnels f 
       WHERE f.organization_id = $1 AND f.is_active = true
       ORDER BY f.name`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching funnels:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get funnel with stages
router.get('/funnels/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const funnel = await query(
      `SELECT * FROM crm_funnels WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    if (!funnel.rows[0]) return res.status(404).json({ error: 'Funnel not found' });

    const stages = await query(
      `SELECT * FROM crm_stages WHERE funnel_id = $1 ORDER BY position`,
      [req.params.id]
    );

    res.json({ ...funnel.rows[0], stages: stages.rows });
  } catch (error) {
    console.error('Error fetching funnel:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create funnel
router.post('/funnels', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, description, color, stages, connection_id } = req.body;
    
    // Create funnel
    const funnelResult = await query(
      `INSERT INTO crm_funnels (organization_id, name, description, color, connection_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [org.organization_id, name, description, color || '#6366f1', connection_id || null]
    );
    const funnel = funnelResult.rows[0];

    // Create stages
    if (stages && stages.length > 0) {
      for (let i = 0; i < stages.length; i++) {
        const stage = stages[i];
        await query(
          `INSERT INTO crm_stages (funnel_id, name, color, position, inactivity_hours, inactivity_color, is_final)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [funnel.id, stage.name, stage.color || '#6366f1', i, 
           stage.inactivity_hours || 24, stage.inactivity_color || '#ef4444', stage.is_final || false]
        );
      }
    }

    res.json(funnel);
  } catch (error) {
    console.error('Error creating funnel:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update funnel
router.put('/funnels/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, description, color, is_active, stages, connection_id } = req.body;
    
    await query(
      `UPDATE crm_funnels SET name = $1, description = $2, color = $3, is_active = $4, connection_id = $5, updated_at = NOW()
       WHERE id = $6 AND organization_id = $7`,
      [name, description, color, is_active !== false, connection_id || null, req.params.id, org.organization_id]
    );

    // Update stages if provided
    if (stages) {
      // Get existing stages
      const existingStages = await query(
        `SELECT id FROM crm_stages WHERE funnel_id = $1`,
        [req.params.id]
      );
      const existingIds = existingStages.rows.map(s => s.id);
      const newIds = stages.filter(s => s.id).map(s => s.id);
      
      // Delete removed stages
      const toDelete = existingIds.filter(id => !newIds.includes(id));
      if (toDelete.length > 0) {
        await query(`DELETE FROM crm_stages WHERE id = ANY($1)`, [toDelete]);
      }

      // Update or insert stages
      for (let i = 0; i < stages.length; i++) {
        const stage = stages[i];
        if (stage.id) {
          await query(
            `UPDATE crm_stages SET name = $1, color = $2, position = $3, 
             inactivity_hours = $4, inactivity_color = $5, is_final = $6, updated_at = NOW()
             WHERE id = $7`,
            [stage.name, stage.color, i, stage.inactivity_hours || 24, 
             stage.inactivity_color || '#ef4444', stage.is_final || false, stage.id]
          );
        } else {
          await query(
            `INSERT INTO crm_stages (funnel_id, name, color, position, inactivity_hours, inactivity_color, is_final)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [req.params.id, stage.name, stage.color || '#6366f1', i,
             stage.inactivity_hours || 24, stage.inactivity_color || '#ef4444', stage.is_final || false]
          );
        }
      }
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error updating funnel:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete funnel
router.delete('/funnels/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_funnels WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting funnel:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// COMPANIES
// ============================================

// List companies
/**
 * Lista de empresas sempre em páginas (bases com centenas de milhares de empresas).
 * Sem "paged=1" devolve só a lista (usada nas buscas de empresa das outras telas), até "limit" (padrão 100).
 * Com "paged=1" devolve { items, total, page, page_size } e aceita filtros e ordem.
 */
const COMPANY_SORTS = {
  name_asc: 'c.name ASC, c.id',
  name_desc: 'c.name DESC, c.id',
  created_desc: 'c.created_at DESC, c.id',
  created_asc: 'c.created_at ASC, c.id',
  city_asc: 'c.city ASC NULLS LAST, c.name, c.id',
  deals_desc: '(SELECT COUNT(*) FROM crm_deals d WHERE d.company_id = c.id) DESC, c.name, c.id',
};
const UUID_RE = /^[0-9a-f-]{36}$/i;

function companyFilters(orgId, q) {
  const params = [orgId];
  const where = ['c.organization_id = $1'];
  const search = String(q.search || '').trim().slice(0, 100);
  if (search) {
    params.push(`%${search}%`);
    const n = params.length;
    const conds = [`c.name ILIKE $${n}`, `c.razao_social ILIKE $${n}`, `c.nome_fantasia ILIKE $${n}`, `c.email ILIKE $${n}`,
      `c.city ILIKE $${n}`, `c.phone ILIKE $${n}`, `c.cnpj ILIKE $${n}`];
    const digits = search.replace(/\D/g, '');
    if (digits.length >= 4) {
      params.push(`%${digits}%`);
      conds.push(`regexp_replace(COALESCE(c.cnpj, ''), '[^0-9]', '', 'g') LIKE $${params.length}`);
    }
    where.push(`(${conds.join(' OR ')})`);
  }
  if (UUID_RE.test(String(q.segment_id || ''))) { params.push(q.segment_id); where.push(`c.segment_id = $${params.length}`); }
  if (q.owner_id === 'none') where.push('c.owner_id IS NULL');
  else if (UUID_RE.test(String(q.owner_id || ''))) { params.push(q.owner_id); where.push(`c.owner_id = $${params.length}`); }
  if (q.state && q.state !== 'all') { params.push(String(q.state).slice(0, 50)); where.push(`c.state = $${params.length}`); }
  return { where: where.join(' AND '), params };
}

router.get('/companies', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    await ensureImportIndexes();

    const paged = req.query.paged === '1';
    const { where, params } = companyFilters(org.organization_id, req.query);
    const max = req.query.export === '1' ? 5000 : 500;
    const size = Math.min(max, Math.max(1, parseInt(paged ? req.query.page_size : req.query.limit, 10) || (paged ? 50 : 100)));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const order = COMPANY_SORTS[req.query.sort] || COMPANY_SORTS.name_asc;
    const list = await query(
      `SELECT c.*, u.name as created_by_name,
        s.name as segment_name, s.color as segment_color,
        ow.name as owner_name, g.name as group_name,
        (SELECT COUNT(*) FROM crm_deals WHERE company_id = c.id) as deals_count
       FROM (SELECT c.* FROM crm_companies c WHERE ${where} ORDER BY ${order}
             LIMIT ${size} OFFSET ${(page - 1) * size}) c
       LEFT JOIN users u ON u.id = c.created_by
       LEFT JOIN users ow ON ow.id = c.owner_id
       LEFT JOIN crm_user_groups g ON g.id = c.group_id
       LEFT JOIN crm_segments s ON s.id = c.segment_id
       ORDER BY ${order}`,
      params
    );
    if (!paged) return res.json(list.rows);
    const total = await query(`SELECT COUNT(*)::int AS n FROM crm_companies c WHERE ${where}`, params);
    res.json({ items: list.rows, total: total.rows[0].n, page, page_size: size });
  } catch (error) {
    console.error('Error fetching companies:', error);
    res.status(500).json({ error: error.message });
  }
});

/** Opções dos filtros da tela de Empresas (responsáveis e estados que existem) */
router.get('/companies/facets', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const [owners, states, total] = await Promise.all([
      query(
        `SELECT u.id, u.name FROM users u
          WHERE u.id IN (SELECT DISTINCT owner_id FROM crm_companies WHERE organization_id = $1 AND owner_id IS NOT NULL)
          ORDER BY u.name`,
        [org.organization_id]
      ),
      query(
        `SELECT DISTINCT state FROM crm_companies WHERE organization_id = $1 AND COALESCE(TRIM(state), '') <> '' ORDER BY state LIMIT 200`,
        [org.organization_id]
      ),
      query(`SELECT COUNT(*)::int AS n FROM crm_companies WHERE organization_id = $1`, [org.organization_id]),
    ]);
    res.json({ owners: owners.rows, states: states.rows.map((r) => r.state), total: total.rows[0].n });
  } catch (error) {
    console.error('Error fetching company facets:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/companies/:id/contacts', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      `SELECT DISTINCT cnt.id, cnt.name, cnt.phone, cnt.email
       FROM crm_deals d
       JOIN crm_deal_contacts dc ON dc.deal_id = d.id
       JOIN contacts cnt ON cnt.id = dc.contact_id
       WHERE d.organization_id = $1 AND d.company_id = $2
       ORDER BY cnt.name`,
      [org.organization_id, req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching company contacts:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get company
router.get('/companies/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT c.*, u.name as created_by_name
       FROM crm_companies c
       LEFT JOIN users u ON u.id = c.created_by
       WHERE c.id = $1 AND c.organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Company not found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error fetching company:', error);
    res.status(500).json({ error: error.message });
  }
});

// Histórico da empresa: negociações, ligações, nutrição, tarefas e mudanças nas negociações
router.get('/companies/:id/history', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'Company not found' });
    const c = (await query(`SELECT id, phone FROM crm_companies WHERE id = $1 AND organization_id = $2`, [req.params.id, org.organization_id])).rows[0];
    if (!c) return res.status(404).json({ error: 'Company not found' });
    const orgId = org.organization_id;
    // Telefone da empresa (últimos 8 dígitos) para achar ligações feitas fora de uma negociação
    const tail = String(c.phone || '').replace(/\D/g, '').slice(-8);
    const [deals, calls, nurturing, tasks, changes] = await Promise.all([
      query(
        `SELECT d.id, d.title, d.value, d.status, d.created_at, d.won_at, d.lost_at, d.lost_reason,
                f.name AS funnel_name, s.name AS stage_name, s.color AS stage_color, u.name AS owner_name
           FROM crm_deals d
           LEFT JOIN crm_funnels f ON f.id = d.funnel_id
           LEFT JOIN crm_stages s ON s.id = d.stage_id
           LEFT JOIN users u ON u.id = d.owner_id
          WHERE d.company_id = $1 AND d.organization_id = $2
          ORDER BY (d.status = 'open') DESC, COALESCE(d.won_at, d.lost_at, d.created_at) DESC
          LIMIT 200`,
        [c.id, orgId]
      ),
      query(
        `SELECT cl.id, cl.call_type, cl.outcome, cl.duration_seconds, cl.notes, cl.created_at, cl.contact_name,
                u.name AS user_name, d.title AS deal_title
           FROM call_logs cl
           LEFT JOIN users u ON u.id = cl.user_id
           LEFT JOIN crm_deals d ON d.id = cl.deal_id
          WHERE cl.organization_id = $2 AND (
                cl.deal_id IN (SELECT id FROM crm_deals WHERE company_id = $1)
             OR cl.prospect_id IN (SELECT id FROM crm_prospects WHERE company_id = $1)
             OR ($3 <> '' AND length($3) = 8 AND right(regexp_replace(COALESCE(cl.contact_phone, ''), '[^0-9]', '', 'g'), 8) = $3))
          ORDER BY cl.created_at DESC LIMIT 100`,
        [c.id, orgId, tail]
      ),
      query(
        `SELECT e.id, e.status, e.current_step, e.next_step_at, e.enrolled_at, e.completed_at, e.paused_at, e.pause_reason,
                s.name AS sequence_name, e.contact_name,
                (SELECT COUNT(*)::int FROM nurturing_sequence_steps st WHERE st.sequence_id = e.sequence_id) AS total_steps
           FROM nurturing_enrollments e
           JOIN nurturing_sequences s ON s.id = e.sequence_id
          WHERE e.organization_id = $2 AND (
                e.deal_id IN (SELECT id FROM crm_deals WHERE company_id = $1)
             OR e.prospect_id IN (SELECT id FROM crm_prospects WHERE company_id = $1))
          ORDER BY (e.status = 'active') DESC, e.enrolled_at DESC LIMIT 50`,
        [c.id, orgId]
      ),
      query(
        `SELECT t.id, t.title, t.type, t.status, t.due_date, t.completed_at, t.created_at, u.name AS assigned_name
           FROM crm_tasks t
           LEFT JOIN users u ON u.id = t.assigned_to
          WHERE t.organization_id = $2 AND (t.company_id = $1 OR t.deal_id IN (SELECT id FROM crm_deals WHERE company_id = $1))
          ORDER BY COALESCE(t.completed_at, t.due_date, t.created_at) DESC LIMIT 100`,
        [c.id, orgId]
      ),
      query(
        `SELECT h.id, h.action, h.from_value, h.to_value, h.notes, h.created_at, u.name AS user_name, d.title AS deal_title
           FROM crm_deal_history h
           JOIN crm_deals d ON d.id = h.deal_id
           LEFT JOIN users u ON u.id = h.user_id
          WHERE d.company_id = $1 AND d.organization_id = $2
          ORDER BY h.created_at DESC LIMIT 100`,
        [c.id, orgId]
      ),
    ]);
    const sum = (st) => deals.rows.filter((d) => d.status === st);
    const total = (list) => list.reduce((a, d) => a + Number(d.value || 0), 0);
    res.json({
      summary: {
        open: sum('open').length, won: sum('won').length, lost: sum('lost').length,
        open_value: total(sum('open')), won_value: total(sum('won')),
        calls: calls.rows.length, active_nurturing: nurturing.rows.filter((e) => e.status === 'active').length,
        pending_tasks: tasks.rows.filter((t) => t.status !== 'completed').length,
      },
      deals: deals.rows, calls: calls.rows, nurturing: nurturing.rows, tasks: tasks.rows, changes: changes.rows,
    });
  } catch (error) {
    console.error('Error fetching company history:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create company
router.post('/companies', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { name, razao_social, nome_fantasia, cnpj, inscricao_estadual, inscricao_municipal, porte, cnae, email, phone, website, address, city, state, zip_code, notes, more_info, segment_id, custom_fields, owner_id, group_id } = req.body;
    
    const result = await query(
      `INSERT INTO crm_companies (organization_id, name, razao_social, nome_fantasia, cnpj, inscricao_estadual, inscricao_municipal, porte, cnae, email, phone, website, address, city, state, zip_code, notes, more_info, segment_id, custom_fields, owner_id, group_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING *`,
      [org.organization_id, name, razao_social || null, nome_fantasia || null, cnpj, inscricao_estadual || null, inscricao_municipal || null, porte || null, cnae || null, email, phone, website, address, city, state, zip_code, notes, more_info || null, segment_id || null,
       custom_fields ? JSON.stringify(custom_fields) : '{}', owner_id || null, group_id || null, req.userId]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating company:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update company
router.put('/companies/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { name, razao_social, nome_fantasia, cnpj, inscricao_estadual, inscricao_municipal, porte, cnae, email, phone, website, address, city, state, zip_code, notes, more_info, segment_id, custom_fields, owner_id, group_id } = req.body;
    
    const result = await query(
      `UPDATE crm_companies SET 
        name = $1, razao_social = $2, nome_fantasia = $3, cnpj = $4, inscricao_estadual = $5, inscricao_municipal = $6,
        porte = $7, cnae = $8, email = $9, phone = $10, website = $11, 
        address = $12, city = $13, state = $14, zip_code = $15, notes = $16, more_info = $17,
        segment_id = $18, custom_fields = COALESCE($19::jsonb, custom_fields), owner_id = $20, group_id = $21, updated_at = NOW()
       WHERE id = $22 AND organization_id = $23 RETURNING *`,
      [name, razao_social || null, nome_fantasia || null, cnpj, inscricao_estadual || null, inscricao_municipal || null,
       porte || null, cnae || null, email, phone, website, address, city, state, zip_code, notes, more_info || null, segment_id || null,
       custom_fields && typeof custom_fields === 'object' ? JSON.stringify(custom_fields) : null, owner_id || null, group_id || null, req.params.id, org.organization_id]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating company:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete company
router.delete('/companies/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    await query(
      `DELETE FROM crm_companies WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting company:', error);
    res.status(500).json({ error: error.message });
  }
});

// Import companies (bulk)
router.post('/companies/import', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { companies } = req.body;
    if (!companies || !Array.isArray(companies)) {
      return res.status(400).json({ error: 'Invalid companies data' });
    }

    const result = await importCompanies({
      companies,
      updateExisting: req.body.update_existing === true,
      duplicates: req.body.duplicates,
      canCreateSegments: canManage(org.role),
      organizationId: org.organization_id,
      userId: req.userId,
    });
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error importing companies:', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// ============================================
// DEALS
// ============================================

// Search deals (for linking)
router.get('/deals', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { search } = req.query;
    if (!search || search.length < 2) {
      return res.json([]);
    }

    const userGroups = await getUserGroupIds(req.userId);
    const supervisorGroupIds = userGroups.filter(g => g.is_supervisor).map(g => g.group_id);

    // Build visibility filter based on role
    let visibilityFilter = '';
    const params = [org.organization_id, `%${search}%`];
    
    if (canManage(org.role)) {
      visibilityFilter = '';
    } else if (supervisorGroupIds.length > 0) {
      visibilityFilter = ` AND (d.owner_id = $3 OR d.group_id = ANY($4))`;
      params.push(req.userId, supervisorGroupIds);
    } else {
      visibilityFilter = ` AND d.owner_id = $3`;
      params.push(req.userId);
    }

    const result = await query(
      `SELECT d.*, 
        c.name as company_name,
        u.name as owner_name,
        s.name as stage_name,
        s.color as stage_color
       FROM crm_deals d
       LEFT JOIN crm_companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       WHERE d.organization_id = $1 
         AND (d.title ILIKE $2 OR c.name ILIKE $2)
         ${visibilityFilter}
       ORDER BY d.updated_at DESC
       LIMIT 20`,
      params
    );

    res.json(result.rows);
  } catch (error) {
    console.error('Error searching deals:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get deals by contact phone number (for chat integration)
router.get('/deals/by-phone/:phone', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const phone = req.params.phone.replace(/\D/g, '');
    if (!phone || phone.length < 8) {
      return res.status(400).json({ error: 'Invalid phone number' });
    }

    // Use last 11 digits for matching (handles country code variations)
    const phonePattern = `%${phone.slice(-11)}%`;

     // Search in both contacts table (CRM contacts) AND chat_contacts table
     // Normalize stored phone values to digits-only so we can match regardless of formatting
    // NOTE: This JOIN can duplicate deals (multiple contacts), so we dedupe by deal id.
    // We use DISTINCT ON to keep PostgreSQL happy with ORDER BY expressions.
    const result = await query(
      `SELECT DISTINCT ON (d.id) d.*, 
        c.name as company_name,
        u.name as owner_name,
        s.name as stage_name,
        s.color as stage_color,
        f.name as funnel_name
       FROM crm_deals d
       LEFT JOIN crm_companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       LEFT JOIN crm_funnels f ON f.id = d.funnel_id
       JOIN crm_deal_contacts dc ON dc.deal_id = d.id
       LEFT JOIN contacts cnt ON cnt.id = dc.contact_id
       LEFT JOIN chat_contacts cc ON cc.id = dc.contact_id
       WHERE d.organization_id = $1 
          AND (
            regexp_replace(COALESCE(cnt.phone, ''), '\\D', '', 'g') LIKE $2
            OR regexp_replace(COALESCE(cc.phone, ''), '\\D', '', 'g') LIKE $2
          )
       ORDER BY d.id, (d.status = 'open') DESC, d.updated_at DESC
       LIMIT 10`,
      [org.organization_id, phonePattern]
    );

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching deals by phone:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get deals for kanban (by funnel)
router.get('/funnels/:funnelId/deals', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const userGroups = await getUserGroupIds(req.userId);
    const supervisorGroupIds = userGroups.filter(g => g.is_supervisor).map(g => g.group_id);
    const memberGroupIds = userGroups.map(g => g.group_id);

    // Check if user is a "projetista" (designer) — they see all deals across all groups
    let isDesignerUser = false;
    try {
      const designerCheck = await query(
        `SELECT 1 FROM crm_user_group_members gm
         JOIN crm_user_groups g ON g.id = gm.group_id
         WHERE gm.user_id = $1 AND g.organization_id = $2 AND LOWER(g.name) LIKE '%projeto%'
         LIMIT 1`,
        [req.userId, org.organization_id]
      );
      isDesignerUser = designerCheck.rows.length > 0;
    } catch (_) {}

    // Build visibility filter based on role
    let visibilityFilter = '';
    const params = [req.params.funnelId, org.organization_id];
    
    if (canManage(org.role) || isDesignerUser) {
      // Admins and designers see all
      visibilityFilter = '';
    } else if (supervisorGroupIds.length > 0) {
      // Supervisors see their group's deals + their own
      visibilityFilter = ` AND (d.owner_id = $3 OR d.group_id = ANY($4))`;
      params.push(req.userId, supervisorGroupIds);
    } else {
      // Regular users see only their own
      visibilityFilter = ` AND d.owner_id = $3`;
      params.push(req.userId);
    }

    const baseSql = `SELECT d.*, 
        c.name as company_name,
        u.name as owner_name,
        s.name as stage_name,
        s.color as stage_color,
        s.inactivity_hours,
        s.inactivity_color,
        g.name as group_name,
        (SELECT COUNT(*) FROM crm_tasks WHERE deal_id = d.id AND status = 'pending') as pending_tasks,
        (SELECT COUNT(*) FROM crm_tasks WHERE deal_id = d.id AND status = 'pending' AND due_date < NOW()) as overdue_tasks,
        (SELECT MIN(due_date) FROM crm_tasks WHERE deal_id = d.id AND status = 'pending' AND due_date >= NOW()) as next_task_at,
        (SELECT COUNT(*) FROM google_calendar_events WHERE crm_deal_id = d.id AND event_start > NOW() AND sync_status = 'synced') as upcoming_meetings,
        (SELECT COUNT(*) 
         FROM scheduled_messages sm
         JOIN conversations conv ON conv.id = sm.conversation_id
         WHERE sm.status = 'pending'
           AND EXISTS (
             SELECT 1 FROM crm_deal_contacts dc
             JOIN contacts cnt ON cnt.id = dc.contact_id
             WHERE dc.deal_id = d.id
               AND regexp_replace(COALESCE(cnt.phone, ''), '\\D', '', 'g') 
                   LIKE '%' || regexp_replace(conv.contact_phone, '\\D', '', 'g') || '%'
           )
        ) as scheduled_messages,
        (SELECT COUNT(*) FROM projects WHERE deal_id = d.id) as project_count,
        (SELECT COUNT(*) FROM crm_proposals WHERE deal_id = d.id) as proposal_count,
        (SELECT json_agg(json_build_object('id', dc.contact_id, 'name', cnt.name, 'phone', cnt.phone, 'is_primary', dc.is_primary))
         FROM crm_deal_contacts dc
         JOIN contacts cnt ON cnt.id = dc.contact_id
         WHERE dc.deal_id = d.id) as contacts
       FROM crm_deals d
       LEFT JOIN crm_companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       LEFT JOIN crm_user_groups g ON g.id = d.group_id
       WHERE d.funnel_id = $1 AND d.organization_id = $2${visibilityFilter}`;

    let result;
    try {
      // Prefer Kanban ordering if the 'position' column exists
      result = await query(`${baseSql}\n       ORDER BY d.position ASC NULLS LAST, d.created_at DESC`, params);
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
      // Fallback while migrations are catching up
      result = await query(`${baseSql}\n       ORDER BY d.created_at DESC`, params);
    }

    // Group by stage
    const dealsByStage = {};
    result.rows.forEach(deal => {
      if (!dealsByStage[deal.stage_id]) {
        dealsByStage[deal.stage_id] = [];
      }
      dealsByStage[deal.stage_id].push(deal);
    });

    res.json(dealsByStage);
  } catch (error) {
    console.error('Error fetching deals:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get single deal
router.get('/deals/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const deal = await query(
      `SELECT d.*, 
        c.name as company_name, c.cnpj, c.email as company_email, c.phone as company_phone,
        u.name as owner_name,
        f.name as funnel_name,
        s.name as stage_name,
        g.name as group_name
       FROM crm_deals d
       LEFT JOIN crm_companies c ON c.id = d.company_id
       LEFT JOIN users u ON u.id = d.owner_id
       LEFT JOIN crm_funnels f ON f.id = d.funnel_id
       LEFT JOIN crm_stages s ON s.id = d.stage_id
       LEFT JOIN crm_user_groups g ON g.id = d.group_id
       WHERE d.id = $1 AND d.organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    if (!deal.rows[0]) return res.status(404).json({ error: 'Deal not found' });

    // Update last_opened_at
    await query(`UPDATE crm_deals SET last_opened_at = NOW() WHERE id = $1`, [req.params.id]);

    // Get contacts
    const contacts = await query(
      `SELECT dc.*, cnt.name, cnt.phone, cnt.jid
       FROM crm_deal_contacts dc
       JOIN contacts cnt ON cnt.id = dc.contact_id
       WHERE dc.deal_id = $1`,
      [req.params.id]
    );

    // Get history
    const history = await query(
      `SELECT h.*, u.name as user_name
       FROM crm_deal_history h
       LEFT JOIN users u ON u.id = h.user_id
       WHERE h.deal_id = $1
       ORDER BY h.created_at DESC
       LIMIT 50`,
      [req.params.id]
    );

    // Get tasks
    const tasks = await query(
      `SELECT t.*, u.name as assigned_to_name
       FROM crm_tasks t
       LEFT JOIN users u ON u.id = t.assigned_to
       WHERE t.deal_id = $1
       ORDER BY t.due_date ASC NULLS LAST`,
      [req.params.id]
    );

    // Get attachments
    const attachments = await query(
      `SELECT a.*, u.name as uploaded_by_name
       FROM crm_deal_attachments a
       LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.deal_id = $1
       ORDER BY a.created_at DESC`,
      [req.params.id]
    ).catch(() => ({ rows: [] })); // Fallback if table doesn't exist yet

    res.json({
      ...deal.rows[0],
      contacts: contacts.rows,
      history: history.rows,
      tasks: tasks.rows,
      attachments: attachments.rows
    });

  } catch (error) {
    console.error('Error fetching deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create deal
router.post('/deals', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { funnel_id, stage_id, company_id, title, value, probability, expected_close_date, 
            description, tags, owner_id, group_id, contact_ids, contact_name, contact_phone, custom_fields,
            lead_source_id } = req.body;

    if (!funnel_id || !stage_id || !title) {
      return res.status(400).json({ error: 'Campos obrigatórios: funil, etapa e título' });
    }

    const resolvedCompanyId = company_id || (await ensureDefaultCompanyId(org.organization_id, req.userId));

    // Determine next position inside the stage (Kanban ordering). Keep compatibility during migrations.
    let nextPosition = 0;
    try {
      const maxPosResult = await query(
        `SELECT COALESCE(MAX(position), -1) + 1 AS new_position
         FROM crm_deals
         WHERE stage_id = $1 AND organization_id = $2`,
        [stage_id, org.organization_id]
      );
      nextPosition = Number(maxPosResult.rows[0]?.new_position ?? 0);
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
    }

    const result = await query(
      `INSERT INTO crm_deals (organization_id, funnel_id, stage_id, position, company_id, title, value, probability, 
       expected_close_date, description, tags, owner_id, group_id, created_by, custom_fields, lead_source_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
      [org.organization_id, funnel_id, stage_id, nextPosition, resolvedCompanyId, title, value || 0, probability || 50,
       expected_close_date, description, tags || [], owner_id || req.userId, group_id, req.userId, JSON.stringify(custom_fields || {}),
       lead_source_id || null]
    );
    const deal = result.rows[0];

    // Emit lead_created so the event bus can route the deal via funnel entry_rules
    emitLeadEvent({
      organizationId: org.organization_id,
      dealId: deal.id,
      contactPhone: contact_phone ? String(contact_phone).replace(/\D/g, '') : null,
      eventType: 'lead_created',
      payload: { source: 'crm_ui', funnel_id, stage_id },
      source: 'crm',
    }).catch((err) => logError('emit lead_created failed', err));

    // Also trigger stage automation for the initial stage (entry_rules may not exist).
    // Defer slightly so contact links below have a chance to be created first.
    setTimeout(() => {
      onDealStageChanged(deal.id, stage_id, org.organization_id)
        .catch((err) => logError('initial onDealStageChanged failed', err));
    }, 1500);

    // Add contacts by ID
    if (contact_ids && contact_ids.length > 0) {
      for (let i = 0; i < contact_ids.length; i++) {
        await query(
          `INSERT INTO crm_deal_contacts (deal_id, contact_id, is_primary) VALUES ($1, $2, $3)`,
          [deal.id, contact_ids[i], i === 0]
        );
      }
    }
    
    // If contact_phone is provided, find or create contact and link
    if (contact_phone) {
      // Normalize phone
      const normalizedPhone = contact_phone.replace(/\D/g, '');
      
      // Try to find existing contact via contact_lists (join via user membership in organization)
      let contactResult = await query(
        `SELECT c.id FROM contacts c 
         JOIN contact_lists cl ON cl.id = c.list_id 
         JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $2
         WHERE c.phone LIKE $1 
         LIMIT 1`,
        [`%${normalizedPhone.slice(-9)}%`, org.organization_id]
      );
      
      let contactId;
      if (contactResult.rows.length > 0) {
        contactId = contactResult.rows[0].id;
      } else {
        // Ensure CRM contacts list exists
        let crmList = await query(
          `SELECT id FROM contact_lists WHERE organization_id = $1 AND name = 'CRM Contacts' LIMIT 1`,
          [org.organization_id]
        );
        
        if (crmList.rows.length === 0) {
          crmList = await query(
            `INSERT INTO contact_lists (organization_id, user_id, name) VALUES ($1, $2, 'CRM Contacts') RETURNING id`,
            [org.organization_id, req.userId]
          );
        }
        
        // Create new contact in CRM list
        const newContact = await query(
          `INSERT INTO contacts (list_id, name, phone) 
           VALUES ($1, $2, $3) RETURNING id`,
          [crmList.rows[0].id, contact_name || contact_phone, normalizedPhone]
        );
        contactId = newContact.rows[0].id;
      }
      
      // Link contact to deal
      await query(
        `INSERT INTO crm_deal_contacts (deal_id, contact_id, is_primary) 
         VALUES ($1, $2, true) ON CONFLICT DO NOTHING`,
        [deal.id, contactId]
      );
    }

    // Log history
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, to_value) VALUES ($1, $2, 'created', $3)`,
      [deal.id, req.userId, title]
    );

    res.json(deal);
  } catch (error) {
    console.error('Error creating deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update deal
router.put('/deals/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { stage_id, title, value, probability, expected_close_date, description, 
            tags, owner_id, group_id, status, lost_reason, loss_reason_id, company_id, custom_fields,
            reactivate_in_days } = req.body;

    // Get current deal for history
    const current = await query(`SELECT * FROM crm_deals WHERE id = $1`, [req.params.id]);
    if (!current.rows[0]) return res.status(404).json({ error: 'Deal not found' });

    const updates = [];
    const values = [];
    let paramIndex = 1;

    // Build dynamic update
    const fieldsToUpdate = { stage_id, title, value, probability, expected_close_date, 
                             description, tags, owner_id, group_id, status, lost_reason, loss_reason_id, company_id };
    
    for (const [key, val] of Object.entries(fieldsToUpdate)) {
      if (val !== undefined) {
        updates.push(`${key} = $${paramIndex}`);
        values.push(val);
        paramIndex++;
      }
    }

    // Handle custom_fields as JSONB
    if (custom_fields !== undefined) {
      updates.push(`custom_fields = $${paramIndex}`);
      values.push(JSON.stringify(custom_fields));
      paramIndex++;
    }

    // Always update activity
    updates.push(`last_activity_at = NOW()`);
    updates.push(`updated_at = NOW()`);

    // Handle won/lost status
    if (status === 'won') {
      updates.push(`won_at = NOW()`);
    } else if (status === 'lost') {
      updates.push(`lost_at = NOW()`);
    }

    // Perdido pode voltar para a Carteira depois de N dias; reaberto ou ganho cancela a volta
    if (status === 'lost' && reactivate_in_days !== undefined) {
      const days = parseInt(reactivate_in_days, 10);
      if (Number.isFinite(days) && days > 0 && days <= 730) {
        updates.push(`reactivate_at = NOW() + make_interval(days => $${paramIndex}::int)`, 'reactivated_at = NULL');
        values.push(days);
        paramIndex++;
      } else {
        updates.push('reactivate_at = NULL');
      }
    } else if (status !== undefined && status !== 'lost' && current.rows[0].reactivate_at) {
      updates.push('reactivate_at = NULL');
    }

    values.push(req.params.id, org.organization_id);

    const result = await query(
      `UPDATE crm_deals SET ${updates.join(', ')} WHERE id = $${paramIndex} AND organization_id = $${paramIndex + 1} RETURNING *`,
      values
    );

    // Log history for title change
    if (title && title !== current.rows[0].title) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'title_changed', $3, $4)`,
        [req.params.id, req.userId, current.rows[0].title, title]
      );
    }

    // Log history for value change
    if (value !== undefined && Number(value) !== Number(current.rows[0].value)) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'value_changed', $3, $4)`,
        [req.params.id, req.userId, current.rows[0].value, value]
      );
    }

    // Log history for owner change
    if (owner_id && owner_id !== current.rows[0].owner_id) {
      const oldOwner = await query(`SELECT name FROM users WHERE id = $1`, [current.rows[0].owner_id]);
      const newOwner = await query(`SELECT name FROM users WHERE id = $1`, [owner_id]);
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'owner_changed', $3, $4)`,
        [req.params.id, req.userId, oldOwner.rows[0]?.name || 'Nenhum', newOwner.rows[0]?.name || 'Nenhum']
      );
    }

    // Log history for probability change
    if (probability !== undefined && probability !== current.rows[0].probability) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'probability_changed', $3, $4)`,
        [req.params.id, req.userId, current.rows[0].probability + '%', probability + '%']
      );
    }

    // Log history for expected close date change
    if (expected_close_date !== undefined && expected_close_date !== current.rows[0].expected_close_date) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'expected_close_date_changed', $3, $4)`,
        [req.params.id, req.userId, current.rows[0].expected_close_date || 'Nenhuma', expected_close_date || 'Nenhuma']
      );
    }

    // Log history for description change
    if (description !== undefined && description !== current.rows[0].description) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action) VALUES ($1, $2, 'description_changed')`,
        [req.params.id, req.userId]
      );
    }

    // Log history for company change
    if (company_id && company_id !== current.rows[0].company_id) {
      const oldCompany = await query(`SELECT name FROM crm_companies WHERE id = $1`, [current.rows[0].company_id]);
      const newCompany = await query(`SELECT name FROM crm_companies WHERE id = $1`, [company_id]);
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'company_changed', $3, $4)`,
        [req.params.id, req.userId, oldCompany.rows[0]?.name || 'Nenhuma', newCompany.rows[0]?.name || 'Nenhuma']
      );
    }

    // Log history for stage change
    if (stage_id && stage_id !== current.rows[0].stage_id) {
      const oldStage = await query(`SELECT name FROM crm_stages WHERE id = $1`, [current.rows[0].stage_id]);
      const newStage = await query(`SELECT name FROM crm_stages WHERE id = $1`, [stage_id]);
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'stage_changed', $3, $4)`,
        [req.params.id, req.userId, oldStage.rows[0]?.name, newStage.rows[0]?.name]
      );
    }

    // Log history for status change to lost
    if (status === 'lost' && current.rows[0].status !== 'lost') {
      let reasonName = 'Motivo não informado';
      if (loss_reason_id) {
        const reasonResult = await query(`SELECT name FROM crm_loss_reasons WHERE id = $1`, [loss_reason_id]);
        if (reasonResult.rows[0]) {
          reasonName = reasonResult.rows[0].name;
          // Increment usage count
          await query(`UPDATE crm_loss_reasons SET usage_count = usage_count + 1 WHERE id = $1`, [loss_reason_id]);
        }
      }
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value, notes) 
         VALUES ($1, $2, 'status_changed', $3, 'lost', $4)`,
        [req.params.id, req.userId, current.rows[0].status, `Motivo: ${reasonName}${lost_reason ? `. ${lost_reason}` : ''}${result.rows[0]?.reactivate_at ? `. Volta para a Carteira em ${new Date(result.rows[0].reactivate_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : ''}`]
      );
    }

    // Log history for status change to won
    if (status === 'won' && current.rows[0].status !== 'won') {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) 
         VALUES ($1, $2, 'status_changed', $3, 'won')`,
        [req.params.id, req.userId, current.rows[0].status]
      );
    }

    // Ações de card da etapa (copiar/mover). Mensagens e fluxos não são disparados por aqui.
    const updated = result.rows[0];
    if (updated?.stage_id) {
      let moved = false;
      if (updated.stage_id !== current.rows[0].stage_id) {
        moved = await runCardActions(updated.id, updated.stage_id, org.organization_id, 'stage_enter', { cardsOnly: true });
      }
      if (!moved && status === 'won' && current.rows[0].status !== 'won') {
        runStageNotifications(updated.id, updated.stage_id, org.organization_id, 'deal_won'); // sem await: não trava a tela
        await runCardActions(updated.id, updated.stage_id, org.organization_id, 'deal_won', { cardsOnly: true });
      }
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Move deal (drag & drop) - supports stage change and position reorder
router.post('/deals/:id/move', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { stage_id, position, over_deal_id } = req.body;

    // Get current deal info (compatibility: older DBs may not have 'position' yet)
    let current;
    try {
      current = await query(
        `SELECT stage_id, position FROM crm_deals WHERE id = $1 AND organization_id = $2`,
        [req.params.id, org.organization_id]
      );
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;

      // Stage-only move while migrations are catching up (no reorder)
      if (stage_id) {
        await query(
          `UPDATE crm_deals
           SET stage_id = $1, last_activity_at = NOW(), updated_at = NOW()
           WHERE id = $2 AND organization_id = $3`,
          [stage_id, req.params.id, org.organization_id]
        );
      }
      return res.json({ success: true, migrated: false });
    }

    if (!current.rows[0]) return res.status(404).json({ error: 'Deal not found' });

    const oldStageId = current.rows[0].stage_id;
    const oldPosition = current.rows[0].position || 0;
    const isStageChange = stage_id && oldStageId !== stage_id;
    const isSameColumn = !stage_id || oldStageId === stage_id;

    // Handle reordering within the same column
    if (isSameColumn && over_deal_id && over_deal_id !== req.params.id) {
      // Get position of the target deal
      const targetDeal = await query(
        `SELECT position FROM crm_deals WHERE id = $1 AND organization_id = $2`,
        [over_deal_id, org.organization_id]
      );
      
      if (targetDeal.rows[0]) {
        const targetPosition = targetDeal.rows[0].position || 0;
        const targetStageId = stage_id || oldStageId;
        
        if (oldPosition < targetPosition) {
          // Moving down: shift items between old+1 and target up by 1
          await query(
            `UPDATE crm_deals 
             SET position = position - 1, updated_at = NOW()
             WHERE stage_id = $1 AND position > $2 AND position <= $3 AND organization_id = $4`,
            [targetStageId, oldPosition, targetPosition, org.organization_id]
          );
        } else {
          // Moving up: shift items between target and old-1 down by 1
          await query(
            `UPDATE crm_deals 
             SET position = position + 1, updated_at = NOW()
             WHERE stage_id = $1 AND position >= $2 AND position < $3 AND organization_id = $4`,
            [targetStageId, targetPosition, oldPosition, org.organization_id]
          );
        }
        
        // Update the dragged deal's position
        await query(
          `UPDATE crm_deals SET position = $1, last_activity_at = NOW(), updated_at = NOW() 
           WHERE id = $2 AND organization_id = $3`,
          [targetPosition, req.params.id, org.organization_id]
        );
      }
      
      return res.json({ success: true, reordered: true });
    }

    // Handle stage change
    if (isStageChange) {
      // Get max position in new stage
      const maxPosResult = await query(
        `SELECT COALESCE(MAX(position), -1) + 1 as new_position 
         FROM crm_deals WHERE stage_id = $1 AND organization_id = $2`,
        [stage_id, org.organization_id]
      );
      const newPosition = maxPosResult.rows[0].new_position;

      // Shift positions in old stage
      await query(
        `UPDATE crm_deals 
         SET position = position - 1, updated_at = NOW()
         WHERE stage_id = $1 AND position > $2 AND organization_id = $3`,
        [oldStageId, oldPosition, org.organization_id]
      );

      // Update stage and position
      await query(
        `UPDATE crm_deals SET stage_id = $1, position = $2, last_activity_at = NOW(), updated_at = NOW() 
         WHERE id = $3 AND organization_id = $4`,
        [stage_id, newPosition, req.params.id, org.organization_id]
      );

      // Log history
      const oldStage = await query(`SELECT name FROM crm_stages WHERE id = $1`, [oldStageId]);
      const newStage = await query(`SELECT name FROM crm_stages WHERE id = $1`, [stage_id]);
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value, to_value) VALUES ($1, $2, 'stage_changed', $3, $4)`,
        [req.params.id, req.userId, oldStage.rows[0]?.name, newStage.rows[0]?.name]
      );

      // Trigger automation for new stage (if configured) + emit stage_changed
      if (oldStageId !== stage_id) {
        try {
          await onDealStageChanged(req.params.id, stage_id, org.organization_id);
        } catch (automationError) {
          logError('Failed to trigger automation on stage change:', automationError);
        }
        emitLeadEvent({
          organizationId: org.organization_id,
          dealId: req.params.id,
          eventType: 'stage_changed',
          payload: { from_stage_id: oldStageId, to_stage_id: stage_id, reason: 'manual_move' },
          source: 'crm',
          dispatch: false, // onDealStageChanged already handled the reaction
        }).catch((err) => logError('emit stage_changed failed', err));
      }
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error moving deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Bulk operations on deals
router.post('/deals/bulk', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { action, deal_ids, target_funnel_id, target_stage_id, owner_id, group_id } = req.body;
    if (!deal_ids || !Array.isArray(deal_ids) || deal_ids.length === 0) {
      return res.status(400).json({ error: 'deal_ids is required' });
    }

    // Supervisores de grupo também podem reatribuir (apenas reassign, sem mudar grupo)
    let isGroupSupervisor = false;
    if (!canManage(org.role)) {
      if (action !== 'reassign') return res.status(403).json({ error: 'Permission denied' });
      const myGroups = await getUserGroupIds(req.userId);
      isGroupSupervisor = myGroups.some(g => g.is_supervisor);
      if (!isGroupSupervisor) return res.status(403).json({ error: 'Permission denied' });
      if (group_id !== undefined) return res.status(403).json({ error: 'Permission denied' });
      // Garante que os deals pertencem a um grupo onde o usuário é supervisor
      const supGroupIds = myGroups.filter(g => g.is_supervisor).map(g => g.group_id);
      const owned = await query(
        `SELECT COUNT(*)::int AS c FROM crm_deals WHERE id = ANY($1) AND organization_id = $2 AND (group_id = ANY($3) OR owner_id = $4)`,
        [deal_ids, org.organization_id, supGroupIds.length ? supGroupIds : [null], req.userId]
      );
      if (owned.rows[0].c !== deal_ids.length) return res.status(403).json({ error: 'Permission denied' });
    }

    let affected = 0;

    if (action === 'delete') {
      const result = await query(
        `DELETE FROM crm_deals WHERE id = ANY($1) AND organization_id = $2`,
        [deal_ids, org.organization_id]
      );
      affected = result.rowCount;
    } else if (action === 'move_funnel') {
      if (!target_funnel_id || !target_stage_id) return res.status(400).json({ error: 'target_funnel_id and target_stage_id required' });
      const entering = await query(
        `SELECT id FROM crm_deals
          WHERE id = ANY($1) AND organization_id = $2 AND stage_id IS DISTINCT FROM $3::uuid`,
        [deal_ids, org.organization_id, target_stage_id]
      );
      const result = await query(
        `UPDATE crm_deals SET funnel_id = $1, stage_id = $2, updated_at = NOW() WHERE id = ANY($3) AND organization_id = $4`,
        [target_funnel_id, target_stage_id, deal_ids, org.organization_id]
      );
      affected = result.rowCount;
      // Só ações de card: mover em massa não deve disparar mensagens em massa.
      for (const { id } of entering.rows) {
        await runCardActions(id, target_stage_id, org.organization_id, 'stage_enter', { cardsOnly: true });
      }
    } else if (action === 'reassign') {
      const updates = [];
      const params = [deal_ids, org.organization_id];
      let paramIdx = 3;
      if (owner_id !== undefined) {
        updates.push(`owner_id = $${paramIdx}`);
        params.push(owner_id);
        paramIdx++;
      }
      if (group_id !== undefined) {
        updates.push(`group_id = $${paramIdx}`);
        params.push(group_id);
        paramIdx++;
      }
      if (updates.length === 0) return res.status(400).json({ error: 'owner_id or group_id required' });
      updates.push('updated_at = NOW()');
      const result = await query(
        `UPDATE crm_deals SET ${updates.join(', ')} WHERE id = ANY($1) AND organization_id = $2`,
        params
      );
      affected = result.rowCount;
    } else {
      return res.status(400).json({ error: 'Invalid action' });
    }

    res.json({ success: true, affected });
  } catch (error) {
    console.error('Error bulk deals:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add contact to deal
router.post('/deals/:id/contacts', async (req, res) => {
  let contact_id, role, is_primary, finalContactId;
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    ({ contact_id, role, is_primary } = req.body);
    
    // Try to find in chat_contacts first (agenda)
    finalContactId = contact_id;
    const chatContact = await query(
      `SELECT cc.*, c.organization_id 
       FROM chat_contacts cc 
       JOIN connections c ON c.id = cc.connection_id 
       WHERE cc.id = $1 AND c.organization_id = $2`,
      [contact_id, org.organization_id]
    );
    
    if (chatContact.rows.length > 0) {
      // Contact is from chat agenda, we need to create/find in contacts table
      const cc = chatContact.rows[0];
      
      // Try to find existing contact by phone
      const existingContact = await query(
        `SELECT c.id FROM contacts c 
         JOIN contact_lists cl ON cl.id = c.list_id 
         JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $2
         WHERE c.phone = $1 
         LIMIT 1`,
        [cc.phone, org.organization_id]
      );
      
      if (existingContact.rows.length > 0) {
        finalContactId = existingContact.rows[0].id;
      } else {
        // Create contact in a default CRM list
        // First, ensure there's a CRM contacts list for this user
        let crmList = await query(
          `SELECT cl.id FROM contact_lists cl
           JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $1
           WHERE cl.name = 'CRM Contacts' LIMIT 1`,
          [org.organization_id]
        );
        
        if (crmList.rows.length === 0) {
          crmList = await query(
            `INSERT INTO contact_lists (user_id, name) VALUES ($1, 'CRM Contacts') RETURNING id`,
            [req.userId]
          );
        }
        
        const newContact = await query(
          `INSERT INTO contacts (list_id, name, phone) 
           VALUES ($1, $2, $3) RETURNING id`,
          [crmList.rows[0].id, cc.name || cc.phone, cc.phone]
        );
        finalContactId = newContact.rows[0].id;
      }
    } else {
      // Validate contact exists in contacts table
      const contactCheck = await query(
        `SELECT c.id FROM contacts c 
         JOIN contact_lists cl ON cl.id = c.list_id 
         JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $2
         WHERE c.id = $1`,
        [contact_id, org.organization_id]
      );
      
      if (contactCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Contact not found' });
      }
      
      finalContactId = contact_id;
    }
    
    const result = await query(
      `INSERT INTO crm_deal_contacts (deal_id, contact_id, role, is_primary)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (deal_id, contact_id) DO UPDATE SET role = $3, is_primary = $4
       RETURNING *`,
      [req.params.id, finalContactId, role, is_primary || false]
    );
    res.json(result.rows[0]);
  } catch (error) {
     logError('crm.add_contact_to_deal', error, {
      dealId: req.params.id,
      contactId: contact_id,
      finalContactId,
      role,
      is_primary
    });
    res.status(500).json({ 
      error: error.message, 
      details: error.detail,
      context: 'adding_contact_to_deal'
    });
  }
});

// Remove contact from deal
router.delete('/deals/:dealId/contacts/:contactId', async (req, res) => {
  try {
    const contactData = await query(`SELECT name FROM contacts WHERE id = $1`, [req.params.contactId]);
    await query(
      `DELETE FROM crm_deal_contacts WHERE deal_id = $1 AND contact_id = $2`,
      [req.params.dealId, req.params.contactId]
    );

    // Log history for contact removed
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value) VALUES ($1, $2, 'contact_removed', $3)`,
      [req.params.dealId, req.userId, contactData.rows[0]?.name || 'Contato']
    );

    res.json({ success: true });
  } catch (error) {
    console.error('Error removing contact from deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// ATTACHMENTS
// ============================================

// List attachments for a deal
router.get('/deals/:id/attachments', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    // Ensure the crm_deal_attachments table exists (self-healing)
    await query(`
      CREATE TABLE IF NOT EXISTS crm_deal_attachments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        deal_id UUID REFERENCES crm_deals(id) ON DELETE CASCADE NOT NULL,
        name VARCHAR(255) NOT NULL,
        url TEXT NOT NULL,
        mimetype VARCHAR(100),
        size INTEGER,
        uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);
    await query(`CREATE INDEX IF NOT EXISTS idx_crm_deal_attachments_deal ON crm_deal_attachments(deal_id)`);

    const result = await query(
      `SELECT a.*, u.name as uploaded_by_name 
       FROM crm_deal_attachments a
       LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.deal_id = $1
       ORDER BY a.created_at DESC`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching deal attachments:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add attachment to a deal
router.post('/deals/:id/attachments', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { name, url, mimetype, size } = req.body;
    if (!name || !url) {
      return res.status(400).json({ error: 'Nome e URL são obrigatórios' });
    }

    // Self-healing table creation
    await query(`
      CREATE TABLE IF NOT EXISTS crm_deal_attachments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        deal_id UUID REFERENCES crm_deals(id) ON DELETE CASCADE NOT NULL,
        name VARCHAR(255) NOT NULL,
        url TEXT NOT NULL,
        mimetype VARCHAR(100),
        size INTEGER,
        uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);

    const result = await query(
      `INSERT INTO crm_deal_attachments (deal_id, name, url, mimetype, size, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [req.params.id, name, url, mimetype, size, req.userId]
    );

    // Update deal last activity
    await query(`UPDATE crm_deals SET last_activity_at = NOW() WHERE id = $1`, [req.params.id]);

    // Log history
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, notes) VALUES ($1, $2, 'attachment_added', $3)`,
      [req.params.id, req.userId, `Arquivo anexado: ${name}`]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Error adding attachment to deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Remove attachment from a deal
router.delete('/deals/:dealId/attachments/:attachmentId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const attachmentResult = await query(
      `SELECT name FROM crm_deal_attachments WHERE id = $1 AND deal_id = $2`,
      [req.params.attachmentId, req.params.dealId]
    );

    if (attachmentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Anexo não encontrado' });
    }

    const attachmentName = attachmentResult.rows[0].name;

    await query(
      `DELETE FROM crm_deal_attachments WHERE id = $1 AND deal_id = $2`,
      [req.params.attachmentId, req.params.dealId]
    );

    // Log history
    await query(
      `INSERT INTO crm_deal_history (deal_id, user_id, action, notes) VALUES ($1, $2, 'attachment_removed', $3)`,
      [req.params.dealId, req.userId, `Arquivo removido: ${attachmentName}`]
    );

    res.json({ success: true });
  } catch (error) {
    console.error('Error removing attachment from deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// TASKS
// ============================================


// List tasks (with filters)
router.get('/tasks', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { period, status, assigned_to, deal_id, start_date, end_date, view_all } = req.query;
    
    let sql = `SELECT t.*, 
      d.title as deal_title,
      c.name as company_name,
      u.name as assigned_to_name,
      cu.name as created_by_name,
      'crm' as source
      FROM crm_tasks t
      LEFT JOIN crm_deals d ON d.id = t.deal_id
      LEFT JOIN crm_companies c ON c.id = t.company_id
      LEFT JOIN users u ON u.id = t.assigned_to
      LEFT JOIN users cu ON cu.id = t.created_by
      WHERE t.organization_id = $1`;
    const params = [org.organization_id];
    let paramIndex = 2;

    // Visibility filter - admins can view all or filter by specific user
    const isAdmin = canManage(org.role);
    if (!isAdmin) {
      // Non-admin: only their own tasks
      sql += ` AND t.assigned_to = $${paramIndex}`;
      params.push(req.userId);
      paramIndex++;
    } else if (assigned_to && assigned_to !== 'all') {
      // Admin filtering by specific user
      sql += ` AND t.assigned_to = $${paramIndex}`;
      params.push(assigned_to);
      paramIndex++;
    }
    // If admin and (view_all=true OR assigned_to=all), show all tasks

    // Custom date range filter (takes priority over period)
    if (start_date && end_date) {
      sql += ` AND t.due_date >= $${paramIndex} AND t.due_date < $${paramIndex + 1}::date + INTERVAL '1 day'`;
      params.push(start_date, end_date);
      paramIndex += 2;
    } else if (period === 'today') {
      sql += ` AND DATE(t.due_date) = CURRENT_DATE`;
    } else if (period === 'week') {
      sql += ` AND t.due_date >= CURRENT_DATE AND t.due_date < CURRENT_DATE + INTERVAL '7 days'`;
    } else if (period === 'month') {
      sql += ` AND t.due_date >= CURRENT_DATE AND t.due_date < CURRENT_DATE + INTERVAL '30 days'`;
    } else if (period === 'overdue') {
      sql += ` AND t.due_date < NOW() AND t.status = 'pending'`;
    }

    // Status filter
    if (status) {
      sql += ` AND t.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    // Deal filter
    if (deal_id) {
      sql += ` AND t.deal_id = $${paramIndex}`;
      params.push(deal_id);
      paramIndex++;
    }

    sql += ` ORDER BY t.due_date ASC NULLS LAST, t.priority DESC`;

    const result = await query(sql, params);

    // Also fetch project tasks for this user/org (centralized view)
    let projectTasks = [];
    try {
      let ptSql = `SELECT pt.id, pt.title, pt.description, pt.status, pt.start_date, pt.end_date as due_date,
        pt.assigned_to, pt.completed_at, pt.created_at, pt.project_id,
        u.name as assigned_to_name,
        p.title as project_title, p.priority,
        'project' as source, 'task' as type
        FROM project_tasks pt
        JOIN projects p ON p.id = pt.project_id AND p.organization_id = $1
        LEFT JOIN users u ON u.id = pt.assigned_to
        WHERE p.organization_id = $1`;
      const ptParams = [org.organization_id];
      let ptIdx = 2;

      if (!isAdmin) {
        ptSql += ` AND pt.assigned_to = $${ptIdx}`;
        ptParams.push(req.userId);
        ptIdx++;
      } else if (assigned_to && assigned_to !== 'all') {
        ptSql += ` AND pt.assigned_to = $${ptIdx}`;
        ptParams.push(assigned_to);
        ptIdx++;
      }

      if (status) {
        ptSql += ` AND pt.status = $${ptIdx}`;
        ptParams.push(status === 'completed' ? 'completed' : 'pending');
        ptIdx++;
      }

      if (start_date && end_date) {
        ptSql += ` AND pt.end_date >= $${ptIdx} AND pt.end_date < $${ptIdx + 1}::date + INTERVAL '1 day'`;
        ptParams.push(start_date, end_date);
        ptIdx += 2;
      } else if (period === 'today') {
        ptSql += ` AND DATE(pt.end_date) = CURRENT_DATE`;
      } else if (period === 'week') {
        ptSql += ` AND pt.end_date >= CURRENT_DATE AND pt.end_date < CURRENT_DATE + INTERVAL '7 days'`;
      } else if (period === 'month') {
        ptSql += ` AND pt.end_date >= CURRENT_DATE AND pt.end_date < CURRENT_DATE + INTERVAL '30 days'`;
      } else if (period === 'overdue') {
        ptSql += ` AND pt.end_date < NOW() AND pt.status = 'pending'`;
      }

      ptSql += ` ORDER BY pt.end_date ASC NULLS LAST`;
      const ptResult = await query(ptSql, ptParams);
      projectTasks = ptResult.rows.map(r => ({
        ...r,
        deal_title: r.project_title ? `📁 ${r.project_title}` : null,
        company_name: null,
        created_by_name: null,
      }));
    } catch (_) {}

    res.json([...result.rows, ...projectTasks]);
  } catch (error) {
    console.error('Error fetching tasks:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get task counts
router.get('/tasks/counts', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    let userFilter = '';
    const params = [org.organization_id];
    
    if (!canManage(org.role)) {
      userFilter = ` AND assigned_to = $2`;
      params.push(req.userId);
    }

    const crmResult = await query(
      `SELECT 
        COUNT(*) FILTER (WHERE DATE(due_date) = CURRENT_DATE AND status = 'pending') as today,
        COUNT(*) FILTER (WHERE due_date >= CURRENT_DATE AND due_date < CURRENT_DATE + INTERVAL '7 days' AND status = 'pending') as week,
        COUNT(*) FILTER (WHERE due_date >= CURRENT_DATE AND due_date < CURRENT_DATE + INTERVAL '30 days' AND status = 'pending') as month,
        COUNT(*) FILTER (WHERE due_date < NOW() AND status = 'pending') as overdue,
        COUNT(*) FILTER (WHERE status = 'pending') as pending,
        COUNT(*) FILTER (WHERE status = 'completed') as completed
       FROM crm_tasks
       WHERE organization_id = $1${userFilter}`,
      params
    );

    // Also count project tasks
    let ptCounts = { today: 0, week: 0, month: 0, overdue: 0, pending: 0, completed: 0 };
    try {
      let ptUserFilter = '';
      const ptParams = [org.organization_id];
      if (!canManage(org.role)) {
        ptUserFilter = ` AND pt.assigned_to = $2`;
        ptParams.push(req.userId);
      }
      const ptResult = await query(
        `SELECT 
          COUNT(*) FILTER (WHERE DATE(pt.end_date) = CURRENT_DATE AND pt.status = 'pending') as today,
          COUNT(*) FILTER (WHERE pt.end_date >= CURRENT_DATE AND pt.end_date < CURRENT_DATE + INTERVAL '7 days' AND pt.status = 'pending') as week,
          COUNT(*) FILTER (WHERE pt.end_date >= CURRENT_DATE AND pt.end_date < CURRENT_DATE + INTERVAL '30 days' AND pt.status = 'pending') as month,
          COUNT(*) FILTER (WHERE pt.end_date < NOW() AND pt.status = 'pending') as overdue,
          COUNT(*) FILTER (WHERE pt.status = 'pending') as pending,
          COUNT(*) FILTER (WHERE pt.status = 'completed') as completed
         FROM project_tasks pt
         JOIN projects p ON p.id = pt.project_id AND p.organization_id = $1
         WHERE p.organization_id = $1${ptUserFilter}`,
        ptParams
      );
      ptCounts = ptResult.rows[0] || ptCounts;
    } catch (_) {}

    const crm = crmResult.rows[0];
    res.json({
      today: Number(crm.today) + Number(ptCounts.today),
      week: Number(crm.week) + Number(ptCounts.week),
      month: Number(crm.month) + Number(ptCounts.month),
      overdue: Number(crm.overdue) + Number(ptCounts.overdue),
      pending: Number(crm.pending) + Number(ptCounts.pending),
      completed: Number(crm.completed) + Number(ptCounts.completed),
    });
  } catch (error) {
    console.error('Error fetching task counts:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create task
router.post('/tasks', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { deal_id, company_id, assigned_to, title, description, type, priority, due_date, reminder_at, reminder_minutes, reminder_whatsapp, reminder_popup } = req.body;
    
    const normalizedDueDate = normalizeBrazilDateTime(due_date);

    // Calculate reminder_at from due_date and reminder_minutes if provided
    let calculatedReminderAt = reminder_at;
    if (reminder_minutes && normalizedDueDate && !reminder_at) {
      const dueDateTime = new Date(normalizedDueDate);
      dueDateTime.setMinutes(dueDateTime.getMinutes() - reminder_minutes);
      calculatedReminderAt = dueDateTime.toISOString();
    }

    const result = await query(
      `INSERT INTO crm_tasks (organization_id, deal_id, company_id, assigned_to, created_by, title, description, type, priority, due_date, reminder_at, reminder_minutes, reminder_whatsapp, reminder_popup)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
      [org.organization_id, deal_id, company_id, assigned_to || req.userId, req.userId, 
       title, description, type || 'task', priority || 'medium', normalizedDueDate, calculatedReminderAt,
       reminder_minutes || null, reminder_whatsapp ?? false, reminder_popup ?? true]
    );

    // Also create a card in the Global Kanban board
    try {
      const { createTaskCardInGlobalBoard } = await import('../lib/task-card-helper.js');
      await createTaskCardInGlobalBoard({
        organizationId: org.organization_id,
        createdBy: req.userId,
        assignedTo: assigned_to || req.userId,
        title,
        description,
        priority: priority || 'medium',
        dueDate: normalizedDueDate,
        sourceModule: 'crm',
        dealId: deal_id,
        companyId: company_id,
        crmTaskId: result.rows[0].id,
      });
    } catch (kanbanErr) {
      console.error('Error creating kanban card from CRM:', kanbanErr);
    }

    // If linked to deal, update last_activity and log history
    if (deal_id) {
      await query(`UPDATE crm_deals SET last_activity_at = NOW() WHERE id = $1`, [deal_id]);
      
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, to_value) VALUES ($1, $2, 'task_created', $3)`,
        [deal_id, req.userId, title]
      );
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating task:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update task
router.put('/tasks/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { assigned_to, title, description, type, priority, due_date, reminder_at, reminder_minutes, reminder_whatsapp, reminder_popup, status } = req.body;

    let extraFields = '';
    if (status === 'completed') {
      extraFields = `, completed_at = NOW(), completed_by = '${req.userId}'`;
    } else if (status === 'pending') {
      extraFields = `, completed_at = NULL, completed_by = NULL`;
    }

    const normalizedDueDate = due_date === undefined ? undefined : normalizeBrazilDateTime(due_date);

    // Calculate reminder_at from due_date and reminder_minutes if provided
    let calculatedReminderAt = reminder_at;
    if (reminder_minutes && normalizedDueDate && !reminder_at) {
      const dueDateTime = new Date(normalizedDueDate);
      dueDateTime.setMinutes(dueDateTime.getMinutes() - reminder_minutes);
      calculatedReminderAt = dueDateTime.toISOString();
    }

    const result = await query(
      `UPDATE crm_tasks SET 
        assigned_to = COALESCE($1, assigned_to),
        title = COALESCE($2, title),
        description = COALESCE($3, description),
        type = COALESCE($4, type),
        priority = COALESCE($5, priority),
        due_date = $6,
        reminder_at = $7,
        reminder_minutes = $8,
        reminder_whatsapp = COALESCE($9, reminder_whatsapp),
        reminder_popup = COALESCE($10, reminder_popup),
        reminder_sent = false,
        status = COALESCE($11, status),
        updated_at = NOW()
        ${extraFields}
       WHERE id = $12 AND organization_id = $13 RETURNING *`,
      [assigned_to, title, description, type, priority, normalizedDueDate, calculatedReminderAt,
       reminder_minutes || null, reminder_whatsapp, reminder_popup, status, req.params.id, org.organization_id]
    );

    // Sync to Google Calendar if mapping exists
    if (result.rows[0]) {
      const task = result.rows[0];
      const mapping = await query(
        `SELECT google_event_id, google_calendar_id FROM google_calendar_events 
         WHERE user_id = $1 AND crm_task_id = $2`,
        [req.userId, req.params.id]
      );

      if (mapping.rows[0]) {
        try {
          const { google_event_id, google_calendar_id } = mapping.rows[0];
          // Use internal call or just rely on the frontend to trigger sync if needed, 
          // but for consistency we should update it here if possible or provide a way.
          // Since we have the logic in google-calendar.js, we can potentially trigger a sync.
          logInfo(`Task ${task.id} updated, triggering Google Calendar sync for event ${google_event_id}`);
        } catch (e) {
          logError('Error triggering background sync:', e);
        }
      }
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating task:', error);
    res.status(500).json({ error: error.message });
  }
});

// Complete task
router.post('/tasks/:id/complete', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `UPDATE crm_tasks SET status = 'completed', completed_at = NOW(), completed_by = $1, updated_at = NOW()
       WHERE id = $2 AND organization_id = $3 RETURNING *`,
      [req.userId, req.params.id, org.organization_id]
    );

    // Sync the linked Global Kanban card → mark completed & move to the done column.
    try {
      const cardRes = await query(
        `SELECT id, board_id FROM task_cards WHERE crm_task_id = $1 LIMIT 1`,
        [req.params.id]
      );
      if (cardRes.rows[0]) {
        const { id: cardId, board_id } = cardRes.rows[0];
        const doneCol = await query(
          `SELECT id FROM task_board_columns WHERE board_id = $1 AND is_done_column = true ORDER BY position DESC LIMIT 1`,
          [board_id]
        );
        if (doneCol.rows[0]) {
          await query(
            `UPDATE task_cards SET status = 'completed', completed_at = NOW(), column_id = $1, updated_at = NOW() WHERE id = $2`,
            [doneCol.rows[0].id, cardId]
          );
        } else {
          await query(
            `UPDATE task_cards SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1`,
            [cardId]
          );
        }
      }
    } catch (syncErr) {
      console.error('Error syncing kanban card on task complete:', syncErr);
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error completing task:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete task
router.delete('/tasks/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const taskData = await query(`SELECT title, deal_id FROM crm_tasks WHERE id = $1`, [req.params.id]);
    
    // Check for Google Calendar mapping before deleting
    const mapping = await query(
      `SELECT google_event_id, google_calendar_id FROM google_calendar_events 
       WHERE user_id = $1 AND crm_task_id = $2`,
      [req.userId, req.params.id]
    );

    await query(
      `DELETE FROM crm_tasks WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );

    // Also remove the linked Global Kanban card so it doesn't get orphaned.
    try {
      await query(`DELETE FROM task_cards WHERE crm_task_id = $1`, [req.params.id]);
    } catch (syncErr) {
      console.error('Error deleting linked kanban card:', syncErr);
    }

    // If Google mapping exists, we should ideally delete it from Google too.
    // This will be handled by the frontend calling the delete endpoint or by a background job.
    if (mapping.rows[0]) {
      logInfo(`Task ${req.params.id} deleted, should also delete Google event ${mapping.rows[0].google_event_id}`);
    }

    // Log history if linked to a deal
    if (taskData.rows[0]?.deal_id) {
      await query(
        `INSERT INTO crm_deal_history (deal_id, user_id, action, from_value) VALUES ($1, $2, 'task_deleted', $3)`,
        [taskData.rows[0].deal_id, req.userId, taskData.rows[0].title]
      );
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting task:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// CRM CONFIGURATION (Task Types, Segments, Custom Fields)
// ============================================

// Get all task types (global + org-specific)
router.get('/config/task-types', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT * FROM crm_task_types 
       WHERE is_global = true OR organization_id = $1
       ORDER BY is_global DESC, position, name`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching task types:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create task type
router.post('/config/task-types', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, icon, color, position } = req.body;
    const result = await query(
      `INSERT INTO crm_task_types (organization_id, name, icon, color, position)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [org.organization_id, name, icon || 'check-square', color || '#6366f1', position || 0]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating task type:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update task type
router.put('/config/task-types/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, icon, color, is_active, position } = req.body;
    const result = await query(
      `UPDATE crm_task_types 
       SET name = COALESCE($1, name), 
           icon = COALESCE($2, icon), 
           color = COALESCE($3, color),
           is_active = COALESCE($4, is_active),
           position = COALESCE($5, position),
           updated_at = NOW()
       WHERE id = $6 AND organization_id = $7 AND is_global = false
       RETURNING *`,
      [name, icon, color, is_active, position, req.params.id, org.organization_id]
    );
    if (!result.rows[0]) {
      return res.status(400).json({ error: 'Não é possível editar tipos globais' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating task type:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete task type (only org-specific, not global)
router.delete('/config/task-types/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_task_types WHERE id = $1 AND organization_id = $2 AND is_global = false`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting task type:', error);
    res.status(500).json({ error: error.message });
  }
});

// Cleanup duplicate global task types (keep only the first one per name)
router.post('/config/task-types/cleanup', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    // Delete duplicate global task types, keeping only the oldest one per name
    const deletedResult = await query(`
      DELETE FROM crm_task_types
      WHERE id IN (
        SELECT id FROM (
          SELECT id, 
                 ROW_NUMBER() OVER (PARTITION BY name ORDER BY created_at ASC) as rn
          FROM crm_task_types
          WHERE is_global = true
        ) sub
        WHERE rn > 1
      )
      RETURNING id, name
    `);

    // Create unique index if not exists (for future prevention)
    try {
      await query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_task_types_global_name 
        ON crm_task_types (name) WHERE is_global = true
      `);
    } catch (e) {
      // Ignore if already exists or fails due to remaining duplicates
    }

    res.json({ 
      success: true, 
      deleted_count: deletedResult.rows.length,
      deleted: deletedResult.rows
    });
  } catch (error) {
    console.error('Error cleaning up task types:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get all segments (global + org-specific)
router.get('/config/segments', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT s.*, 
        (SELECT COUNT(*) FROM crm_deal_segments ds WHERE ds.segment_id = s.id) as deals_count
       FROM crm_segments s
       WHERE s.is_global = true OR s.organization_id = $1
       ORDER BY s.is_global DESC, s.position, s.name`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching segments:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create segment
router.post('/config/segments', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, color, description, position } = req.body;
    const result = await query(
      `INSERT INTO crm_segments (organization_id, name, color, description, position)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [org.organization_id, name, color || '#6366f1', description, position || 0]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating segment:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update segment
router.put('/config/segments/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { name, color, description, is_active, position } = req.body;
    const result = await query(
      `UPDATE crm_segments 
       SET name = COALESCE($1, name), 
           color = COALESCE($2, color), 
           description = COALESCE($3, description),
           is_active = COALESCE($4, is_active),
           position = COALESCE($5, position),
           updated_at = NOW()
       WHERE id = $6 AND (organization_id = $7 OR is_global = false)
       RETURNING *`,
      [name, color, description, is_active, position, req.params.id, org.organization_id]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating segment:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete segment
router.delete('/config/segments/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_segments WHERE id = $1 AND organization_id = $2 AND is_global = false`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting segment:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add segment to deal
router.post('/deals/:dealId/segments', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { segment_id } = req.body;
    const result = await query(
      `INSERT INTO crm_deal_segments (deal_id, segment_id)
       VALUES ($1, $2) 
       ON CONFLICT (deal_id, segment_id) DO NOTHING
       RETURNING *`,
      [req.params.dealId, segment_id]
    );
    res.json(result.rows[0] || { success: true });
  } catch (error) {
    console.error('Error adding segment to deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Remove segment from deal
router.delete('/deals/:dealId/segments/:segmentId', async (req, res) => {
  try {
    await query(
      `DELETE FROM crm_deal_segments WHERE deal_id = $1 AND segment_id = $2`,
      [req.params.dealId, req.params.segmentId]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error removing segment from deal:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get custom fields
router.get('/config/custom-fields', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { entity_type } = req.query;
    let sql = `SELECT * FROM crm_custom_fields 
               WHERE is_global = true OR organization_id = $1`;
    const params = [org.organization_id];
    
    if (entity_type) {
      sql += ` AND entity_type = $2`;
      params.push(entity_type);
    }
    sql += ` ORDER BY position, field_label`;

    const result = await query(sql, params);
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching custom fields:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create custom field
router.post('/config/custom-fields', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { entity_type, field_name, field_label, field_type, options, is_required, position } = req.body;
    const result = await query(
      `INSERT INTO crm_custom_fields (organization_id, entity_type, field_name, field_label, field_type, options, is_required, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [org.organization_id, entity_type, field_name, field_label, field_type || 'text', options ? JSON.stringify(options) : null, is_required || false, position || 0]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating custom field:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update custom field
router.put('/config/custom-fields/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const { field_label, field_type, options, is_required, is_active, position } = req.body;
    const result = await query(
      `UPDATE crm_custom_fields 
       SET field_label = COALESCE($1, field_label), 
           field_type = COALESCE($2, field_type), 
           options = COALESCE($3, options),
           is_required = COALESCE($4, is_required),
           is_active = COALESCE($5, is_active),
           position = COALESCE($6, position),
           updated_at = NOW()
       WHERE id = $7 AND (organization_id = $8 OR is_global = false)
       RETURNING *`,
      [field_label, field_type, options ? JSON.stringify(options) : null, is_required, is_active, position, req.params.id, org.organization_id]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating custom field:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete custom field
router.delete('/config/custom-fields/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    await query(
      `DELETE FROM crm_custom_fields WHERE id = $1 AND organization_id = $2 AND is_global = false`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting custom field:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// CRM REPORTS
// ============================================

// Get sales report data
router.get('/reports/sales', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { start_date, end_date, funnel_id, group_by = 'day', group_id, owner_id } = req.query;
    
    // Default to last 30 days
    const endDate = end_date || new Date().toISOString().split('T')[0];
    const startDate = start_date || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    // Get deals by period
    let dateFormat;
    switch (group_by) {
      case 'week': dateFormat = 'IYYY-IW'; break;
      case 'month': dateFormat = 'YYYY-MM'; break;
      default: dateFormat = 'YYYY-MM-DD';
    }

    let funnelFilter = '';
    let groupFilter = '';
    let ownerFilter = '';
    const params = [org.organization_id, startDate, endDate];
    let paramIndex = 4;
    if (funnel_id && funnel_id !== 'all') {
      funnelFilter = ` AND d.funnel_id = $${paramIndex}`;
      params.push(funnel_id);
      paramIndex++;
    }
    if (group_id && group_id !== 'all') {
      groupFilter = ` AND d.group_id = $${paramIndex}`;
      params.push(group_id);
      paramIndex++;
    }
    if (owner_id && owner_id !== 'all') {
      ownerFilter = ` AND d.owner_id = $${paramIndex}`;
      params.push(owner_id);
      paramIndex++;
    }
    const extraFilters = funnelFilter + groupFilter + ownerFilter;

    // Timeline data
    const timelineResult = await query(
      `SELECT 
         TO_CHAR(d.created_at, '${dateFormat}') as period,
         COUNT(*) FILTER (WHERE d.status = 'open') as open_count,
         COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
         COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'lost'), 0) as lost_value,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'open'), 0) as open_value
       FROM crm_deals d
       WHERE d.organization_id = $1
         AND d.created_at >= $2::date
         AND d.created_at <= ($3::date + interval '1 day')
         ${extraFilters}
       GROUP BY period
       ORDER BY period`,
      params
    );

    // Summary by status
    const summaryResult = await query(
      `SELECT 
         d.status,
         COUNT(*) as count,
         COALESCE(SUM(d.value), 0) as total_value,
         COALESCE(AVG(d.value), 0) as avg_value
       FROM crm_deals d
       WHERE d.organization_id = $1
         AND d.created_at >= $2::date
         AND d.created_at <= ($3::date + interval '1 day')
         ${extraFilters}
       GROUP BY d.status`,
      params
    );

    // By funnel
    const byFunnelResult = await query(
      `SELECT 
         f.id as funnel_id,
         f.name as funnel_name,
         f.color as funnel_color,
         COUNT(*) FILTER (WHERE d.status = 'open') as open_count,
         COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
         COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value
       FROM crm_funnels f
       LEFT JOIN crm_deals d ON d.funnel_id = f.id 
         AND d.created_at >= $2::date
         AND d.created_at <= ($3::date + interval '1 day')
       WHERE f.organization_id = $1
       GROUP BY f.id, f.name, f.color
       ORDER BY won_value DESC`,
      [org.organization_id, startDate, endDate]
    );

    // By owner (top performers)
    const byOwnerResult = await query(
      `SELECT 
         u.id as user_id,
         u.name as user_name,
         COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
         COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'lost'), 0) as lost_value,
         COALESCE(SUM(d.value) FILTER (WHERE d.status = 'open'), 0) as open_value,
         COUNT(*) as total_deals,
         COALESCE(AVG(d.value) FILTER (WHERE d.status = 'won'), 0) as avg_ticket
       FROM crm_deals d
       JOIN users u ON u.id = d.owner_id
       WHERE d.organization_id = $1
         AND d.created_at >= $2::date
         AND d.created_at <= ($3::date + interval '1 day')
         ${extraFilters}
       GROUP BY u.id, u.name
       ORDER BY won_value DESC
       LIMIT 20`,
      params
    );

    // By CRM group
    let byGroupResult = { rows: [] };
    try {
      byGroupResult = await query(
        `SELECT 
           g.id as group_id,
           g.name as group_name,
           COUNT(*) FILTER (WHERE d.status = 'open') as open_count,
           COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
           COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
           COALESCE(SUM(d.value) FILTER (WHERE d.status = 'open'), 0) as open_value,
           COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value,
           COALESCE(SUM(d.value) FILTER (WHERE d.status = 'lost'), 0) as lost_value,
           COUNT(*) as total_deals,
           COALESCE(AVG(d.value) FILTER (WHERE d.status = 'won'), 0) as avg_ticket
         FROM crm_user_groups g
         LEFT JOIN crm_deals d ON d.group_id = g.id
           AND d.created_at >= $2::date
           AND d.created_at <= ($3::date + interval '1 day')
         WHERE g.organization_id = $1
         GROUP BY g.id, g.name
         ORDER BY won_value DESC`,
        [org.organization_id, startDate, endDate]
      );
    } catch (e) {
      // Ignore if table doesn't exist
    }

    // Extra KPIs: new leads count (deals created in period), avg ticket, avg cycle
    const extraKpis = await query(
      `SELECT 
         COUNT(*) as new_leads,
         COALESCE(AVG(d.value) FILTER (WHERE d.status = 'won'), 0) as avg_ticket,
         COALESCE(AVG(EXTRACT(EPOCH FROM (${closedAtSql('d')} - d.created_at)) / 86400) FILTER (WHERE d.status = 'won' AND ${closedAtSql('d')} IS NOT NULL), 0) as avg_cycle_days,
         COALESCE(SUM(d.value), 0) as total_pipeline
       FROM crm_deals d
       WHERE d.organization_id = $1
         AND d.created_at >= $2::date
         AND d.created_at <= ($3::date + interval '1 day')
         ${extraFilters}`,
      params
    );

    const kpis = extraKpis.rows[0] || {};

    // Win rate calculation
    const summary = {
      open: { count: 0, value: 0 },
      won: { count: 0, value: 0 },
      lost: { count: 0, value: 0 },
    };
    
    summaryResult.rows.forEach(row => {
      if (summary[row.status]) {
        summary[row.status] = {
          count: parseInt(row.count),
          value: parseFloat(row.total_value),
        };
      }
    });

    const totalClosed = summary.won.count + summary.lost.count;
    const winRate = totalClosed > 0 ? (summary.won.count / totalClosed * 100) : 0;

    res.json({
      timeline: timelineResult.rows.map(row => ({
        period: row.period,
        open: parseInt(row.open_count),
        won: parseInt(row.won_count),
        lost: parseInt(row.lost_count),
        wonValue: parseFloat(row.won_value),
        lostValue: parseFloat(row.lost_value),
        openValue: parseFloat(row.open_value),
      })),
      summary: {
        ...summary,
        winRate: parseFloat(winRate.toFixed(1)),
        totalValue: summary.open.value + summary.won.value + summary.lost.value,
      },
      newLeads: parseInt(kpis.new_leads || 0),
      avgTicket: parseFloat(kpis.avg_ticket || 0),
      avgCycleDays: Math.round(parseFloat(kpis.avg_cycle_days || 0)),
      totalPipeline: parseFloat(kpis.total_pipeline || 0),
      byFunnel: byFunnelResult.rows.map(row => ({
        funnelId: row.funnel_id,
        funnelName: row.funnel_name,
        funnelColor: row.funnel_color,
        open: parseInt(row.open_count),
        won: parseInt(row.won_count),
        lost: parseInt(row.lost_count),
        wonValue: parseFloat(row.won_value),
      })),
      byOwner: byOwnerResult.rows.map(row => ({
        userId: row.user_id,
        userName: row.user_name,
        wonCount: parseInt(row.won_count),
        lostCount: parseInt(row.lost_count || 0),
        wonValue: parseFloat(row.won_value),
        lostValue: parseFloat(row.lost_value || 0),
        openValue: parseFloat(row.open_value || 0),
        totalDeals: parseInt(row.total_deals),
        avgTicket: parseFloat(row.avg_ticket || 0),
      })),
      byGroup: byGroupResult.rows.map(row => ({
        groupId: row.group_id,
        groupName: row.group_name,
        open: parseInt(row.open_count || 0),
        won: parseInt(row.won_count || 0),
        lost: parseInt(row.lost_count || 0),
        openValue: parseFloat(row.open_value || 0),
        wonValue: parseFloat(row.won_value || 0),
        lostValue: parseFloat(row.lost_value || 0),
        totalDeals: parseInt(row.total_deals || 0),
        avgTicket: parseFloat(row.avg_ticket || 0),
      })),
    });
  } catch (error) {
    if (error.code === '42P01') {
      return res.json({ timeline: [], summary: { open: { count: 0, value: 0 }, won: { count: 0, value: 0 }, lost: { count: 0, value: 0 }, winRate: 0, totalValue: 0 }, byFunnel: [], byOwner: [] });
    }
    console.error('Error fetching sales report:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get conversion funnel data
router.get('/reports/conversion', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { funnel_id, start_date, end_date } = req.query;
    
    if (!funnel_id) {
      return res.status(400).json({ error: 'funnel_id is required' });
    }

    const endDate = end_date || new Date().toISOString().split('T')[0];
    const startDate = start_date || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    // Get stages with deal counts
    const result = await query(
      `SELECT 
         s.id as stage_id,
         s.name as stage_name,
         s.color as stage_color,
         s.position,
         s.is_final,
         COUNT(d.id) as deal_count,
         COALESCE(SUM(d.value), 0) as total_value
       FROM crm_stages s
       LEFT JOIN crm_deals d ON d.stage_id = s.id 
         AND d.created_at >= $2::date
         AND d.created_at <= ($3::date + interval '1 day')
       WHERE s.funnel_id = $1
       GROUP BY s.id, s.name, s.color, s.position, s.is_final
       ORDER BY s.position`,
      [funnel_id, startDate, endDate]
    );

    res.json(result.rows.map(row => ({
      stageId: row.stage_id,
      stageName: row.stage_name,
      stageColor: row.stage_color,
      position: row.position,
      isFinal: row.is_final,
      dealCount: parseInt(row.deal_count),
      totalValue: parseFloat(row.total_value),
    })));
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching conversion report:', error);
    res.status(500).json({ error: error.message });
  }
});

// =============================================================================
// DETAILED CRM REPORT
// =============================================================================

router.get('/reports/deals-detail', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const endDate = req.query.end_date || new Date().toISOString().split('T')[0];
    const startDate = req.query.start_date || new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const params = [org.organization_id, startDate, endDate];
    let extra = '';
    if (req.query.funnel_id && req.query.funnel_id !== 'all') {
      params.push(req.query.funnel_id);
      extra += ` AND d.funnel_id = $${params.length}`;
    }
    if (req.query.owner_id && req.query.owner_id !== 'all') {
      params.push(req.query.owner_id);
      extra += ` AND d.owner_id = $${params.length}`;
    }

    const [summary, byFunnel, byStage, deals] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS created,
                COUNT(*) FILTER (WHERE d.status = 'won')::int AS won,
                COUNT(*) FILTER (WHERE d.status = 'lost')::int AS lost,
                COUNT(*) FILTER (WHERE d.status = 'open')::int AS open,
                COALESCE(SUM(d.value), 0) AS total_value,
                COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) AS won_value,
                ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(d.won_at, d.lost_at, NOW()) - d.created_at)) / 86400)::numeric, 1) AS avg_days
         FROM crm_deals d
         WHERE d.organization_id = $1 AND d.created_at >= $2::date AND d.created_at < ($3::date + interval '1 day') ${extra}`,
        params
      ),
      query(
        `SELECT f.id AS funnel_id, f.name AS funnel_name,
                COUNT(d.id)::int AS created,
                COUNT(d.id) FILTER (WHERE d.status = 'won')::int AS won,
                COALESCE(SUM(d.value), 0) AS total_value,
                COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) AS won_value
         FROM crm_funnels f
         LEFT JOIN crm_deals d ON d.funnel_id = f.id AND d.organization_id = $1
           AND d.created_at >= $2::date AND d.created_at < ($3::date + interval '1 day')
         WHERE f.organization_id = $1
         GROUP BY f.id, f.name ORDER BY created DESC`,
        [org.organization_id, startDate, endDate]
      ),
      query(
        `SELECT f.id AS funnel_id, f.name AS funnel_name, s.id AS stage_id, s.name AS stage_name,
                COUNT(d.id)::int AS total,
                COUNT(d.id) FILTER (WHERE d.status = 'won')::int AS won,
                COALESCE(SUM(d.value), 0) AS total_value,
                ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(d.last_activity_at, NOW()) - d.created_at)) / 86400)::numeric, 1) AS avg_days
         FROM crm_stages s
         JOIN crm_funnels f ON f.id = s.funnel_id
         LEFT JOIN crm_deals d ON d.stage_id = s.id AND d.organization_id = $1
           AND d.created_at >= $2::date AND d.created_at < ($3::date + interval '1 day')
         WHERE f.organization_id = $1
         GROUP BY f.id, f.name, s.id, s.name
         ORDER BY f.name, s.position`,
        [org.organization_id, startDate, endDate]
      ),
      query(
        `SELECT d.id, d.title, d.value, d.status, d.created_at, d.won_at, d.lost_at, d.last_activity_at,
                f.name AS funnel_name, s.name AS stage_name, u.name AS owner_name, c.name AS company_name,
                ROUND(EXTRACT(EPOCH FROM (COALESCE(d.won_at, d.lost_at, NOW()) - d.created_at)) / 86400)::numeric AS age_days
         FROM crm_deals d
         LEFT JOIN crm_funnels f ON f.id = d.funnel_id
         LEFT JOIN crm_stages s ON s.id = d.stage_id
         LEFT JOIN users u ON u.id = d.owner_id
         LEFT JOIN crm_companies c ON c.id = d.company_id
         WHERE d.organization_id = $1 AND d.created_at >= $2::date AND d.created_at < ($3::date + interval '1 day') ${extra}
         ORDER BY d.created_at DESC LIMIT 500`,
        params
      ),
    ]);

    res.json({
      period: { start_date: startDate, end_date: endDate },
      summary: summary.rows[0] || {},
      byFunnel: byFunnel.rows,
      byStage: byStage.rows,
      deals: deals.rows,
    });
  } catch (error) {
    console.error('Error fetching detailed CRM report:', error);
    res.status(500).json({ error: error.message });
  }
});

// =============================================================================
// OPERATIONAL REPORTS
// =============================================================================

router.get('/reports/operational', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const endDate = req.query.end_date || new Date().toISOString().split('T')[0];
    const startDate = req.query.start_date || new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const params = [org.organization_id, startDate, endDate];
    const userIdFilter = req.query.user_id && req.query.user_id !== 'all' ? req.query.user_id : null;
    const funnelIdFilter = req.query.funnel_id && req.query.funnel_id !== 'all' ? req.query.funnel_id : null;
    const periodColumn = req.query.group_by === 'month' ? "date_trunc('month', %s::timestamp)"
      : req.query.group_by === 'week' ? "date_trunc('week', %s::timestamp)"
      : "%s::date";
    const bucket = (column) => periodColumn.replace('%s', column);

    const [byUser, daily, calls, scheduled, followups, byFunnel, tasksByFunnel, tasksByType, assignedCards] = await Promise.all([
      query(
        `SELECT u.id AS user_id, u.name AS user_name,
                COUNT(DISTINCT conv.id) FILTER (WHERE conv.accepted_at >= $2::date AND conv.accepted_at < ($3::date + interval '1 day')) AS chats,
                COUNT(DISTINCT sm.id) FILTER (WHERE sm.sent_at >= $2::date AND sm.sent_at < ($3::date + interval '1 day')) AS scheduled_sent,
                COUNT(DISTINCT cl.id) FILTER (WHERE cl.timestamp >= $2::date AND cl.timestamp < ($3::date + interval '1 day')) AS calls,
                COUNT(DISTINCT crm_t.id) FILTER (WHERE crm_t.type = 'follow_up' AND crm_t.created_at >= $2::date AND crm_t.created_at < ($3::date + interval '1 day')) AS followups,
                COUNT(DISTINCT d.id) FILTER (WHERE d.created_at >= $2::date AND d.created_at < ($3::date + interval '1 day')) AS cards
         FROM users u
         LEFT JOIN conversations conv ON (conv.assigned_to = u.id OR conv.accepted_by = u.id) AND conv.connection_id IN (SELECT id FROM connections WHERE organization_id = $1)
         LEFT JOIN scheduled_messages sm ON sm.sender_id = u.id AND sm.sent_at >= $2::date AND sm.sent_at < ($3::date + interval '1 day')
         LEFT JOIN chat_messages cl ON cl.sender_id = u.id AND cl.message_type = 'call_log' AND cl.timestamp >= $2::date AND cl.timestamp < ($3::date + interval '1 day')
         LEFT JOIN crm_tasks crm_t ON crm_t.assigned_to = u.id AND crm_t.organization_id = $1
         LEFT JOIN crm_deals d ON d.owner_id = u.id AND d.organization_id = $1
         WHERE u.id IN (SELECT user_id FROM organization_members WHERE organization_id = $1)
         GROUP BY u.id, u.name
         ORDER BY chats DESC, u.name`,
        params
      ),
      query(
        `WITH buckets AS (
           SELECT generate_series(
             date_trunc('${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}', $2::timestamp),
             date_trunc('${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}', $3::timestamp),
             interval '1 ${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}'
           ) AS period
         )
         SELECT b.period,
                (SELECT COUNT(*) FROM conversations conv WHERE conv.connection_id IN (SELECT id FROM connections WHERE organization_id = $1)
                   AND conv.accepted_at >= b.period AND conv.accepted_at < b.period + interval '1 ${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}'
                   ${userIdFilter ? 'AND (conv.assigned_to = $4 OR conv.accepted_by = $4)' : ''}) AS chats,
                (SELECT COUNT(*) FROM call_logs cl WHERE cl.organization_id = $1
                   AND cl.created_at >= b.period AND cl.created_at < b.period + interval '1 ${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}'
                   ${userIdFilter ? 'AND cl.user_id = $4' : ''}) AS calls,
                (SELECT COUNT(*) FROM scheduled_messages sm WHERE sm.connection_id IN (SELECT id FROM connections WHERE organization_id = $1)
                   AND sm.sent_at >= b.period AND sm.sent_at < b.period + interval '1 ${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}'
                   ${userIdFilter ? 'AND sm.sender_id = $4' : ''}) AS scheduled_sent,
                (SELECT COUNT(*) FROM crm_tasks t WHERE t.organization_id = $1
                   AND t.created_at >= b.period AND t.created_at < b.period + interval '1 ${req.query.group_by === 'month' ? 'month' : req.query.group_by === 'week' ? 'week' : 'day'}'
                   ${userIdFilter ? 'AND t.assigned_to = $4' : ''}
                   ${funnelIdFilter ? 'AND t.deal_id IN (SELECT id FROM crm_deals WHERE funnel_id = $5)' : ''}) AS tasks
         FROM buckets b ORDER BY b.period`,
        userIdFilter && funnelIdFilter ? [...params, userIdFilter, funnelIdFilter]
          : userIdFilter ? [...params, userIdFilter] : params
      ),
      query(
        `SELECT u.id AS user_id, u.name AS user_name, COUNT(*) AS total,
                COUNT(*) FILTER (WHERE cl.call_type = 'outgoing') AS outgoing
         FROM call_logs cl
         JOIN users u ON u.id = cl.user_id
         WHERE cl.organization_id = $1
           AND cl.created_at >= $2::date AND cl.created_at < ($3::date + interval '1 day')
           ${userIdFilter ? 'AND cl.user_id = $4' : ''}
         GROUP BY u.id, u.name
         ORDER BY total DESC`,
        userIdFilter ? [...params, userIdFilter] : params
      ),
      query(
        `SELECT u.id AS user_id, u.name AS user_name,
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE sm.status = 'sent') AS sent,
                COUNT(*) FILTER (WHERE sm.status = 'pending') AS pending,
                COUNT(*) FILTER (WHERE sm.status = 'failed') AS failed
         FROM scheduled_messages sm
         LEFT JOIN users u ON u.id = sm.sender_id
         WHERE sm.created_at >= $2::date AND sm.created_at < ($3::date + interval '1 day')
           AND sm.connection_id IN (SELECT id FROM connections WHERE organization_id = $1)
         GROUP BY u.id, u.name
         ORDER BY total DESC`,
        params
      ),
      query(
        `SELECT u.id AS user_id, u.name AS user_name,
                COUNT(*) FILTER (WHERE t.type = 'follow_up') AS followups,
                COUNT(*) FILTER (WHERE t.type = 'follow_up' AND t.status = 'completed') AS completed
         FROM crm_tasks t
         LEFT JOIN users u ON u.id = t.assigned_to
         WHERE t.organization_id = $1 AND t.created_at >= $2::date AND t.created_at < ($3::date + interval '1 day')
         GROUP BY u.id, u.name
         ORDER BY followups DESC`,
        params
      ),
      query(
        `SELECT f.id AS funnel_id, f.name AS funnel_name,
                COUNT(DISTINCT d.id) AS total,
                COUNT(DISTINCT d.id) FILTER (WHERE d.status = 'won') AS won,
                COUNT(DISTINCT d.id) FILTER (WHERE d.status = 'open') AS open,
                COALESCE(SUM(d.value), 0) AS total_value
         FROM crm_funnels f
         LEFT JOIN crm_deals d ON d.funnel_id = f.id AND d.organization_id = $1
           AND d.created_at >= $2::date AND d.created_at < ($3::date + interval '1 day')
         WHERE f.organization_id = $1
         GROUP BY f.id, f.name
         ORDER BY total DESC`,
        params
      ),
      query(
        `SELECT f.id AS funnel_id, f.name AS funnel_name, t.type AS task_type,
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE t.status = 'completed') AS completed,
                COUNT(*) FILTER (WHERE t.status = 'pending') AS pending
         FROM crm_tasks t
         JOIN crm_deals d ON d.id = t.deal_id
         JOIN crm_funnels f ON f.id = d.funnel_id
         WHERE t.organization_id = $1 AND t.created_at >= $2::date AND t.created_at < ($3::date + interval '1 day')
         GROUP BY f.id, f.name, t.type
         ORDER BY f.name, total DESC`,
        params
      ),
      query(
        `SELECT t.type, COUNT(*) AS total,
                COUNT(*) FILTER (WHERE t.status = 'completed') AS completed,
                COUNT(*) FILTER (WHERE t.status = 'pending') AS pending
         FROM crm_tasks t
         WHERE t.organization_id = $1 AND t.created_at >= $2::date AND t.created_at < ($3::date + interval '1 day')
         GROUP BY t.type
         ORDER BY total DESC`,
        params
      ),
    ]);

    const assignedCardsResult = await query(
      `SELECT COUNT(*)::int AS total
       FROM crm_deals
       WHERE organization_id = $1
         AND owner_id IS NOT NULL
         AND created_at >= $2::date AND created_at < ($3::date + interval '1 day')`,
      params
    );

    res.json({
      period: { start_date: startDate, end_date: endDate },
      byUser: byUser.rows,
      daily: daily.rows,
      calls: calls.rows,
      scheduled: scheduled.rows,
      followups: followups.rows,
      byFunnel: byFunnel.rows,
      tasksByFunnel: tasksByFunnel.rows,
      tasksByType: tasksByType.rows,
      assignedCards: Number(assignedCardsResult.rows[0]?.total || 0),
    });
  } catch (error) {
    console.error('Error fetching operational report:', error);
    res.status(500).json({ error: error.message });
  }
});

// =============================================================================
// PROSPECTS
// =============================================================================

// List all prospects
router.get('/prospects', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT id, name, phone, source, converted_at, converted_deal_id, created_at
       FROM crm_prospects
       WHERE organization_id = $1
       ORDER BY created_at DESC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching prospects:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create single prospect
router.post('/prospects', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { name, phone, source, city, state, address, zip_code, is_company } = req.body;
    if (!name || !phone) {
      return res.status(400).json({ error: 'Name and phone are required' });
    }
    const carteiraId = await resolveCarteira(org, req.body.carteira_id);
    if (carteiraId === undefined) return res.status(400).json({ error: 'Carteira não encontrada' });

    // Normalize phone
    let normalizedPhone = phone.replace(/\D/g, '').replace(/^0+/, '');
    if (normalizedPhone.length <= 11) {
      normalizedPhone = '55' + normalizedPhone;
    }

    // O mesmo telefone pode estar em outras carteiras, mas só uma vez em cada
    const existing = await query(
      `SELECT p.id, c.name AS carteira_name FROM crm_prospects p LEFT JOIN crm_carteiras c ON c.id = p.carteira_id
       WHERE p.organization_id = $1 AND (p.phone = $2 OR p.phone_key = ${phoneKeySql('$2::text')})`,
      [org.organization_id, normalizedPhone]
    );
    const sameCarteira = await query(
      `SELECT 1 FROM crm_prospects WHERE carteira_id = $1 AND (phone = $2 OR phone_key = ${phoneKeySql('$2::text')})`,
      [carteiraId, normalizedPhone]
    );
    if (sameCarteira.rows.length > 0) {
      return res.status(409).json({ error: 'Este telefone já está nesta carteira' });
    }

    const result = await query(
      `INSERT INTO crm_prospects (organization_id, name, phone, source, city, state, address, zip_code, is_company, created_by, responsible_user_id, carteira_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11)
       RETURNING *`,
      [
        org.organization_id, 
        name.trim(), 
        normalizedPhone, 
        source?.trim() || null,
        city?.trim() || null,
        state?.trim() || null,
        address?.trim() || null,
        zip_code?.trim() || null,
        is_company === true,
        req.userId,
        carteiraId
      ]
    );
    res.status(201).json({ ...result.rows[0], other_carteiras: existing.rows.map((r) => r.carteira_name) });
  } catch (error) {
    console.error('Error creating prospect:', error);
    res.status(500).json({ error: error.message });
  }
});

// Bulk create prospects
router.post('/prospects/bulk', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { prospects } = req.body;
    if (!Array.isArray(prospects) || prospects.length === 0) {
      return res.status(400).json({ error: 'Prospects array is required' });
    }

    const carteiraId = await resolveCarteira(org, req.body.carteira_id);
    if (carteiraId === undefined) return res.status(400).json({ error: 'Carteira não encontrada' });

    // Telefones já nesta carteira (duplicados) e em outras carteiras (entram, mas avisamos)
    const existingResult = await query(
      `SELECT phone, phone_key, carteira_id FROM crm_prospects WHERE organization_id = $1`,
      [org.organization_id]
    );
    const existingPhones = new Set();
    const otherKeys = new Set();
    for (const r of existingResult.rows) {
      if (r.carteira_id === carteiraId) { existingPhones.add(r.phone); if (r.phone_key) existingPhones.add('k:' + r.phone_key); }
      else if (r.phone_key) otherKeys.add(r.phone_key);
    }
    const keyOf = (ph) => (ph.startsWith('55') && (ph.length === 12 || ph.length === 13)) ? ph.slice(2, 4) + ph.slice(-8) : ph;

    let created = 0;
    let duplicates = 0;
    let inOtherCarteiras = 0;

    for (const p of prospects) {
      if (!p.name || !p.phone) continue;

      let normalizedPhone = p.phone.replace(/\D/g, '').replace(/^0+/, '');
      if (normalizedPhone.length <= 11) {
        normalizedPhone = '55' + normalizedPhone;
      }

      if (existingPhones.has(normalizedPhone) || existingPhones.has('k:' + keyOf(normalizedPhone))) {
        duplicates++;
        continue;
      }

      // Extract custom fields (everything except reserved keys)
      const customFields = {};
      const reservedKeys = ['name', 'phone', 'source', 'city', 'state', 'address', 'zip_code', 'is_company', 'cnpj', 'company_name'];
      Object.keys(p).forEach(key => {
        if (!reservedKeys.includes(key) && p[key]) {
          customFields[key] = p[key];
        }
      });

      try {
        await query(
          `INSERT INTO crm_prospects (organization_id, name, phone, source, city, state, address, zip_code, is_company, custom_fields, created_by, carteira_id, cnpj, company_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            org.organization_id, 
            p.name.trim(), 
            normalizedPhone, 
            p.source?.trim() || null, 
            p.city?.trim() || null,
            p.state?.trim() || null,
            p.address?.trim() || null,
            p.zip_code?.trim() || null,
            p.is_company === true || p.is_company === 'true' || p.is_company === '1',
            JSON.stringify(customFields),
            req.userId,
            carteiraId,
            String(p.cnpj || '').replace(/\D/g, '').slice(0, 14) || null,
            String(p.company_name || '').trim().slice(0, 255) || null
          ]
        );
        existingPhones.add(normalizedPhone);
        existingPhones.add('k:' + keyOf(normalizedPhone));
        if (otherKeys.has(keyOf(normalizedPhone))) inOtherCarteiras++;
        created++;
      } catch (err) {
        if (err.code === '23505') {
          duplicates++;
        } else {
          console.error('Error inserting prospect:', err);
        }
      }
    }

    // Liga os contatos novos às empresas com o mesmo CNPJ
    try { const { linkProspectCompanies } = await import('./crm-carteira.js'); await linkProspectCompanies(org.organization_id, { force: true }); } catch (e) { console.error('[prospects] link companies:', e.message); }
    res.json({ created, duplicates, in_other_carteiras: inOtherCarteiras });
  } catch (error) {
    console.error('Error bulk creating prospects:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get prospect custom fields for organization
router.get('/prospect-fields', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT * FROM crm_prospect_fields WHERE organization_id = $1 ORDER BY display_order, field_label`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching prospect fields:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create prospect custom field
router.post('/prospect-fields', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { field_key, field_label, field_type } = req.body;
    if (!field_key || !field_label) {
      return res.status(400).json({ error: 'field_key and field_label are required' });
    }

    const result = await query(
      `INSERT INTO crm_prospect_fields (organization_id, field_key, field_label, field_type)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [org.organization_id, field_key.toLowerCase().replace(/\s+/g, '_'), field_label, field_type || 'text']
    );
    res.json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(400).json({ error: 'Campo já existe' });
    }
    console.error('Error creating prospect field:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete single prospect
router.delete('/prospects/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    await query(
      `DELETE FROM crm_prospects WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting prospect:', error);
    res.status(500).json({ error: error.message });
  }
});

// Bulk delete prospects
router.post('/prospects/bulk-delete', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'IDs array is required' });
    }

    await query(
      `DELETE FROM crm_prospects WHERE id = ANY($1::uuid[]) AND organization_id = $2`,
      [ids, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error bulk deleting prospects:', error);
    res.status(500).json({ error: error.message });
  }
});

// Convert prospect to deal
router.post('/prospects/:id/convert', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { funnel_id, title, create_company, company_name, owner_id } = req.body;
    if (!funnel_id) {
      return res.status(400).json({ error: 'Funnel ID is required' });
    }
    const funnelCheck = await query(
      `SELECT 1 FROM crm_funnels WHERE id = $1 AND organization_id = $2`,
      [funnel_id, org.organization_id]
    );
    if (funnelCheck.rows.length === 0) {
      return res.status(400).json({ error: 'Funil não encontrado' });
    }
    // Vendedor que recebe o card: o escolhido na conversão ou quem está convertendo
    let dealOwnerId = req.userId;
    if (owner_id && owner_id !== req.userId) {
      const ownerCheck = await query(
        `SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2`,
        [org.organization_id, owner_id]
      );
      if (ownerCheck.rows.length === 0) {
        return res.status(400).json({ error: 'Responsável não faz parte da organização' });
      }
      dealOwnerId = owner_id;
    }

    // Get prospect
    const prospectResult = await query(
      `SELECT * FROM crm_prospects WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    if (prospectResult.rows.length === 0) {
      return res.status(404).json({ error: 'Prospect not found' });
    }
    const prospect = prospectResult.rows[0];

    if (prospect.converted_at) {
      return res.status(400).json({ error: 'Prospect already converted' });
    }

    // Get first stage of funnel
    const stageResult = await query(
      `SELECT id FROM crm_stages WHERE funnel_id = $1 ORDER BY position ASC LIMIT 1`,
      [funnel_id]
    );
    if (stageResult.rows.length === 0) {
      return res.status(400).json({ error: 'Funnel has no stages' });
    }
    const stage_id = stageResult.rows[0].id;

    // Create company if requested (either from is_company flag or explicit create_company param)
    let company_id = null;
    const shouldCreateCompany = create_company === true || prospect.is_company;
    if (shouldCreateCompany) {
      const companyNameToUse = company_name?.trim() || prospect.name;
      const existingCompany = await query(
        `SELECT id FROM crm_companies WHERE organization_id = $1 AND name = $2 LIMIT 1`,
        [org.organization_id, companyNameToUse]
      );
      if (existingCompany.rows[0]?.id) {
        company_id = existingCompany.rows[0].id;
      } else {
        const companyResult = await query(
          `INSERT INTO crm_companies (organization_id, name, phone, city, state, address, zip_code, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id`,
          [org.organization_id, companyNameToUse, prospect.phone, prospect.city, prospect.state, prospect.address, prospect.zip_code, req.userId]
        );
        company_id = companyResult.rows[0].id;
      }
    }

    // Create or find contact
    let contact_id = null;
    const existingContact = await query(
      `SELECT c.id FROM contacts c
       JOIN contact_lists cl ON cl.id = c.list_id
       JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $2
       WHERE c.phone = $1
       LIMIT 1`,
      [prospect.phone, org.organization_id]
    );

    if (existingContact.rows.length > 0) {
      contact_id = existingContact.rows[0].id;
    } else {
      // Create CRM contacts list if needed
      let crmListResult = await query(
        `SELECT cl.id FROM contact_lists cl
         JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $1
         WHERE cl.name = 'CRM Contacts' LIMIT 1`,
        [org.organization_id]
      );
      if (crmListResult.rows.length === 0) {
        crmListResult = await query(
          `INSERT INTO contact_lists (user_id, name) VALUES ($1, 'CRM Contacts') RETURNING id`,
          [req.userId]
        );
      }

      const newContact = await query(
        `INSERT INTO contacts (list_id, name, phone, city, state) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [crmListResult.rows[0].id, prospect.name, prospect.phone, prospect.city, prospect.state]
      );
      contact_id = newContact.rows[0].id;
    }

    // Create deal with company if applicable
    const resolvedCompanyId = company_id || (await ensureDefaultCompanyId(org.organization_id, req.userId));
    const dealResult = await query(
      `INSERT INTO crm_deals (organization_id, funnel_id, stage_id, title, company_id, owner_id, source)
       VALUES ($1, $2, $3, $4, $5, $6, 'prospect')
       RETURNING id`,
      [org.organization_id, funnel_id, stage_id, title || prospect.name, resolvedCompanyId, dealOwnerId]
    );
    const deal_id = dealResult.rows[0].id;

    if (contact_id) {
      await query(
        `INSERT INTO crm_deal_contacts (deal_id, contact_id, is_primary)
         VALUES ($1, $2, true)
         ON CONFLICT (deal_id, contact_id) DO NOTHING`,
        [deal_id, contact_id]
      );
    }

    await query(
      `UPDATE call_logs SET deal_id = $1, prospect_id = NULL
       WHERE prospect_id = $2 AND organization_id = $3`,
      [deal_id, req.params.id, org.organization_id]
    ).catch((err) => console.error('Error transferring prospect call logs:', err.message));

    // Marca como convertido e leva o histórico da prospecção para o card
    await carryProspectToDeal({ organizationId: org.organization_id, prospect, dealId: deal_id, userId: req.userId });

    res.json({ deal_id, company_id });
  } catch (error) {
    console.error('Error converting prospect:', error);
    res.status(500).json({ error: error.message });
  }
});

// Bulk convert prospects to deals
router.post('/prospects/bulk-convert', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { prospect_ids, funnel_id, create_companies } = req.body;
    if (!Array.isArray(prospect_ids) || prospect_ids.length === 0 || !funnel_id) {
      return res.status(400).json({ error: 'prospect_ids array and funnel_id are required' });
    }
    const funnelCheck = await query(
      `SELECT 1 FROM crm_funnels WHERE id = $1 AND organization_id = $2`,
      [funnel_id, org.organization_id]
    );
    if (funnelCheck.rows.length === 0) {
      return res.status(400).json({ error: 'Funil não encontrado' });
    }

    // Get funnel first stage
    const stageResult = await query(
      `SELECT id FROM crm_stages WHERE funnel_id = $1 ORDER BY position LIMIT 1`,
      [funnel_id]
    );
    if (stageResult.rows.length === 0) {
      return res.status(400).json({ error: 'Funnel has no stages' });
    }
    const stage_id = stageResult.rows[0].id;

    let converted = 0;
    let skipped = 0;
    let companies_created = 0;

    for (const prospect_id of prospect_ids) {
      try {
        // Get prospect
        const prospectResult = await query(
          `SELECT * FROM crm_prospects WHERE id = $1 AND organization_id = $2 AND converted_at IS NULL`,
          [prospect_id, org.organization_id]
        );
        if (prospectResult.rows.length === 0) {
          skipped++;
          continue;
        }
        const prospect = prospectResult.rows[0];

        // Find or create contact using contact_lists via organization membership
        let contactId = null;
        const existingContact = await query(
          `SELECT c.id FROM contacts c 
           JOIN contact_lists cl ON cl.id = c.list_id
           JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $1
           WHERE c.phone = $2
           LIMIT 1`,
          [org.organization_id, prospect.phone]
        );
        if (existingContact.rows.length > 0) {
          contactId = existingContact.rows[0].id;
        } else {
          // Ensure CRM contacts list exists
          let crmListResult = await query(
            `SELECT cl.id FROM contact_lists cl
             JOIN organization_members om ON om.user_id = cl.user_id AND om.organization_id = $1
             WHERE cl.name = 'CRM Contacts' LIMIT 1`,
            [org.organization_id]
          );
          if (crmListResult.rows.length === 0) {
            crmListResult = await query(
              `INSERT INTO contact_lists (user_id, name) VALUES ($1, 'CRM Contacts') RETURNING id`,
              [req.userId]
            );
          }
          
          const newContact = await query(
            `INSERT INTO contacts (list_id, name, phone)
             VALUES ($1, $2, $3) RETURNING id`,
            [crmListResult.rows[0].id, prospect.name, prospect.phone]
          );
          contactId = newContact.rows[0].id;
        }

        // Create company if requested or if prospect is marked as company
        let companyId = null;
        const shouldCreateCompany = create_companies === true || prospect.is_company;
        if (shouldCreateCompany) {
          const existingCompany = await query(
            `SELECT id FROM crm_companies WHERE organization_id = $1 AND name = $2 LIMIT 1`,
            [org.organization_id, prospect.name]
          );
          if (existingCompany.rows[0]?.id) {
            companyId = existingCompany.rows[0].id;
          } else {
            const companyResult = await query(
              `INSERT INTO crm_companies (organization_id, name, phone, city, state, address, zip_code, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
               RETURNING id`,
              [org.organization_id, prospect.name, prospect.phone, prospect.city, prospect.state, prospect.address, prospect.zip_code, req.userId]
            );
            companyId = companyResult.rows[0].id;
            companies_created++;
          }
        }

        // Create deal
        const resolvedCompanyId = companyId || (await ensureDefaultCompanyId(org.organization_id, req.userId));
        const dealResult = await query(
          `INSERT INTO crm_deals (organization_id, funnel_id, stage_id, title, company_id, owner_id, source)
           VALUES ($1, $2, $3, $4, $5, $6, 'prospect')
           RETURNING id`,
          [org.organization_id, funnel_id, stage_id, prospect.name, resolvedCompanyId, req.userId]
        );

        if (contactId) {
          await query(
            `INSERT INTO crm_deal_contacts (deal_id, contact_id, is_primary)
             VALUES ($1, $2, true)
             ON CONFLICT (deal_id, contact_id) DO NOTHING`,
            [dealResult.rows[0].id, contactId]
          );
        }

        await query(
          `UPDATE call_logs SET deal_id = $1, prospect_id = NULL
           WHERE prospect_id = $2 AND organization_id = $3`,
          [dealResult.rows[0].id, prospect_id, org.organization_id]
        ).catch((err) => console.error('Error transferring prospect call logs:', err.message));

        // Marca como convertido e leva o histórico da prospecção para o card
        await carryProspectToDeal({ organizationId: org.organization_id, prospect, dealId: dealResult.rows[0].id, userId: req.userId });

        converted++;
      } catch (err) {
        console.error(`Error converting prospect ${prospect_id}:`, err);
        skipped++;
      }
    }

    res.json({ converted, skipped, companies_created });
  } catch (error) {
    console.error('Error bulk converting prospects:', error);
    res.status(500).json({ error: error.message });
  }
});

// =============================================================================
// MAP DATA
// =============================================================================

// Get map data (deals, prospects, companies with location info)
router.get('/map-data', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { owner_id, date_type, date_from, date_to } = req.query;
    const locations = [];

    // State capitals for approximate positioning
    const STATE_CAPITALS = {
      AC: { lat: -9.9753, lng: -67.8243 }, AL: { lat: -9.6499, lng: -35.7089 },
      AM: { lat: -3.1190, lng: -60.0217 }, AP: { lat: 0.0356, lng: -51.0705 },
      BA: { lat: -12.9714, lng: -38.5014 }, CE: { lat: -3.7172, lng: -38.5433 },
      DF: { lat: -15.8267, lng: -47.9218 }, ES: { lat: -20.3155, lng: -40.3128 },
      GO: { lat: -16.6864, lng: -49.2643 }, MA: { lat: -2.5387, lng: -44.2826 },
      MG: { lat: -19.9167, lng: -43.9345 }, MS: { lat: -20.4697, lng: -54.6201 },
      MT: { lat: -15.5989, lng: -56.0949 }, PA: { lat: -1.4558, lng: -48.4902 },
      PB: { lat: -7.1195, lng: -34.8450 }, PE: { lat: -8.0476, lng: -34.8770 },
      PI: { lat: -5.0892, lng: -42.8019 }, PR: { lat: -25.4195, lng: -49.2646 },
      RJ: { lat: -22.9068, lng: -43.1729 }, RN: { lat: -5.7945, lng: -35.2110 },
      RO: { lat: -8.7612, lng: -63.9039 }, RR: { lat: 2.8235, lng: -60.6758 },
      RS: { lat: -30.0346, lng: -51.2177 }, SC: { lat: -27.5954, lng: -48.5480 },
      SE: { lat: -10.9472, lng: -37.0731 }, SP: { lat: -23.5505, lng: -46.6333 },
      TO: { lat: -10.1689, lng: -48.3317 },
    };

    const CITY_COORDS = {
      'são paulo': { lat: -23.5505, lng: -46.6333 }, 'sao paulo': { lat: -23.5505, lng: -46.6333 },
      'rio de janeiro': { lat: -22.9068, lng: -43.1729 }, 'belo horizonte': { lat: -19.9167, lng: -43.9345 },
      'brasília': { lat: -15.8267, lng: -47.9218 }, 'brasilia': { lat: -15.8267, lng: -47.9218 },
      'salvador': { lat: -12.9714, lng: -38.5014 }, 'fortaleza': { lat: -3.7172, lng: -38.5433 },
      'curitiba': { lat: -25.4195, lng: -49.2646 }, 'recife': { lat: -8.0476, lng: -34.8770 },
      'porto alegre': { lat: -30.0346, lng: -51.2177 }, 'manaus': { lat: -3.1190, lng: -60.0217 },
      'belém': { lat: -1.4558, lng: -48.4902 }, 'belem': { lat: -1.4558, lng: -48.4902 },
      'goiânia': { lat: -16.6864, lng: -49.2643 }, 'goiania': { lat: -16.6864, lng: -49.2643 },
      'guarulhos': { lat: -23.4543, lng: -46.5337 }, 'campinas': { lat: -22.9099, lng: -47.0626 },
      'florianópolis': { lat: -27.5954, lng: -48.5480 }, 'florianopolis': { lat: -27.5954, lng: -48.5480 },
      'natal': { lat: -5.7945, lng: -35.2110 }, 'joão pessoa': { lat: -7.1195, lng: -34.8450 },
      'joao pessoa': { lat: -7.1195, lng: -34.8450 }, 'vitória': { lat: -20.3155, lng: -40.3128 },
      'vitoria': { lat: -20.3155, lng: -40.3128 }, 'cuiabá': { lat: -15.5989, lng: -56.0949 },
      'cuiaba': { lat: -15.5989, lng: -56.0949 }, 'campo grande': { lat: -20.4697, lng: -54.6201 },
      'são luís': { lat: -2.5387, lng: -44.2826 }, 'sao luis': { lat: -2.5387, lng: -44.2826 },
      'maceió': { lat: -9.6499, lng: -35.7089 }, 'maceio': { lat: -9.6499, lng: -35.7089 },
      'teresina': { lat: -5.0892, lng: -42.8019 }, 'aracaju': { lat: -10.9472, lng: -37.0731 },
      'londrina': { lat: -23.3103, lng: -51.1628 }, 'uberlândia': { lat: -18.9113, lng: -48.2622 },
      'uberlandia': { lat: -18.9113, lng: -48.2622 }, 'sorocaba': { lat: -23.5015, lng: -47.4526 },
      'ribeirão preto': { lat: -21.1775, lng: -47.8103 }, 'ribeirao preto': { lat: -21.1775, lng: -47.8103 },
      'contagem': { lat: -19.9318, lng: -44.0539 }, 'niterói': { lat: -22.8838, lng: -43.1038 },
      'niteroi': { lat: -22.8838, lng: -43.1038 }, 'joinville': { lat: -26.3045, lng: -48.8487 },
      'santos': { lat: -23.9619, lng: -46.3342 },
      'são josé dos campos': { lat: -23.1896, lng: -45.8841 }, 'sao jose dos campos': { lat: -23.1896, lng: -45.8841 },
      'osasco': { lat: -23.5329, lng: -46.7917 },
      'santo andré': { lat: -23.6737, lng: -46.5432 }, 'santo andre': { lat: -23.6737, lng: -46.5432 },
      'são bernardo do campo': { lat: -23.7117, lng: -46.5653 }, 'sao bernardo do campo': { lat: -23.7117, lng: -46.5653 },
    };

    const getCoords = (city, state) => {
      if (city) {
        const cityLower = city.toLowerCase().trim();
        if (CITY_COORDS[cityLower]) {
          const cap = CITY_COORDS[cityLower];
          const offset = () => (Math.random() - 0.5) * 0.02;
          return { lat: cap.lat + offset(), lng: cap.lng + offset() };
        }
      }
      if (state && STATE_CAPITALS[state.toUpperCase()]) {
        const cap = STATE_CAPITALS[state.toUpperCase()];
        const offset = () => (Math.random() - 0.5) * 0.1;
        return { lat: cap.lat + offset(), lng: cap.lng + offset() };
      }
      return null;
    };

    // Helper to build date filter SQL
    const buildDateFilter = (alias, paramIndex) => {
      let sql = '';
      const params = [];
      if (date_from || date_to) {
        const dateCol = date_type === 'activity' ? `${alias}.last_activity_at` : `${alias}.created_at`;
        if (date_from) {
          sql += ` AND ${dateCol} >= $${paramIndex}`;
          params.push(date_from);
          paramIndex++;
        }
        if (date_to) {
          sql += ` AND ${dateCol} <= $${paramIndex}`;
          params.push(date_to + 'T23:59:59Z');
          paramIndex++;
        }
      }
      return { sql, params, nextIndex: paramIndex };
    };

    // Get deals
    try {
      let dealSql = `SELECT d.id, d.title, d.value, d.owner_id, d.created_at,
              ow.name as owner_name,
              c.phone, c.city, c.state,
              co.name as company_name, co.city as company_city, co.state as company_state, co.address as company_address
       FROM crm_deals d
       LEFT JOIN contacts c ON d.contact_id = c.id
       LEFT JOIN crm_companies co ON d.company_id = co.id
       LEFT JOIN users ow ON ow.id = d.owner_id
       WHERE d.organization_id = $1 AND d.status = 'open'`;
      const dealParams = [org.organization_id];
      let pi = 2;
      if (owner_id) {
        dealSql += ` AND d.owner_id = $${pi}`;
        dealParams.push(owner_id);
        pi++;
      }
      const df = buildDateFilter('d', pi);
      dealSql += df.sql;
      dealParams.push(...df.params);

      const dealsResult = await query(dealSql, dealParams);
      for (const deal of dealsResult.rows) {
        const city = deal.company_city || deal.city;
        const state = deal.company_state || deal.state;
        const coords = getCoords(city, state);
        if (coords) {
          locations.push({
            id: deal.id, type: 'deal', name: deal.title, phone: deal.phone,
            city, state, lat: coords.lat, lng: coords.lng, value: deal.value,
            owner_id: deal.owner_id, owner_name: deal.owner_name, created_at: deal.created_at,
            company_name: deal.company_name, address: deal.company_address,
          });
        }
      }
    } catch (e) {
      if (e.code !== '42P01' && e.code !== '42703') console.error('Error fetching deals for map:', e.message);
    }

    // Get prospects
    try {
      let prospSql = `SELECT id, name, phone, city, state, created_at FROM crm_prospects WHERE organization_id = $1 AND converted_at IS NULL`;
      const prospParams = [org.organization_id];
      let pi = 2;
      // Prospects don't have owner_id typically, skip owner filter for them
      const df = buildDateFilter('crm_prospects', pi);
      // Use inline alias workaround
      if (date_from || date_to) {
        const dateCol = date_type === 'activity' ? 'created_at' : 'created_at';
        if (date_from) { prospSql += ` AND ${dateCol} >= $${pi}`; prospParams.push(date_from); pi++; }
        if (date_to) { prospSql += ` AND ${dateCol} <= $${pi}`; prospParams.push(date_to + 'T23:59:59Z'); pi++; }
      }

      const prospectsResult = await query(prospSql, prospParams);
      for (const p of prospectsResult.rows) {
        const coords = getCoords(p.city, p.state);
        if (coords) {
          locations.push({
            id: p.id, type: 'prospect', name: p.name, phone: p.phone,
            city: p.city, state: p.state, lat: coords.lat, lng: coords.lng,
            created_at: p.created_at,
          });
        }
      }
    } catch (e) {
      if (e.code !== '42P01' && e.code !== '42703') console.error('Error fetching prospects for map:', e.message);
    }

    // Get companies
    try {
      let compSql = `SELECT c.id, c.name, c.phone, c.city, c.state, c.address, c.cnpj, c.cnae, c.porte, c.owner_id, c.created_at, ow.name as owner_name
       FROM crm_companies c LEFT JOIN users ow ON ow.id = c.owner_id WHERE c.organization_id = $1`;
      const compParams = [org.organization_id];
      let pi = 2;
      if (owner_id) {
        compSql += ` AND c.owner_id = $${pi}`;
        compParams.push(owner_id);
        pi++;
      }
      if (date_from) { compSql += ` AND c.created_at >= $${pi}`; compParams.push(date_from); pi++; }
      if (date_to) { compSql += ` AND c.created_at <= $${pi}`; compParams.push(date_to + 'T23:59:59Z'); pi++; }

      const companiesResult = await query(compSql, compParams);
      for (const company of companiesResult.rows) {
        const coords = getCoords(company.city, company.state);
        if (coords) {
          locations.push({
            id: company.id, type: 'company', name: company.name, phone: company.phone,
            city: company.city, state: company.state, lat: coords.lat, lng: coords.lng,
            owner_id: company.owner_id, owner_name: company.owner_name, created_at: company.created_at,
            address: company.address, cnpj: company.cnpj, cnae: company.cnae, porte: company.porte,
          });
        }
      }
    } catch (e) {
      if (e.code !== '42P01' && e.code !== '42703') console.error('Error fetching companies for map:', e.message);
    }

    res.json(locations);
  } catch (error) {
    console.error('Error fetching map data:', error);
    res.json([]);
  }
});

// Get users for map filter
router.get('/map-users', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    let orgId = org.organization_id;
    // If called with deal_id/company_id/funnel_id, prefer that entity's organization,
    // but only if the caller is actually a member of it.
    const { deal_id, company_id, funnel_id } = req.query;
    const requestedOrgId = deal_id
      ? (await query('SELECT organization_id FROM crm_deals WHERE id = $1', [deal_id])).rows[0]?.organization_id
      : company_id
        ? (await query('SELECT organization_id FROM crm_companies WHERE id = $1', [company_id])).rows[0]?.organization_id
        : funnel_id
          ? (await query('SELECT organization_id FROM crm_funnels WHERE id = $1', [funnel_id])).rows[0]?.organization_id
          : null;

    if (requestedOrgId && requestedOrgId !== orgId) {
      const member = await query(
        'SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2 LIMIT 1',
        [requestedOrgId, req.userId]
      );
      if (member.rows.length > 0) orgId = requestedOrgId;
    }

    const result = await query(
      `SELECT u.id, u.name FROM users u
       INNER JOIN organization_members om ON om.user_id = u.id
       WHERE om.organization_id = $1 ORDER BY u.name`,
      [orgId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching map users:', error);
    res.json([]);
  }
});

// ============================================
// LOSS REASONS (Motivos de Perda)
// ============================================

// List loss reasons
router.get('/config/loss-reasons', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const result = await query(
      `SELECT * FROM crm_loss_reasons 
       WHERE organization_id = $1 OR organization_id IS NULL
       ORDER BY position ASC, name ASC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') {
      return res.json([]);
    }
    console.error('Error fetching loss reasons:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create loss reason
router.post('/config/loss-reasons', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });

    const { name, description } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });

    // Get next position
    const posResult = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 as next_pos FROM crm_loss_reasons WHERE organization_id = $1`,
      [org.organization_id]
    );
    const position = posResult.rows[0].next_pos;

    const result = await query(
      `INSERT INTO crm_loss_reasons (organization_id, name, description, position)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [org.organization_id, name.trim(), description || null, position]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating loss reason:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update loss reason
router.put('/config/loss-reasons/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });

    const { name, description, is_active, position } = req.body;
    const updates = [];
    const values = [];
    let paramIndex = 1;

    if (name !== undefined) {
      updates.push(`name = $${paramIndex}`);
      values.push(name.trim());
      paramIndex++;
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex}`);
      values.push(description);
      paramIndex++;
    }
    if (is_active !== undefined) {
      updates.push(`is_active = $${paramIndex}`);
      values.push(is_active);
      paramIndex++;
    }
    if (position !== undefined) {
      updates.push(`position = $${paramIndex}`);
      values.push(position);
      paramIndex++;
    }

    updates.push('updated_at = NOW()');
    values.push(req.params.id, org.organization_id);

    const result = await query(
      `UPDATE crm_loss_reasons SET ${updates.join(', ')} 
       WHERE id = $${paramIndex} AND organization_id = $${paramIndex + 1} RETURNING *`,
      values
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating loss reason:', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete loss reason
router.delete('/config/loss-reasons/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });

    await query(
      `DELETE FROM crm_loss_reasons WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting loss reason:', error);
    res.status(500).json({ error: error.message });
  }
});

// Reset loss reasons to defaults
router.post('/config/loss-reasons/reset-defaults', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });

    // Delete all existing loss reasons for this organization
    await query(
      `DELETE FROM crm_loss_reasons WHERE organization_id = $1`,
      [org.organization_id]
    );

    // Insert default loss reasons
    const defaultReasons = [
      { name: 'Preço muito alto', description: 'Cliente achou o valor elevado para o orçamento disponível' },
      { name: 'Concorrência', description: 'Cliente optou por outro fornecedor ou solução' },
      { name: 'Sem resposta', description: 'Cliente parou de responder e não retornou contato' },
      { name: 'Timing ruim', description: 'Não é o momento certo para o cliente' },
      { name: 'Desistiu do projeto', description: 'Cliente decidiu não seguir com o projeto ou compra' },
    ];

    for (let i = 0; i < defaultReasons.length; i++) {
      await query(
        `INSERT INTO crm_loss_reasons (organization_id, name, description, position, is_active)
         VALUES ($1, $2, $3, $4, true)`,
        [org.organization_id, defaultReasons[i].name, defaultReasons[i].description, i]
      );
    }

    // Return the new list
    const result = await query(
      `SELECT * FROM crm_loss_reasons 
       WHERE organization_id = $1
       ORDER BY position ASC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Error resetting loss reasons:', error);
    res.status(500).json({ error: error.message });
  }
});

// Cleanup duplicate loss reasons (global + organization)
router.post('/config/loss-reasons/cleanup', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });

    // 1) Remove duplicate global reasons (organization_id IS NULL), keep oldest per name
    const deletedGlobal = await query(`
      DELETE FROM crm_loss_reasons
      WHERE id IN (
        SELECT id FROM (
          SELECT id,
                 ROW_NUMBER() OVER (PARTITION BY name ORDER BY created_at ASC) AS rn
          FROM crm_loss_reasons
          WHERE organization_id IS NULL
        ) t
        WHERE rn > 1
      )
      RETURNING id, name
    `);

    // 2) Remove duplicate org reasons, keep oldest per name
    const deletedOrg = await query(
      `DELETE FROM crm_loss_reasons
       WHERE id IN (
         SELECT id FROM (
           SELECT id,
                  ROW_NUMBER() OVER (PARTITION BY organization_id, name ORDER BY created_at ASC) AS rn
           FROM crm_loss_reasons
           WHERE organization_id = $1
         ) t
         WHERE rn > 1
       )
       RETURNING id, name`,
      [org.organization_id]
    );

    // Best-effort: ensure unique indexes exist (won't expose 500 if already there)
    try {
      await query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_loss_reasons_global_name
         ON crm_loss_reasons (name) WHERE organization_id IS NULL`
      );
    } catch {
      // ignore
    }
    try {
      await query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_loss_reasons_org_name
         ON crm_loss_reasons (organization_id, name) WHERE organization_id IS NOT NULL`
      );
    } catch {
      // ignore
    }

    res.json({
      success: true,
      deleted_count: deletedGlobal.rows.length + deletedOrg.rows.length,
      deleted_global_count: deletedGlobal.rows.length,
      deleted_org_count: deletedOrg.rows.length,
    });
  } catch (error) {
    console.error('Error cleaning up loss reasons:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// REVENUE INTELLIGENCE
// ============================================
// ============================================
// LEAD SOURCES (Origens de Negociação)
// ============================================

router.get('/config/lead-sources', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      `SELECT s.*, (SELECT COUNT(*) FROM crm_deals d WHERE d.lead_source_id = s.id) AS deals_count
         FROM crm_lead_sources s
        WHERE s.organization_id = $1 OR s.organization_id IS NULL
        ORDER BY s.position ASC, s.name ASC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching lead sources:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/config/lead-sources', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const { name, color } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });
    const posResult = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM crm_lead_sources WHERE organization_id = $1`,
      [org.organization_id]
    );
    const position = posResult.rows[0].next_pos;
    const result = await query(
      `INSERT INTO crm_lead_sources (organization_id, name, color, position)
         VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id, name) DO UPDATE SET color = EXCLUDED.color, is_active = true
       RETURNING *`,
      [org.organization_id, name.trim(), color || '#6366f1', position]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error creating lead source:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/config/lead-sources/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const { name, color, is_active, position } = req.body;
    const updates = [];
    const values = [];
    let i = 1;
    if (name !== undefined) { updates.push(`name = $${i++}`); values.push(name.trim()); }
    if (color !== undefined) { updates.push(`color = $${i++}`); values.push(color); }
    if (is_active !== undefined) { updates.push(`is_active = $${i++}`); values.push(is_active); }
    if (position !== undefined) { updates.push(`position = $${i++}`); values.push(position); }
    updates.push('updated_at = NOW()');
    values.push(req.params.id, org.organization_id);
    const result = await query(
      `UPDATE crm_lead_sources SET ${updates.join(', ')}
        WHERE id = $${i} AND organization_id = $${i + 1} RETURNING *`,
      values
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating lead source:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/config/lead-sources/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    await query(
      `DELETE FROM crm_lead_sources WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting lead source:', error);
    res.status(500).json({ error: error.message });
  }
});


// Revenue forecast
router.get('/intelligence/revenue-forecast', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { months = 6 } = req.query;

    // Get current pipeline value by stage
    // Note: crm_lead_scores may not exist in some deployments; fallback gracefully.
    let pipelineData;
    try {
      pipelineData = await query(
        `SELECT 
          f.name as funnel_name,
          s.name as stage_name,
          s.position,
          s.is_final,
          COUNT(d.id) as deal_count,
          COALESCE(SUM(d.value), 0) as total_value,
          COALESCE(SUM(ls.score), 0) / NULLIF(COUNT(d.id), 0) as avg_lead_score
         FROM crm_deals d
         JOIN crm_stages s ON s.id = d.stage_id
         JOIN crm_funnels f ON f.id = d.funnel_id
         LEFT JOIN crm_lead_scores ls ON ls.deal_id = d.id
         WHERE d.organization_id = $1 AND d.status = 'open'
         GROUP BY f.id, f.name, s.id, s.name, s.position, s.is_final
         ORDER BY f.name, s.position`,
        [org.organization_id]
      );
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
      pipelineData = await query(
        `SELECT 
          f.name as funnel_name,
          s.name as stage_name,
          s.position,
          s.is_final,
          COUNT(d.id) as deal_count,
          COALESCE(SUM(d.value), 0) as total_value,
          NULL::numeric as avg_lead_score
         FROM crm_deals d
         JOIN crm_stages s ON s.id = d.stage_id
         JOIN crm_funnels f ON f.id = d.funnel_id
         WHERE d.organization_id = $1 AND d.status = 'open'
         GROUP BY f.id, f.name, s.id, s.name, s.position, s.is_final
         ORDER BY f.name, s.position`,
        [org.organization_id]
      );
    }

    // Calculate weighted pipeline (value * probability based on stage position)
    // Get total stages per funnel for probability calculation
    const stagesCounts = await query(
      `SELECT f.id as funnel_id, COUNT(s.id) as total_stages
       FROM crm_funnels f
       JOIN crm_stages s ON s.funnel_id = f.id
       WHERE f.organization_id = $1
       GROUP BY f.id`,
      [org.organization_id]
    );

    const stageTotals = {};
    stagesCounts.rows.forEach(r => { stageTotals[r.funnel_id] = parseInt(r.total_stages); });

    // Historical win rates by month
    const historicalWins = await query(
      `SELECT 
        DATE_TRUNC('month', ${closedAtSql('d')}) as month,
        COUNT(*) as won_count,
        COALESCE(SUM(value), 0) as won_value
       FROM crm_deals d
       WHERE d.organization_id = $1 AND d.status = 'won' AND ${closedAtSql('d')} IS NOT NULL
         AND ${closedAtSql('d')} >= NOW() - INTERVAL '12 months'
       GROUP BY DATE_TRUNC('month', ${closedAtSql('d')})
       ORDER BY month DESC`,
      [org.organization_id]
    );

    // Average deal value
    const avgDeal = await query(
      `SELECT 
        AVG(value) as avg_value,
        AVG(EXTRACT(EPOCH FROM (${closedAtSql('d')} - d.created_at)) / 86400) as avg_days_to_close
       FROM crm_deals d
       WHERE d.organization_id = $1 AND d.status = 'won' AND d.value > 0`,
      [org.organization_id]
    );

    // Monthly projection based on current pipeline and historical conversion
    const avgMonthlyWon = historicalWins.rows.length > 0
      ? historicalWins.rows.reduce((sum, r) => sum + parseFloat(r.won_value || 0), 0) / historicalWins.rows.length
      : 0;

    // Generate forecast for next N months
    const forecast = [];
    const currentPipelineValue = pipelineData.rows.reduce((sum, r) => sum + parseFloat(r.total_value || 0), 0);
    
    for (let i = 0; i < parseInt(months); i++) {
      const date = new Date();
      date.setMonth(date.getMonth() + i);
      const monthStr = date.toISOString().substring(0, 7);
      
      // Weighted forecast: blend of historical average and current pipeline probability
      const historicalWeight = 0.6;
      const pipelineWeight = 0.4;
      const pipelineMonthlyProjection = currentPipelineValue / 3; // Assume 3-month avg cycle
      
      const projectedValue = (avgMonthlyWon * historicalWeight) + (pipelineMonthlyProjection * pipelineWeight);
      const confidenceFactor = Math.max(0.5, 1 - (i * 0.1)); // Lower confidence further out
      
      forecast.push({
        month: monthStr,
        projected: Math.round(projectedValue * confidenceFactor),
        optimistic: Math.round(projectedValue * confidenceFactor * 1.3),
        pessimistic: Math.round(projectedValue * confidenceFactor * 0.7),
        confidence: Math.round(confidenceFactor * 100)
      });
    }

    res.json({
      pipeline: pipelineData.rows,
      historical_wins: historicalWins.rows,
      avg_deal_value: parseFloat(avgDeal.rows[0]?.avg_value || 0),
      avg_days_to_close: parseFloat(avgDeal.rows[0]?.avg_days_to_close || 0),
      current_pipeline_value: currentPipelineValue,
      forecast
    });
  } catch (error) {
    console.error('Revenue forecast error:', error);
    if (isMissingSchemaError(error)) {
      return res.json({
        pipeline: [],
        historical_wins: [],
        avg_deal_value: 0,
        avg_days_to_close: 0,
        current_pipeline_value: 0,
        forecast: [],
      });
    }
    res.status(500).json({ error: error.message });
  }
});

// Pipeline velocity
router.get('/intelligence/pipeline-velocity', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { funnel_id } = req.query;

    let funnelFilter = '';
    const params = [org.organization_id];
    if (funnel_id) {
      funnelFilter = 'AND d.funnel_id = $2';
      params.push(funnel_id);
    }

    // Velocity metrics
    // Use won_at/lost_at instead of closed_at (which doesn't exist in this schema)
    const velocityMetrics = await query(
      `SELECT 
        COUNT(*) FILTER (WHERE status = 'won') as won_deals,
        COUNT(*) FILTER (WHERE status = 'open') as open_deals,
        AVG(value) FILTER (WHERE status = 'won') as avg_deal_value,
        AVG(EXTRACT(EPOCH FROM (${closedAtSql('d')} - d.created_at)) / 86400) FILTER (WHERE status = 'won' AND ${closedAtSql('d')} IS NOT NULL) as avg_cycle_days,
        (COUNT(*) FILTER (WHERE status = 'won')::decimal / NULLIF(COUNT(*) FILTER (WHERE status IN ('won', 'lost')), 0)) * 100 as win_rate
       FROM crm_deals d
       WHERE d.organization_id = $1 ${funnelFilter}`,
      params
    );

    // Stage conversion rates
    const stageConversion = await query(
      `WITH stage_moves AS (
        SELECT 
          s.id as stage_id,
          s.name as stage_name,
          s.position,
          COUNT(DISTINCT d.id) as deals_entered,
          COUNT(DISTINCT CASE WHEN d.status = 'won' THEN d.id END) as deals_won
        FROM crm_stages s
        JOIN crm_funnels f ON f.id = s.funnel_id
        LEFT JOIN crm_deals d ON d.stage_id = s.id AND d.organization_id = $1 ${funnel_id ? 'AND d.funnel_id = $2' : ''}
        WHERE f.organization_id = $1 ${funnel_id ? 'AND s.funnel_id = $2' : ''}
        GROUP BY s.id, s.name, s.position
      )
      SELECT *, 
        ROUND((deals_won::decimal / NULLIF(deals_entered, 0)) * 100, 1) as conversion_rate
      FROM stage_moves
      ORDER BY position`,
      params
    );

    // Time in each stage (avg days)
    const stageTime = await query(
      `SELECT 
        s.name as stage_name,
        s.position,
        AVG(EXTRACT(EPOCH FROM (
          COALESCE(${closedAtSql('d')}, NOW()) - d.updated_at
        )) / 86400) as avg_days_in_stage
       FROM crm_deals d
       JOIN crm_stages s ON s.id = d.stage_id
       WHERE d.organization_id = $1 ${funnelFilter}
       GROUP BY s.id, s.name, s.position
       ORDER BY s.position`,
      params
    );

    // Pipeline velocity = (# of deals * avg deal value * win rate) / avg cycle length
    const metrics = velocityMetrics.rows[0];
    const velocity = metrics.avg_cycle_days > 0
      ? ((parseFloat(metrics.open_deals) * parseFloat(metrics.avg_deal_value || 0) * (parseFloat(metrics.win_rate || 0) / 100)) / parseFloat(metrics.avg_cycle_days))
      : 0;

    res.json({
      velocity: Math.round(velocity),
      metrics: {
        won_deals: parseInt(metrics.won_deals || 0),
        open_deals: parseInt(metrics.open_deals || 0),
        avg_deal_value: parseFloat(metrics.avg_deal_value || 0),
        avg_cycle_days: Math.round(parseFloat(metrics.avg_cycle_days || 0)),
        win_rate: Math.round(parseFloat(metrics.win_rate || 0))
      },
      stage_conversion: stageConversion.rows,
      stage_time: stageTime.rows
    });
  } catch (error) {
    console.error('Pipeline velocity error:', error);
    if (isMissingSchemaError(error)) {
      return res.json({
        velocity: 0,
        metrics: {
          won_deals: 0,
          open_deals: 0,
          avg_deal_value: 0,
          avg_cycle_days: 0,
          win_rate: 0,
        },
        stage_conversion: [],
        stage_time: [],
      });
    }
    res.status(500).json({ error: error.message });
  }
});

// Win/Loss analysis
router.get('/intelligence/win-loss-analysis', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const { start_date, end_date, funnel_id } = req.query;

    let dateFilter = '';
    let funnelFilter = '';
    const params = [org.organization_id];
    let paramIndex = 2;

    if (start_date && end_date) {
      dateFilter = `AND ${closedAtSql('d')} BETWEEN $${paramIndex} AND $${paramIndex + 1}`;
      params.push(start_date, end_date);
      paramIndex += 2;
    }
    if (funnel_id) {
      funnelFilter = `AND d.funnel_id = $${paramIndex}`;
      params.push(funnel_id);
    }

    // Win/Loss summary
    const summary = await query(
      `SELECT 
        status,
        COUNT(*) as count,
        COALESCE(SUM(value), 0) as total_value,
        AVG(value) as avg_value,
        AVG(EXTRACT(EPOCH FROM (${closedAtSql('d')} - created_at)) / 86400) as avg_days
       FROM crm_deals d
       WHERE d.organization_id = $1 AND d.status IN ('won', 'lost') ${dateFilter} ${funnelFilter}
       GROUP BY status`,
      params
    );

    // Loss reasons breakdown
    // Some schemas store the reason as free text (crm_deals.lost_reason).
    const lossReasons = await query(
      `SELECT 
        COALESCE(NULLIF(BTRIM(d.lost_reason), ''), 'Sem motivo') as reason,
        COUNT(d.id) as count,
        COALESCE(SUM(d.value), 0) as lost_value
       FROM crm_deals d
       WHERE d.organization_id = $1 AND d.status = 'lost' ${dateFilter} ${funnelFilter}
       GROUP BY COALESCE(NULLIF(BTRIM(d.lost_reason), ''), 'Sem motivo')
       ORDER BY count DESC`,
      params
    );

    // Win/Loss by owner
    const byOwner = await query(
      `SELECT 
        u.id as user_id,
        u.name as user_name,
        COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
        COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
        COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value,
        ROUND((COUNT(*) FILTER (WHERE d.status = 'won')::decimal / NULLIF(COUNT(*), 0)) * 100, 1) as win_rate
       FROM crm_deals d
       JOIN users u ON u.id = d.owner_id
       WHERE d.organization_id = $1 AND d.status IN ('won', 'lost') ${dateFilter} ${funnelFilter}
       GROUP BY u.id, u.name
       ORDER BY won_count DESC`,
      params
    );

    // Win/Loss by company segment (column can vary by schema; fallback to custom_fields->>'segment')
    let bySegment;
    try {
      bySegment = await query(
        `SELECT 
          COALESCE(c.segment, 'Sem segmento') as segment,
          COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
          COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
          COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value
         FROM crm_deals d
         LEFT JOIN crm_companies c ON c.id = d.company_id
         WHERE d.organization_id = $1 AND d.status IN ('won', 'lost') ${dateFilter} ${funnelFilter}
         GROUP BY c.segment
         ORDER BY won_count DESC`,
        params
      );
    } catch (error) {
      if (!isMissingSchemaError(error)) throw error;
      bySegment = await query(
        `SELECT 
          COALESCE(NULLIF(BTRIM(c.custom_fields->>'segment'), ''), 'Sem segmento') as segment,
          COUNT(*) FILTER (WHERE d.status = 'won') as won_count,
          COUNT(*) FILTER (WHERE d.status = 'lost') as lost_count,
          COALESCE(SUM(d.value) FILTER (WHERE d.status = 'won'), 0) as won_value
         FROM crm_deals d
         LEFT JOIN crm_companies c ON c.id = d.company_id
         WHERE d.organization_id = $1 AND d.status IN ('won', 'lost') ${dateFilter} ${funnelFilter}
         GROUP BY COALESCE(NULLIF(BTRIM(c.custom_fields->>'segment'), ''), 'Sem segmento')
         ORDER BY won_count DESC`,
        params
      );
    }

    // Win/Loss trend by month
    const trend = await query(
      `SELECT 
        DATE_TRUNC('month', ${closedAtSql('d')}) as month,
        COUNT(*) FILTER (WHERE status = 'won') as won_count,
        COUNT(*) FILTER (WHERE status = 'lost') as lost_count,
        COALESCE(SUM(value) FILTER (WHERE status = 'won'), 0) as won_value,
        COALESCE(SUM(value) FILTER (WHERE status = 'lost'), 0) as lost_value
       FROM crm_deals d
       WHERE d.organization_id = $1 AND d.status IN ('won', 'lost') AND ${closedAtSql('d')} IS NOT NULL
         AND ${closedAtSql('d')} >= NOW() - INTERVAL '12 months'
       GROUP BY DATE_TRUNC('month', ${closedAtSql('d')})
       ORDER BY month ASC`,
      [org.organization_id]
    );

    const wonData = summary.rows.find(r => r.status === 'won') || { count: 0, total_value: 0, avg_value: 0, avg_days: 0 };
    const lostData = summary.rows.find(r => r.status === 'lost') || { count: 0, total_value: 0, avg_value: 0, avg_days: 0 };

    res.json({
      summary: {
        won: {
          count: parseInt(wonData.count || 0),
          total_value: parseFloat(wonData.total_value || 0),
          avg_value: parseFloat(wonData.avg_value || 0),
          avg_days: Math.round(parseFloat(wonData.avg_days || 0))
        },
        lost: {
          count: parseInt(lostData.count || 0),
          total_value: parseFloat(lostData.total_value || 0),
          avg_value: parseFloat(lostData.avg_value || 0),
          avg_days: Math.round(parseFloat(lostData.avg_days || 0))
        },
        win_rate: Math.round((parseInt(wonData.count || 0) / Math.max(1, parseInt(wonData.count || 0) + parseInt(lostData.count || 0))) * 100)
      },
      loss_reasons: lossReasons.rows,
      by_owner: byOwner.rows,
      by_segment: bySegment.rows,
      trend: trend.rows
    });
  } catch (error) {
    console.error('Win/Loss analysis error:', error);
    if (isMissingSchemaError(error)) {
      return res.json({
        summary: {
          won: { count: 0, total_value: 0, avg_value: 0, avg_days: 0 },
          lost: { count: 0, total_value: 0, avg_value: 0, avg_days: 0 },
          win_rate: 0,
        },
        loss_reasons: [],
        by_owner: [],
        by_segment: [],
        trend: [],
      });
    }
    res.status(500).json({ error: error.message });
  }
});

// CNPJ lookup via Gleego API
router.get('/cnpj/:cnpj', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });

    const cnpj = req.params.cnpj.replace(/\D/g, '');
    if (cnpj.length !== 14) {
      return res.status(400).json({ error: 'CNPJ deve ter 14 dígitos' });
    }

    // Get token from system_settings
    const tokenResult = await query(`SELECT value FROM system_settings WHERE key = 'cnpj_api_token'`);
    const token = tokenResult.rows[0]?.value;
    if (!token) {
      return res.status(400).json({ error: 'Token da API CNPJ não configurado. Configure em Admin > Integrações.' });
    }

    const response = await fetch(`https://cnpj.gleego.com.br/api/v1/cnpj/${cnpj}`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });

    if (!response.ok) {
      const errText = await response.text();
      logError('CNPJ lookup failed', { status: response.status, body: errText });
      return res.status(response.status).json({ error: `Erro na consulta: ${response.status}` });
    }

    const data = await response.json();
    res.json(data);
  } catch (error) {
    logError('CNPJ lookup error', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// CRM CATALOG - CATEGORIES
// ============================================

router.get('/catalog/categories', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      `SELECT c.*,
              (SELECT COUNT(*) FROM crm_catalog_items i WHERE i.category_id = c.id) AS items_count
       FROM crm_catalog_categories c
       WHERE c.organization_id = $1
       ORDER BY c.position ASC, c.name ASC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching catalog categories:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/catalog/categories', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const { name, description, is_active, position } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });

    const result = await query(
      `INSERT INTO crm_catalog_categories (organization_id, name, description, is_active, position)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [org.organization_id, name.trim(), description || null, is_active !== false, Number(position || 0)]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Error creating catalog category:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/catalog/categories/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const { name, description, is_active, position } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });

    const result = await query(
      `UPDATE crm_catalog_categories
       SET name = $1, description = $2, is_active = $3, position = $4, updated_at = NOW()
       WHERE id = $5 AND organization_id = $6
       RETURNING *`,
      [name.trim(), description || null, is_active !== false, Number(position || 0), req.params.id, org.organization_id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Category not found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating catalog category:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/catalog/categories/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const usage = await query('SELECT COUNT(*)::int AS count FROM crm_catalog_items WHERE category_id = $1', [req.params.id]);
    if (Number(usage.rows[0]?.count || 0) > 0) {
      return res.status(400).json({ error: 'Categoria com itens vinculados. Desative-a em vez de excluir.' });
    }
    const result = await query('DELETE FROM crm_catalog_categories WHERE id = $1 AND organization_id = $2 RETURNING id', [req.params.id, org.organization_id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Category not found' });
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting catalog category:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// CRM CATALOG - ITEMS
// ============================================

router.get('/catalog/items', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      `SELECT i.*, c.name AS category_name
       FROM crm_catalog_items i
       LEFT JOIN crm_catalog_categories c ON c.id = i.category_id
       WHERE i.organization_id = $1
       ORDER BY i.name ASC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching catalog items:', error);
    res.status(500).json({ error: error.message });
  }
});

function normalizeCatalogItemBody(body) {
  const type = ['product', 'service'].includes(body.type) ? body.type : 'product';
  const recurrence = ['one_time', 'monthly', 'yearly'].includes(body.recurrence) ? body.recurrence : 'one_time';
  const unitPrice = Number(String(body.unit_price ?? '0').replace(',', '.'));
  return {
    category_id: body.category_id || null,
    type,
    name: String(body.name || '').trim(),
    code: body.code?.trim() || null,
    description: body.description?.trim() || null,
    unit: body.unit?.trim() || (type === 'service' ? 'hora' : 'un'),
    recurrence: type === 'product' ? 'one_time' : recurrence,
    unit_price: Number.isFinite(unitPrice) ? unitPrice : 0,
    is_active: body.is_active !== false,
    external_id: body.external_id?.trim() || null,
    external_source: body.external_source?.trim() || null,
  };
}

router.post('/catalog/items', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const item = normalizeCatalogItemBody(req.body);
    if (!item.name) return res.status(400).json({ error: 'Name is required' });

    const result = await query(
      `INSERT INTO crm_catalog_items
       (organization_id, category_id, type, name, code, description, unit, recurrence, unit_price, is_active, external_id, external_source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [org.organization_id, item.category_id, item.type, item.name, item.code, item.description, item.unit, item.recurrence, item.unit_price, item.is_active, item.external_id, item.external_source, req.userId]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Error creating catalog item:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/catalog/items/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const item = normalizeCatalogItemBody(req.body);
    if (!item.name) return res.status(400).json({ error: 'Name is required' });

    const result = await query(
      `UPDATE crm_catalog_items
       SET category_id = $1, type = $2, name = $3, code = $4, description = $5,
           unit = $6, recurrence = $7, unit_price = $8, is_active = $9,
           external_id = $10, external_source = $11, updated_at = NOW()
       WHERE id = $12 AND organization_id = $13
       RETURNING *`,
      [item.category_id, item.type, item.name, item.code, item.description, item.unit, item.recurrence, item.unit_price, item.is_active, item.external_id, item.external_source, req.params.id, org.organization_id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Item not found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating catalog item:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/catalog/items/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const result = await query('DELETE FROM crm_catalog_items WHERE id = $1 AND organization_id = $2 RETURNING id', [req.params.id, org.organization_id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Item not found' });
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting catalog item:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// DEAL ITEMS
// ============================================

router.get('/deals/:id/items', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      `SELECT * FROM crm_deal_items
       WHERE deal_id = $1 AND organization_id = $2
       ORDER BY created_at ASC`,
      [req.params.id, org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching deal items:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/deals/:id/items', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const { catalog_item_id } = req.body;
    if (!catalog_item_id) return res.status(400).json({ error: 'Catalog item is required' });

    const catalog = await query(
      `SELECT i.*, c.name AS category_name
       FROM crm_catalog_items i
       LEFT JOIN crm_catalog_categories c ON c.id = i.category_id
       WHERE i.id = $1 AND i.organization_id = $2`,
      [catalog_item_id, org.organization_id]
    );
    const item = catalog.rows[0];
    if (!item) return res.status(404).json({ error: 'Catalog item not found' });

    const quantity = Number(req.body.quantity || 1);
    const unitPrice = Number(req.body.unit_price ?? item.unit_price);
    const discountPercent = Number(req.body.discount_percent || 0);

    const result = await query(
      `INSERT INTO crm_deal_items
       (organization_id, deal_id, catalog_item_id, category_name, item_type, name, code, description,
        unit, recurrence, quantity, unit_price, discount_percent, external_id, external_source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING *`,
      [
        org.organization_id, req.params.id, item.id, item.category_name, item.type, item.name, item.code,
        item.description, item.unit, item.recurrence, quantity, unitPrice, discountPercent,
        item.external_id, item.external_source, req.userId,
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Error adding deal item:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/deals/:id/items/:itemId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const quantity = Number(req.body.quantity);
    const unitPrice = Number(req.body.unit_price);
    const discountPercent = Number(req.body.discount_percent || 0);
    if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) {
      return res.status(400).json({ error: 'Invalid quantity or price' });
    }

    const result = await query(
      `UPDATE crm_deal_items
       SET quantity = $1, unit_price = $2, discount_percent = $3
       WHERE id = $4 AND deal_id = $5 AND organization_id = $6
       RETURNING *`,
      [quantity, unitPrice, discountPercent, req.params.itemId, req.params.id, org.organization_id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Deal item not found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error updating deal item:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/deals/:id/items/:itemId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      'DELETE FROM crm_deal_items WHERE id = $1 AND deal_id = $2 AND organization_id = $3 RETURNING id',
      [req.params.itemId, req.params.id, org.organization_id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Deal item not found' });
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting deal item:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// PROPOSAL TEMPLATE
// ============================================

router.get('/proposal-template', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query('SELECT * FROM crm_proposal_templates WHERE organization_id = $1', [org.organization_id]);
    res.json(result.rows[0] || null);
  } catch (error) {
    if (error.code === '42P01') return res.json(null);
    console.error('Error fetching proposal template:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/proposal-template', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org || !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const clean = (value) => value == null ? null : String(value).trim() || null;
    const result = await query(
      `INSERT INTO crm_proposal_templates
       (organization_id, logo_url, header_text, description, footer_text, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (organization_id) DO UPDATE SET
         logo_url = EXCLUDED.logo_url,
         header_text = EXCLUDED.header_text,
         description = EXCLUDED.description,
         footer_text = EXCLUDED.footer_text,
         updated_at = NOW()
       RETURNING *`,
      [org.organization_id, clean(req.body.logo_url), clean(req.body.header_text), clean(req.body.description), clean(req.body.footer_text), req.userId]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error saving proposal template:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// PROPOSALS
// ============================================

function serializeProposal(proposal, items) {
  return { ...proposal, items };
}

router.get('/deals/:id/proposals', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const result = await query(
      `SELECT * FROM crm_proposals
       WHERE deal_id = $1 AND organization_id = $2
       ORDER BY created_at DESC`,
      [req.params.id, org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    if (error.code === '42P01') return res.json([]);
    console.error('Error fetching proposals:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/deals/:id/proposals/:proposalId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const proposal = await getProposalBase(org.organization_id, req.params.proposalId);
    if (!proposal || proposal.deal_id !== req.params.id) return res.status(404).json({ error: 'Proposal not found' });
    const items = await query('SELECT * FROM crm_proposal_items WHERE proposal_id = $1 ORDER BY position ASC', [req.params.proposalId]);
    res.json(serializeProposal(proposal, items.rows));
  } catch (error) {
    console.error('Error fetching proposal:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/deals/:id/proposals', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const deal = await query('SELECT * FROM crm_deals WHERE id = $1 AND organization_id = $2', [req.params.id, org.organization_id]);
    if (!deal.rows[0]) return res.status(404).json({ error: 'Deal not found' });

    const contactResult = await query(
      `SELECT cnt.name, cnt.phone, cnt.email
       FROM crm_deal_contacts dc
       JOIN contacts cnt ON cnt.id = dc.contact_id
       WHERE dc.deal_id = $1
       ORDER BY dc.is_primary DESC, dc.created_at ASC
       LIMIT 1`,
      [req.params.id]
    );
    const contact = contactResult.rows[0];

    const title = String(req.body.title || `Proposta - ${deal.rows[0].title}`).trim();
    const validityDays = Number(req.body.validity_days || 15);
    const globalDiscount = Number(req.body.discount_percent || 0);
    const subtotal = 0;
    const discountAmount = 0;
    const total = 0;
    const { randomUUID } = await import('node:crypto');
    const templateResult = await query('SELECT * FROM crm_proposal_templates WHERE organization_id = $1', [org.organization_id]);
    const template = templateResult.rows[0];

    const result = await query(
      `INSERT INTO crm_proposals
       (organization_id, deal_id, number, title, template_logo_url, template_header_text, template_description, template_footer_text,
        customer_name, customer_document, customer_email, customer_phone,
        notes, payment_terms, validity_days, discount_percent, subtotal, discount_amount, total, public_token, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING *`,
      [
        org.organization_id, req.params.id,
        `PROP-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`,
        title,
        template?.logo_url || null,
        template?.header_text || null,
        template?.description || null,
        template?.footer_text || null,
        req.body.customer_name || contact?.name || deal.rows[0].title || null,
        req.body.customer_document || null,
        req.body.customer_email || contact?.email || null,
        req.body.customer_phone || contact?.phone || null,
        req.body.notes || null,
        req.body.payment_terms || null,
        validityDays,
        globalDiscount,
        subtotal,
        discountAmount,
        total,
        randomUUID(),
        req.userId,
      ]
    );
    const proposal = result.rows[0];
    res.status(201).json(serializeProposal(proposal, []));
  } catch (error) {
    console.error('Error creating proposal:', error);
    res.status(500).json({ error: error.message });
  }
});

router.put('/deals/:id/proposals/:proposalId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const existing = await query('SELECT * FROM crm_proposals WHERE id = $1 AND deal_id = $2 AND organization_id = $3', [req.params.proposalId, req.params.id, org.organization_id]);
    if (!existing.rows[0]) return res.status(404).json({ error: 'Proposal not found' });
    if (existing.rows[0].status !== 'draft') return res.status(400).json({ error: 'Only draft proposals can be edited' });

    const result = await query(
      `UPDATE crm_proposals
       SET title = $1, customer_name = $2, customer_document = $3, customer_email = $4, customer_phone = $5,
           notes = $6, payment_terms = $7, payment_method = $8, validity_days = $9, discount_percent = $10, updated_at = NOW()
       WHERE id = $11 AND organization_id = $12
       RETURNING *`,
      [
        req.body.title || existing.rows[0].title,
        req.body.customer_name || null,
        req.body.customer_document || null,
        req.body.customer_email || null,
        req.body.customer_phone || null,
        req.body.notes || null,
        req.body.payment_terms || null,
        req.body.payment_method || null,
        Number(req.body.validity_days || existing.rows[0].validity_days),
        Number(req.body.discount_percent || 0),
        req.params.proposalId,
        org.organization_id,
      ]
    );

    let items = (await query('SELECT * FROM crm_proposal_items WHERE proposal_id = $1 ORDER BY position ASC', [req.params.proposalId])).rows;
    if (Array.isArray(req.body.items)) {
      await replaceProposalItems(req.params.proposalId, req.body.items);
      items = (await query('SELECT * FROM crm_proposal_items WHERE proposal_id = $1 ORDER BY position ASC', [req.params.proposalId])).rows;
    }
    const subtotal = items.reduce((sum, item) => sum + Number(item.total || 0), 0);
    const discountAmount = Math.round(subtotal * (Number(result.rows[0].discount_percent || 0) / 100) * 100) / 100;
    const total = Math.round((subtotal - discountAmount) * 100) / 100;
    const totals = await query('UPDATE crm_proposals SET subtotal = $1, discount_amount = $2, total = $3 WHERE id = $4 RETURNING *', [subtotal, discountAmount, total, req.params.proposalId]);
    res.json(serializeProposal(totals.rows[0], items));
  } catch (error) {
    console.error('Error updating proposal:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/deals/:id/proposals/:proposalId', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const existing = await query('SELECT status FROM crm_proposals WHERE id = $1 AND deal_id = $2 AND organization_id = $3', [req.params.proposalId, req.params.id, org.organization_id]);
    if (!existing.rows[0]) return res.status(404).json({ error: 'Proposal not found' });
    if (existing.rows[0].status !== 'draft' && !canManage(org.role)) return res.status(403).json({ error: 'Not authorized' });
    const result = await query(
      'DELETE FROM crm_proposals WHERE id = $1 AND deal_id = $2 AND organization_id = $3 RETURNING id',
      [req.params.proposalId, req.params.id, org.organization_id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Proposal not found' });
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting proposal:', error);
    res.status(500).json({ error: error.message });
  }
});

router.post('/deals/:id/proposals/:proposalId/send', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'No organization' });
    const requiresSignature = req.body.requires_signature === true;
    const result = await query(
      `UPDATE crm_proposals
       SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW(),
           requires_signature = $4
       WHERE id = $1 AND deal_id = $2 AND organization_id = $3 RETURNING *`,
      [req.params.proposalId, req.params.id, org.organization_id, requiresSignature]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Proposal not found' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error sending proposal:', error);
    res.status(500).json({ error: error.message });
  }
});

publicRouter.get('/:token', async (req, res) => {
  try {
    const proposal = await query(
      `SELECT p.*, d.title AS deal_title, d.company_id, c.name AS company_name
       FROM crm_proposals p
       JOIN crm_deals d ON d.id = p.deal_id
       LEFT JOIN crm_companies c ON c.id = d.company_id
       WHERE p.public_token = $1`,
      [req.params.token]
    ).then((result) => result.rows[0]);
    if (!proposal) return res.status(404).json({ error: 'Proposta indisponível' });
    await query('UPDATE crm_proposals SET opened_at = COALESCE(opened_at, NOW()), opened_count = COALESCE(opened_count, 0) + 1 WHERE id = $1', [proposal.id]);
    const items = await query('SELECT * FROM crm_proposal_items WHERE proposal_id = $1 ORDER BY position ASC', [proposal.id]);
    res.json(serializeProposal(proposal, items.rows));
  } catch (error) {
    console.error('Error fetching public proposal:', error);
    res.status(500).json({ error: error.message });
  }
});

publicRouter.post('/:token/decision', async (req, res) => {
  try {
    const decision = req.body.decision === 'approve' ? 'approved' : req.body.decision === 'reject' ? 'rejected' : null;
    if (!decision) return res.status(400).json({ error: 'Invalid decision' });
    const signatureImage = typeof req.body.signature_image === 'string' ? req.body.signature_image : null;
    const tokenResult = await query('SELECT * FROM crm_proposals WHERE public_token = $1', [req.params.token]);
    const proposal = tokenResult.rows[0];
    if (!proposal) return res.status(404).json({ error: 'Proposta indisponível' });
    if (proposal.decided_at) return res.status(400).json({ error: 'Proposta já respondida' });
    if (proposal.requires_signature && decision === 'approve' && !signatureImage) {
      return res.status(400).json({ error: 'Assinatura digital é obrigatória para aprovar esta proposta' });
    }

    const result = await query(
      `UPDATE crm_proposals
       SET status = $1, decided_at = NOW(), decision_notes = $2, updated_at = NOW(),
           signature_image = $4, signed_at = CASE WHEN $4 IS NOT NULL THEN NOW() ELSE NULL END
       WHERE id = $3 AND decided_at IS NULL
       RETURNING *`,
      [decision, req.body.notes || null, proposal.id, signatureImage]
    );
    if (!result.rows[0]) return res.status(400).json({ error: 'Proposta já respondida' });
    if (decision === 'approved') {
      await query('UPDATE crm_deals SET value = $1, last_activity_at = NOW() WHERE id = $2', [proposal.total, proposal.deal_id]);
    }
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error recording proposal decision:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
