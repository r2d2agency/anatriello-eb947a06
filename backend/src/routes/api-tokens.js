import express from 'express';
import crypto from 'crypto';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { getUserOrg } from './crm.js';

// Tokens pessoais para o Claude (MCP) acessar o CRM em nome do usuário
const router = express.Router();
router.use(authenticate);

export const hashApiToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const MAX_TOKENS = 10;

async function userOrg(userId) {
  return (await getUserOrg(userId))?.organization_id || null;
}

router.get('/', async (req, res) => {
  try {
    const r = await query(
      `SELECT id, name, token_prefix, last_used_at, created_at
         FROM user_api_tokens WHERE user_id = $1 AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [req.userId]
    );
    res.json(r.rows);
  } catch (error) {
    console.error('[api-tokens] list:', error);
    res.status(500).json({ error: error.message });
  }
});

// Cria um token. Ele só aparece nesta resposta; depois fica guardado só o hash.
router.post('/', async (req, res) => {
  try {
    const name = req.body?.name?.toString().trim() || 'Claude';
    if (name.length > 120) return res.status(400).json({ error: 'Nome muito longo' });
    const orgId = await userOrg(req.userId);
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    const count = await query(
      `SELECT COUNT(*)::int AS n FROM user_api_tokens WHERE user_id = $1 AND revoked_at IS NULL`,
      [req.userId]
    );
    if (count.rows[0].n >= MAX_TOKENS) {
      return res.status(400).json({ error: `Limite de ${MAX_TOKENS} tokens. Revogue um que não usa mais.` });
    }
    const token = `gw_${crypto.randomBytes(24).toString('hex')}`;
    const r = await query(
      `INSERT INTO user_api_tokens (user_id, organization_id, name, token_hash, token_prefix)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, token_prefix, created_at`,
      [req.userId, orgId, name, hashApiToken(token), token.slice(0, 10)]
    );
    res.status(201).json({ ...r.rows[0], token });
  } catch (error) {
    console.error('[api-tokens] create:', error);
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const r = await query(
      `UPDATE user_api_tokens SET revoked_at = NOW() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
      [req.params.id, req.userId]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Token não encontrado' });
    res.json({ ok: true });
  } catch (error) {
    console.error('[api-tokens] revoke:', error);
    res.status(500).json({ error: error.message });
  }
});

export default router;
