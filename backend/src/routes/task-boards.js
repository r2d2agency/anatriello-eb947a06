import express from 'express';
import crypto from 'crypto';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logInfo, logError } from '../logger.js';
import { normalizeBrazilDateTime } from '../lib/timezone.js';
import { recordClientEvent } from '../lib/task-client-events.js';
import { ensureTaskTypesSchema, listTaskTypes, validTaskTypeId } from '../lib/task-types.js';
import { ensureSocialSchema } from '../lib/social-posts.js';

const router = express.Router();
router.use(authenticate);

// Self-healing: create tables if not exist
(async () => {
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS task_boards (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        is_global BOOLEAN DEFAULT false,
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS task_board_columns (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        board_id UUID NOT NULL REFERENCES task_boards(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        color VARCHAR(20) DEFAULT '#6B7280',
        position INTEGER DEFAULT 0,
        is_done_column BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS task_cards (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        board_id UUID NOT NULL REFERENCES task_boards(id) ON DELETE CASCADE,
        column_id UUID NOT NULL REFERENCES task_board_columns(id),
        title VARCHAR(500) NOT NULL,
        description TEXT,
        position INTEGER DEFAULT 0,
        assigned_to UUID REFERENCES users(id),
        created_by UUID NOT NULL REFERENCES users(id),
        due_date TIMESTAMPTZ,
        start_date TIMESTAMPTZ,
        priority VARCHAR(20) DEFAULT 'medium',
        cover_image_url TEXT,
        deal_id UUID,
        company_id UUID,
        contact_phone VARCHAR(50),
        contact_name VARCHAR(255),
        crm_task_id UUID,
        project_id UUID,
        status VARCHAR(20) DEFAULT 'open',
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS task_card_checklists (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        card_id UUID NOT NULL REFERENCES task_cards(id) ON DELETE CASCADE,
        title VARCHAR(255) NOT NULL,
        position INTEGER DEFAULT 0,
        template_id UUID,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS task_card_checklist_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        checklist_id UUID NOT NULL REFERENCES task_card_checklists(id) ON DELETE CASCADE,
        title VARCHAR(500) NOT NULL,
        is_completed BOOLEAN DEFAULT false,
        position INTEGER DEFAULT 0,
        due_date TIMESTAMPTZ,
        assigned_to UUID REFERENCES users(id),
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS task_card_attachments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        card_id UUID NOT NULL REFERENCES task_cards(id) ON DELETE CASCADE,
        file_url TEXT NOT NULL,
        file_name VARCHAR(255),
        file_type VARCHAR(100),
        file_size INTEGER,
        uploaded_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS task_card_comments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        card_id UUID NOT NULL REFERENCES task_cards(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id),
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS checklist_templates (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS checklist_template_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        template_id UUID NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE,
        title VARCHAR(500) NOT NULL,
        position INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // Indexes
    await query(`CREATE INDEX IF NOT EXISTS idx_task_boards_org ON task_boards(organization_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_board_columns_board ON task_board_columns(board_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_cards_board ON task_cards(board_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_cards_column ON task_cards(column_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_cards_assigned ON task_cards(assigned_to)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_cards_org ON task_cards(organization_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_card_checklists_card ON task_card_checklists(card_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_card_checklist_items_checklist ON task_card_checklist_items(checklist_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_card_attachments_card ON task_card_attachments(card_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_task_card_comments_card ON task_card_comments(card_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_checklist_templates_org ON checklist_templates(organization_id)`);
    // Self-heal: add project_id column if missing
    try { await query(`ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS project_id UUID`); } catch {}
    // Self-heal: add source_module column if missing
    try { await query(`ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS source_module VARCHAR(50)`); } catch {}
    // Portal do cliente: link público por quadro
    for (const sql of [
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_portal_token VARCHAR(64) UNIQUE`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_portal_enabled BOOLEAN DEFAULT false`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_name VARCHAR(255)`,
      `ALTER TABLE task_board_columns ADD COLUMN IF NOT EXISTS client_visible BOOLEAN DEFAULT true`,
      `ALTER TABLE task_board_columns ADD COLUMN IF NOT EXISTS client_label VARCHAR(255)`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS client_visible BOOLEAN DEFAULT true`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS client_requested BOOLEAN DEFAULT false`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS requester_name VARCHAR(120)`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS requester_department VARCHAR(120)`,
      `ALTER TABLE task_card_comments ALTER COLUMN user_id DROP NOT NULL`,
      `ALTER TABLE task_card_comments ADD COLUMN IF NOT EXISTS visibility VARCHAR(10) DEFAULT 'internal'`,
      `ALTER TABLE task_card_comments ADD COLUMN IF NOT EXISTS from_client BOOLEAN DEFAULT false`,
      `ALTER TABLE task_card_comments ADD COLUMN IF NOT EXISTS author_name VARCHAR(120)`,
      `ALTER TABLE task_card_attachments ADD COLUMN IF NOT EXISTS client_visible BOOLEAN DEFAULT false`,
      `ALTER TABLE task_card_attachments ADD COLUMN IF NOT EXISTS from_client BOOLEAN DEFAULT false`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_logo_url TEXT`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_welcome TEXT`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_whatsapp VARCHAR(255)`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_notify_enabled BOOLEAN DEFAULT false`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_notify_connection_id UUID`,
      `ALTER TABLE task_boards ADD COLUMN IF NOT EXISTS client_portal_origin VARCHAR(255)`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS client_event_at TIMESTAMPTZ`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS client_event VARCHAR(255)`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS client_notified_at TIMESTAMPTZ`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20)`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS approval_note TEXT`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS approval_requested_at TIMESTAMPTZ`,
      `ALTER TABLE task_cards ADD COLUMN IF NOT EXISTS approval_answered_at TIMESTAMPTZ`,
    ]) {
      try { await query(sql); } catch (e) { logError('[TaskBoards] portal column', e); }
    }
    try { await ensureTaskTypesSchema(); } catch {}
    try { await ensureSocialSchema(); } catch {}
    logInfo('[TaskBoards] Self-healing tables check complete');
  } catch (e) {
    logError('[TaskBoards] Self-healing error', e);
  }
})();

// Helper
export async function getUserOrg(userId) {
  const result = await query(
    `SELECT om.organization_id,
            CASE WHEN COALESCE(u.is_superadmin, false) = true THEN 'owner' ELSE om.role END AS role,
            COALESCE(u.is_superadmin, false) AS is_superadmin
       FROM organization_members om
       LEFT JOIN users u ON u.id = om.user_id
      WHERE om.user_id = $1
      ORDER BY (CASE WHEN om.role = 'owner' THEN 0 WHEN om.role = 'admin' THEN 1 ELSE 2 END)
      LIMIT 1`,
    [userId]
  );
  if (result.rows[0]) return result.rows[0];

  const superadmin = await query(
    `SELECT id FROM users WHERE id = $1 AND is_superadmin = true LIMIT 1`,
    [userId]
  );
  if (superadmin.rows[0]) {
    const anyOrg = await query(`SELECT id AS organization_id FROM organizations ORDER BY created_at ASC LIMIT 1`);
    if (anyOrg.rows[0]) {
      return { organization_id: anyOrg.rows[0].organization_id, role: 'owner', is_superadmin: true };
    }
  }

  return undefined;
}

export function canManage(role) {
  return ['owner', 'admin', 'manager'].includes(role);
}

// ========== BOARDS ==========

// Helper: get group member user IDs for a manager/supervisor
async function getGroupMemberIds(userId, orgId) {
  // Get groups where user is supervisor
  const groups = await query(
    `SELECT gm2.user_id FROM crm_user_group_members gm
     JOIN crm_user_group_members gm2 ON gm2.group_id = gm.group_id
     WHERE gm.user_id = $1 AND gm.is_supervisor = true`,
    [userId]
  );
  return groups.rows.map(r => r.user_id);
}

// List boards (global + personal + managed users' boards for managers, all for admins)
router.get('/boards', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    let boardFilter;
    let params;

    if (['owner', 'admin'].includes(org.role)) {
      // Admins see ALL boards in the org
      boardFilter = `b.organization_id = $1`;
      params = [org.organization_id];
    } else if (org.role === 'manager') {
      // Managers see global + own + group members' boards
      const memberIds = await getGroupMemberIds(req.userId, org.organization_id);
      const allIds = [...new Set([req.userId, ...memberIds])];
      const placeholders = allIds.map((_, i) => `$${i + 2}`).join(',');
      boardFilter = `b.organization_id = $1 AND (b.is_global = true OR b.created_by IN (${placeholders}))`;
      params = [org.organization_id, ...allIds];
    } else {
      // Regular users: global + own
      boardFilter = `b.organization_id = $1 AND (b.is_global = true OR b.created_by = $2)`;
      params = [org.organization_id, req.userId];
    }

    const result = await query(
      `SELECT b.*, u.name as creator_name,
              (SELECT COUNT(*) FROM task_cards tc WHERE tc.board_id = b.id) as card_count
       FROM task_boards b
       LEFT JOIN users u ON u.id = b.created_by
       WHERE ${boardFilter}
       ORDER BY b.is_global DESC, b.created_at ASC`,
      params
    );
    res.json(result.rows);
  } catch (error) {
    logError('[TaskBoards] List boards error', error);
    res.status(500).json({ error: error.message });
  }
});

// Create board
router.post('/boards', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    const { name, is_global, columns } = req.body;

    // Only admins can create global boards
    if (is_global && !canManage(org.role)) {
      return res.status(403).json({ error: 'Sem permissão para criar quadro global' });
    }

    const result = await query(
      `INSERT INTO task_boards (organization_id, name, is_global, created_by)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [org.organization_id, name, is_global || false, req.userId]
    );

    const board = result.rows[0];

    // Create default columns if none provided
    const defaultCols = columns || [
      { name: 'A Fazer', color: '#6B7280', position: 0 },
      { name: 'Em Andamento', color: '#3B82F6', position: 1 },
      { name: 'Concluído', color: '#10B981', position: 2, is_done_column: true },
    ];

    for (const col of defaultCols) {
      await query(
        `INSERT INTO task_board_columns (board_id, name, color, position, is_done_column)
         VALUES ($1, $2, $3, $4, $5)`,
        [board.id, col.name, col.color || '#6B7280', col.position, col.is_done_column || false]
      );
    }

    res.json(board);
  } catch (error) {
    logError('[TaskBoards] Create board error', error);
    res.status(500).json({ error: error.message });
  }
});

// Update board
router.put('/boards/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    const { name } = req.body;
    const result = await query(
      `UPDATE task_boards SET name = $1, updated_at = NOW()
       WHERE id = $2 AND organization_id = $3
         AND (is_global = false AND created_by = $4 OR $5 = true)
       RETURNING *`,
      [name, req.params.id, org.organization_id, req.userId, canManage(org.role)]
    );

    if (!result.rows[0]) return res.status(404).json({ error: 'Quadro não encontrado' });
    res.json(result.rows[0]);
  } catch (error) {
    logError('[TaskBoards] Update board error', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete board (not the default global)
router.delete('/boards/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    // Check if it's the first global board (can't delete)
    const board = await query(
      `SELECT * FROM task_boards WHERE id = $1 AND organization_id = $2`,
      [req.params.id, org.organization_id]
    );
    if (!board.rows[0]) return res.status(404).json({ error: 'Quadro não encontrado' });

    const firstGlobal = await query(
      `SELECT id FROM task_boards WHERE organization_id = $1 AND is_global = true ORDER BY created_at ASC LIMIT 1`,
      [org.organization_id]
    );
    if (firstGlobal.rows[0]?.id === req.params.id) {
      return res.status(400).json({ error: 'Não é possível excluir o quadro global padrão' });
    }

    // Personal boards: only owner can delete. Global: only admin
    if (board.rows[0].is_global && !canManage(org.role)) {
      return res.status(403).json({ error: 'Sem permissão' });
    }
    if (!board.rows[0].is_global && board.rows[0].created_by !== req.userId) {
      return res.status(403).json({ error: 'Sem permissão' });
    }

    await query(`DELETE FROM task_boards WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    logError('[TaskBoards] Delete board error', error);
    res.status(500).json({ error: error.message });
  }
});

// ========== COLUMNS ==========

// List columns of a board
// Portal do cliente: ligar/desligar, nome do cliente e gerar novo link
router.post('/boards/:id/client-portal', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    const b = await query(`SELECT * FROM task_boards WHERE id = $1 AND organization_id = $2`, [req.params.id, org.organization_id]);
    const board = b.rows[0];
    if (!board) return res.status(404).json({ error: 'Quadro não encontrado' });
    if (board.created_by !== req.userId && !canManage(org.role)) {
      return res.status(403).json({ error: 'Só quem criou o quadro ou um gestor pode compartilhar com o cliente' });
    }
    const body = req.body || {};
    // Só letras e números: link do WhatsApp nunca corta no meio
    let token = board.client_portal_token;
    if (!token || body.regenerate === true) token = crypto.randomBytes(20).toString('hex');
    if (body.client_notify_connection_id) {
      const c = await query(`SELECT id FROM connections WHERE id = $1 AND organization_id = $2`, [body.client_notify_connection_id, org.organization_id]);
      if (!c.rows[0]) return res.status(400).json({ error: 'Conexão inválida' });
    }
    const origin = /^https?:\/\/[^/\s]+$/.test(String(req.headers.origin || '')) ? req.headers.origin : null;
    const sets = ['client_portal_token = $2', 'updated_at = NOW()'];
    const params = [board.id, token];
    const set = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    const text = (v, max) => (v === null ? null : String(v).trim().slice(0, max) || null);
    if (typeof body.enabled === 'boolean') set('client_portal_enabled', body.enabled);
    if (body.client_name !== undefined) set('client_name', text(body.client_name, 255));
    if (body.client_logo_url !== undefined) set('client_logo_url', text(body.client_logo_url, 2000));
    if (body.client_welcome !== undefined) set('client_welcome', text(body.client_welcome, 2000));
    if (body.client_whatsapp !== undefined) set('client_whatsapp', text(body.client_whatsapp, 255));
    if (typeof body.client_notify_enabled === 'boolean') set('client_notify_enabled', body.client_notify_enabled);
    if (typeof body.social_enabled === 'boolean' || body.social_handle !== undefined) await ensureSocialSchema();
    if (typeof body.social_enabled === 'boolean') set('social_enabled', body.social_enabled);
    if (body.social_handle !== undefined) set('social_handle', text(String(body.social_handle || '').replace(/^@+/, '').replace(/\s+/g, ''), 60));
    if (body.client_notify_connection_id !== undefined) set('client_notify_connection_id', body.client_notify_connection_id || null);
    if (origin) set('client_portal_origin', origin);
    const r = await query(
      `UPDATE task_boards SET ${sets.join(', ')} WHERE id = $1
        RETURNING id, client_portal_token, client_portal_enabled, client_name, client_logo_url, client_welcome,
                  client_whatsapp, client_notify_enabled, client_notify_connection_id${sets.some((s) => s.startsWith('social_')) ? ', social_enabled, social_handle' : ''}`,
      params
    );
    res.json(r.rows[0]);
  } catch (error) {
    logError('[TaskBoards] client portal', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/boards/:boardId/columns', async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM task_board_columns WHERE board_id = $1 ORDER BY position ASC`,
      [req.params.boardId]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Create column
router.post('/boards/:boardId/columns', async (req, res) => {
  try {
    const { name, color, is_done_column } = req.body;
    const maxPos = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 as next_pos FROM task_board_columns WHERE board_id = $1`,
      [req.params.boardId]
    );
    const result = await query(
      `INSERT INTO task_board_columns (board_id, name, color, position, is_done_column)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.params.boardId, name, color || '#6B7280', maxPos.rows[0].next_pos, is_done_column || false]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Update column
router.put('/columns/:id', async (req, res) => {
  try {
    const { name, color, is_done_column, client_visible, client_label } = req.body;
    const result = await query(
      `UPDATE task_board_columns SET name = COALESCE($1, name), color = COALESCE($2, color), is_done_column = COALESCE($3, is_done_column),
              client_visible = COALESCE($5, client_visible),
              client_label = CASE WHEN $6::boolean THEN NULLIF(TRIM($7::text), '') ELSE client_label END
       WHERE id = $4 RETURNING *`,
      [name, color, is_done_column, req.params.id,
       typeof client_visible === 'boolean' ? client_visible : null,
       client_label !== undefined, client_label ?? null]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete column
router.delete('/columns/:id', async (req, res) => {
  try {
    // Move cards to first column of same board
    const col = await query(`SELECT * FROM task_board_columns WHERE id = $1`, [req.params.id]);
    if (!col.rows[0]) return res.status(404).json({ error: 'Coluna não encontrada' });

    const firstCol = await query(
      `SELECT id FROM task_board_columns WHERE board_id = $1 AND id != $2 ORDER BY position ASC LIMIT 1`,
      [col.rows[0].board_id, req.params.id]
    );
    if (firstCol.rows[0]) {
      await query(`UPDATE task_cards SET column_id = $1 WHERE column_id = $2`, [firstCol.rows[0].id, req.params.id]);
    }
    await query(`DELETE FROM task_board_columns WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Reorder columns
router.put('/boards/:boardId/columns/reorder', async (req, res) => {
  try {
    const { column_ids } = req.body;
    for (let i = 0; i < column_ids.length; i++) {
      await query(`UPDATE task_board_columns SET position = $1 WHERE id = $2 AND board_id = $3`,
        [i, column_ids[i], req.params.boardId]);
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== CARDS ==========

// List cards of a board
router.get('/boards/:boardId/cards', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    // Check board access
    const board = await query(
      `SELECT * FROM task_boards WHERE id = $1 AND organization_id = $2`,
      [req.params.boardId, org.organization_id]
    );
    if (!board.rows[0]) return res.status(404).json({ error: 'Quadro não encontrado' });

    // Personal boards: admins can see all, managers can see group members', sellers only own
    if (!board.rows[0].is_global && board.rows[0].created_by !== req.userId) {
      if (['owner', 'admin'].includes(org.role)) {
        // admins can see all personal boards
      } else if (org.role === 'manager') {
        const memberIds = await getGroupMemberIds(req.userId, org.organization_id);
        if (!memberIds.includes(board.rows[0].created_by)) {
          return res.status(403).json({ error: 'Sem acesso a este quadro' });
        }
      } else {
        return res.status(403).json({ error: 'Sem acesso a este quadro' });
      }
    }

    const isManagerOrAdmin = canManage(org.role);
    const { filter_user, due_from, due_to, filter_type } = req.query;

    let extraFilters = '';
    const params = [req.params.boardId];
    let paramIdx = 2;

    // Role-based filtering
    if (!isManagerOrAdmin) {
      // Basic users (agent/vendedor): only see cards assigned to them or created by them (on ANY board)
      extraFilters += ` AND (tc.assigned_to = $${paramIdx} OR tc.created_by = $${paramIdx})`;
      params.push(req.userId);
      paramIdx++;
    } else if (isManagerOrAdmin && filter_user && filter_user !== 'all') {
      // Admin/manager filtering by specific user - only show cards assigned to that user
      extraFilters += ` AND tc.assigned_to = $${paramIdx}`;
      params.push(filter_user);
      paramIdx++;
    }

    // Date filters
    if (due_from) {
      extraFilters += ` AND tc.due_date >= $${paramIdx}`;
      params.push(due_from);
      paramIdx++;
    }
    if (due_to) {
      extraFilters += ` AND tc.due_date <= $${paramIdx}`;
      params.push(due_to);
      paramIdx++;
    }
    if (filter_type === 'none') {
      extraFilters += ` AND tc.type_id IS NULL`;
    } else if (filter_type && filter_type !== 'all') {
      extraFilters += ` AND tc.type_id = $${paramIdx}`;
      params.push(filter_type);
      paramIdx++;
    }

    const result = await query(
      `SELECT tc.*, u.name as assigned_name, cu.name as creator_name,
              d.title as deal_title, comp.name as company_name,
              (SELECT COUNT(*) FROM task_card_checklists tcl WHERE tcl.card_id = tc.id) as checklist_count,
              (SELECT COUNT(*) FROM task_card_checklist_items tci 
               JOIN task_card_checklists tcl2 ON tcl2.id = tci.checklist_id 
               WHERE tcl2.card_id = tc.id) as checklist_total,
              (SELECT COUNT(*) FROM task_card_checklist_items tci2 
               JOIN task_card_checklists tcl3 ON tcl3.id = tci2.checklist_id 
               WHERE tcl3.card_id = tc.id AND tci2.is_completed = true) as checklist_done,
              (SELECT COUNT(*) FROM task_card_attachments tca WHERE tca.card_id = tc.id) as attachment_count,
              (SELECT COUNT(*) FROM task_card_comments tcc WHERE tcc.card_id = tc.id) as comment_count,
              tt.name as type_name, tt.color as type_color
       FROM task_cards tc
       LEFT JOIN task_types tt ON tt.id = tc.type_id
       LEFT JOIN users u ON u.id = tc.assigned_to
       LEFT JOIN users cu ON cu.id = tc.created_by
       LEFT JOIN crm_deals d ON d.id = tc.deal_id
       LEFT JOIN crm_companies comp ON comp.id = tc.company_id
       WHERE tc.board_id = $1 ${extraFilters}
       ORDER BY tc.column_id, tc.position ASC`,
      params
    );
    res.json(result.rows);
  } catch (error) {
    logError('[TaskBoards] List cards error', error);
    res.status(500).json({ error: error.message });
  }
});

// Get single card detail
router.get('/cards/:id', async (req, res) => {
  try {
    const result = await query(
      `SELECT tc.*, u.name as assigned_name, cu.name as creator_name,
              d.title as deal_title, comp.name as company_name,
              p.title as project_title, ps.name as project_stage,
              COALESCE(b.client_portal_enabled, false) AS board_client_portal,
              tt.name as type_name, tt.color as type_color
       FROM task_cards tc
       LEFT JOIN task_boards b ON b.id = tc.board_id
       LEFT JOIN task_types tt ON tt.id = tc.type_id
       LEFT JOIN users u ON u.id = tc.assigned_to
       LEFT JOIN users cu ON cu.id = tc.created_by
       LEFT JOIN crm_deals d ON d.id = tc.deal_id
       LEFT JOIN crm_companies comp ON comp.id = tc.company_id
       LEFT JOIN projects p ON p.id = tc.project_id
       LEFT JOIN project_stages ps ON ps.id = p.stage_id
       WHERE tc.id = $1`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Card não encontrado' });

    // Get checklists with items
    const checklists = await query(
      `SELECT cl.*, json_agg(json_build_object(
         'id', cli.id, 'title', cli.title, 'is_completed', cli.is_completed,
         'position', cli.position, 'due_date', cli.due_date,
         'assigned_to', cli.assigned_to, 'completed_at', cli.completed_at
       ) ORDER BY cli.position) FILTER (WHERE cli.id IS NOT NULL) as items
       FROM task_card_checklists cl
       LEFT JOIN task_card_checklist_items cli ON cli.checklist_id = cl.id
       WHERE cl.card_id = $1
       GROUP BY cl.id
       ORDER BY cl.position`,
      [req.params.id]
    );

    // Get attachments
    const attachments = await query(
      `SELECT a.*, u.name as uploaded_by_name FROM task_card_attachments a
       LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.card_id = $1 ORDER BY a.created_at DESC`,
      [req.params.id]
    );

    // Get comments
    const comments = await query(
      `SELECT c.*, COALESCE(u.name, c.author_name, 'Cliente') as user_name FROM task_card_comments c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE c.card_id = $1 ORDER BY c.created_at ASC`,
      [req.params.id]
    );

    res.json({
      ...result.rows[0],
      checklists: checklists.rows,
      attachments: attachments.rows,
      comments: comments.rows,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Create card
router.post('/cards', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    const { board_id, column_id, title, description, assigned_to, due_date, start_date, priority, deal_id, company_id, contact_phone, contact_name, cover_image_url, source_module, type_id } = req.body;

    // Check board access
    const board = await query(`SELECT * FROM task_boards WHERE id = $1 AND organization_id = $2`, [board_id, org.organization_id]);
    if (!board.rows[0]) return res.status(404).json({ error: 'Quadro não encontrado' });

    // Personal boards: assignee is always the user
    const finalAssignee = board.rows[0].is_global ? (assigned_to || req.userId) : req.userId;
    const normalizedDueDate = normalizeBrazilDateTime(due_date);
    const normalizedStartDate = normalizeBrazilDateTime(start_date);

    const maxPos = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 as next_pos FROM task_cards WHERE column_id = $1`,
      [column_id]
    );

    const result = await query(
      `INSERT INTO task_cards (organization_id, board_id, column_id, title, description, position, assigned_to, created_by, due_date, start_date, priority, deal_id, company_id, contact_phone, contact_name, cover_image_url, source_module)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING *`,
      [org.organization_id, board_id, column_id, title, description, maxPos.rows[0].next_pos, finalAssignee, req.userId, normalizedDueDate, normalizedStartDate, priority || 'medium', deal_id, company_id, contact_phone, contact_name, cover_image_url, source_module || 'manual']
    );
    const typeId = await validTaskTypeId(org.organization_id, type_id);
    if (typeId) {
      await query(`UPDATE task_cards SET type_id = $1 WHERE id = $2`, [typeId, result.rows[0].id]);
      result.rows[0].type_id = typeId;
    }
    res.json(result.rows[0]);
  } catch (error) {
    logError('[TaskBoards] Create card error', error);
    res.status(500).json({ error: error.message });
  }
});

// Update card
router.put('/cards/:id', async (req, res) => {
  try {
    const { title, description, assigned_to, due_date, start_date, priority, cover_image_url, deal_id, company_id, contact_phone, contact_name, status, project_id, client_visible } = req.body;
    // Tipo: precisa ser um tipo ativo da empresa do card (null limpa)
    let typeValue;
    if (req.body.type_id === null || req.body.type_id === '') {
      typeValue = null;
    } else if (req.body.type_id !== undefined) {
      const owner = await query(`SELECT organization_id FROM task_cards WHERE id = $1`, [req.params.id]);
      typeValue = owner.rows[0] ? await validTaskTypeId(owner.rows[0].organization_id, req.body.type_id) : null;
      if (!typeValue) return res.status(400).json({ error: 'Tipo de tarefa inválido' });
    }

    const updates = [];
    const params = [];
    let paramIdx = 1;

    const fields = {
      title, description, assigned_to,
      due_date: due_date === undefined ? undefined : normalizeBrazilDateTime(due_date),
      start_date: start_date === undefined ? undefined : normalizeBrazilDateTime(start_date),
      priority, cover_image_url, deal_id, company_id, contact_phone, contact_name, status, project_id,
      client_visible: typeof client_visible === 'boolean' ? client_visible : undefined,
      type_id: typeValue,
    };
    for (const [key, val] of Object.entries(fields)) {
      if (val !== undefined) {
        updates.push(`${key} = $${paramIdx}`);
        params.push(val);
        paramIdx++;
      }
    }

    if (status === 'completed') {
      updates.push(`completed_at = NOW()`);
    } else if (status !== undefined) {
      updates.push(`completed_at = NULL`);
    }

    updates.push('updated_at = NOW()');
    params.push(req.params.id);

    const result = await query(
      `UPDATE task_cards SET ${updates.join(', ')} WHERE id = $${paramIdx} RETURNING *`,
      params
    );

    // Sync back to CRM task if this card is linked to one.
    try {
      const card = result.rows[0];
      if (card?.crm_task_id && status !== undefined) {
        if (status === 'completed') {
          await query(
            `UPDATE crm_tasks SET status = 'completed', completed_at = NOW(), completed_by = $1, updated_at = NOW() WHERE id = $2`,
            [req.userId, card.crm_task_id]
          );
        } else {
          await query(
            `UPDATE crm_tasks SET status = 'pending', completed_at = NULL, completed_by = NULL, updated_at = NOW() WHERE id = $1`,
            [card.crm_task_id]
          );
        }
      }
    } catch (syncErr) {
      console.error('Error syncing CRM task from card update:', syncErr);
    }

    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Move card (change column and/or position)
router.post('/cards/:id/move', async (req, res) => {
  try {
    const { column_id, position, board_id } = req.body;
    const before = await query(`SELECT column_id FROM task_cards WHERE id = $1`, [req.params.id]);
    const previousColumn = before.rows[0]?.column_id;

    if (board_id) {
      // Moving to another board - get first column
      const firstCol = await query(
        `SELECT id FROM task_board_columns WHERE board_id = $1 ORDER BY position ASC LIMIT 1`,
        [board_id]
      );
      if (!firstCol.rows[0]) return res.status(400).json({ error: 'Quadro destino sem colunas' });

      await query(
        `UPDATE task_cards SET board_id = $1, column_id = $2, position = 0, updated_at = NOW() WHERE id = $3`,
        [board_id, firstCol.rows[0].id, req.params.id]
      );
    } else if (column_id !== undefined) {
      const pos = position !== undefined ? position : 0;
      await query(
        `UPDATE task_cards SET column_id = $1, position = $2, updated_at = NOW() WHERE id = $3`,
        [column_id, pos, req.params.id]
      );
    }

    // Sync card status (and linked CRM task) based on the destination column.
    try {
      if (column_id !== undefined) {
        const destCol = await query(
          `SELECT is_done_column FROM task_board_columns WHERE id = $1`,
          [column_id]
        );
        const isDone = !!destCol.rows[0]?.is_done_column;
        await query(
          `UPDATE task_cards SET status = $1, completed_at = ${isDone ? 'NOW()' : 'NULL'} WHERE id = $2`,
          [isDone ? 'completed' : 'open', req.params.id]
        );
        const cardRes = await query(`SELECT crm_task_id FROM task_cards WHERE id = $1`, [req.params.id]);
        const crmTaskId = cardRes.rows[0]?.crm_task_id;
        if (crmTaskId) {
          if (isDone) {
            await query(
              `UPDATE crm_tasks SET status = 'completed', completed_at = NOW(), completed_by = $1, updated_at = NOW() WHERE id = $2`,
              [req.userId, crmTaskId]
            );
          } else {
            await query(
              `UPDATE crm_tasks SET status = 'pending', completed_at = NULL, completed_by = NULL, updated_at = NOW() WHERE id = $1`,
              [crmTaskId]
            );
          }
        }
      }
    } catch (syncErr) {
      console.error('Error syncing CRM task from card move:', syncErr);
    }

    // Avisa o cliente do portal quando o card muda de etapa
    if (!board_id && column_id && previousColumn && column_id !== previousColumn) {
      const col = await query(`SELECT COALESCE(NULLIF(client_label, ''), name) AS label FROM task_board_columns WHERE id = $1`, [column_id]);
      await recordClientEvent(req.params.id, `agora está em "${col.rows[0]?.label || 'outra etapa'}"`);
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== TIPOS DE TAREFA ==========
const TYPE_COLOR = /^#[0-9a-fA-F]{6}$/;

router.get('/task-types', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    res.json(await listTaskTypes(org.organization_id));
  } catch (error) {
    logError('[TaskBoards] list types', error);
    res.status(500).json({ error: error.message });
  }
});

async function typeNameTaken(orgId, name, exceptId = null) {
  const r = await query(
    `SELECT 1 FROM task_types WHERE organization_id = $1 AND LOWER(name) = LOWER($2) AND archived_at IS NULL AND id IS DISTINCT FROM $3`,
    [orgId, name, exceptId]
  );
  return !!r.rows[0];
}

function typeError(res, error) {
  if (error.code === '23505') return res.status(409).json({ error: 'Já existe um tipo com esse nome' });
  logError('[TaskBoards] task type', error);
  return res.status(500).json({ error: error.message });
}

router.post('/task-types', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores mudam os tipos' });
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'Dê um nome ao tipo' });
    const color = TYPE_COLOR.test(req.body?.color || '') ? req.body.color : '#6366f1';
    await listTaskTypes(org.organization_id); // garante tabela e padrões
    if (await typeNameTaken(org.organization_id, name)) return res.status(409).json({ error: 'Já existe um tipo com esse nome' });
    const r = await query(
      `INSERT INTO task_types (organization_id, name, color, client_visible, position)
       VALUES ($1, $2, $3, $4, (SELECT COALESCE(MAX(position), -1) + 1 FROM task_types WHERE organization_id = $1))
       RETURNING id, name, color, position, client_visible`,
      [org.organization_id, name, color, req.body?.client_visible !== false]
    );
    res.status(201).json(r.rows[0]);
  } catch (error) {
    typeError(res, error);
  }
});

router.put('/task-types/reorder', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores mudam os tipos' });
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 200) : [];
    for (const [i, id] of ids.entries()) {
      await query(`UPDATE task_types SET position = $1 WHERE id = $2 AND organization_id = $3`, [i, id, org.organization_id]);
    }
    res.json({ ok: true });
  } catch (error) {
    typeError(res, error);
  }
});

router.put('/task-types/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores mudam os tipos' });
    const b = req.body || {};
    const name = b.name === undefined ? null : String(b.name).trim().slice(0, 60);
    if (name === '') return res.status(400).json({ error: 'Dê um nome ao tipo' });
    const color = b.color === undefined ? null : TYPE_COLOR.test(b.color) ? b.color : null;
    if (b.color !== undefined && !color) return res.status(400).json({ error: 'Cor inválida' });
    if (name && await typeNameTaken(org.organization_id, name, req.params.id)) return res.status(409).json({ error: 'Já existe um tipo com esse nome' });
    const r = await query(
      `UPDATE task_types SET name = COALESCE($1, name), color = COALESCE($2, color),
              client_visible = COALESCE($3, client_visible)
        WHERE id = $4 AND organization_id = $5 AND archived_at IS NULL
        RETURNING id, name, color, position, client_visible`,
      [name, color, typeof b.client_visible === 'boolean' ? b.client_visible : null, req.params.id, org.organization_id]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Tipo não encontrado' });
    res.json(r.rows[0]);
  } catch (error) {
    typeError(res, error);
  }
});

// Excluir arquiva: os cards que já usam o tipo continuam mostrando
router.delete('/task-types/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Só administradores e gestores mudam os tipos' });
    const r = await query(
      `UPDATE task_types SET archived_at = NOW() WHERE id = $1 AND organization_id = $2 AND archived_at IS NULL RETURNING id`,
      [req.params.id, org.organization_id]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Tipo não encontrado' });
    res.json({ ok: true });
  } catch (error) {
    typeError(res, error);
  }
});

// Pedir aprovação do cliente (aparece em destaque no portal e avisa no WhatsApp)
router.post('/cards/:id/request-approval', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    const note = String(req.body?.note || '').trim().slice(0, 2000) || null;
    const r = await query(
      `UPDATE task_cards tc SET approval_status = 'pending', approval_note = $1, approval_requested_at = NOW(),
              approval_answered_at = NULL, updated_at = NOW()
         FROM task_boards b
        WHERE tc.id = $2 AND tc.organization_id = $3 AND b.id = tc.board_id AND b.client_portal_enabled = true
        RETURNING tc.id`,
      [note, req.params.id, org.organization_id]
    );
    if (!r.rows[0]) return res.status(400).json({ error: 'Ligue o link do cliente neste quadro para pedir aprovação' });
    await query(
      `INSERT INTO task_card_comments (card_id, user_id, content, visibility) VALUES ($1, $2, $3, 'client')`,
      [req.params.id, req.userId, `📝 Pedido de aprovação${note ? `: ${note}` : ''}`]
    );
    await recordClientEvent(req.params.id, 'aguarda a sua aprovação', { force: true });
    res.json({ ok: true });
  } catch (error) {
    logError('[TaskBoards] request approval', error);
    res.status(500).json({ error: error.message });
  }
});

// Cancelar o pedido de aprovação
router.delete('/cards/:id/request-approval', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    await query(
      `UPDATE task_cards SET approval_status = NULL, approval_note = NULL WHERE id = $1 AND organization_id = $2 AND approval_status = 'pending'`,
      [req.params.id, org.organization_id]
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Duplicate card
router.post('/cards/:id/duplicate', async (req, res) => {
  try {
    const { target_board_id } = req.body;
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    // Get original card
    const original = await query(`SELECT * FROM task_cards WHERE id = $1`, [req.params.id]);
    if (!original.rows[0]) return res.status(404).json({ error: 'Card não encontrado' });

    const card = original.rows[0];
    const boardId = target_board_id || card.board_id;

    // Get first column of target board
    const firstCol = await query(
      `SELECT id FROM task_board_columns WHERE board_id = $1 ORDER BY position ASC LIMIT 1`,
      [boardId]
    );
    if (!firstCol.rows[0]) return res.status(400).json({ error: 'Quadro sem colunas' });

    const maxPos = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 as next_pos FROM task_cards WHERE column_id = $1`,
      [firstCol.rows[0].id]
    );

    const result = await query(
      `INSERT INTO task_cards (organization_id, board_id, column_id, title, description, position, assigned_to, created_by, due_date, start_date, priority, deal_id, company_id, contact_phone, contact_name, cover_image_url, project_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING *`,
      [card.organization_id, boardId, firstCol.rows[0].id, card.title + ' (cópia)', card.description, maxPos.rows[0].next_pos,
       card.assigned_to, req.userId, card.due_date, card.start_date, card.priority, card.deal_id, card.company_id,
       card.contact_phone, card.contact_name, card.cover_image_url, card.project_id]
    );
    if (card.type_id) await query(`UPDATE task_cards SET type_id = $1 WHERE id = $2`, [card.type_id, result.rows[0].id]);

    // Duplicate checklists and items
    const checklists = await query(`SELECT * FROM task_card_checklists WHERE card_id = $1 ORDER BY position`, [card.id]);
    for (const cl of checklists.rows) {
      const newCl = await query(
        `INSERT INTO task_card_checklists (card_id, title, position, template_id) VALUES ($1, $2, $3, $4) RETURNING id`,
        [result.rows[0].id, cl.title, cl.position, cl.template_id]
      );
      const items = await query(`SELECT * FROM task_card_checklist_items WHERE checklist_id = $1 ORDER BY position`, [cl.id]);
      for (const item of items.rows) {
        await query(
          `INSERT INTO task_card_checklist_items (checklist_id, title, position, due_date) VALUES ($1, $2, $3, $4)`,
          [newCl.rows[0].id, item.title, item.position, item.due_date]
        );
      }
    }

    res.json(result.rows[0]);
  } catch (error) {
    logError('[TaskBoards] Duplicate card error', error);
    res.status(500).json({ error: error.message });
  }
});

// Delete card
router.delete('/cards/:id', async (req, res) => {
  try {
    await query(`DELETE FROM task_cards WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== CHECKLISTS ==========

// Add checklist to card
router.post('/cards/:cardId/checklists', async (req, res) => {
  try {
    const { title, template_id } = req.body;
    const maxPos = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 as p FROM task_card_checklists WHERE card_id = $1`,
      [req.params.cardId]
    );

    const result = await query(
      `INSERT INTO task_card_checklists (card_id, title, position, template_id)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.params.cardId, title, maxPos.rows[0].p, template_id]
    );

    // If from template, copy items
    if (template_id) {
      const templateItems = await query(
        `SELECT * FROM checklist_template_items WHERE template_id = $1 ORDER BY position`,
        [template_id]
      );
      for (const item of templateItems.rows) {
        await query(
          `INSERT INTO task_card_checklist_items (checklist_id, title, position)
           VALUES ($1, $2, $3)`,
          [result.rows[0].id, item.title, item.position]
        );
      }
    }

    // Return checklist with items
    const items = await query(
      `SELECT * FROM task_card_checklist_items WHERE checklist_id = $1 ORDER BY position`,
      [result.rows[0].id]
    );

    res.json({ ...result.rows[0], items: items.rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete checklist
router.delete('/checklists/:id', async (req, res) => {
  try {
    await query(`DELETE FROM task_card_checklists WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Add checklist item
router.post('/checklists/:checklistId/items', async (req, res) => {
  try {
    const { title } = req.body;
    const maxPos = await query(
      `SELECT COALESCE(MAX(position), -1) + 1 as p FROM task_card_checklist_items WHERE checklist_id = $1`,
      [req.params.checklistId]
    );
    const result = await query(
      `INSERT INTO task_card_checklist_items (checklist_id, title, position)
       VALUES ($1, $2, $3) RETURNING *`,
      [req.params.checklistId, title, maxPos.rows[0].p]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Toggle checklist item
router.put('/checklist-items/:id', async (req, res) => {
  try {
    const { is_completed, title, due_date } = req.body;
    const updates = [];
    const params = [];
    let idx = 1;

    if (is_completed !== undefined) {
      updates.push(`is_completed = $${idx}`);
      params.push(is_completed);
      idx++;
      updates.push(is_completed ? `completed_at = NOW()` : `completed_at = NULL`);
    }
    if (title !== undefined) {
      updates.push(`title = $${idx}`);
      params.push(title);
      idx++;
    }
    if (due_date !== undefined) {
      updates.push(`due_date = $${idx}`);
      params.push(normalizeBrazilDateTime(due_date));
      idx++;
    }

    params.push(req.params.id);
    const result = await query(
      `UPDATE task_card_checklist_items SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
      params
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete checklist item
router.delete('/checklist-items/:id', async (req, res) => {
  try {
    await query(`DELETE FROM task_card_checklist_items WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== ATTACHMENTS ==========

router.post('/cards/:cardId/attachments', async (req, res) => {
  try {
    const { file_url, file_name, file_type, file_size, client_visible } = req.body;
    const result = await query(
      `INSERT INTO task_card_attachments (card_id, file_url, file_name, file_type, file_size, uploaded_by, client_visible)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [req.params.cardId, file_url, file_name, file_type, file_size, req.userId, client_visible === true]
    );
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Mostrar ou esconder um anexo no portal do cliente
router.patch('/attachments/:id', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    const r = await query(
      `UPDATE task_card_attachments a SET client_visible = $1
         FROM task_cards tc
        WHERE a.id = $2 AND tc.id = a.card_id AND tc.organization_id = $3
        RETURNING a.*`,
      [req.body?.client_visible === true, req.params.id, org.organization_id]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Anexo não encontrado' });
    if (r.rows[0].client_visible) await recordClientEvent(r.rows[0].card_id, 'tem um arquivo novo para você');
    res.json(r.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/attachments/:id', async (req, res) => {
  try {
    await query(`DELETE FROM task_card_attachments WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== COMMENTS ==========

router.post('/cards/:cardId/comments', async (req, res) => {
  try {
    const { content, visibility } = req.body;
    const result = await query(
      `INSERT INTO task_card_comments (card_id, user_id, content, visibility)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.params.cardId, req.userId, content, visibility === 'client' ? 'client' : 'internal']
    );
    if (visibility === 'client') await recordClientEvent(req.params.cardId, 'a equipe deixou uma mensagem');
    const comment = await query(
      `SELECT c.*, u.name as user_name FROM task_card_comments c
       LEFT JOIN users u ON u.id = c.user_id WHERE c.id = $1`,
      [result.rows[0].id]
    );
    res.json(comment.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/comments/:id', async (req, res) => {
  try {
    await query(`DELETE FROM task_card_comments WHERE id = $1 AND user_id = $2`, [req.params.id, req.userId]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== CHECKLIST TEMPLATES ==========

router.get('/checklist-templates', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    const result = await query(
      `SELECT ct.*, u.name as creator_name,
              json_agg(json_build_object('id', cti.id, 'title', cti.title, 'position', cti.position)
                ORDER BY cti.position) FILTER (WHERE cti.id IS NOT NULL) as items
       FROM checklist_templates ct
       LEFT JOIN users u ON u.id = ct.created_by
       LEFT JOIN checklist_template_items cti ON cti.template_id = ct.id
       WHERE ct.organization_id = $1
       GROUP BY ct.id, u.name
       ORDER BY ct.created_at DESC`,
      [org.organization_id]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/checklist-templates', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    const { name, items } = req.body;
    const result = await query(
      `INSERT INTO checklist_templates (organization_id, name, created_by)
       VALUES ($1, $2, $3) RETURNING *`,
      [org.organization_id, name, req.userId]
    );

    if (items?.length) {
      for (let i = 0; i < items.length; i++) {
        await query(
          `INSERT INTO checklist_template_items (template_id, title, position)
           VALUES ($1, $2, $3)`,
          [result.rows[0].id, items[i].title, i]
        );
      }
    }

    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/checklist-templates/:id', async (req, res) => {
  try {
    const { name, items } = req.body;
    await query(`UPDATE checklist_templates SET name = $1, updated_at = NOW() WHERE id = $2`, [name, req.params.id]);

    // Replace items
    if (items) {
      await query(`DELETE FROM checklist_template_items WHERE template_id = $1`, [req.params.id]);
      for (let i = 0; i < items.length; i++) {
        await query(
          `INSERT INTO checklist_template_items (template_id, title, position)
           VALUES ($1, $2, $3)`,
          [req.params.id, items[i].title, i]
        );
      }
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/checklist-templates/:id', async (req, res) => {
  try {
    await query(`DELETE FROM checklist_templates WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ========== MIGRATE CRM TASKS ==========

router.post('/migrate-crm-tasks', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });
    if (!canManage(org.role)) return res.status(403).json({ error: 'Sem permissão' });

    // Get or create default global board
    let board = await query(
      `SELECT id FROM task_boards WHERE organization_id = $1 AND is_global = true ORDER BY created_at ASC LIMIT 1`,
      [org.organization_id]
    );

    if (!board.rows[0]) {
      // Create default global board
      const newBoard = await query(
        `INSERT INTO task_boards (organization_id, name, is_global, created_by)
         VALUES ($1, 'Tarefas Gerais', true, $2) RETURNING id`,
        [org.organization_id, req.userId]
      );
      board = { rows: [newBoard.rows[0]] };

      // Create default columns
      const cols = [
        { name: 'A Fazer', color: '#6B7280', position: 0 },
        { name: 'Em Andamento', color: '#3B82F6', position: 1 },
        { name: 'Concluído', color: '#10B981', position: 2, is_done: true },
      ];
      for (const c of cols) {
        await query(
          `INSERT INTO task_board_columns (board_id, name, color, position, is_done_column)
           VALUES ($1, $2, $3, $4, $5)`,
          [board.rows[0].id, c.name, c.color, c.position, c.is_done || false]
        );
      }
    }

    const boardId = board.rows[0].id;
    const columns = await query(
      `SELECT * FROM task_board_columns WHERE board_id = $1 ORDER BY position ASC`,
      [boardId]
    );

    if (!columns.rows.length) return res.status(400).json({ error: 'Quadro sem colunas' });

    const firstCol = columns.rows[0].id;
    const doneCol = columns.rows.find(c => c.is_done_column)?.id || columns.rows[columns.rows.length - 1].id;

    // Get existing CRM tasks not yet migrated
    const crmTasks = await query(
      `SELECT t.* FROM crm_tasks t
       WHERE t.organization_id = $1
         AND NOT EXISTS (SELECT 1 FROM task_cards tc WHERE tc.crm_task_id = t.id)
       ORDER BY t.created_at ASC`,
      [org.organization_id]
    );

    let migrated = 0;
    for (const task of crmTasks.rows) {
      const targetCol = task.status === 'completed' ? doneCol : firstCol;
      await query(
        `INSERT INTO task_cards (organization_id, board_id, column_id, title, description, assigned_to, created_by, due_date, priority, deal_id, company_id, crm_task_id, status, completed_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [org.organization_id, boardId, targetCol, task.title, task.description, task.assigned_to, task.created_by || req.userId, task.due_date, task.priority || 'medium', task.deal_id, task.company_id, task.id, task.status || 'open', task.completed_at, task.created_at]
      );
      migrated++;
    }

    res.json({ success: true, migrated });
  } catch (error) {
    logError('[TaskBoards] Migrate CRM tasks error', error);
    res.status(500).json({ error: error.message });
  }
});

// ========== ENSURE DEFAULT BOARD ==========

router.post('/ensure-default-board', async (req, res) => {
  try {
    const org = await getUserOrg(req.userId);
    if (!org) return res.status(403).json({ error: 'Sem organização' });

    let board = await query(
      `SELECT * FROM task_boards WHERE organization_id = $1 AND is_global = true ORDER BY created_at ASC LIMIT 1`,
      [org.organization_id]
    );

    if (!board.rows[0]) {
      const newBoard = await query(
        `INSERT INTO task_boards (organization_id, name, is_global, created_by)
         VALUES ($1, 'Tarefas Gerais', true, $2) RETURNING *`,
        [org.organization_id, req.userId]
      );
      board = { rows: [newBoard.rows[0]] };

      const cols = [
        { name: 'A Fazer', color: '#6B7280', position: 0 },
        { name: 'Em Andamento', color: '#3B82F6', position: 1 },
        { name: 'Concluído', color: '#10B981', position: 2, is_done: true },
      ];
      for (const c of cols) {
        await query(
          `INSERT INTO task_board_columns (board_id, name, color, position, is_done_column)
           VALUES ($1, $2, $3, $4, $5)`,
          [board.rows[0].id, c.name, c.color, c.position, c.is_done || false]
        );
      }
    }

    res.json(board.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
