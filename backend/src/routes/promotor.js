import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logInfo, logError } from '../logger.js';
import { getEmployeeCapabilities } from '../lib/colab-capabilities.js';

const router = express.Router();
router.use((req, res, next) => {
  // Skip auth for promotor app routes that use their own middleware
  const isPromotorRoute = req.path.startsWith('/login') ||
                          req.path.startsWith('/home') || 
                          req.path.startsWith('/punch') || 
                          req.path.startsWith('/overtime-request') ||
                          req.path.startsWith('/location-update') ||
                          req.path.startsWith('/punches') ||
                          req.path.startsWith('/documents') ||
                          req.path.startsWith('/inbound-documents') ||
                          req.path.startsWith('/payslips') ||
                          req.path.startsWith('/timesheets') ||
                          req.path.startsWith('/notifications') ||
                          req.path.startsWith('/settings') ||
                          req.path.startsWith('/change-password') ||
                          req.path.startsWith('/face-enrollment') ||
                          req.path.startsWith('/punch-adjustment') ||
                          req.path.startsWith('/mirror') ||
                          req.path.startsWith('/sync');

  if (isPromotorRoute) {
    return next();
  }
  return authenticate(req, res, next);
});

const BR_GEOCODE_USER_AGENT = 'Ayratech/1.0 (suporte@ayratech.app.br)';

function splitAddressAndNumber(address = '') {
  const normalized = String(address || '').trim().replace(/\s+/g, ' ');
  const match = normalized.match(/^(.*?)(?:,\s*|\s+)(?:n[ºo°.]?\s*)?(\d{1,6}[a-zA-Z]?)\s*$/i);
  if (!match) return { street: normalized, number: '' };
  return {
    street: String(match[1] || '').trim().replace(/,$/, ''),
    number: String(match[2] || '').trim(),
  };
}

function buildGeocodeCandidates({ address, address_number, complement, neighborhood, city, state, zip_code }) {
  const parsed = splitAddressAndNumber(address);
  const street = String(parsed.street || '').trim();
  const number = String(address_number || parsed.number || '').trim();
  const normalizedComplement = String(complement || '').trim();
  const cleanZip = String(zip_code || '').replace(/\D/g, '');
  const normalizedState = String(state || '').trim().toUpperCase();
  const streetWithNumber = [street, number].filter(Boolean).join(', ');
  const streetWithComplement = [streetWithNumber, normalizedComplement].filter(Boolean).join(', ');

  return [
    [streetWithComplement, neighborhood, `${city} - ${normalizedState}`, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithComplement, neighborhood, city, normalizedState, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithComplement, neighborhood, city, normalizedState, 'Brasil'].filter(Boolean).join(', '),
    [streetWithNumber, neighborhood, `${city} - ${normalizedState}`, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithNumber, neighborhood, city, normalizedState, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithNumber, neighborhood, city, normalizedState, 'Brasil'].filter(Boolean).join(', '),
    [street, neighborhood, city, normalizedState, cleanZip, 'Brasil'].filter(Boolean).join(', '),
  ].filter((candidate, index, arr) => candidate && arr.indexOf(candidate) === index);
}

// Auto-geocode using canonical Brazilian address + Nominatim
async function autoGeocode(address, city, state, zip_code, neighborhood, address_number = null, complement = null) {
  const candidates = buildGeocodeCandidates({ address, address_number, complement, neighborhood, city, state, zip_code });
  if (!candidates.length) return null;

  for (const candidate of candidates) {
    try {
      const q = encodeURIComponent(candidate);
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=br&q=${q}`, {
        headers: { 'User-Agent': BR_GEOCODE_USER_AGENT }
      });
      const data = await res.json();
      if (Array.isArray(data) && data[0]) {
        return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon), display_name: data[0].display_name };
      }
    } catch (_) {}
  }

  return null;
}

async function resolveOrganizationId(req) {
  const orgIdFromRequest =
    req.query?.org_id ||
    req.body?.organization_id ||
    req.organizationId ||
    req.user?.organization_id ||
    req.profile?.organization_id ||
    req.headers['x-organization-id'];

  if (orgIdFromRequest) return orgIdFromRequest;
  if (!req.userId) return null;

  const orgResult = await query(
    `SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`,
    [req.userId]
  );

  return orgResult.rows[0]?.organization_id || null;
}

async function tableExists(tableName) {
  const result = await query(`SELECT to_regclass($1) as table_name`, [tableName]);
  return Boolean(result.rows[0]?.table_name);
}

let attendanceSchemaPromise = null;
async function ensureAttendanceSchema() {
  if (attendanceSchemaPromise) return attendanceSchemaPromise;
  attendanceSchemaPromise = (async () => {
    await query(`
      CREATE TABLE IF NOT EXISTS time_punches (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL,
        employee_id UUID NOT NULL,
        punch_type VARCHAR(30) NOT NULL,
        punched_at TIMESTAMPTZ NOT NULL,
        latitude NUMERIC(10,7),
        longitude NUMERIC(10,7),
        accuracy_meters NUMERIC(8,2),
        pdv_id UUID,
        distance_from_pdv NUMERIC(10,2),
        geo_status VARCHAR(30) DEFAULT 'dentro_area',
        device_info TEXT,
        ip_address VARCHAR(45),
        is_offline BOOLEAN DEFAULT false,
        offline_local_time TIMESTAMPTZ,
        synced_at TIMESTAMPTZ,
        sync_status VARCHAR(20) DEFAULT 'synced',
        justification TEXT,
        approved BOOLEAN,
        approved_by UUID,
        selfie_url TEXT,
        source TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`ALTER TABLE time_punches ADD COLUMN IF NOT EXISTS selfie_url TEXT`);
    await query(`ALTER TABLE time_punches ADD COLUMN IF NOT EXISTS source TEXT`);
    await query(`ALTER TABLE time_punches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_punches_emp ON time_punches(employee_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_punches_emp_day_sp ON time_punches(employee_id, ((punched_at AT TIME ZONE 'America/Sao_Paulo')::date))`);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_punches_org ON time_punches(organization_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_punches_date ON time_punches(punched_at)`);

    await query(`
      CREATE TABLE IF NOT EXISTS time_alerts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL,
        employee_id UUID NOT NULL,
        alert_type VARCHAR(50) NOT NULL,
        alert_date DATE NOT NULL,
        description TEXT,
        resolved BOOLEAN DEFAULT false,
        resolved_by UUID,
        resolved_at TIMESTAMPTZ,
        resolution_notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_alerts_org ON time_alerts(organization_id)`);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_alerts_date ON time_alerts(alert_date)`);

    await query(`
      CREATE TABLE IF NOT EXISTS time_rules (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL,
        employee_id UUID,
        name VARCHAR(255),
        late_tolerance_minutes INTEGER DEFAULT 10,
        early_leave_tolerance INTEGER DEFAULT 10,
        break_tolerance INTEGER DEFAULT 5,
        max_late_minutes INTEGER DEFAULT 30,
        require_justification BOOLEAN DEFAULT true,
        absence_on_no_punch BOOLEAN DEFAULT true,
        punch_window_minutes INTEGER DEFAULT 60,
        allow_manual_adjustment BOOLEAN DEFAULT true,
        require_geo BOOLEAN DEFAULT true,
        allow_offline_punch BOOLEAN DEFAULT true,
        allow_exception_punch BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await query(`CREATE INDEX IF NOT EXISTS idx_time_rules_org ON time_rules(organization_id)`);
  })().catch((err) => {
    attendanceSchemaPromise = null;
    throw err;
  });
  return attendanceSchemaPromise;
}

async function isOrgAdmin(userId, orgId) {
  if (!userId || !orgId) return false;
  const r = await query(
    `SELECT role FROM organization_members WHERE user_id = $1 AND organization_id = $2 LIMIT 1`,
    [userId, orgId]
  );
  const role = r.rows[0]?.role;
  return role === 'owner' || role === 'admin';
}

// ===== MIDDLEWARE: Promotor Auth =====
const authenticatePromotor = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'Token não fornecido' });
  const token = authHeader.replace('Bearer ', '');
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.appType !== 'promotor') return res.status(403).json({ error: 'Token inválido para este app' });
    req.employeeId = decoded.employeeId;
    req.organizationId = decoded.organizationId;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido ou expirado' });
  }
};

// =============================================
// PUBLIC: LOGIN DO COLABORADOR
// =============================================
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body; // login = CPF ou email
    if (!login || !password) return res.status(400).json({ error: 'Login e senha obrigatórios' });

    const cleaned = login.replace(/\D/g, '');
    const isCpf = cleaned.length === 11;

    const emp = await query(
      `SELECT e.id, e.full_name, e.cpf, e.email, e.organization_id, e.worker_profile, e.photo_url,
              a.password_hash, a.access_status, a.temp_password, a.force_password_change
       FROM employees e
       JOIN collaborator_app_access a ON a.employee_id = e.id
       WHERE ${isCpf ? 'REPLACE(REPLACE(REPLACE(e.cpf, \'.\', \'\'), \'-\', \'\'), \' \', \'\') = $1' : 'LOWER(e.email) = LOWER($1)'}
         AND a.access_status IN ('liberado', 'aguardando_login', 'ativo')`,
      [isCpf ? cleaned : login]
    );

    if (!emp.rows[0]) return res.status(401).json({ error: 'Credenciais inválidas ou acesso não liberado' });
    const employee = emp.rows[0];

    const valid = await bcrypt.compare(password, employee.password_hash);
    if (!valid) return res.status(401).json({ error: 'Credenciais inválidas' });

    // Update access status
    await query(
      `UPDATE collaborator_app_access SET access_status = 'ativo', last_login = NOW(), last_device = $2, last_ip = $3, updated_at = NOW() WHERE employee_id = $1`,
      [employee.id, req.headers['user-agent'] || '', req.ip]
    );

    const token = jwt.sign(
      { employeeId: employee.id, organizationId: employee.organization_id, appType: 'promotor' },
      process.env.JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      token,
      employee: {
        id: employee.id,
        name: employee.full_name,
        cpf: employee.cpf,
        email: employee.email,
        photo_url: employee.photo_url,
        profile: employee.worker_profile,
        organization_id: employee.organization_id,
        force_password_change: employee.force_password_change && employee.temp_password,
        capabilities: await getEmployeeCapabilities(query, employee.id).catch(() => []),
      },
    });
  } catch (err) {
    logError('promotor.login', err);
    res.status(500).json({ error: 'Erro no login' });
  }
});

// =============================================
// PROMOTOR: CHANGE PASSWORD
// =============================================
router.post('/change-password', authenticatePromotor, async (req, res) => {
  try {
    const { current_password, new_password } = req.body;
    const acc = await query(`SELECT password_hash FROM collaborator_app_access WHERE employee_id = $1`, [req.employeeId]);
    if (!acc.rows[0]) return res.status(404).json({ error: 'Acesso não encontrado' });

    if (current_password) {
      const valid = await bcrypt.compare(current_password, acc.rows[0].password_hash);
      if (!valid) return res.status(400).json({ error: 'Senha atual incorreta' });
    }

    const hash = await bcrypt.hash(new_password, 10);
    await query(
      `UPDATE collaborator_app_access SET password_hash = $2, temp_password = false, force_password_change = false, updated_at = NOW() WHERE employee_id = $1`,
      [req.employeeId, hash]
    );
    await query(`INSERT INTO collaborator_password_resets (employee_id, reset_by, ip_address) VALUES ($1, 'proprio', $2)`, [req.employeeId, req.ip]);
    res.json({ ok: true });
  } catch (err) {
    logError('promotor.change-password', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// PROMOTOR: HOME / STATUS DO DIA
// =============================================
function parseTimeToMinutes(value, fallback) {
  const [h = '', m = ''] = String(value || '').split(':');
  const hh = Number.parseInt(h, 10);
  const mm = Number.parseInt(m, 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return fallback;
  return (hh * 60) + mm;
}

router.get('/home', authenticatePromotor, async (req, res) => {
  try {
    await ensureAttendanceSchema();
    // Use America/Sao_Paulo timezone
    const nowBR = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    const today = `${nowBR.getFullYear()}-${String(nowBR.getMonth()+1).padStart(2,'0')}-${String(nowBR.getDate()).padStart(2,'0')}`;
    const empId = req.employeeId;
    await ensurePromotorFaceColumns();

    // Helper to run a query safely – returns empty result on missing-table errors
    const safeQuery = async (sql, params) => {
      try { return await query(sql, params); }
      catch (e) { if (e.code === '42P01' || e.code === '42703') return { rows: [] }; throw e; }
    };

    const [employee, punches, pendingDocs, notifications, assignment, settings] = await Promise.all([
      safeQuery(`SELECT id, full_name, email, cpf, photo_url, worker_profile, work_schedule, position, face_descriptor, face_photo_url, facial_required FROM employees WHERE id = $1`, [empId]),
      safeQuery(`SELECT * FROM time_punches WHERE employee_id = $1 AND (punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date ORDER BY punched_at`, [empId, today]),
      safeQuery(`SELECT COUNT(*) as count FROM rh_document_deliveries WHERE employee_id = $1 AND status IN ('enviado', 'entregue', 'visualizado') AND (requires_signature = true OR requires_confirmation = true)`, [empId]),
      safeQuery(`SELECT * FROM collaborator_notifications WHERE employee_id = $1 AND read = false ORDER BY created_at DESC LIMIT 10`, [empId]),
      safeQuery(`SELECT da.*, p.name as pdv_name, p.latitude, p.longitude, p.radius_meters FROM collaborator_daily_assignments da LEFT JOIN pdvs p ON p.id = da.pdv_id WHERE da.employee_id = $1 AND da.assignment_date = $2 LIMIT 1`, [empId, today]),
      safeQuery(`SELECT * FROM collaborator_app_settings WHERE employee_id = $1`, [empId]),
    ]);

    // Get linked PDVs if no daily assignment
    let pdvs = [];
    if (!assignment.rows[0]) {
      const pdvRes = await safeQuery(
        `SELECT p.* FROM collaborator_pdvs cp JOIN pdvs p ON p.id = cp.pdv_id WHERE cp.employee_id = $1 AND cp.active = true`, [empId]
      );
      pdvs = pdvRes.rows;
    }

    // ===== TODAY'S ROUTES =====
    let todayRoutes = [];
    try {
      const routesRes = await query(
        `SELECT r.*, p.name as pdv_name, p.address as pdv_address, p.city as pdv_city,
         p.latitude as pdv_lat, p.longitude as pdv_lng,
         b.name as brand_name, b.logo_url as brand_logo,
         bc.name as checklist_name,
         (SELECT COUNT(*) FROM route_product_executions rpe WHERE rpe.route_id = r.id) as product_count,
         (SELECT COUNT(*) FROM route_product_executions rpe WHERE rpe.route_id = r.id AND rpe.status = 'completed') as products_done
         FROM merch_routes r
         LEFT JOIN pdvs p ON p.id = r.pdv_id
         LEFT JOIN merch_brands b ON b.id = r.brand_id
         LEFT JOIN brand_checklists bc ON bc.id = r.checklist_id
         WHERE r.promoter_id = $1 AND r.visit_date = $2
         ORDER BY r.scheduled_time, r.created_at`,
        [empId, today]
      );
      todayRoutes = routesRes.rows;
    } catch (e) { if (e.code !== '42P01') logError('promotor.home.routes', e); }

    // ===== PDV VISIT STATUS (group routes by PDV) =====
    let pdvVisits = [];
    try {
      const visitRes = await safeQuery(
        `SELECT * FROM pdv_visits WHERE promoter_id = $1 AND visit_date = $2 ORDER BY checkin_at`,
        [empId, today]
      );
      pdvVisits = visitRes.rows;
    } catch { /* table may not exist */ }

    // Check schedule status
    const wsRaw = employee.rows[0]?.work_schedule || '08:00-17:00';
    let scheduleStart = '08:00';
    let scheduleEnd = '17:00';
    try {
      const parsed = typeof wsRaw === 'object' ? wsRaw : (typeof wsRaw === 'string' && wsRaw.trim().startsWith('{') ? JSON.parse(wsRaw) : null);
      if (parsed && parsed.entry) {
        scheduleStart = parsed.entry;
        scheduleEnd = parsed.exit || '17:00';
      } else {
        const parts = String(wsRaw).split('-');
        if (parts.length >= 2) { scheduleStart = parts[0].trim(); scheduleEnd = parts[1].trim(); }
      }
    } catch { 
      const parts = String(wsRaw).split('-');
      if (parts.length >= 2) { scheduleStart = parts[0].trim(); scheduleEnd = parts[1].trim(); }
    }
    const now = new Date();
    const currentMin = nowBR.getHours() * 60 + nowBR.getMinutes();
    const startMin = parseTimeToMinutes(scheduleStart, 480);
    const endMin = parseTimeToMinutes(scheduleEnd, 1020);
    const isWithinSchedule = currentMin >= (startMin - 30) && currentMin <= (endMin + 15);

    // Check overtime approval for today
    let overtimeRequest = null;
    let hasOvertimeApproval = false;
    try {
      const otRes = await query(
        `SELECT id, status, requested_start, requested_end FROM overtime_requests WHERE employee_id = $1 AND request_date = $2 ORDER BY created_at DESC LIMIT 1`,
        [empId, today]
      );
      overtimeRequest = otRes.rows[0] || null;
      hasOvertimeApproval = overtimeRequest?.status === 'aprovado';
    } catch (e) { if (e.code !== '42P01' && e.code !== '42703') throw e; }

    // Determine active/next route
    const activeRoute = todayRoutes.find(r => r.status === 'in_progress');
    const nextRoute = !activeRoute ? todayRoutes.find(r => r.status === 'scheduled' || r.status === 'confirmed') : null;
    const completedRoutes = todayRoutes.filter(r => r.status === 'completed');
    const pendingRoutes = todayRoutes.filter(r => r.status === 'scheduled' || r.status === 'confirmed');
    const hasRoutesToday = todayRoutes.length > 0;

    // ===== FACIAL REQUIREMENT (resolvido: override do colaborador + config da organização) =====
    let facialRequired = false;
    let facialAllowFallback = true;
    try {
      const facialCfg = await safeQuery(
        `SELECT enabled, use_for_attendance, allow_manual_fallback
           FROM facial_recognition_config WHERE organization_id = $1 LIMIT 1`,
        [req.organizationId]
      );
      const cfg = facialCfg.rows[0];
      const empOverride = employee.rows[0]?.facial_required;
      const orgRequires = !!(cfg?.enabled && cfg?.use_for_attendance);
      facialRequired = empOverride === false ? false : (empOverride === true ? true : orgRequires);
      facialAllowFallback = cfg?.allow_manual_fallback !== false;
    } catch { /* tabela pode não existir */ }

    // Enrich employee payload with resolved facial flag + jornada já parseada
    const employeePayload = employee.rows[0]
      ? {
          ...employee.rows[0],
          face_descriptor: normalizeFaceDescriptorPayload(employee.rows[0].face_descriptor),
          facial_required_resolved: facialRequired,
          schedule: { start: scheduleStart, end: scheduleEnd },
        }
      : null;

    res.json({
      employee: employeePayload,
      facial_config: { required: facialRequired, allow_manual_fallback: facialAllowFallback },
      today_punches: punches.rows,
      pending_docs_count: parseInt(pendingDocs.rows[0]?.count || '0'),
      notifications: notifications.rows,
      daily_assignment: assignment.rows[0] || null,
      available_pdvs: pdvs,
      settings: settings.rows[0] || { theme: 'auto' },
      // Route data
      today_routes: todayRoutes,
      active_route: activeRoute || null,
      next_route: nextRoute || null,
      completed_routes_count: completedRoutes.length,
      pending_routes_count: pendingRoutes.length,
      has_routes_today: hasRoutesToday,
      pdv_visits: pdvVisits,
      schedule_status: {
        work_schedule: `${scheduleStart}-${scheduleEnd}`,
        schedule_start: scheduleStart,
        schedule_end: scheduleEnd,
        is_within_schedule: isWithinSchedule,
        has_overtime_approval: hasOvertimeApproval,
        overtime_request: overtimeRequest,
      },
    });
  } catch (err) {
    logError('promotor.home', err);
    res.status(500).json({ error: 'Erro ao carregar home' });
  }
});

// =============================================
// PROMOTOR: BATER PONTO
// =============================================
router.post('/punch', authenticatePromotor, async (req, res) => {
  try {
    const { punch_type, latitude, longitude, accuracy_meters, pdv_id, is_offline, offline_local_time, justification, local_id, facial_verified, selfie_url } = req.body;
    await ensureAttendanceSchema();
    await ensurePromotorFaceColumns();

    // ===== WORK SCHEDULE VALIDATION =====
    const empRes = await query(`SELECT work_schedule, face_descriptor, facial_required FROM employees WHERE id = $1`, [req.employeeId]);
    const wsRaw = empRes.rows[0]?.work_schedule || '08:00-17:00';
    const punchInstant = is_offline && offline_local_time ? new Date(offline_local_time) : new Date();
    const now = new Date(punchInstant.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    // Parse schedule — supports JSON {"entry":"HH:MM","exit":"HH:MM"} or plain "HH:MM-HH:MM"
    let schedStartStr = '08:00', schedEndStr = '17:00';
    try {
      const parsed = typeof wsRaw === 'object' ? wsRaw : (typeof wsRaw === 'string' && wsRaw.trim().startsWith('{') ? JSON.parse(wsRaw) : null);
      if (parsed && parsed.entry) { schedStartStr = parsed.entry; schedEndStr = parsed.exit || '17:00'; }
      else { const parts = String(wsRaw).split('-'); if (parts.length >= 2) { schedStartStr = parts[0].trim(); schedEndStr = parts[1].trim(); } }
    } catch { const parts = String(wsRaw).split('-'); if (parts.length >= 2) { schedStartStr = parts[0].trim(); schedEndStr = parts[1].trim(); } }
    const scheduleStart = parseTimeToMinutes(schedStartStr, 480);
    const scheduleEnd = parseTimeToMinutes(schedEndStr, 1020);

    // Allow 30 min before start and 15 min after end as tolerance
    const toleranceBefore = 30;
    const toleranceAfter = 15;
    const isWithinSchedule = currentMinutes >= (scheduleStart - toleranceBefore) && currentMinutes <= (scheduleEnd + toleranceAfter);

    if (!isWithinSchedule) {
      // Check for approved overtime request for today
      const today = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
      const otReq = await query(
        `SELECT id, requested_start, requested_end FROM overtime_requests
         WHERE employee_id = $1 AND request_date = $2 AND status = 'aprovado'
         ORDER BY created_at DESC LIMIT 1`,
        [req.employeeId, today]
      );

      if (!otReq.rows[0]) {
        const startFmt = schedStartStr;
        const endFmt = schedEndStr;
        return res.status(403).json({
          error: `Fora do horário de trabalho (${startFmt} - ${endFmt}). Solicite autorização de hora extra ao supervisor.`,
          code: 'OUTSIDE_SCHEDULE',
          schedule: { start: startFmt, end: endFmt },
          current_time: `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`
        });
      }

      // Check if overtime window covers current time
      const otStart = otReq.rows[0].requested_start;
      const otEnd = otReq.rows[0].requested_end;
      if (otStart && otEnd) {
        const otStartMin = otStart.split(':').reduce((h, m) => parseInt(h) * 60 + parseInt(m), 0);
        const otEndMin = otEnd.split(':').reduce((h, m) => parseInt(h) * 60 + parseInt(m), 0);
        if (currentMinutes < otStartMin - 15 || currentMinutes > otEndMin + 15) {
          return res.status(403).json({
            error: `Hora extra aprovada apenas de ${otStart} a ${otEnd}.`,
            code: 'OUTSIDE_OVERTIME_WINDOW'
          });
        }
      }
    }

    // ===== FACIAL VALIDATION =====
    try {
      const facialCfg = await query(
        `SELECT enabled, use_for_attendance, allow_manual_fallback
         FROM facial_recognition_config
         WHERE organization_id = $1
         LIMIT 1`,
        [req.organizationId]
      );

      const cfg = facialCfg.rows[0];
      const empOverride = empRes.rows[0]?.facial_required; // true|false|null
      const descriptor = normalizeFaceDescriptorPayload(empRes.rows[0]?.face_descriptor);
      const hasEnrollment = descriptor.length >= 64;

      // Override por colaborador: false => dispensado; true => sempre exigir
      // null => segue config da organização
      const orgRequires = !!(cfg?.enabled && cfg?.use_for_attendance);
      const facialRequired = empOverride === false ? false : (empOverride === true ? true : orgRequires);

      if (facialRequired && !hasEnrollment && cfg?.allow_manual_fallback === false) {
        return res.status(403).json({
          error: 'Biometria facial obrigatória, mas este colaborador ainda não possui cadastro facial.',
          code: 'FACIAL_ENROLLMENT_REQUIRED'
        });
      }

      if (facialRequired && hasEnrollment && !facial_verified) {
        return res.status(403).json({
          error: 'Confirmação facial obrigatória para registrar o ponto.',
          code: 'FACIAL_REQUIRED'
        });
      }
    } catch (e) {
      if (e.code !== '42P01' && e.code !== '42703') throw e;
    }

    // ===== GEO VALIDATION (Fase 2 – Geofence configurável) =====
    let distance = null;
    let geo_status = 'sem_gps';
    let geo_source = null; // 'pdv' | 'company'
    let effective_radius = null;

    // Carrega política de geofence da empresa do colaborador
    let companyPolicy = { punch_gps_required: false, geofence_strict: false, geofence_require_photo: false, default_radius: 200, lat: null, lng: null };
    try {
      const cp = await query(
        `SELECT c.punch_gps_required, c.geofence_strict, c.geofence_require_photo,
                COALESCE(c.default_radius_meters, 200) AS default_radius,
                c.latitude AS lat, c.longitude AS lng
         FROM employees e LEFT JOIN companies c ON c.id = e.company_id
         WHERE e.id = $1`, [req.employeeId]
      );
      if (cp.rows[0]) companyPolicy = { ...companyPolicy, ...cp.rows[0] };
    } catch (e) { if (e.code !== '42P01' && e.code !== '42703') throw e; }

    if (companyPolicy.punch_gps_required && (!latitude || !longitude)) {
      return res.status(400).json({ error: 'GPS obrigatório para esta empresa. Habilite a localização.', code: 'GPS_REQUIRED' });
    }

    const haversine = (aLat, aLng, bLat, bLng) => {
      const R = 6371000;
      const dLat = (bLat - aLat) * Math.PI / 180;
      const dLng = (bLng - aLng) * Math.PI / 180;
      const a = Math.sin(dLat/2)**2 + Math.cos(aLat*Math.PI/180)*Math.cos(bLat*Math.PI/180)*Math.sin(dLng/2)**2;
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    };

    if (latitude && longitude && pdv_id) {
      const pdv = await query(`SELECT latitude, longitude, radius_meters FROM pdvs WHERE id = $1`, [pdv_id]);
      if (pdv.rows[0] && pdv.rows[0].latitude) {
        effective_radius = pdv.rows[0].radius_meters || companyPolicy.default_radius;
        distance = haversine(latitude, longitude, pdv.rows[0].latitude, pdv.rows[0].longitude);
        geo_source = 'pdv';
        geo_status = distance <= effective_radius ? 'dentro_area' : 'fora_area';
      }
    }

    // Fallback: sem PDV georreferenciado, usa coordenadas da empresa
    if (latitude && longitude && geo_status === 'sem_gps' && companyPolicy.lat && companyPolicy.lng) {
      effective_radius = companyPolicy.default_radius;
      distance = haversine(latitude, longitude, companyPolicy.lat, companyPolicy.lng);
      geo_source = 'company';
      geo_status = distance <= effective_radius ? 'dentro_area' : 'fora_area';
    }

    if (latitude && longitude && geo_status === 'sem_gps') geo_status = 'sem_pdv';

    if (geo_status === 'fora_area') {
      // Modo estrito da empresa: bloqueia mesmo com justificativa
      if (companyPolicy.geofence_strict) {
        return res.status(400).json({
          error: `Fora da área permitida (${Math.round(distance)}m). Modo estrito da empresa bloqueia este ponto.`,
          code: 'GEOFENCE_STRICT', geo_status, distance, radius: effective_radius, source: geo_source,
        });
      }
      // Exige foto quando configurado
      if (companyPolicy.geofence_require_photo && !selfie_url) {
        return res.status(400).json({
          error: 'Fora da área. É obrigatório enviar uma selfie para justificar.',
          code: 'GEOFENCE_PHOTO_REQUIRED', geo_status, distance,
        });
      }
      const rules = await query(
        `SELECT allow_exception_punch FROM time_rules WHERE organization_id = $1 AND (employee_id = $2 OR employee_id IS NULL) ORDER BY employee_id NULLS LAST LIMIT 1`,
        [req.organizationId, req.employeeId]
      );
      if (rules.rows[0] && !rules.rows[0].allow_exception_punch && !justification) {
        return res.status(400).json({ error: 'Você está fora da área permitida. Forneça justificativa para registrar.', geo_status, distance, radius: effective_radius });
      }
      if (justification) geo_status = 'excecao';
    }

    const punchedAt = punchInstant;

    if (is_offline && offline_local_time) {
      const existing = await query(
        `SELECT * FROM time_punches
         WHERE employee_id = $1
           AND punch_type = $2
           AND offline_local_time = $3::timestamptz
         LIMIT 1`,
        [req.employeeId, punch_type, offline_local_time]
      );
      if (existing.rows[0]) return res.json(existing.rows[0]);
    }

    const result = await query(
      `INSERT INTO time_punches (organization_id, employee_id, punch_type, punched_at, latitude, longitude, accuracy_meters, pdv_id, distance_from_pdv, geo_status, device_info, ip_address, is_offline, offline_local_time, sync_status, justification, selfie_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [req.organizationId, req.employeeId, punch_type, punchedAt,
        latitude, longitude, accuracy_meters, pdv_id || null, distance, geo_status,
        req.headers['user-agent'], req.ip, is_offline || false, offline_local_time || null,
        is_offline ? 'synced' : 'synced', justification || null, selfie_url || null]
    );

    if (geo_status === 'fora_area' || geo_status === 'excecao') {
      await query(
        `INSERT INTO time_alerts (organization_id, employee_id, alert_type, alert_date, description) VALUES ($1,$2,'fora_pdv',$3,$4)`,
        [req.organizationId, req.employeeId, `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`, `Ponto registrado ${Math.round(distance)}m do PDV (${geo_status})`]
      );
    }

    // NSR + assinatura digital (Portaria MTP 671/2021)
    try {
      const { ensurePunchSignature } = await import('../services/receipt-pdf.js');
      const signed = await ensurePunchSignature(result.rows[0].id);
      if (signed) { result.rows[0].nsr = signed.nsr; result.rows[0].signature_hash = signed.signature_hash; }
    } catch (e) { logError('promotor.punch.signature', e); }

    res.json(result.rows[0]);
  } catch (err) {
    logError('promotor.punch', err);
    res.status(500).json({ error: 'Erro ao registrar ponto' });
  }
});

// =============================================
// PROMOTOR: SOLICITAR HORA EXTRA
// =============================================
router.post('/overtime-request', authenticatePromotor, async (req, res) => {
  try {
    const { reason, request_date, requested_start, requested_end } = req.body;
    if (!reason) return res.status(400).json({ error: 'Informe o motivo da hora extra' });
    const date = request_date || new Date().toISOString().slice(0, 10);

    // Check for existing pending request
    const existing = await query(
      `SELECT id FROM overtime_requests WHERE employee_id = $1 AND request_date = $2 AND status = 'pendente'`,
      [req.employeeId, date]
    );
    if (existing.rows[0]) {
      return res.status(400).json({ error: 'Já existe uma solicitação pendente para esta data' });
    }

    const result = await query(
      `INSERT INTO overtime_requests (organization_id, employee_id, request_date, reason, requested_start, requested_end)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.organizationId, req.employeeId, date, reason, requested_start || null, requested_end || null]
    );

    // Notify supervisor + all RH admins/owners
    const emp = await query(`SELECT full_name, direct_manager_id FROM employees WHERE id = $1`, [req.employeeId]);
    const empName = emp.rows[0]?.full_name || 'Colaborador';
    const notifTitle = 'Solicitação de Hora Extra';
    const notifMsg = `${empName} solicitou hora extra para ${date}: ${reason}`;

    // Collect unique employee IDs to notify
    const notifyIds = new Set();
    if (emp.rows[0]?.direct_manager_id) notifyIds.add(emp.rows[0].direct_manager_id);

    // Find all admin/owner users in the org and their employee records
    try {
      const admins = await query(
        `SELECT e.id FROM employees e
         JOIN users u ON u.id = e.user_id
         WHERE e.organization_id = $1 AND u.role IN ('owner','admin')`,
        [req.organizationId]
      );
      admins.rows.forEach(r => notifyIds.add(r.id));
    } catch (e) { /* ignore */ }

    // Send notifications to all
    for (const targetId of notifyIds) {
      await query(
        `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type)
         VALUES ($1,$2,$3,$4,'overtime_request')`,
        [req.organizationId, targetId, notifTitle, notifMsg]
      ).catch(() => {});
    }

    res.json(result.rows[0]);
  } catch (err) {
    logError('promotor.overtime-request', err);
    res.status(500).json({ error: 'Erro ao solicitar hora extra' });
  }
});

// =============================================
// PROMOTOR: MINHAS SOLICITAÇÕES DE HORA EXTRA
// =============================================
router.get('/overtime-requests', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(
      `SELECT ot.*, e.full_name as approved_by_name
       FROM overtime_requests ot
       LEFT JOIN employees e ON e.id = ot.approved_by
       WHERE ot.employee_id = $1
       ORDER BY ot.created_at DESC LIMIT 30`,
      [req.employeeId]
    );
    res.json(r.rows);
  } catch (err) {
    logError('promotor.overtime-requests', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// RH/SUPERVISOR: LISTAR SOLICITAÇÕES DE HORA EXTRA
// =============================================
router.get('/rh/overtime-requests', async (req, res) => {
  try {
    const orgId = await resolveOrganizationId(req);
    if (!orgId) return res.json([]);

    const { status, employee_id } = req.query;
    let sql = `SELECT ot.*, e.full_name as employee_name, e.position, e.work_schedule, ap.full_name as approved_by_name
      FROM overtime_requests ot
      JOIN employees e ON e.id = ot.employee_id
      LEFT JOIN employees ap ON ap.id = ot.approved_by
      WHERE ot.organization_id = $1`;
    const params = [orgId];
    if (status) { sql += ` AND ot.status = $${params.length + 1}`; params.push(status); }
    if (employee_id) { sql += ` AND ot.employee_id = $${params.length + 1}`; params.push(employee_id); }
    sql += ` ORDER BY ot.created_at DESC LIMIT 100`;
    res.json((await query(sql, params)).rows);
  } catch (err) {
    logError('rh.overtime-requests', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// RH/SUPERVISOR: APROVAR/RECUSAR HORA EXTRA
// =============================================
router.put('/rh/overtime-requests/:id', async (req, res) => {
  try {
    const { status, supervisor_notes } = req.body;
    if (!['aprovado', 'recusado'].includes(status)) return res.status(400).json({ error: 'Status inválido' });

    // Get supervisor employee id
    const supEmp = await query(`SELECT id FROM employees WHERE user_id = $1 LIMIT 1`, [req.userId]);
    const approvedBy = supEmp.rows[0]?.id || null;

    const result = await query(
      `UPDATE overtime_requests SET status = $1, supervisor_notes = $2, approved_by = $3, approved_at = NOW() WHERE id = $4 RETURNING *`,
      [status, supervisor_notes || null, approvedBy, req.params.id]
    );

    // Notify employee
    if (result.rows[0]) {
      const ot = result.rows[0];
      const statusLabel = status === 'aprovado' ? '✅ Aprovada' : '❌ Recusada';
      await query(
        `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type)
         VALUES ($1,$2,$3,$4,'overtime_response')`,
        [ot.organization_id, ot.employee_id,
         `Hora Extra ${statusLabel}`,
         `Sua solicitação para ${ot.request_date} foi ${status}. ${supervisor_notes || ''}`]
      ).catch(() => {});
    }

    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.overtime-approve', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// PROMOTOR: HISTÓRICO DE PONTO
// =============================================
router.get('/punches', authenticatePromotor, async (req, res) => {
  try {
    await ensureAttendanceSchema();
    const { start_date, end_date } = req.query;
    let sql = `SELECT tp.*, p.name as pdv_name FROM time_punches tp LEFT JOIN pdvs p ON p.id = tp.pdv_id WHERE tp.employee_id = $1`;
    const params = [req.employeeId];
    let idx = 2;
    if (start_date) { sql += ` AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date >= $${idx++}::date`; params.push(start_date); }
    if (end_date) { sql += ` AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date <= $${idx++}::date`; params.push(end_date); }
    sql += ` ORDER BY tp.punched_at DESC LIMIT 200`;
    res.json((await query(sql, params)).rows);
  } catch (err) {
    logError('promotor.punches', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// PROMOTOR: MEUS DOCUMENTOS
// =============================================
router.get('/documents', authenticatePromotor, async (req, res) => {
  try {
    const { status } = req.query;
    let sql = `SELECT dd.*, dt.name as type_name FROM rh_document_deliveries dd LEFT JOIN rh_document_types dt ON dt.id = dd.document_type_id WHERE dd.employee_id = $1`;
    const params = [req.employeeId];
    if (status) { sql += ` AND dd.status = $2`; params.push(status); }
    sql += ` ORDER BY dd.created_at DESC`;
    res.json((await query(sql, params)).rows);
  } catch (err) {
    logError('promotor.documents', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// PROMOTOR: CONFIRMAR RECEBIMENTO / VISUALIZAÇÃO
// =============================================
router.post('/documents/:id/view', authenticatePromotor, async (req, res) => {
  try {
    const { id } = req.params;
    await query(`UPDATE rh_document_deliveries SET status = CASE WHEN status IN ('enviado','entregue') THEN 'visualizado' ELSE status END, viewed_at = COALESCE(viewed_at, NOW()), ip_at_view = $2, device_at_view = $3, updated_at = NOW() WHERE id = $1 AND employee_id = $4`,
      [id, req.ip, req.headers['user-agent'], req.employeeId]);
    await query(`INSERT INTO rh_document_delivery_events (delivery_id, event_type, actor_type, ip_address, device_info) VALUES ($1, 'visualizado', 'colaborador', $2, $3)`, [id, req.ip, req.headers['user-agent']]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/documents/:id/confirm', authenticatePromotor, async (req, res) => {
  try {
    const { id } = req.params;
    await query(`UPDATE rh_document_deliveries SET status = 'confirmado', confirmed_at = NOW(), updated_at = NOW() WHERE id = $1 AND employee_id = $2`, [id, req.employeeId]);
    await query(`INSERT INTO rh_document_delivery_events (delivery_id, event_type, actor_type, ip_address) VALUES ($1, 'confirmado', 'colaborador', $2)`, [id, req.ip]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/documents/:id/refuse', authenticatePromotor, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    await query(`UPDATE rh_document_deliveries SET status = 'recusado', refused_at = NOW(), refuse_reason = $3, updated_at = NOW() WHERE id = $1 AND employee_id = $2`, [id, req.employeeId, reason]);
    await query(`INSERT INTO rh_document_delivery_events (delivery_id, event_type, actor_type, notes) VALUES ($1, 'recusado', 'colaborador', $2)`, [id, reason]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: ENVIAR DOCUMENTO AO RH (upload reverso)
// =============================================
router.post('/inbound-documents', authenticatePromotor, async (req, res) => {
  try {
    const { category, title, file_url, observation } = req.body;
    const result = await query(
      `INSERT INTO rh_inbound_documents (organization_id, employee_id, category, title, file_url, observation, ip_address, device_info) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.organizationId, req.employeeId, category, title || category, file_url, observation, req.ip, req.headers['user-agent']]
    );
    // Notify RH
    // Avisa administradores/supervisores e também usuários RH da organização
    // (antes só notificava perfis 'administrativo'/'supervisor' de employees).
    await query(`INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type, reference_type, reference_id)
      SELECT $1, e.id, 'Documento recebido do colaborador', $3, 'document', 'inbound', $4 FROM employees e
       WHERE e.organization_id = $1 AND e.worker_profile IN ('administrativo','supervisor') LIMIT 5`,
      [req.organizationId, req.employeeId, `${category} enviado`, result.rows[0].id]);
    await query(`INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type, reference_type, reference_id)
      SELECT $1, e.id, 'Documento recebido do colaborador', $3, 'document', 'inbound', $4
       FROM organization_members om JOIN employees e ON e.email = om.email
       WHERE om.organization_id = $1 AND om.role IN ('owner','admin','rh')
         AND e.id NOT IN (SELECT employee_id FROM collaborator_notifications WHERE reference_type = 'inbound' AND reference_id = $4)
       LIMIT 5`,
      [req.organizationId, req.employeeId, `${category} enviado`, result.rows[0].id]).catch(() => {});
    res.json(result.rows[0]);
  } catch (err) {
    logError('promotor.inbound-doc', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.get('/inbound-documents', authenticatePromotor, async (req, res) => {
  try {
    const result = await query(`SELECT * FROM rh_inbound_documents WHERE employee_id = $1 ORDER BY created_at DESC`, [req.employeeId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: HOLERITES
// =============================================
router.get('/payslips', authenticatePromotor, async (req, res) => {
  try {
    const result = await query(
      `SELECT p.*, pd.delivery_status, pd.viewed_at, pd.signed_at FROM payslips p LEFT JOIN payslip_deliveries pd ON pd.payslip_id = p.id AND pd.employee_id = $1 WHERE p.employee_id = $1 AND p.status IN ('gerado','pago') ORDER BY p.reference_month DESC`,
      [req.employeeId]
    );
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: ESPELHO DE PONTO
// =============================================
router.get('/timesheets', authenticatePromotor, async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM timesheet_exports WHERE employee_id = $1 AND status IN ('enviado', 'concluido') ORDER BY reference_month DESC`,
      [req.employeeId]
    );
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: NOTIFICAÇÕES
// =============================================
router.get('/notifications', authenticatePromotor, async (req, res) => {
  try {
    const result = await query(`SELECT * FROM collaborator_notifications WHERE employee_id = $1 ORDER BY created_at DESC LIMIT 50`, [req.employeeId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/notifications/:id/read', authenticatePromotor, async (req, res) => {
  try {
    await query(`UPDATE collaborator_notifications SET read = true, read_at = NOW() WHERE id = $1 AND employee_id = $2`, [req.params.id, req.employeeId]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: CONFIGURAÇÕES
// =============================================
router.get('/settings', authenticatePromotor, async (req, res) => {
  try {
    let result = await query(`SELECT * FROM collaborator_app_settings WHERE employee_id = $1`, [req.employeeId]);
    if (!result.rows[0]) {
      result = await query(`INSERT INTO collaborator_app_settings (employee_id) VALUES ($1) RETURNING *`, [req.employeeId]);
    }
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.put('/settings', authenticatePromotor, async (req, res) => {
  try {
    const { theme, notifications_enabled } = req.body;
    const result = await query(
      `INSERT INTO collaborator_app_settings (employee_id, theme, notifications_enabled) VALUES ($1,$2,$3) ON CONFLICT (employee_id) DO UPDATE SET theme=EXCLUDED.theme, notifications_enabled=EXCLUDED.notifications_enabled, updated_at=NOW() RETURNING *`,
      [req.employeeId, theme || 'auto', notifications_enabled !== false]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: BIOMETRIA FACIAL (auto-cadastro pelo colaborador)
// =============================================
async function ensurePromotorFaceColumns() {
  try {
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_descriptor JSONB`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_photo_url TEXT`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_enrolled_at TIMESTAMPTZ`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_collection_requested BOOLEAN DEFAULT false`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_collection_requested_at TIMESTAMPTZ`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_quality_score NUMERIC(5,2)`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS facial_required BOOLEAN`);
  } catch {}
}

async function getOrgFacialConfig(orgId) {
  try {
    const { rows } = await query(
      `SELECT enabled, allow_self_enrollment, min_confidence
         FROM facial_recognition_config WHERE organization_id = $1`,
      [orgId]
    );
    return rows[0] || { enabled: false, allow_self_enrollment: false, min_confidence: 70 };
  } catch {
    return { enabled: false, allow_self_enrollment: false, min_confidence: 70 };
  }
}

function normalizeFaceDescriptorPayload(rawDescriptor) {
  if (!rawDescriptor) return [];
  let parsed = rawDescriptor;
  try {
    if (typeof parsed === 'string') parsed = JSON.parse(parsed);
  } catch {
    return [];
  }

  const source = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.descriptor)
      ? parsed.descriptor
      : Array.isArray(parsed?.face_descriptor)
        ? parsed.face_descriptor
        : [];

  return source.map((n) => Number(n)).filter((n) => Number.isFinite(n));
}

router.get('/face-enrollment', authenticatePromotor, async (req, res) => {
  try {
    await ensurePromotorFaceColumns();
    const r = await query(
      `SELECT face_descriptor, face_enrolled_at, face_photo_url, organization_id,
              COALESCE(face_collection_requested, false) AS collection_requested
         FROM employees WHERE id = $1`,
      [req.employeeId]
    );
    const row = r.rows[0] || {};
    const descriptor = normalizeFaceDescriptorPayload(row.face_descriptor);
    const enrolled = descriptor.length >= 64;
    const cfg = await getOrgFacialConfig(row.organization_id);
    // Solicitação do RH sempre desbloqueia a recoleta no app; sem solicitação, segue a configuração global.
    const canEnroll = !!row.collection_requested || (!!cfg.allow_self_enrollment && !enrolled);
    res.json({
      enrolled,
      face_descriptor: enrolled ? descriptor : null,
      face_photo_url: row.face_photo_url || null,
      face_enrolled_at: row.face_enrolled_at || null,
      collection_requested: !!row.collection_requested,
      allow_self_enrollment: !!cfg.allow_self_enrollment,
      min_confidence: parseFloat(cfg.min_confidence) || 70,
      can_enroll: canEnroll,
      can_test: enrolled,
    });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao carregar status da biometria' });
  }
});

router.post('/face-enrollment', authenticatePromotor, async (req, res) => {
  try {
    await ensurePromotorFaceColumns();
    const body = req.body || {};
    // Aceita tanto o formato antigo (descriptor único) quanto o novo (samples: [{...}, {...}])
    let samples = Array.isArray(body.samples) ? body.samples : null;
    if (!samples && Array.isArray(body.descriptor)) {
      samples = [{
        descriptor: body.descriptor,
        landmarks: body.landmarks,
        imageDataUrl: body.imageDataUrl,
        geometricProfile: body.geometricProfile,
        quality: body.quality ?? body.selfTestScore ?? 100,
      }];
    }
    if (!samples || !samples.length) {
      return res.status(400).json({ error: 'Nenhuma amostra facial recebida' });
    }
    // Validação básica
    samples = samples.filter(s => Array.isArray(s?.descriptor) && s.descriptor.length >= 64);
    if (!samples.length) {
      return res.status(400).json({ error: 'Descriptor facial inválido' });
    }

    const existing = await query(
      `SELECT face_descriptor, face_enrolled_at, organization_id,
              COALESCE(face_collection_requested, false) AS collection_requested
         FROM employees WHERE id = $1`,
      [req.employeeId]
    );
    if (!existing.rows[0]) return res.status(404).json({ error: 'Colaborador não encontrado' });

    const cfg = await getOrgFacialConfig(existing.rows[0].organization_id);
    if (!cfg.allow_self_enrollment && !existing.rows[0].collection_requested) {
      return res.status(403).json({ error: 'A coleta pelo app não está habilitada. Procure o RH.' });
    }
    const alreadyEnrolled = normalizeFaceDescriptorPayload(existing.rows[0].face_descriptor).length >= 64;
    if (alreadyEnrolled && !existing.rows[0].collection_requested) {
      return res.status(403).json({ error: 'Biometria já cadastrada. O RH precisa solicitar uma nova coleta.' });
    }

    // Escolhe a amostra com maior qualidade
    const best = samples.reduce((a, b) => (Number(b.quality || 0) > Number(a.quality || 0) ? b : a));
    const minConfidence = parseFloat(cfg.min_confidence) || 70;
    if (Number(best.quality || 0) < minConfidence) {
      return res.status(400).json({
        error: `A qualidade da captura ficou abaixo do mínimo (${minConfidence}%). Refaça em local mais iluminado.`,
      });
    }

    const faceData = {
      descriptor: best.descriptor,
      landmarks: best.landmarks || [],
      geometricProfile: best.geometricProfile || {},
    };
    await query(
      `UPDATE employees SET
         face_descriptor = $1,
         face_photo_url = $2,
         face_enrolled_at = NOW(),
         face_quality_score = $3,
         face_collection_requested = false,
         face_collection_requested_at = NULL
       WHERE id = $4`,
      [JSON.stringify(faceData), best.imageDataUrl || null, Number(best.quality) || null, req.employeeId]
    );

    try {
      await query(
        `INSERT INTO face_verification_logs
           (organization_id, employee_id, verification_context, confidence_score, result, captured_image_url)
         VALUES ($1, $2, 'self_enrollment', $3, 'approved', $4)`,
        [existing.rows[0].organization_id, req.employeeId, best.quality || 100, best.imageDataUrl || null]
      );
    } catch {}

    res.json({ success: true, enrolled: true, quality: best.quality });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Erro ao salvar biometria' });
  }
});

// =============================================
// PROMOTOR: SYNC OFFLINE QUEUE
// =============================================
router.post('/sync', authenticatePromotor, async (req, res) => {
  try {
    await ensureAttendanceSchema();
    const { events } = req.body; // Array of offline events
    const results = [];
    for (const ev of (events || [])) {
      try {
        if (ev.action_type === 'time_punch') {
          if (ev.payload.offline_local_time || ev.local_timestamp) {
            const existing = await query(
              `SELECT id FROM time_punches
               WHERE employee_id = $1
                 AND punch_type = $2
                 AND offline_local_time = $3::timestamptz
               LIMIT 1`,
              [req.employeeId, ev.payload.punch_type, ev.payload.offline_local_time || ev.local_timestamp]
            );
            if (existing.rows[0]) {
              results.push({ local_id: ev.local_id, server_id: existing.rows[0].id, status: 'synced' });
              continue;
            }
          }
          const punch = await query(
            `INSERT INTO time_punches (organization_id, employee_id, punch_type, punched_at, latitude, longitude, accuracy_meters, pdv_id, is_offline, offline_local_time, sync_status, device_info, ip_address)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,'synced',$10,$11)
             RETURNING id`,
            [req.organizationId, req.employeeId, ev.payload.punch_type, ev.payload.offline_local_time || ev.local_timestamp,
              ev.payload.latitude, ev.payload.longitude, ev.payload.accuracy_meters, ev.payload.pdv_id,
              ev.local_timestamp, req.headers['user-agent'], req.ip]
          );
          results.push({ local_id: ev.local_id, server_id: punch.rows[0].id, status: 'synced' });
        } else if (ev.action_type === 'confirm_receipt') {
          await query(`UPDATE rh_document_deliveries SET status = 'confirmado', confirmed_at = NOW() WHERE id = $1`, [ev.payload.delivery_id]);
          results.push({ local_id: ev.local_id, status: 'synced' });
        } else if (ev.action_type === 'view_document') {
          await query(`UPDATE rh_document_deliveries SET viewed_at = COALESCE(viewed_at, NOW()), status = CASE WHEN status IN ('enviado','entregue') THEN 'visualizado' ELSE status END WHERE id = $1`, [ev.payload.delivery_id]);
          results.push({ local_id: ev.local_id, status: 'synced' });
        } else {
          results.push({ local_id: ev.local_id, status: 'unknown_action' });
        }
      } catch (e) {
        results.push({ local_id: ev.local_id, status: 'failed', error: e.message });
      }
    }
    res.json({ results });
  } catch (err) {
    logError('promotor.sync', err);
    res.status(500).json({ error: 'Erro na sincronização' });
  }
});

// =============================================
// RH: GERENCIAR ACESSO AO APP (autenticado como RH)
// =============================================
router.use('/rh', authenticate);

router.post('/rh/grant-access', async (req, res) => {
  try {
    const { employee_id, password, login_type, force_change } = req.body;
    const hash = await bcrypt.hash(password, 10);
    await query(
      `INSERT INTO collaborator_app_access (employee_id, login_type, password_hash, temp_password, force_password_change, access_status, enabled_at, enabled_by)
       VALUES ($1,$2,$3,true,$4,'liberado',NOW(),$5)
       ON CONFLICT (employee_id) DO UPDATE SET password_hash=$3, temp_password=true, force_password_change=$4, access_status='liberado', enabled_at=NOW(), enabled_by=$5, updated_at=NOW()`,
      [employee_id, login_type || 'cpf', hash, force_change !== false, req.userId]
    );
    res.json({ ok: true });
  } catch (err) {
    logError('promotor.grant-access', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.post('/rh/block-access', async (req, res) => {
  try {
    await query(`UPDATE collaborator_app_access SET access_status = 'bloqueado', updated_at = NOW() WHERE employee_id = $1`, [req.body.employee_id]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/reset-password', async (req, res) => {
  try {
    const { employee_id, new_password } = req.body;
    const hash = await bcrypt.hash(new_password, 10);
    await query(`UPDATE collaborator_app_access SET password_hash = $2, temp_password = true, force_password_change = true, updated_at = NOW() WHERE employee_id = $1`, [employee_id, hash]);
    await query(`INSERT INTO collaborator_password_resets (employee_id, reset_by, reset_by_user_id, ip_address) VALUES ($1, 'rh', $2, $3)`, [employee_id, req.userId, req.ip]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.get('/rh/app-access', async (req, res) => {
  try {
    const { employee_id } = req.query;
    if (employee_id) {
      const result = await query(`SELECT employee_id, login_type, temp_password, force_password_change, access_status, enabled_at, last_login, last_device FROM collaborator_app_access WHERE employee_id = $1`, [employee_id]);
      return res.json(result.rows[0] || null);
    }
    res.json(null);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: PDVs
// =============================================
router.get('/rh/pdvs', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const result = await query(`SELECT p.*, e.full_name as supervisor_name FROM pdvs p LEFT JOIN employees e ON e.id = p.supervisor_id WHERE p.organization_id = $1 ORDER BY p.name`, [orgId]);
    res.json(result.rows);
  } catch (err) { logError('promotor.pdvs.list', err); res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/pdvs', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const d = req.body;
    // Auto-geocode if no lat/lng provided but address exists
    let lat = d.latitude, lng = d.longitude;
    if ((!lat || !lng) && (d.address || d.city)) {
      try {
        const geo = await autoGeocode(d.address, d.city, d.state, d.zip_code, d.neighborhood, d.address_number, d.complement);
        if (geo) { lat = geo.lat; lng = geo.lng; }
      } catch (_) {}
    }
    const result = await query(
      `INSERT INTO pdvs (organization_id, name, client_name, address, zip_code, city, state, neighborhood, latitude, longitude, radius_meters, supervisor_id, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [orgId, d.name, d.client_name, d.address, d.zip_code, d.city, d.state, d.neighborhood, lat, lng, d.radius_meters || 200, d.supervisor_id || null, d.notes]
    );
    res.json(result.rows[0]);
  } catch (err) { logError('promotor.pdvs.create', err); res.status(500).json({ error: 'Erro' }); }
});

router.put('/rh/pdvs/:id', async (req, res) => {
  try {
    const d = req.body;
    // Auto-geocode if no lat/lng provided but address exists
    let lat = d.latitude, lng = d.longitude;
    if ((!lat || !lng) && (d.address || d.city)) {
      try {
        const geo = await autoGeocode(d.address, d.city, d.state, d.zip_code, d.neighborhood, d.address_number, d.complement);
        if (geo) { lat = geo.lat; lng = geo.lng; }
      } catch (_) {}
    }
    const result = await query(
      `UPDATE pdvs SET name=$2, client_name=$3, address=$4, zip_code=$5, city=$6, state=$7, neighborhood=$8, latitude=$9, longitude=$10, radius_meters=$11, supervisor_id=$12, notes=$13, active=$14, updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id, d.name, d.client_name, d.address, d.zip_code, d.city, d.state, d.neighborhood, lat, lng, d.radius_meters, d.supervisor_id || null, d.notes, d.active !== false]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.delete('/rh/pdvs/:id', async (req, res) => {
  try {
    // Check if pdv has dependencies before deleting (optional, but good practice)
    // For now, let's just try to delete. If it has foreign keys, it will fail and we return error.
    await query('DELETE FROM pdvs WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    logError('promotor.pdvs.delete', err);
    if (err.code === '23503') {
      return res.status(400).json({ error: 'Este PDV não pode ser excluído pois possui vínculos (visitas, roteiros ou colaboradores).' });
    }
    res.status(500).json({ error: 'Erro ao excluir PDV' });
  }
});

router.post('/rh/pdvs/import', async (req, res) => {
  try {
    const orgId = await resolveOrganizationId(req);
    if (!orgId) return res.status(401).json({ error: 'Organização não encontrada para o usuário' });

    if (!(await isOrgAdmin(req.userId, orgId))) {
      return res.status(403).json({ error: 'Apenas administradores podem importar PDVs' });
    }

    const { items } = req.body;
    if (!items?.length) return res.status(400).json({ error: 'Nenhum item enviado' });

    // Garante coluna network_id em pdvs (caso schema antigo)
    const hasNetworksTable = await tableExists('supermarket_networks');
    if (hasNetworksTable) {
      try {
        await query(`ALTER TABLE pdvs ADD COLUMN IF NOT EXISTS network_id UUID REFERENCES supermarket_networks(id) ON DELETE SET NULL`);
      } catch (_) {}
    }

    let created = 0, updated = 0, skipped = 0, networksCreated = 0;
    const networkCache = new Map(); // nome normalizado -> id

    const findOrCreateNetwork = async (rawName) => {
      const name = String(rawName || '').trim();
      if (!name || !hasNetworksTable) return null;
      const key = name.toLowerCase();
      if (networkCache.has(key)) return networkCache.get(key);
      const existing = await query(
        `SELECT id FROM supermarket_networks WHERE organization_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
        [orgId, name]
      );
      let id = existing.rows[0]?.id;
      if (!id) {
        const ins = await query(
          `INSERT INTO supermarket_networks (organization_id, name) VALUES ($1, $2) RETURNING id`,
          [orgId, name]
        );
        id = ins.rows[0].id;
        networksCreated++;
      }
      networkCache.set(key, id);
      return id;
    };

    for (const item of items) {
      try {
        const name = String(item.name || item.fantasia || '').trim();
        const cnpj = String(item.cnpj || '').replace(/\D/g, '');
        const redeName = String(item.rede || item.client_name || '').trim();
        const address = String(item.endereco || item.address || '').trim();
        const zipCode = String(item.cep || item.zip_code || '').replace(/\D/g, '');
        const city = String(item.cidade || item.city || '').trim();
        const state = String(item.estado || item.state || '').trim().substring(0, 2).toUpperCase();
        const neighborhood = String(item.bairro || item.neighborhood || '').trim();
        const externalCode = String(item.codigo || item.external_code || '').trim();

        if (!name) { skipped++; continue; }

        const networkId = await findOrCreateNetwork(redeName);

        let existing;
        try {
          existing = await query(
            `SELECT id FROM pdvs WHERE organization_id = $1 AND name = $2 LIMIT 1`,
            [orgId, name]
          );
        } catch (e) {
          console.error('Error checking existing PDV:', e);
          existing = { rows: [] };
        }

        if (existing.rows.length) {
          try {
            await query(
              `UPDATE pdvs SET 
                client_name = COALESCE(NULLIF($2, ''), client_name),
                address = COALESCE(NULLIF($3, ''), address),
                zip_code = COALESCE(NULLIF($4, ''), zip_code),
                city = COALESCE(NULLIF($5, ''), city),
                state = COALESCE(NULLIF($6, ''), state),
                neighborhood = COALESCE(NULLIF($7, ''), neighborhood),
                network_id = COALESCE($9, network_id),
                notes = COALESCE(notes, '') || CASE WHEN $8 <> '' THEN E'\nCód: ' || $8 ELSE '' END,
                updated_at = NOW()
               WHERE id = $1`,
              [existing.rows[0].id, redeName, address, zipCode, city, state, neighborhood, externalCode, networkId]
            );
          } catch (e) {
            console.error('Update PDV error:', e);
            skipped++;
            continue;
          }
          updated++;
        } else {
          let lat = null, lng = null;
          // Desativamos geocode automático pesado durante importação em lote para evitar 504 Gateway Timeout
          /* 
          try {
            const geo = await autoGeocode(address, city, state, zipCode, neighborhood);
            if (geo) { lat = geo.lat; lng = geo.lng; }
          } catch (_) {}
          */

          try {
            await query(
              `INSERT INTO pdvs (organization_id, name, client_name, address, zip_code, city, state, neighborhood, latitude, longitude, radius_meters, notes, network_id, cnpj)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,200,$11,$12,$13)`,
              [orgId, name, redeName, address, zipCode, city, state, neighborhood, lat, lng, externalCode ? `Cód: ${externalCode}` : null, networkId, cnpj]
            );
          } catch (e) {
            const msg = String(e.message || '').toLowerCase();
            if (msg.includes('cnpj') && (msg.includes('coluna') || msg.includes('column') || msg.includes('does not exist') || msg.includes('não existe'))) {
              await query(
                `INSERT INTO pdvs (organization_id, name, client_name, address, zip_code, city, state, neighborhood, latitude, longitude, radius_meters, notes, network_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,200,$11,$12)`,
                [orgId, name, redeName, address, zipCode, city, state, neighborhood, lat, lng, externalCode ? `Cód: ${externalCode}` : null, networkId]
              );
            } else {
              console.error('Insert error for PDV:', name, e.message);
              skipped++;
              continue;
            }
          }
          created++;
        }
      } catch (err) {
        console.error('Error processing item in import:', err);
        skipped++;
      }
    }

    res.json({ ok: true, created, updated, skipped, networks_created: networksCreated });
  } catch (err) {
    console.error('Error in PDV import:', err);
    logError('promotor.pdvs.import', err);
    // Include stack trace in response for debugging during development
    res.status(500).json({ 
      error: 'Erro na importação: ' + err.message,
      stack: err.stack 
    });
  }
});

router.get('/rh/pdvs/export', async (req, res) => {
  try {
    const orgId = await resolveOrganizationId(req);
    if (!orgId) return res.status(401).json({ error: 'Organização não encontrada' });
    if (!(await isOrgAdmin(req.userId, orgId))) {
      return res.status(403).json({ error: 'Apenas administradores podem exportar PDVs' });
    }
    const result = await query(
      `SELECT p.name, p.client_name, p.address, p.neighborhood, p.city, p.state, p.zip_code, p.latitude, p.longitude, p.radius_meters, p.active, p.notes
       FROM pdvs p WHERE p.organization_id = $1 ORDER BY p.name`,
      [orgId]
    );
    const headers = ['Fantasia','Rede','Endereço','Bairro','Cidade','Estado','CEP','Latitude','Longitude','Raio(m)','Ativo','Notas'];
    const escape = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v).replace(/"/g, '""');
      return /[",;\n]/.test(s) ? `"${s}"` : s;
    };
    const lines = [headers.join(';')];
    for (const r of result.rows) {
      lines.push([
        r.name, r.client_name, r.address, r.neighborhood, r.city, r.state, r.zip_code,
        r.latitude, r.longitude, r.radius_meters, r.active ? 'Sim' : 'Não', r.notes
      ].map(escape).join(';'));
    }
    const csv = '\ufeff' + lines.join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pdvs_${new Date().toISOString().slice(0,10)}.csv"`);
    res.send(csv);
  } catch (err) {
    logError('promotor.pdvs.export', err);
    res.status(500).json({ error: 'Erro ao exportar PDVs' });
  }
});

// =============================================
// RH: VÍNCULO COLABORADOR ↔ PDV
// =============================================
router.get('/rh/collaborator-pdvs/:employeeId', async (req, res) => {
  try {
    const result = await query(
      `SELECT cp.*, p.name as pdv_name FROM collaborator_pdvs cp JOIN pdvs p ON p.id = cp.pdv_id WHERE cp.employee_id = $1 ORDER BY cp.active DESC, p.name`,
      [req.params.employeeId]
    );
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/collaborator-pdvs', async (req, res) => {
  try {
    const d = req.body;
    const result = await query(
      `INSERT INTO collaborator_pdvs (employee_id, pdv_id, assignment_type, weekdays, start_date, end_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [d.employee_id, d.pdv_id, d.assignment_type || 'fixo', JSON.stringify(d.weekdays || []), d.start_date, d.end_date]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: ENVIAR DOCUMENTO PARA COLABORADOR
// =============================================
router.post('/rh/document-deliveries', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const d = req.body;
    const batch_id = d.employee_ids?.length > 1 ? crypto.randomUUID() : null;
    const employees = d.employee_ids || [d.employee_id];
    const results = [];
    for (const empId of employees) {
      const result = await query(
        `INSERT INTO rh_document_deliveries (organization_id, employee_id, document_type_id, title, description, file_url, file_hash, requires_view_only, requires_confirmation, requires_signature, signature_deadline, block_until_signed, status, sent_by, sent_at, batch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'enviado',$13,NOW(),$14) RETURNING *`,
        [orgId, empId, d.document_type_id || null, d.title, d.description, d.file_url, d.file_hash,
          d.requires_view_only || false, d.requires_confirmation || false, d.requires_signature || false,
          d.signature_deadline, d.block_until_signed || false, req.userId, batch_id]
      );
      await query(`INSERT INTO rh_document_delivery_events (delivery_id, event_type, actor_type, actor_id) VALUES ($1, 'enviado', 'rh', $2)`, [result.rows[0].id, req.userId]);
      // Título vinha interpolado na string SQL: qualquer aspas quebrava o INSERT
      // e o documento não chegava ao colaborador (500 genérico).
      await query(`INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type, reference_type, reference_id) VALUES ($1,$2,'Novo documento',$3,'document','delivery',$4)`,
        [orgId, empId, String(d.title || 'Novo documento'), result.rows[0].id]);
      results.push(result.rows[0]);
    }
    res.json(results.length === 1 ? results[0] : results);
  } catch (err) {
    logError('promotor.send-doc', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// RH: ENVIAR RECADO / NOTIFICAÇÃO PARA COLABORADOR
// =============================================
router.post('/rh/send-notice', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const { title, message, employee_ids, type } = req.body;
    if (!title || !employee_ids?.length) return res.status(400).json({ error: 'Título e colaboradores obrigatórios' });

    const results = [];
    for (const empId of employee_ids) {
      const result = await query(
        `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type, reference_type)
         VALUES ($1,$2,$3,$4,$5,'notice') RETURNING *`,
        [orgId, empId, title, message || '', type || 'info']
      );
      results.push(result.rows[0]);
    }
    res.json(results);
  } catch (err) {
    logError('promotor.send-notice', err);
    res.status(500).json({ error: 'Erro ao enviar recado' });
  }
});

router.get('/rh/document-deliveries', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const { employee_id, status } = req.query;
    let sql = `SELECT dd.*, e.full_name as employee_name, dt.name as type_name FROM rh_document_deliveries dd JOIN employees e ON e.id = dd.employee_id LEFT JOIN rh_document_types dt ON dt.id = dd.document_type_id WHERE dd.organization_id = $1`;
    const params = [orgId]; let idx = 2;
    if (employee_id) { sql += ` AND dd.employee_id = $${idx++}`; params.push(employee_id); }
    if (status) { sql += ` AND dd.status = $${idx++}`; params.push(status); }
    sql += ` ORDER BY dd.created_at DESC`;
    res.json((await query(sql, params)).rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/document-deliveries/:id/cancel', async (req, res) => {
  try {
    await query(`UPDATE rh_document_deliveries SET status = 'cancelado', cancelled_at = NOW(), cancelled_by = $2, updated_at = NOW() WHERE id = $1`, [req.params.id, req.userId]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/document-deliveries/:id/resend', async (req, res) => {
  try {
    await query(`UPDATE rh_document_deliveries SET status = 'enviado', sent_at = NOW(), updated_at = NOW() WHERE id = $1`, [req.params.id]);
    await query(`INSERT INTO rh_document_delivery_events (delivery_id, event_type, actor_type, actor_id) VALUES ($1, 'reenviado', 'rh', $2)`, [req.params.id, req.userId]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: DOCUMENT DELIVERY EVENTS
// =============================================
router.get('/rh/document-delivery-events/:deliveryId', async (req, res) => {
  try {
    const result = await query(`SELECT * FROM rh_document_delivery_events WHERE delivery_id = $1 ORDER BY event_at`, [req.params.deliveryId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: INBOUND DOCUMENTS (do colaborador)
// =============================================
router.get('/rh/inbound-documents', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const { status, employee_id } = req.query;
    let sql = `SELECT ib.*, e.full_name as employee_name FROM rh_inbound_documents ib JOIN employees e ON e.id = ib.employee_id WHERE ib.organization_id = $1`;
    const params = [orgId]; let idx = 2;
    if (status) { sql += ` AND ib.status = $${idx++}`; params.push(status); }
    if (employee_id) { sql += ` AND ib.employee_id = $${idx++}`; params.push(employee_id); }
    sql += ` ORDER BY ib.created_at DESC`;
    res.json((await query(sql, params)).rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.put('/rh/inbound-documents/:id', async (req, res) => {
  try {
    const { status, process_notes } = req.body;
    const result = await query(
      `UPDATE rh_inbound_documents SET status = $2, process_notes = $3,
        read_by = CASE WHEN $2 IN ('lido','em_analise','aprovado','recusado','concluido') THEN COALESCE(read_by, $4::uuid) ELSE read_by END,
        read_at = CASE WHEN $2 IN ('lido','em_analise','aprovado','recusado','concluido') THEN COALESCE(read_at, NOW()) ELSE read_at END,
        processed_by = CASE WHEN $2 IN ('aprovado','recusado','concluido') THEN $4::uuid ELSE processed_by END,
        processed_at = CASE WHEN $2 IN ('aprovado','recusado','concluido') THEN NOW() ELSE processed_at END,
        updated_at = NOW() WHERE id = $1 RETURNING *`,
      [req.params.id, status, process_notes, req.userId]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: MONITORAMENTO DE PONTO EM TEMPO REAL
// =============================================
router.get('/rh/punch-monitor', async (req, res) => {
  try {
    await ensureAttendanceSchema();
    const orgId = await resolveOrganizationId(req);
    // Data "hoje" no fuso America/Sao_Paulo (evita bug de virada de dia em servidor UTC)
    const todayRes = await query(`SELECT (NOW() AT TIME ZONE 'America/Sao_Paulo')::date AS d`);
    const today = todayRes.rows[0]?.d
      ? new Date(todayRes.rows[0].d).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    const [punched, notPunched, alerts, outsidePdv] = await Promise.all([
      query(`SELECT DISTINCT ON (tp.employee_id) tp.*, e.full_name, e.position, p.name as pdv_name
             FROM time_punches tp JOIN employees e ON e.id = tp.employee_id LEFT JOIN pdvs p ON p.id = tp.pdv_id
             WHERE tp.organization_id = $1
               AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date
             ORDER BY tp.employee_id, tp.punched_at DESC`, [orgId, today]),
      query(`SELECT e.id, e.full_name, e.position, e.work_schedule, d.name as department_name
             FROM employees e LEFT JOIN rh_departments d ON d.id = e.department_id
             WHERE e.organization_id = $1 AND e.status = 'ativo'
               AND NOT EXISTS (
                 SELECT 1 FROM time_punches tp
                 WHERE tp.employee_id = e.id
                   AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date
               )
             ORDER BY e.full_name`, [orgId, today]),
      query(`SELECT ta.*, e.full_name FROM time_alerts ta JOIN employees e ON e.id = ta.employee_id WHERE ta.organization_id = $1 AND ta.alert_date = $2::date AND ta.resolved = false ORDER BY ta.created_at DESC`, [orgId, today]),
      query(`SELECT tp.*, e.full_name, p.name as pdv_name
             FROM time_punches tp JOIN employees e ON e.id = tp.employee_id LEFT JOIN pdvs p ON p.id = tp.pdv_id
             WHERE tp.organization_id = $1
               AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date
               AND tp.geo_status IN ('fora_area','excecao')
             ORDER BY tp.punched_at DESC`, [orgId, today]),
    ]);

    res.json({
      punched_today: punched.rows,
      not_punched: notPunched.rows,
      alerts: alerts.rows,
      outside_pdv: outsidePdv.rows,
      today,
    });
  } catch (err) {
    logError('promotor.punch-monitor', err);
    res.status(500).json({ error: 'Erro', detail: err.message });
  }
});

// =============================================
// RH: DOCUMENT TYPES
// =============================================
router.get('/rh/document-types', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const result = await query(`SELECT * FROM rh_document_types WHERE organization_id = $1 ORDER BY name`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/document-types', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const d = req.body;
    const result = await query(
      `INSERT INTO rh_document_types (organization_id, name, slug, requires_signature, requires_confirmation, category) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [orgId, d.name, d.slug || d.name.toLowerCase().replace(/\s+/g, '_'), d.requires_signature || false, d.requires_confirmation !== false, d.category || 'geral']
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: TIMESHEET EXPORTS
// =============================================
router.get('/rh/timesheets', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const { employee_id, reference_month, status } = req.query;
    let sql = `SELECT te.*, e.full_name as employee_name FROM timesheet_exports te JOIN employees e ON e.id = te.employee_id WHERE te.organization_id = $1`;
    const params = [orgId]; let idx = 2;
    if (employee_id) { sql += ` AND te.employee_id = $${idx++}`; params.push(employee_id); }
    if (reference_month) { sql += ` AND te.reference_month = $${idx++}`; params.push(reference_month); }
    if (status) { sql += ` AND te.status = $${idx++}`; params.push(status); }
    sql += ` ORDER BY te.reference_month DESC, e.full_name`;
    res.json((await query(sql, params)).rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/timesheets', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const d = req.body;
    const result = await query(
      `INSERT INTO timesheet_exports (organization_id, employee_id, reference_month, status, total_hours, overtime_hours, absences, lates, requires_signature, generated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [orgId, d.employee_id, d.reference_month, d.status || 'rascunho', d.total_hours, d.overtime_hours, d.absences || 0, d.lates || 0, d.requires_signature || false, req.userId]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.put('/rh/timesheets/:id', async (req, res) => {
  try {
    const d = req.body;
    // If sending to collaborator
    if (d.status === 'enviado') {
      await query(`UPDATE timesheet_exports SET status = 'enviado', sent_at = NOW(), updated_at = NOW() WHERE id = $1`, [req.params.id]);
      // Notify
      const te = await query(`SELECT employee_id, reference_month, organization_id FROM timesheet_exports WHERE id = $1`, [req.params.id]);
      if (te.rows[0]) {
        await query(`INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type, reference_type, reference_id) VALUES ($1,$2,'Espelho de ponto disponível',$3,'timesheet','timesheet',$4)`,
          [te.rows[0].organization_id, te.rows[0].employee_id, `Referência: ${te.rows[0].reference_month}`, req.params.id]);
      }
    } else {
      await query(`UPDATE timesheet_exports SET status = $2, updated_at = NOW() WHERE id = $1`, [req.params.id, d.status]);
    }
    const result = await query(`SELECT * FROM timesheet_exports WHERE id = $1`, [req.params.id]);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: NOTIFICATION RULES
// =============================================
router.get('/rh/notification-rules', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const result = await query(`SELECT * FROM rh_notification_rules WHERE organization_id = $1 ORDER BY event_type`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/notification-rules', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const d = req.body;
    const result = await query(
      `INSERT INTO rh_notification_rules (organization_id, event_type, notify_rh, notify_supervisor, notify_collaborator, channel_system, channel_push, channel_email, channel_whatsapp)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING *`,
      [orgId, d.event_type, d.notify_rh !== false, d.notify_supervisor || false, d.notify_collaborator || false, d.channel_system !== false, d.channel_push || false, d.channel_email || false, d.channel_whatsapp || false]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// RH: TIME RULES
// =============================================
router.get('/rh/time-rules', async (req, res) => {
  try {
    const orgId = req.query.org_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const result = await query(`SELECT tr.*, e.full_name as employee_name FROM time_rules tr LEFT JOIN employees e ON e.id = tr.employee_id WHERE tr.organization_id = $1 ORDER BY tr.employee_id NULLS FIRST`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh/time-rules', async (req, res) => {
  try {
    const orgId = req.body.organization_id || (await query(`SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId])).rows[0]?.organization_id;
    const d = req.body;
    const result = await query(
      `INSERT INTO time_rules (organization_id, employee_id, name, late_tolerance_minutes, early_leave_tolerance, break_tolerance, max_late_minutes, require_justification, absence_on_no_punch, punch_window_minutes, allow_manual_adjustment, require_geo, allow_offline_punch, allow_exception_punch)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [orgId, d.employee_id || null, d.name || 'Padrão', d.late_tolerance_minutes || 10, d.early_leave_tolerance || 10, d.break_tolerance || 5, d.max_late_minutes || 30, d.require_justification !== false, d.absence_on_no_punch !== false, d.punch_window_minutes || 60, d.allow_manual_adjustment !== false, d.require_geo !== false, d.allow_offline_punch !== false, d.allow_exception_punch || false]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// =============================================
// PROMOTOR: ATUALIZAR LOCALIZAÇÃO EM TEMPO REAL
// =============================================
router.post('/location-update', authenticatePromotor, async (req, res) => {
  try {
    const { latitude, longitude, accuracy_meters, battery_level, is_moving } = req.body;
    if (!latitude || !longitude) return res.status(400).json({ error: 'Coordenadas obrigatórias' });

    // Check work schedule - only track during work hours
    let ws = '08:00-17:00';
    try {
      const empRes = await query(`SELECT work_schedule FROM employees WHERE id = $1`, [req.employeeId]);
      ws = empRes.rows[0]?.work_schedule || ws;
    } catch (e) { /* table may not exist */ }

    const wsParts = String(ws).split('-');
    const now = new Date();
    const currentMin = now.getHours() * 60 + now.getMinutes();
    const startMin = wsParts[0] ? wsParts[0].split(':').reduce((h, m) => parseInt(h) * 60 + parseInt(m), 0) : 480;
    const endMin = wsParts[1] ? wsParts[1].split(':').reduce((h, m) => parseInt(h) * 60 + parseInt(m), 0) : 1020;

    // 15 min tolerance before/after
    if (currentMin < (startMin - 15) || currentMin > (endMin + 15)) {
      return res.json({ tracked: false, reason: 'outside_schedule' });
    }

    try {
      await query(
        `INSERT INTO employee_live_locations (organization_id, employee_id, latitude, longitude, accuracy_meters, battery_level, is_moving, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
         ON CONFLICT (employee_id) DO UPDATE SET latitude=$3, longitude=$4, accuracy_meters=$5, battery_level=$6, is_moving=$7, updated_at=NOW()`,
        [req.organizationId, req.employeeId, latitude, longitude, accuracy_meters || null, battery_level || null, is_moving || false]
      );
    } catch (e) {
      if (e.code === '42P01') return res.json({ tracked: false, reason: 'table_not_ready' });
      throw e;
    }

    // Also save to history for tracking/playback
    try {
      await query(
        `INSERT INTO employee_location_history (organization_id, employee_id, latitude, longitude, accuracy_meters, battery_level, is_moving, recorded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())`,
        [req.organizationId, req.employeeId, latitude, longitude, accuracy_meters || null, battery_level || null, is_moving || false]
      );
    } catch (e) {
      // table may not exist yet - silent
      if (e.code !== '42P01') logError('promotor.location-history-insert', e);
    }

    res.json({ tracked: true });
  } catch (err) {
    logError('promotor.location-update', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// RH: LIVE MAP DATA
// =============================================
router.get('/rh/live-map', async (req, res) => {
  try {
    const orgId = await resolveOrganizationId(req);
    if (!orgId) {
      return res.status(401).json({ error: 'organization_id missing', employees: [], pdvs: [], regions: [] });
    }

    const nowBR = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    const today = `${nowBR.getFullYear()}-${String(nowBR.getMonth()+1).padStart(2,'0')}-${String(nowBR.getDate()).padStart(2,'0')}`;
    const [hasLiveLocations, hasServiceRegions, hasMerchBrands, hasMerchPdvBrands] = await Promise.all([
      tableExists('public.employee_live_locations'),
      tableExists('public.service_regions'),
      tableExists('public.merch_brands'),
      tableExists('public.merch_pdv_brands'),
    ]);

    const liveLocationSelect = hasLiveLocations
      ? `ll.latitude as live_lat, ll.longitude as live_lng, ll.accuracy_meters as live_accuracy,
          ll.battery_level, ll.is_moving, ll.updated_at as location_updated_at,
          CASE WHEN ll.updated_at > NOW() - INTERVAL '5 minutes' THEN 'online' ELSE 'offline' END as live_status,`
      : `NULL::numeric as live_lat, NULL::numeric as live_lng, NULL::numeric as live_accuracy,
          NULL::integer as battery_level, false as is_moving, NULL::timestamptz as location_updated_at,
          'offline' as live_status,`;

    const liveLocationJoin = hasLiveLocations
      ? `LEFT JOIN employee_live_locations ll ON ll.employee_id = e.id`
      : '';

    const currentBrandsSelect = hasMerchBrands && hasMerchPdvBrands
      ? `(SELECT string_agg(DISTINCT mb.name, ', ')
           FROM merch_pdv_brands mpb
           JOIN merch_brands mb ON mb.id = mpb.brand_id
            JOIN time_punches tp2 ON tp2.pdv_id = mpb.pdv_id
           WHERE tp2.employee_id = e.id
              AND (tp2.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date
             AND mpb.active = true) as current_brands`
      : `NULL::text as current_brands`;

    const [employees, pdvs, regions] = await Promise.all([
      query(`
        SELECT e.id, e.full_name, e.position, e.worker_profile, e.work_schedule, e.photo_url,
          e.home_latitude, e.home_longitude,
          ${liveLocationSelect}
          (SELECT COUNT(*) FROM time_punches tp WHERE tp.employee_id = e.id AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date) as punch_count,
          (SELECT tp.punch_type FROM time_punches tp WHERE tp.employee_id = e.id AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date ORDER BY tp.punched_at DESC LIMIT 1) as last_punch_type,
          (SELECT tp.punched_at FROM time_punches tp WHERE tp.employee_id = e.id AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date ORDER BY tp.punched_at DESC LIMIT 1) as last_punch_at,
          (SELECT tp.pdv_id FROM time_punches tp WHERE tp.employee_id = e.id AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date ORDER BY tp.punched_at DESC LIMIT 1) as last_pdv_id,
          (SELECT p.name FROM time_punches tp JOIN pdvs p ON p.id = tp.pdv_id WHERE tp.employee_id = e.id AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $2::date ORDER BY tp.punched_at DESC LIMIT 1) as last_pdv_name,
          ${currentBrandsSelect}
        FROM employees e
        ${liveLocationJoin}
        WHERE e.organization_id = $1 AND e.status = 'ativo'
        ORDER BY e.full_name
      `, [orgId, today]),
      query(`SELECT id, name, client_name, address, city, state, latitude, longitude, radius_meters, active FROM pdvs WHERE organization_id = $1 AND active = true`, [orgId]),
      hasServiceRegions
        ? query(`SELECT sr.*, e.full_name as supervisor_name FROM service_regions sr LEFT JOIN employees e ON e.id = sr.supervisor_id WHERE sr.organization_id = $1 AND sr.active = true`, [orgId])
        : Promise.resolve({ rows: [] }),
    ]);

    res.json({
      employees: employees.rows,
      pdvs: pdvs.rows,
      regions: regions.rows,
    });
  } catch (err) {
    logError('promotor.live-map', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// RH: LOCATION HISTORY (TRACKING/PLAYBACK)
// =============================================
router.get('/rh/location-history', async (req, res) => {
  try {
    const orgId = await resolveOrganizationId(req);
    if (!orgId) return res.status(401).json({ error: 'organization_id missing' });

    const { employee_id, date } = req.query;
    if (!employee_id || !date) return res.status(400).json({ error: 'employee_id and date required' });

    const hasTable = await tableExists('public.employee_location_history');
    if (!hasTable) return res.json({ points: [], employee: null });

    const [points, emp] = await Promise.all([
      query(
        `SELECT latitude, longitude, accuracy_meters, battery_level, is_moving, recorded_at
         FROM employee_location_history
         WHERE organization_id = $1 AND employee_id = $2 AND recorded_at::date = $3
         ORDER BY recorded_at ASC`,
        [orgId, employee_id, date]
      ),
      query(`SELECT id, full_name, photo_url, position FROM employees WHERE id = $1 AND organization_id = $2`, [employee_id, orgId]),
    ]);

    res.json({ points: points.rows, employee: emp.rows[0] || null });
  } catch (err) {
    logError('promotor.location-history', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// =============================================
// RH: LIST EMPLOYEES WITH TRACKING DATA FOR A DATE
// =============================================
router.get('/rh/trackable-employees', async (req, res) => {
  try {
    const orgId = await resolveOrganizationId(req);
    if (!orgId) return res.status(401).json({ error: 'organization_id missing' });

    const { date } = req.query;
    const targetDate = date || new Date().toISOString().slice(0, 10);

    const hasTable = await tableExists('public.employee_location_history');
    if (!hasTable) return res.json([]);

    const result = await query(
      `SELECT e.id, e.full_name, e.photo_url, e.position, e.worker_profile,
              COUNT(lh.id)::int as point_count,
              MIN(lh.recorded_at) as first_point,
              MAX(lh.recorded_at) as last_point
       FROM employees e
       JOIN employee_location_history lh ON lh.employee_id = e.id AND lh.recorded_at::date = $2
       WHERE e.organization_id = $1 AND e.status = 'ativo'
       GROUP BY e.id, e.full_name, e.photo_url, e.position, e.worker_profile
       ORDER BY e.full_name`,
      [orgId, targetDate]
    );

    res.json(result.rows);
  } catch (err) {
    logError('promotor.trackable-employees', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// Get facial recognition config for current promotor (used by app to decide if facial verification is required)
router.get('/facial-config', authenticatePromotor, async (req, res) => {
  try {
    const empId = req.employeeId;
    const orgId = req.organizationId;

    // Check if facial recognition is enabled for this org
    let enabled = false;
    let useForAttendance = false;
    let useForCheckin = false;
    let minConfidence = 70;
    try {
      const { rows: cfgRows } = await query(
        `SELECT enabled, use_for_attendance, use_for_checkin, min_confidence FROM facial_recognition_config WHERE organization_id = $1`,
        [orgId]
      );
      if (cfgRows.length) {
        enabled = cfgRows[0].enabled;
        useForAttendance = cfgRows[0].use_for_attendance;
        useForCheckin = cfgRows[0].use_for_checkin;
        minConfidence = parseFloat(cfgRows[0].min_confidence) || 70;
      }
    } catch {
      // table may not exist
    }

    // Per-employee override (true=sempre exigir, false=dispensado, null=segue org)
    let empOverride = null;
    let descriptor = null;
    let photoUrl = null;
    let hasEnrollment = false;
    try {
      const { rows: empRows } = await query(
        `SELECT face_descriptor, face_photo_url, facial_required FROM employees WHERE id = $1`,
        [empId]
      );
      if (empRows.length) {
        empOverride = empRows[0].facial_required;
        if (empRows[0].face_descriptor) {
          descriptor = normalizeFaceDescriptorPayload(empRows[0].face_descriptor);
          photoUrl = empRows[0].face_photo_url;
          hasEnrollment = descriptor.length >= 64;
        }
      }
    } catch {
      // columns may not exist
    }

    // Se o colaborador está dispensado, retorna desabilitado para este usuário
    if (empOverride === false) {
      return res.json({ enabled: false, employee_exempt: true });
    }
    // Se não está habilitado globalmente e não há override true, desabilitado
    if (!enabled && empOverride !== true) {
      return res.json({ enabled: false });
    }

    const effectiveAttendance = empOverride === true ? true : useForAttendance;
    const effectiveCheckin = empOverride === true ? true : useForCheckin;

    res.json({
      enabled: true,
      use_for_attendance: effectiveAttendance,
      use_for_checkin: effectiveCheckin,
      min_confidence: minConfidence,
      has_enrollment: hasEnrollment,
      descriptor,
      photo_url: photoUrl,
      employee_override: empOverride,
    });
  } catch (err) {
    logError('promotor.facial-config', err);
    res.status(500).json({ error: err.message });
  }
});

// ===== SUPERVISOR ENDPOINTS (used by supervisor in promotor app) =====

// Middleware to verify supervisor role
function requireSupervisor(req, res, next) {
  query(`SELECT worker_profile FROM employees WHERE id = $1`, [req.employeeId])
    .then(r => {
      const profile = r.rows[0]?.worker_profile;
      if (profile === 'supervisor' || profile === 'administrativo') {
        next();
      } else {
        res.status(403).json({ error: 'Acesso restrito a supervisores' });
      }
    })
    .catch(err => res.status(500).json({ error: err.message }));
}

// Get subordinates (team)
router.get('/supervisor/team', authenticatePromotor, requireSupervisor, async (req, res) => {
  try {
    // Base query using only the employees table (always exists)
    let sql = `SELECT e.id, e.full_name, e.position, e.photo_url, e.worker_profile, e.work_schedule,
              e.status, e.phone`;

    // Check which optional tables exist to avoid 500 errors
    const tablesCheck = await query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN ('location_tracking', 'attendance_punches', 'merch_routes')`
    );
    const existingTables = new Set(tablesCheck.rows.map(r => r.table_name));

    if (existingTables.has('location_tracking')) {
      sql += `,
              lt.latitude as last_latitude, lt.longitude as last_longitude,
              lt.is_moving, lt.battery_level, lt.recorded_at as last_location_at,
              CASE WHEN lt.recorded_at > NOW() - interval '10 minutes' THEN 'online' ELSE 'offline' END as live_status`;
    } else {
      sql += `, NULL as last_latitude, NULL as last_longitude, NULL as is_moving, NULL as battery_level, NULL as last_location_at, 'offline' as live_status`;
    }

    if (existingTables.has('attendance_punches')) {
      sql += `, (SELECT p2.pdv_name FROM attendance_punches p2 WHERE p2.employee_id = e.id AND p2.punched_at::date = CURRENT_DATE ORDER BY p2.punched_at DESC LIMIT 1) as last_pdv_name`;
    } else {
      sql += `, NULL as last_pdv_name`;
    }

    if (existingTables.has('merch_routes')) {
      sql += `, (SELECT COUNT(*) FROM merch_routes mr WHERE mr.promoter_id = e.id AND mr.visit_date = CURRENT_DATE) as today_routes_count`;
    } else {
      sql += `, 0 as today_routes_count`;
    }

    sql += ` FROM employees e`;

    if (existingTables.has('location_tracking')) {
      sql += ` LEFT JOIN LATERAL (
         SELECT latitude, longitude, is_moving, battery_level, recorded_at
         FROM location_tracking WHERE employee_id = e.id ORDER BY recorded_at DESC LIMIT 1
       ) lt ON true`;
    }

    sql += ` WHERE e.organization_id = $1 AND e.direct_manager_id = $2 AND e.status = 'ativo'
       ORDER BY e.full_name`;

    const result = await query(sql, [req.organizationId, req.employeeId]);
    res.json(result.rows);
  } catch (err) {
    logError('supervisor.team', err);
    res.status(500).json({ error: err.message });
  }
});

// Get pending overtime requests from subordinates
router.get('/supervisor/overtime-requests', authenticatePromotor, requireSupervisor, async (req, res) => {
  try {
    const result = await query(
      `SELECT otr.*, e.full_name as employee_name, e.position, e.work_schedule
       FROM overtime_requests otr
       JOIN employees e ON e.id = otr.employee_id
       WHERE e.direct_manager_id = $1 AND otr.status = 'pendente'
       ORDER BY otr.created_at DESC`,
      [req.employeeId]
    );
    res.json(result.rows);
  } catch (err) {
    logError('supervisor.overtime-requests', err);
    res.status(500).json({ error: err.message });
  }
});

// Approve/reject overtime request
router.put('/supervisor/overtime-requests/:id', authenticatePromotor, requireSupervisor, async (req, res) => {
  try {
    const { status, supervisor_notes } = req.body;
    if (!['aprovado', 'recusado'].includes(status)) return res.status(400).json({ error: 'Status inválido' });

    const result = await query(
      `UPDATE overtime_requests SET status = $1, supervisor_notes = $2, approved_by = $3, approved_at = NOW()
       WHERE id = $4 RETURNING *`,
      [status, supervisor_notes || '', req.employeeId, req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Solicitação não encontrada' });

    // Notify the employee
    const ot = result.rows[0];
    const supName = await query(`SELECT full_name FROM employees WHERE id = $1`, [req.employeeId]);
    await query(
      `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type) VALUES ($1, $2, $3, $4, 'punch')`,
      [req.organizationId, ot.employee_id,
       status === 'aprovado' ? '✅ Hora Extra Aprovada' : '❌ Hora Extra Recusada',
       `Supervisor ${supName.rows[0]?.full_name || ''}: ${supervisor_notes || 'Sem observação'}`]
    );

    res.json(result.rows[0]);
  } catch (err) {
    logError('supervisor.approve-overtime', err);
    res.status(500).json({ error: err.message });
  }
});

// Send notification to specific promoter
router.post('/supervisor/send-notification', authenticatePromotor, requireSupervisor, async (req, res) => {
  try {
    const { employee_id, title, message } = req.body;
    if (!employee_id || !title) return res.status(400).json({ error: 'employee_id e title obrigatórios' });

    // Verify subordinate
    const emp = await query(`SELECT id FROM employees WHERE id = $1 AND direct_manager_id = $2`, [employee_id, req.employeeId]);
    if (!emp.rows.length) return res.status(403).json({ error: 'Promotor não é seu subordinado' });

    await query(
      `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type) VALUES ($1, $2, $3, $4, 'info')`,
      [req.organizationId, employee_id, title, message || '']
    );
    res.json({ success: true });
  } catch (err) {
    logError('supervisor.send-notification', err);
    res.status(500).json({ error: err.message });
  }
});

// Send document/file to RH
router.post('/supervisor/send-to-rh', authenticatePromotor, requireSupervisor, async (req, res) => {
  try {
    const { title, message, file_url, category } = req.body;
    if (!title) return res.status(400).json({ error: 'Título obrigatório' });

    const result = await query(
      `INSERT INTO collaborator_inbound_documents (organization_id, employee_id, category, description, file_url, status)
       VALUES ($1, $2, $3, $4, $5, 'pendente') RETURNING *`,
      [req.organizationId, req.employeeId, category || 'geral', `${title}${message ? ': ' + message : ''}`, file_url || '']
    );

    // Notify RH admins
    await query(
      `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type)
       SELECT $1, e.id, 'Documento do supervisor', $3, 'document'
       FROM employees e WHERE e.organization_id = $1 AND e.worker_profile IN ('administrativo') LIMIT 5`,
      [req.organizationId, req.employeeId, title]
    );

    res.json(result.rows[0]);
  } catch (err) {
    logError('supervisor.send-to-rh', err);
    res.status(500).json({ error: err.message });
  }
});

// =============================================
// COLABORADOR APP — Solicitações / Férias / Atestados / Comunicados / Benefícios
// =============================================
let colabAppSchemaReady = null;
async function ensureColabAppSchema() {
  if (colabAppSchemaReady) return colabAppSchemaReady;
  colabAppSchemaReady = (async () => {
    await query(`CREATE TABLE IF NOT EXISTS employee_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID, employee_id UUID NOT NULL,
      kind VARCHAR(40) NOT NULL, payload JSONB DEFAULT '{}',
      status VARCHAR(20) DEFAULT 'pendente', notes TEXT,
      resolved_by UUID, resolved_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await query(`CREATE INDEX IF NOT EXISTS idx_emp_req_emp ON employee_requests(employee_id, created_at DESC)`);
    await query(`CREATE TABLE IF NOT EXISTS company_announcements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID, company_id UUID,
      title VARCHAR(255) NOT NULL, body TEXT,
      published_at TIMESTAMPTZ DEFAULT NOW(),
      active BOOLEAN DEFAULT true, created_by UUID
    )`);
    await query(`CREATE TABLE IF NOT EXISTS employee_benefits (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id UUID NOT NULL, kind VARCHAR(40) NOT NULL,
      label VARCHAR(120) NOT NULL, provider VARCHAR(120),
      value_cents INTEGER, unit VARCHAR(20),
      status VARCHAR(20) DEFAULT 'ativo',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await query(`CREATE INDEX IF NOT EXISTS idx_emp_ben_emp ON employee_benefits(employee_id)`);
  })();
  try { await colabAppSchemaReady; } catch (e) { colabAppSchemaReady = null; throw e; }
  return colabAppSchemaReady;
}

router.get('/me/full', authenticatePromotor, async (req, res) => {
  try {
    const empRes = await query(
      `SELECT e.*, c.trade_name as company_name, c.cnpj as company_cnpj
         FROM employees e LEFT JOIN companies c ON c.id = e.company_id
        WHERE e.id = $1`, [req.employeeId]
    ).catch(async () => await query(`SELECT * FROM employees WHERE id = $1`, [req.employeeId]));
    const dependents = await query(`SELECT * FROM employee_dependents WHERE employee_id = $1`, [req.employeeId]).catch(() => ({ rows: [] }));
    const capabilities = await getEmployeeCapabilities(query, req.employeeId).catch(() => []);
    res.json({ employee: empRes.rows[0], dependents: dependents.rows, capabilities });
  } catch (e) { logError('promotor.me.full', e); res.status(500).json({ error: e.message }); }
});

router.get('/vacations', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(`SELECT * FROM rh_vacations WHERE employee_id = $1 ORDER BY start_date DESC LIMIT 100`, [req.employeeId]).catch(() => ({ rows: [] }));
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/vacations/request', authenticatePromotor, async (req, res) => {
  try {
    await ensureColabAppSchema();
    const { start_date, end_date, days_total, abono_pecuniario, abono_days, notes } = req.body;
    if (!start_date || !end_date) return res.status(400).json({ error: 'Datas obrigatórias' });
    const r = await query(
      `INSERT INTO employee_requests (organization_id, employee_id, kind, payload) VALUES ($1,$2,'ferias',$3) RETURNING *`,
      [req.organizationId, req.employeeId, JSON.stringify({ start_date, end_date, days_total, abono_pecuniario, abono_days, notes })]
    );
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/absences', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(`SELECT * FROM employee_absences WHERE employee_id = $1 ORDER BY start_date DESC LIMIT 100`, [req.employeeId]).catch(() => ({ rows: [] }));
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/medical-certificates', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(`SELECT * FROM rh_medical_certificates WHERE employee_id = $1 ORDER BY absence_start DESC LIMIT 100`, [req.employeeId]).catch(() => ({ rows: [] }));
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/medical-certificates', authenticatePromotor, async (req, res) => {
  try {
    const { doctor_name, doctor_crm, cid_code, absence_start, absence_end, absence_days, document_url, notes } = req.body;
    if (!absence_start || !absence_end) return res.status(400).json({ error: 'Datas obrigatórias' });
    const r = await query(
      `INSERT INTO rh_medical_certificates (organization_id, employee_id, doctor_name, doctor_crm, cid_code, absence_start, absence_end, absence_days, document_url, notes, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$2) RETURNING *`,
      [req.organizationId, req.employeeId, doctor_name || null, doctor_crm || null, cid_code || null, absence_start, absence_end, absence_days || null, document_url || null, notes || null]
    );
    res.json(r.rows[0]);
  } catch (e) { logError('promotor.medcert.create', e); res.status(500).json({ error: e.message }); }
});

router.get('/requests', authenticatePromotor, async (req, res) => {
  try {
    await ensureColabAppSchema();
    const r = await query(`SELECT * FROM employee_requests WHERE employee_id = $1 ORDER BY created_at DESC LIMIT 200`, [req.employeeId]);
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/requests', authenticatePromotor, async (req, res) => {
  try {
    await ensureColabAppSchema();
    const { kind, payload } = req.body;
    if (!kind) return res.status(400).json({ error: 'Tipo obrigatório' });
    const r = await query(
      `INSERT INTO employee_requests (organization_id, employee_id, kind, payload) VALUES ($1,$2,$3,$4) RETURNING *`,
      [req.organizationId, req.employeeId, String(kind).slice(0, 40), JSON.stringify(payload || {})]
    );
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/announcements', authenticatePromotor, async (req, res) => {
  try {
    await ensureColabAppSchema();
    const emp = await query(`SELECT organization_id, company_id FROM employees WHERE id = $1`, [req.employeeId]).catch(() => ({ rows: [{}] }));
    const orgId = emp.rows[0]?.organization_id || req.organizationId;
    const companyId = emp.rows[0]?.company_id || null;
    const r = await query(
      `SELECT * FROM company_announcements
        WHERE active = true AND (organization_id = $1 OR organization_id IS NULL)
          AND (company_id = $2 OR company_id IS NULL)
        ORDER BY published_at DESC LIMIT 20`,
      [orgId, companyId]
    );
    res.json(r.rows);
  } catch (e) { res.json([]); }
});

router.get('/benefits', authenticatePromotor, async (req, res) => {
  try {
    await ensureColabAppSchema();
    const r = await query(`SELECT * FROM employee_benefits WHERE employee_id = $1 AND status = 'ativo' ORDER BY kind`, [req.employeeId]);
    res.json(r.rows);
  } catch (e) { res.json([]); }
});

// ==== COMPROVANTE DE PONTO (PDF) ====
router.get('/punch/:id/receipt.pdf', authenticatePromotor, async (req, res) => {
  try {
    const own = await query(`SELECT id FROM time_punches WHERE id = $1 AND employee_id = $2`, [req.params.id, req.employeeId]);
    if (!own.rows[0]) return res.status(404).json({ error: 'Batida não encontrada' });
    const { generateReceiptPDF } = await import('../services/receipt-pdf.js');
    const bytes = await generateReceiptPDF(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="comprovante-${req.params.id}.pdf"`);
    res.send(Buffer.from(bytes));
  } catch (e) { logError('promotor.receipt.pdf', e); res.status(500).json({ error: 'Erro ao gerar comprovante' }); }
});

// ==== ESPELHO DE PONTO MENSAL (PDF) ====
// Só disponível após o RH gerar/liberar o espelho do mês (time_mirror_acceptances).
router.get('/mirror.pdf', authenticatePromotor, async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ error: 'Informe start e end' });

    // Exige que exista um espelho liberado pelo RH cobrindo o período.
    const released = await query(
      `SELECT id, status FROM time_mirror_acceptances
        WHERE employee_id = $1
          AND period_start <= $2::date
          AND period_end   >= $3::date
        ORDER BY generated_at DESC
        LIMIT 1`,
      [req.employeeId, start, end]
    ).catch(() => ({ rowCount: 0, rows: [] }));

    if (!released.rowCount) {
      return res.status(403).json({
        error: 'Espelho ainda não liberado pelo RH. Aguarde o fechamento da folha para conferir e assinar seu espelho de ponto.',
      });
    }

    const { generateMirrorPDF } = await import('../services/receipt-pdf.js');
    const bytes = await generateMirrorPDF({ organizationId: req.organizationId, employeeId: req.employeeId, startDate: start, endDate: end });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="espelho-${start}_${end}.pdf"`);
    res.send(Buffer.from(bytes));
  } catch (e) { logError('promotor.mirror.pdf', e); res.status(500).json({ error: 'Erro ao gerar espelho' }); }
});

// ==== FASE 8: ESPELHO DIGITAL COM ACEITE ====
router.get('/mirror-acceptance', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(
      `SELECT id, reference_month, period_start, period_end, status,
              accepted_at, rejected_at, rejection_reason, generated_at,
              totals_json
         FROM time_mirror_acceptances
        WHERE employee_id = $1
        ORDER BY reference_month DESC LIMIT 24`,
      [req.employeeId]
    );
    res.json(r.rows);
  } catch (e) { logError('promotor.mirror.list', e); res.json([]); }
});

router.get('/mirror-acceptance/:id', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(
      `SELECT * FROM time_mirror_acceptances
        WHERE id = $1 AND employee_id = $2`,
      [req.params.id, req.employeeId]
    );
    if (!r.rowCount) return res.status(404).json({ error: 'Não encontrado' });
    res.json(r.rows[0]);
  } catch (e) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/mirror-acceptance/:id/accept', authenticatePromotor, async (req, res) => {
  try {
    const { signMirrorAcceptance } = await import('./timeclock.js');
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || null;
    const result = await signMirrorAcceptance({
      orgId: req.organizationId, mirrorId: req.params.id, employeeId: req.employeeId,
      action: 'accept', comments: req.body?.comments,
      ip, device: req.body?.device_info || { ua: req.headers['user-agent'] },
    });
    res.json(result);
  } catch (e) { logError('promotor.mirror.accept', e); res.status(400).json({ error: e.message || 'Erro' }); }
});

router.post('/mirror-acceptance/:id/reject', authenticatePromotor, async (req, res) => {
  try {
    const { reason } = req.body || {};
    if (!reason?.trim()) return res.status(400).json({ error: 'Motivo obrigatório' });
    const { signMirrorAcceptance } = await import('./timeclock.js');
    const result = await signMirrorAcceptance({
      orgId: req.organizationId, mirrorId: req.params.id, employeeId: req.employeeId,
      action: 'reject', reason,
    });
    res.json(result);
  } catch (e) { logError('promotor.mirror.reject', e); res.status(400).json({ error: e.message || 'Erro' }); }
});

export default router;




// ============================================
// SOLICITAÇÃO DE AJUSTE DE PONTO (colaborador)
// ============================================
router.get('/punch-adjustment-requests', authenticatePromotor, async (req, res) => {
  try {
    const r = await query(
      `SELECT * FROM punch_adjustment_requests WHERE employee_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [req.employeeId]
    );
    res.json(r.rows);
  } catch (e) { res.json([]); }
});

router.post('/punch-adjustment-requests', authenticatePromotor, async (req, res) => {
  try {
    const { punch_date, requested_times, justification, attachment_url } = req.body || {};
    if (!punch_date || !justification) return res.status(400).json({ error: 'Data e justificativa obrigatórios' });

    // Bloqueio se período está fechado
    try {
      const { isPeriodClosed } = await import('./timeclock.js');
      if (await isPeriodClosed(req.organizationId, req.employeeId, punch_date)) {
        return res.status(423).json({ error: 'Período fechado — solicite reabertura ao RH.' });
      }
    } catch {}

    const emp = await query(`SELECT company_id, full_name FROM employees WHERE id = $1`, [req.employeeId]);
    const r = await query(
      `INSERT INTO punch_adjustment_requests (organization_id, company_id, employee_id, punch_date, requested_times, justification, attachment_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.organizationId, emp.rows[0]?.company_id || null, req.employeeId, punch_date,
       Array.isArray(requested_times) ? requested_times.join(',') : (requested_times || null),
       justification, attachment_url || null]
    );

    // Notificar RH
    try {
      await query(
        `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type, reference_type, reference_id)
         SELECT $1, e.id, 'Novo ajuste de ponto', $2, 'ponto_ajuste', 'adjustment', $3
           FROM employees e
          WHERE e.organization_id = $1 AND e.status = 'ativo'
            AND e.worker_profile IN ('administrativo','supervisor') LIMIT 20`,
        [req.organizationId, `${emp.rows[0]?.full_name || 'Colaborador'} solicitou ajuste em ${punch_date}`, r.rows[0].id]
      );
    } catch {}

    res.json(r.rows[0]);
  } catch (e) { logError('promotor.punch-adj.post', e); res.status(500).json({ error: 'Erro ao enviar solicitação' }); }
});
