// SmartRoute — Motor de checklists configuráveis (Onda 2)
import { query } from '../db.js';

// Resolve todos os templates aplicáveis para um stop, com snapshot de itens.
// assumeFreezer: como ficaria se o motorista respondesse sim ou não (o celular guarda as duas para usar sem internet)
export async function resolveTemplatesForStop(stopId, organizationId, assumeFreezer) {
  const s = await query(
    `SELECT s.id, s.pdv_id, s.order_id, s.template_snapshot_id,
            p.pdv_type, p.channel, p.category, p.region, p.state, p.city,
            p.client_id, p.has_freezer, p.checklist_template_id, s.route_id
     FROM smartroute_route_stops s
     LEFT JOIN smartroute_pdvs p ON p.id = s.pdv_id
     WHERE s.id = $1`, [stopId]
  );
  const stop = s.rows[0];
  if (!stop) return { templates: [], items: [], ask_freezer: false };
  if (stop.has_freezer == null && typeof assumeFreezer === 'boolean') stop.has_freezer = assumeFreezer;

  const assigns = await query(
    `SELECT a.*, t.name, t.description
     FROM smartroute_checklist_assignments a
     JOIN smartroute_checklist_templates t ON t.id = a.template_id
     WHERE a.organization_id = $1 AND a.active = true AND t.active = true
     ORDER BY a.priority ASC, t.priority ASC`,
    [organizationId]
  );

  const matches = [];
  for (const a of assigns.rows) {
    const sc = a.scope || {};
    const ok =
      inArr(sc.client_ids, stop.client_id) &&
      inArr(sc.pdv_types, stop.pdv_type) &&
      inArr(sc.channels, stop.channel) &&
      inArr(sc.categories, stop.category) &&
      inArr(sc.regions, stop.region) &&
      inArr(sc.states, stop.state) &&
      inArr(sc.cities, stop.city) &&
      (sc.has_freezer == null || sc.has_freezer === stop.has_freezer);
    if (ok) matches.push(a);
  }
  // Checklist escolhido no cadastro do cliente
  if (stop.checklist_template_id && !matches.some((m) => m.template_id === stop.checklist_template_id)) {
    const own = await query(
      `SELECT id AS template_id, name, description, priority FROM smartroute_checklist_templates
        WHERE id=$1 AND organization_id=$2 AND active=true`, [stop.checklist_template_id, organizationId]);
    matches.push(...own.rows);
  }
  // Só pergunta do freezer se existir checklist de freezer e ninguém tiver respondido ainda
  const ask_freezer = stop.pdv_id != null && stop.has_freezer == null
    && assigns.rows.some((a) => a.scope?.has_freezer === true);

  // Duas vendas para o mesmo cliente na mesma rota: o freezer só é conferido uma vez
  if (matches.some((m) => m.scope?.has_freezer === true)) {
    const done = await query(
      `SELECT DISTINCT r.template_id FROM smartroute_stop_checklist_responses r
         JOIN smartroute_route_stops s ON s.id=r.stop_id
        WHERE s.route_id=$1 AND s.pdv_id=$2 AND s.id<>$3 AND s.status='concluida'`, [stop.route_id, stop.pdv_id, stopId]);
    const ids = new Set(done.rows.map((r) => r.template_id));
    for (let i = matches.length - 1; i >= 0; i--) {
      if (matches[i].scope?.has_freezer === true && ids.has(matches[i].template_id)) matches.splice(i, 1);
    }
  }

  if (!matches.length) return { templates: [], items: [], ask_freezer };

  const tplIds = [...new Set(matches.map((m) => m.template_id))];
  const items = await query(
    `SELECT * FROM smartroute_checklist_template_items
     WHERE template_id = ANY($1::uuid[])
     ORDER BY seq ASC, created_at ASC`,
    [tplIds]
  );

  const templates = tplIds.map((id) => matches.find((m) => m.template_id === id)).map((m) => ({
    id: m.template_id, name: m.name, description: m.description, priority: m.priority,
  }));

  return { templates, items: items.rows, ask_freezer };
}

function inArr(arr, val) {
  if (!arr || !arr.length) return true;
  return arr.includes(val);
}

// Retorna itens obrigatórios ainda sem resposta
export async function getPendingRequiredItems(stopId, organizationId) {
  const { items, ask_freezer } = await resolveTemplatesForStop(stopId, organizationId);
  if (ask_freezer) return ['informe se o cliente tem freezer'];
  const required = items.filter((i) => i.required);
  if (!required.length) return [];
  const responses = await query(
    `SELECT item_id FROM smartroute_stop_checklist_responses WHERE stop_id = $1`,
    [stopId]
  );
  const done = new Set(responses.rows.map((r) => r.item_id));
  return required.filter((i) => !done.has(i.id)).map((i) => i.label);
}

// ============ OCR via provedor configurado (OpenAI / Gemini / OpenRouter) ============
// Usa a configuração global da Anatriello (Superadmin → IA Anatriello).
import { loadDocValidationConfig } from '../routes/anatriello-ai.js';

const OCR_PROMPT =
  'Você é um extrator de dados de embalagens de produtos. Analise a imagem e retorne APENAS um JSON válido no formato:\n' +
  '{"product":"","brand":"","code":"","ean":"","batch":"","manufactured_at":"YYYY-MM-DD","expires_at":"YYYY-MM-DD","confidence":0.0}\n' +
  'As datas da embalagem estão no formato brasileiro, dia antes do mês. Se a validade tiver só mês e ano, use o último dia do mês. ' +
  'Não confunda fabricação (FAB) com validade (VAL) nem com lote (L, LOTE). ' +
  'Use null para o que não estiver legível: nunca adivinhe. Não escreva nada fora do JSON.';

/** Data real no formato AAAA-MM-DD, ou null. */
export function isoDate(v) {
  const s = String(v ?? '').slice(0, 10);
  if (!/^20\d\d-\d\d-\d\d$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s) ? s : null;
}

/** Só os campos esperados, curtos e com datas válidas. Serve para a resposta da IA e para o que o motorista corrige. */
export function cleanProduct(p) {
  const text = (v) => (v == null ? null : String(v).trim().slice(0, 120) || null);
  const c = p?.confidence == null ? NaN : Number(p.confidence);
  return {
    product: text(p?.product), brand: text(p?.brand), code: text(p?.code), ean: text(p?.ean), batch: text(p?.batch),
    manufactured_at: isoDate(p?.manufactured_at), expires_at: isoDate(p?.expires_at),
    confidence: Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : null,
  };
}

function parseJsonLoose(content) {
  try { return JSON.parse(content); }
  catch {
    const m = content.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : {};
  }
}

export async function ocrProductImage(imageDataUrl) {
  const cfg = await loadDocValidationConfig();
  if (!cfg?.apiKey) {
    throw new Error('IA não configurada. Configure em Superadmin → IA Anatriello (OpenAI recomendado para OCR).');
  }
  if (cfg.enabled === false) throw new Error('IA desativada nas configurações da Anatriello');

  const provider = cfg.provider || 'openai';
  const model = cfg.model || (provider === 'openai' ? 'gpt-4o' : provider === 'gemini' ? 'gemini-2.5-pro' : 'openai/gpt-4o');

  let url, headers, body;
  if (provider === 'openai') {
    url = 'https://api.openai.com/v1/chat/completions';
    headers = { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' };
    body = {
      model,
      messages: [
        { role: 'system', content: 'Retorne apenas JSON.' },
        { role: 'user', content: [
          { type: 'text', text: OCR_PROMPT },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ]},
      ],
      response_format: { type: 'json_object' },
    };
  } else if (provider === 'openrouter') {
    url = 'https://openrouter.ai/api/v1/chat/completions';
    headers = { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' };
    body = {
      model,
      messages: [
        { role: 'system', content: 'Retorne apenas JSON.' },
        { role: 'user', content: [
          { type: 'text', text: OCR_PROMPT },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ]},
      ],
      response_format: { type: 'json_object' },
    };
  } else if (provider === 'gemini') {
    // Converte data URL em inlineData
    let mimeType = 'image/jpeg', data = imageDataUrl;
    const m = /^data:([^;]+);base64,(.+)$/.exec(imageDataUrl);
    if (m) { mimeType = m[1]; data = m[2]; }
    url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cfg.apiKey}`;
    headers = { 'Content-Type': 'application/json' };
    body = {
      contents: [{ role: 'user', parts: [
        { text: OCR_PROMPT },
        { inlineData: { mimeType, data } },
      ]}],
      generationConfig: { responseMimeType: 'application/json' },
    };
  } else {
    throw new Error(`Provedor de IA não suportado: ${provider}`);
  }

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(40000) });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${provider} ${res.status}: ${txt.slice(0, 300)}`);
  }
  const data = await res.json();
  const content = provider === 'gemini'
    ? (data.candidates?.[0]?.content?.parts?.[0]?.text || '{}')
    : (data.choices?.[0]?.message?.content || '{}');
  return cleanProduct(parseJsonLoose(content));
}
