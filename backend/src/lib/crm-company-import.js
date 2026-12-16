// ============================================
// IMPORTAÇÃO DE EMPRESAS (com segmento e sem duplicar)
// Feita para planilhas grandes: a tela manda em lotes (ex.: 1.000 por vez) e aqui
// cada lote busca no banco só as empresas parecidas, sem carregar a base inteira.
// ============================================

import { query } from '../db.js';
import { logError } from '../logger.js';

// Limites das colunas de crm_companies
const FIELDS = {
  name: 255, cnpj: 20, email: 255, phone: 50, website: 500, address: 5000, city: 100, state: 50, notes: 10000,
  razao_social: 255, nome_fantasia: 255, zip_code: 20,
};
const MAX_EXTRA_KEYS = 80;

/** Colunas extras da planilha (sem campo próprio) viram custom_fields: { "Instagram": "@loja", ... } */
function cleanExtras(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, val] of Object.entries(v).slice(0, MAX_EXTRA_KEYS)) {
    const key = String(k).trim().slice(0, 100);
    const value = val == null ? '' : String(val).trim().slice(0, 2000);
    if (key && value) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}
const COLUMNS = Object.keys(FIELDS);
export const MAX_BATCH = 2000;
const INSERT_CHUNK = 500;

const digits = (v) => String(v || '').replace(/\D/g, '');

/** Igual ao segmentKey do frontend (src/lib/segment-match.ts): ignora acento, caixa, pontuação e plural em "s". */
export function segmentKey(name) {
  return String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, ' e ')
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)).join(' ');
}

// Chave do nome igual nos dois lados (JS e SQL), para o banco achar pelo índice
const ACCENTS = 'áàâãäåéèêëíìîïóòôõöúùûüçñýÿ';
const PLAIN = 'aaaaaaeeeeiiiiooooouuuucnyy';
const ACCENT_MAP = new Map([...ACCENTS].map((c, i) => [c, PLAIN[i]]));
export const nameKey = (v) => [...String(v || '').toLowerCase()].map((c) => ACCENT_MAP.get(c) || c).join('')
  .replace(/[^a-z0-9]+/g, ' ').trim();
const NAME_KEY_SQL = `btrim(regexp_replace(translate(lower(name), '${ACCENTS}', '${PLAIN}'), '[^a-z0-9]+', ' ', 'g'))`;
const CNPJ_KEY_SQL = `regexp_replace(COALESCE(cnpj, ''), '[^0-9]', '', 'g')`;

let indexes = null;
/** Índices para achar duplicadas rápido mesmo com centenas de milhares de empresas */
export function ensureImportIndexes() {
  if (!indexes) {
    indexes = (async () => {
      await query(`CREATE INDEX IF NOT EXISTS idx_crm_companies_cnpj_key ON crm_companies (organization_id, (${CNPJ_KEY_SQL}))`);
      await query(`CREATE INDEX IF NOT EXISTS idx_crm_companies_name_key ON crm_companies (organization_id, (${NAME_KEY_SQL}))`);
      // Lista de empresas em páginas, por nome ou por data
      await query(`CREATE INDEX IF NOT EXISTS idx_crm_companies_org_name ON crm_companies (organization_id, name, id)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_crm_companies_org_created ON crm_companies (organization_id, created_at, id)`);
    })().catch((e) => {
      // Sem índice ainda funciona, só fica mais lento
      logError('[company-import] index', e);
    });
  }
  return indexes;
}

const conflicts = (a, b) => Boolean(a && b && a !== b);

/**
 * Mesma empresa: mesmo CNPJ; se falta CNPJ em um dos lados, mesmo nome sem
 * telefone nem cidade diferentes (filiais com o mesmo nome continuam separadas).
 */
function findExisting(index, row) {
  const cnpj = digits(row.cnpj);
  if (cnpj && index.byCnpj.has(cnpj)) return index.byCnpj.get(cnpj);
  return (index.byName.get(nameKey(row.name)) || []).find((c) =>
    !(cnpj && digits(c.cnpj))
    && !conflicts(digits(c.phone).slice(-8), digits(row.phone).slice(-8))
    && !conflicts(nameKey(c.city), nameKey(row.city)));
}

function addToIndex(index, company) {
  const cnpj = digits(company.cnpj);
  if (cnpj && !index.byCnpj.has(cnpj)) index.byCnpj.set(cnpj, company);
  const key = nameKey(company.name);
  if (key) index.byName.set(key, [...(index.byName.get(key) || []), company]);
}

/** Só as empresas já cadastradas com o mesmo CNPJ ou o mesmo nome das linhas do lote */
async function loadCandidates(organizationId, rows) {
  const cnpjs = [...new Set(rows.map((r) => digits(r.cnpj)).filter(Boolean))];
  const names = [...new Set(rows.map((r) => nameKey(r.name)).filter(Boolean))];
  const index = { byCnpj: new Map(), byName: new Map() };
  if (!cnpjs.length && !names.length) return index;
  const r = await query(
    `SELECT id, name, cnpj, phone, city FROM crm_companies
      WHERE organization_id = $1 AND (${CNPJ_KEY_SQL} = ANY($2::text[]) OR ${NAME_KEY_SQL} = ANY($3::text[]))
      ORDER BY created_at`,
    [organizationId, cnpjs, names]
  );
  r.rows.forEach((c) => addToIndex(index, c));
  return index;
}

/**
 * companies: campos de FIELDS + segment_id (existente) ou segment_name (a cadastrar).
 * duplicates: o que fazer com a empresa que já existe (no banco ou repetida na planilha)
 *   'skip'   ignora (conta em skipped)
 *   'update' completa só os campos vazios da que já existe
 *   'allow'  cadastra de novo
 * (updateExisting=true equivale a 'update' e false a 'allow', como era antes.)
 * Lança erro com .status quando nada pode ser importado.
 */
export async function importCompanies({ companies, updateExisting, duplicates, canCreateSegments, organizationId, userId }) {
  const mode = ['skip', 'update', 'allow'].includes(duplicates) ? duplicates : updateExisting ? 'update' : 'allow';
  if (companies.length > MAX_BATCH) {
    throw Object.assign(new Error(`Envie no máximo ${MAX_BATCH} empresas por vez`), { status: 413 });
  }
  await ensureImportIndexes();

  const segments = (await query(
    `SELECT id, name FROM crm_segments WHERE is_global = true OR organization_id = $1
      ORDER BY is_active DESC, is_global DESC, created_at`,
    [organizationId]
  )).rows;
  const segmentIds = new Set(segments.map((s) => s.id));
  const segmentByKey = new Map();
  for (const s of segments) if (!segmentByKey.has(segmentKey(s.name))) segmentByKey.set(segmentKey(s.name), s.id);

  const missing = new Map();
  for (const c of companies) {
    const name = typeof c?.segment_name === 'string' ? c.segment_name.trim().slice(0, 100) : '';
    const key = segmentKey(name);
    if (!c?.segment_id && key && !segmentByKey.has(key) && !missing.has(key)) missing.set(key, name);
  }
  if (missing.size && !canCreateSegments) {
    throw Object.assign(new Error('Só proprietário, admin ou gerente pode cadastrar segmentos novos'), { status: 403 });
  }
  for (const [key, name] of missing) {
    const created = await query(
      `INSERT INTO crm_segments (organization_id, name, color) VALUES ($1, $2, '#6366f1') RETURNING id`,
      [organizationId, name]
    );
    segmentByKey.set(key, created.rows[0].id);
  }

  const result = { imported: 0, updated: 0, skipped: 0, failed: 0, segments_created: missing.size };

  // Usuário responsável: acha pelo nome ou e-mail de quem é da empresa
  const ownerByKey = new Map();
  if (companies.some((c) => c?.owner)) {
    const members = await query(
      `SELECT u.id, u.name, u.email FROM organization_members om JOIN users u ON u.id = om.user_id WHERE om.organization_id = $1`,
      [organizationId]
    );
    for (const m of members.rows) {
      for (const k of [nameKey(m.name), String(m.email || '').trim().toLowerCase()]) if (k && !ownerByKey.has(k)) ownerByKey.set(k, m.id);
    }
  }
  const ownerOf = (v) => {
    const s = String(v || '').trim();
    if (!s) return null;
    return ownerByKey.get(s.toLowerCase()) || ownerByKey.get(nameKey(s)) || null;
  };

  // Limpa as linhas
  const rows = [];
  for (const raw of companies) {
    const row = {};
    for (const f of COLUMNS) row[f] = raw?.[f] == null ? null : String(raw[f]).trim().slice(0, FIELDS[f]) || null;
    if (!row.name) { result.failed++; continue; }
    row.custom_fields = cleanExtras(raw.custom_fields);
    row.owner_id = ownerOf(raw.owner);
    row.segment_id = raw.segment_id
      ? (segmentIds.has(raw.segment_id) ? raw.segment_id : null)
      : segmentByKey.get(segmentKey(raw.segment_name)) || null;
    rows.push(row);
  }

  const index = mode === 'allow' ? null : await loadCandidates(organizationId, rows);
  const toInsert = [];
  for (const row of rows) {
    const existing = index && findExisting(index, row);
    if (!existing) {
      toInsert.push(row);
      // Repetida mais à frente na planilha também conta como duplicada
      if (index) addToIndex(index, { id: null, name: row.name, cnpj: row.cnpj, phone: row.phone, city: row.city });
      continue;
    }
    if (mode === 'skip' || !existing.id) { result.skipped++; continue; }
    try {
      // Só preenche o que está vazio: nunca sobrescreve o que já foi cadastrado
      await query(
        `UPDATE crm_companies
            SET ${COLUMNS.slice(1).map((f, i) => `${f} = COALESCE(NULLIF(${f}, ''), $${i + 1})`).join(', ')},
                segment_id = COALESCE(segment_id, $${COLUMNS.length}),
                owner_id = COALESCE(owner_id, $${COLUMNS.length + 2}),
                custom_fields = COALESCE($${COLUMNS.length + 3}::jsonb, '{}'::jsonb) || COALESCE(custom_fields, '{}'::jsonb),
                updated_at = NOW()
          WHERE id = $${COLUMNS.length + 1}`,
        [...COLUMNS.slice(1).map((f) => row[f]), row.segment_id, existing.id, row.owner_id, row.custom_fields ? JSON.stringify(row.custom_fields) : null]
      );
      for (const f of ['cnpj', 'phone', 'city']) existing[f] = existing[f] || row[f];
      if (digits(row.cnpj)) index.byCnpj.set(digits(row.cnpj), existing);
      result.updated++;
    } catch (err) {
      logError('[company-import] update', err);
      result.failed++;
    }
  }

  // Grava em blocos (um INSERT para várias empresas)
  const width = COLUMNS.length + 5;
  const insertCols = `${COLUMNS.join(', ')}, segment_id, organization_id, created_by, owner_id, custom_fields`;
  const insertParams = (row) => [...COLUMNS.map((f) => row[f]), row.segment_id, organizationId, userId, row.owner_id,
    JSON.stringify(row.custom_fields || {})];
  for (let i = 0; i < toInsert.length; i += INSERT_CHUNK) {
    const chunk = toInsert.slice(i, i + INSERT_CHUNK);
    const params = [];
    const values = chunk.map((row, n) => {
      params.push(...insertParams(row));
      return `(${Array.from({ length: width }, (_, k) => `$${n * width + k + 1}`).join(', ')})`;
    });
    try {
      await query(
        `INSERT INTO crm_companies (${insertCols}) VALUES ${values.join(', ')}`,
        params
      );
      result.imported += chunk.length;
    } catch (err) {
      // Se o bloco falhar, tenta uma a uma para salvar as boas
      logError('[company-import] insert chunk', err);
      for (const row of chunk) {
        try {
          await query(
            `INSERT INTO crm_companies (${insertCols})
             VALUES (${Array.from({ length: width }, (_, k) => `$${k + 1}`).join(', ')})`,
            insertParams(row)
          );
          result.imported++;
        } catch {
          result.failed++;
        }
      }
    }
  }
  return result;
}
