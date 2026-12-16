// Traz Conversas e CRM de UMA empresa do Gleego para este sistema, no lugar dos que existem aqui.
//
//   node scripts/importar-gleego.mjs              ensaio: faz tudo e desfaz no fim (nada é gravado)
//   node scripts/importar-gleego.mjs --aplicar    grava
//
// Ambiente: DATABASE_URL (este sistema) e GLEEGO_DATABASE_URL (CÓPIA restaurada do banco do Gleego;
// só é lida). GLEEGO_EMPRESA e EMPRESA_DESTINO (nome, slug ou id) são opcionais: o padrão é "anatriello".
//
// RH, ponto, SmartRoute, financeiro e tudo que não está em TABELAS ficam como estão: no fim o programa
// confere a quantidade de linhas das outras tabelas e, se alguma mudou sem previsão, desfaz tudo.
// Arquivos (/uploads) são trazidos depois por scripts/copiar-arquivos.mjs.
// Campanhas, agendamentos, fluxos e automações em andamento chegam parados: nada é enviado sozinho.
// Só vêm conexões da UAZAPI, com as conversas delas. Outros provedores e páginas do Facebook/Instagram
// ficam de fora e aparecem nos avisos (o Gleego cria uma conexão para cada página que a conta administra).
import pg from 'pg';

const APLICAR = process.argv.includes('--aplicar');
const PROVEDOR = 'uazapi';
const LOTE = 1000;

// Ordem: a tabela-mãe vem antes. 'org' = coluna organization_id; 'coluna>tabela' = pela tabela-mãe.
const TABELAS = [
  ['departments', 'org'], ['department_members', 'department_id>departments'],
  ['connections', 'especial'], ['connection_members', 'connection_id>connections'],
  ['connection_lead_distribution', 'connection_id>connections'],
  ['access_groups', 'org'], ['access_group_members', 'access_group_id>access_groups'],
  ['access_group_connections', 'access_group_id>access_groups'],
  ['contact_lists', 'especial'], ['contacts', 'especial'],
  ['flow_categories', 'org'], ['flows', 'org'], ['flow_members', 'flow_id>flows'],
  ['flow_nodes', 'flow_id>flows'], ['flow_edges', 'flow_id>flows'], ['flow_versions', 'flow_id>flows'],
  ['campaigns', 'especial'], ['message_templates', 'especial'],
  ['campaign_messages', 'campaign_id>campaigns'], ['campaign_dispatch_logs', 'campaign_id>campaigns'],
  ['chat_contacts', 'connection_id>connections'], ['conversation_tags', 'org'],
  ['contact_tag_links', 'contact_id>chat_contacts'],
  ['conversations', 'connection_id>connections'], ['chat_messages', 'conversation_id>conversations'],
  ['conversation_tag_links', 'conversation_id>conversations'],
  ['conversation_notes', 'conversation_id>conversations'],
  ['conversation_summaries', 'conversation_id>conversations'],
  ['quick_replies', 'org'], ['scheduled_messages', 'conversation_id>conversations'],
  ['lead_distribution_log', 'connection_id>connections'],
  ['flow_sessions', 'flow_id>flows'],
  ['chatbots', 'org'], ['chatbot_agents', 'chatbot_id>chatbots'], ['chatbot_connections', 'chatbot_id>chatbots'],
  ['chatbot_flows', 'chatbot_id>chatbots'], ['chatbot_permissions', 'chatbot_id>chatbots'],
  ['chatbot_role_settings', 'chatbot_id>chatbots'], ['chatbot_sessions', 'chatbot_id>chatbots'],
  ['chatbot_messages', 'session_id>chatbot_sessions'], ['chatbot_stats', 'chatbot_id>chatbots'],
  ['conversation_flows', 'conversation_id>conversations'],
  ['ai_agents', 'org'], ['ai_agent_connections', 'agent_id>ai_agents'], ['ai_agent_actions', 'agent_id>ai_agents'],
  ['ai_agent_autoreply_config', 'agent_id>ai_agents'], ['ai_agent_autoreply_log', 'agent_id>ai_agents'],
  ['ai_agent_sessions', 'agent_id>ai_agents'], ['ai_agent_messages', 'session_id>ai_agent_sessions'],
  ['ai_agent_stats', 'agent_id>ai_agents'], ['ai_knowledge_sources', 'agent_id>ai_agents'],
  ['ai_knowledge_chunks', 'source_id>ai_knowledge_sources'], ['ai_prompt_templates', 'org'],
  ['crm_user_groups', 'org'], ['crm_user_group_members', 'group_id>crm_user_groups'],
  ['crm_funnels', 'org'], ['crm_stages', 'funnel_id>crm_funnels'], ['crm_group_funnels', 'group_id>crm_user_groups'],
  ['crm_segments', 'org'], ['crm_loss_reasons', 'org'], ['crm_lead_sources', 'org'],
  ['crm_custom_fields', 'org'], ['crm_task_types', 'org'], ['crm_companies', 'org'], ['crm_deals', 'org'],
  ['crm_deal_contacts', 'deal_id>crm_deals'], ['crm_deal_history', 'deal_id>crm_deals'],
  ['crm_deal_segments', 'deal_id>crm_deals'], ['crm_tasks', 'org'],
  ['crm_stage_automations', 'stage_id>crm_stages'], ['crm_deal_automations', 'deal_id>crm_deals'],
  ['crm_automation_logs', 'deal_automation_id>crm_deal_automations'],
  ['crm_catalog_categories', 'org'], ['crm_catalog_items', 'org'], ['crm_deal_items', 'org'],
  ['crm_proposal_templates', 'org'], ['crm_proposals', 'org'], ['crm_proposal_items', 'proposal_id>crm_proposals'],
  ['crm_carteiras', 'org'], ['crm_carteira_members', 'carteira_id>crm_carteiras'],
  ['crm_prospect_fields', 'org'], ['crm_prospects', 'org'], ['crm_prospect_activities', 'org'],
  ['call_logs', 'org'], ['lead_events', 'org'], ['lead_scoring_config', 'org'], ['lead_scores', 'org'],
  ['lead_score_history', 'deal_id>crm_deals'],
  ['external_forms', 'org'], ['external_form_fields', 'form_id>external_forms'],
  ['external_form_submissions', 'form_id>external_forms'], ['external_form_referrals', 'form_id>external_forms'],
  ['lead_webhooks', 'org'], ['lead_webhook_distribution', 'webhook_id>lead_webhooks'],
  ['lead_webhook_logs', 'webhook_id>lead_webhooks'],
  ['nurturing_sequences', 'org'], ['nurturing_sequence_steps', 'sequence_id>nurturing_sequences'],
  ['nurturing_enrollments', 'sequence_id>nurturing_sequences'], ['nurturing_step_logs', 'enrollment_id>nurturing_enrollments'],
  ['ctwa_campaigns', 'org'], ['ctwa_leads', 'org'], ['ctwa_lead_events', 'lead_id>ctwa_leads'],
  ['group_secretary_config', 'org'], ['group_secretary_members', 'org'], ['group_secretary_logs', 'org'],
  ['group_secretary_meeting_minutes', 'org'],
  ['supervisor_settings', 'org'], ['supervisor_monitored_sellers', 'org'], ['supervisor_audits', 'org'],
  ['supervisor_charges', 'org'], ['sales_seo_trackers', 'org'], ['sales_seo_leads', 'org'],
  ['ghost_saved_analyses', 'org'],
  ['project_stages', 'org'], ['projects', 'org'], ['project_tasks', 'project_id>projects'],
  ['project_notes', 'project_id>projects'], ['project_attachments', 'project_id>projects'],
  ['project_templates', 'org'], ['project_template_tasks', 'template_id>project_templates'],
  ['task_types', 'org'], ['task_boards', 'org'], ['task_board_columns', 'board_id>task_boards'],
  ['task_cards', 'board_id>task_boards'], ['task_card_attachments', 'card_id>task_cards'],
  ['task_card_checklists', 'card_id>task_cards'], ['task_card_checklist_items', 'checklist_id>task_card_checklists'],
  ['task_card_comments', 'card_id>task_cards'],
  ['social_categories', 'org'], ['social_posts', 'board_id>task_boards'], ['social_post_media', 'post_id>social_posts'],
  ['social_post_versions', 'post_id>social_posts'], ['social_post_events', 'post_id>social_posts'],
  ['social_rules', 'org'], ['social_rule_runs', 'rule_id>social_rules'],
  ['checklist_templates', 'org'], ['checklist_template_items', 'template_id>checklist_templates'],
];
const REGRA = new Map(TABELAS);

// Quem não é da empresa não entra em lista de participantes; nas demais tabelas o registro é mantido
const SO_PARTICIPANTES = /(_members|_permissions)$|^(chatbot_agents|connection_lead_distribution|lead_webhook_distribution|supervisor_monitored_sellers)$/;
// Fora da cópia, mas só existem presas a uma conexão, agente ou tarefa que está sendo substituída
const PODE_PERDER = new Set(['global_agent_activations', 'meta_message_templates', 'google_calendar_events',
  'appbarber_agent_commercial_config', 'appbarber_services', 'appbarber_professionals', 'appbarber_payment_types']);
// O que seria enviado sozinho quando o modo teste for desligado: [o que está por executar, como fica, aviso].
// Chega parado, porque o Gleego pode já ter enviado ou recebido a resposta depois do backup.
const PENDENTES = {
  scheduled_messages: ["status IN ('pending', 'processing')", "status = 'cancelled'", 'mensagem(ns) agendada(s) chegaram canceladas. Agende de novo as que ainda valem.'],
  campaigns: ["status::text IN ('running', 'pending', 'scheduled', 'active')", "status = 'paused'", 'campanha(s) por enviar chegaram pausadas. Retome pela tela só as que ainda valem.'],
  nurturing_enrollments: ["status = 'active'", "status = 'paused', pause_reason = 'migracao', paused_at = now()", 'sequência(s) de nutrição chegaram pausadas.'],
  flow_sessions: ['is_active = true', 'is_active = false, ended_at = now(), wait_reply_expires_at = NULL, resume_at = NULL', 'fluxo(s) em andamento chegaram encerrados. O contato não recebe a continuação.'],
  crm_deal_automations: ["status IN ('pending', 'processing', 'flow_sent', 'waiting', 'scheduled')", "status = 'cancelled'", 'automação(ões) de negócio em andamento chegaram canceladas.'],
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const q = (nome) => `"${nome.replace(/"/g, '""')}"`;
const n = (v) => Number(v).toLocaleString('pt-BR');
const avisos = [];
const avisar = (texto) => { avisos.push(texto); };
class Parar extends Error {}

function configBanco(url, nome) {
  if (!url) throw new Parar(`Falta a variável ${nome}.`);
  // A senha pode ter "@": vale o último (mesma ideia do src/db.js)
  const m = url.trim().match(/^postgres(?:ql)?:\/\/([^:]+):(.+)@([^:/@]+)(?::(\d+))?\/([^?]+)(?:\?(.*))?$/);
  if (!m) throw new Parar(`${nome} está em um formato que não reconheço.`);
  const ssl = new URLSearchParams(m[6] || '').get('sslmode');
  return {
    user: m[1], password: m[2], host: m[3], port: Number(m[4] || 5432), database: m[5],
    ssl: ssl && ssl !== 'disable' ? { rejectUnauthorized: false } : false, keepAlive: true,
  };
}

async function contar(db, sql, valores) {
  return Number((await db.query(`SELECT count(*) c FROM ${sql}`, valores)).rows[0].c);
}

async function contarTodas(db, tabelas) {
  const r = {};
  for (const t of tabelas) r[t] = await contar(db, q(t));
  return r;
}

async function lerEstrutura(db) {
  const { rows } = await db.query(`SELECT c.table_name t, c.column_name c, c.udt_name tipo
    FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER'
    ORDER BY c.ordinal_position`);
  const tabelas = {};
  for (const c of rows) (tabelas[c.t] ??= {})[c.c] = c;
  return tabelas;
}

const lerLigacoes = async (db) => (await db.query(`SELECT r1.relname t, a1.attname c, r2.relname rt, a2.attname rc,
    NOT a1.attnotnull nulo
  FROM pg_constraint k
  JOIN pg_class r1 ON r1.oid = k.conrelid JOIN pg_class r2 ON r2.oid = k.confrelid
  JOIN pg_namespace s ON s.oid = r1.relnamespace AND s.nspname = 'public'
  JOIN pg_attribute a1 ON a1.attrelid = k.conrelid AND a1.attnum = k.conkey[1]
  JOIN pg_attribute a2 ON a2.attrelid = k.confrelid AND a2.attnum = k.confkey[1]
  WHERE k.contype = 'f' AND cardinality(k.conkey) = 1`)).rows;

async function acharEmpresa(db, procura, onde, variavel) {
  let { rows } = await db.query(`SELECT id, name FROM organizations
    WHERE id::text = $1 OR lower(slug) = lower($1) OR lower(name) = lower($1)`, [procura]);
  if (!rows.length) {
    ({ rows } = await db.query('SELECT id, name FROM organizations WHERE name ILIKE $1 OR slug ILIKE $1 ORDER BY name', [`%${procura}%`]));
  }
  if (rows.length === 1) return rows[0];
  throw new Parar(rows.length
    ? `Há mais de uma empresa parecida com "${procura}" no ${onde}. Ponha em ${variavel} o código de uma delas:\n${rows.map((o) => `   ${o.id}  ${o.name}`).join('\n')}`
    : `Não achei a empresa "${procura}" no ${onde}. Ponha o nome certo em ${variavel}.`);
}

// Linhas da empresa em cada tabela. "org" vem do próprio banco e é sempre um uuid.
// "listas" (só neste sistema) são as listas de contatos trazidas antes ou agora, pelo código de origem.
function filtro(tabela, org, listas) {
  const regra = REGRA.get(tabela);
  const id = `'${org}'::uuid`;
  if (regra === 'org') return `organization_id = ${id}`;
  if (regra === 'especial') return ESPECIAIS[tabela](id, org, listas);
  const [coluna, mae] = regra.split('>');
  return `${q(coluna)} IN (SELECT id FROM ${q(mae)} WHERE ${filtro(mae, org, listas)})`;
}

const daEmpresa = (id) => `SELECT user_id FROM organization_members WHERE organization_id = ${id}`;
const deOutras = (id) => `SELECT user_id FROM organization_members WHERE organization_id <> ${id}`;
const dosNegocios = (id) => `SELECT contact_id FROM crm_deal_contacts WHERE deal_id IN (SELECT id FROM crm_deals WHERE organization_id = ${id})`;
// O sistema cria listas sem marcar a empresa: valem a conexão dela ou quem só participa dela
const listasDaEmpresa = (id) => `(organization_id = ${id} OR (organization_id IS NULL AND (
  connection_id IN (SELECT id FROM connections WHERE organization_id = ${id})
  OR (connection_id IS NULL AND user_id IN (${daEmpresa(id)}) AND user_id NOT IN (${deOutras(id)})))))`;
const emLista = (listas) => (listas.length ? `ANY('{${listas.join(',')}}'::uuid[])` : "ANY('{}'::uuid[])");

const ESPECIAIS = {
  connections: (id, org, listas) => `organization_id = ${id}${listas ? '' : ` AND provider = '${PROVEDOR}'`}`,
  campaigns: (id, org, listas) => `(organization_id = ${id} OR (organization_id IS NULL
    AND connection_id IN (SELECT id FROM connections WHERE ${filtro('connections', org, listas)})))`,
  // Listas de quem participa de várias empresas: só vêm se tiverem contato ligado a negócio desta
  contact_lists: (id, org, listas) => (listas
    ? `(${listasDaEmpresa(id)} OR id = ${emLista(listas)})`
    : `(${listasDaEmpresa(id)} OR id IN (SELECT list_id FROM contacts WHERE id IN (${dosNegocios(id)})))`),
  contacts: (id, org, listas) => (listas
    ? `list_id IN (SELECT id FROM contact_lists WHERE ${filtro('contact_lists', org, listas)})`
    : `(list_id IN (SELECT id FROM contact_lists WHERE ${listasDaEmpresa(id)}) OR id IN (${dosNegocios(id)}))`),
  // Modelos de mensagem não têm empresa: entram os das campanhas dela e os de quem só participa dela
  message_templates: (id, org, listas) => `(id IN (SELECT message_id FROM campaigns WHERE ${filtro('campaigns', org, listas)})
    OR (user_id IN (${daEmpresa(id)}) AND user_id NOT IN (${deOutras(id)})))`,
};

// Liga as pessoas pelo e-mail e cria aqui as contas que só existem no Gleego
async function copiarPessoas({ origem, destino, orgO, orgD, eO, eD }) {
  const todas = async (db) => (await db.query('SELECT id, lower(trim(email)) email FROM users')).rows;
  const aqui = new Map((await todas(destino)).map((u) => [u.email, u.id]));
  const idsAqui = new Set(aqui.values());
  const trocas = new Map();
  for (const u of await todas(origem)) if (aqui.has(u.email)) trocas.set(u.id, aqui.get(u.email));

  const inserir = (t, linha) => {
    const cols = Object.keys(eO[t]).filter((c) => eD[t][c] && c in linha).map(q).join(', ');
    return destino.query(`INSERT INTO ${q(t)} (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::${q(t)}, $1)`, [linha]);
  };
  const membros = (await origem.query(`SELECT u.id, u.email, u.name, to_jsonb(u) conta, to_jsonb(m) vinculo
    FROM organization_members m JOIN users u ON u.id = m.user_id WHERE m.organization_id = $1 ORDER BY u.name`, [orgO.id])).rows;
  const criadas = [];
  const semVinculo = [];
  for (const m of membros) {
    if (trocas.has(m.id)) {
      const r = await contar(destino, 'organization_members WHERE organization_id = $1 AND user_id = $2', [orgD.id, trocas.get(m.id)]);
      if (!r) semVinculo.push(m.email);
      continue;
    }
    if (idsAqui.has(m.id)) throw new Parar(`A conta ${m.email} usa um código que aqui pertence a outra pessoa.`);
    // Mesma senha do Gleego, nunca como superadministrador da plataforma
    await inserir('users', { ...m.conta, is_superadmin: false });
    trocas.set(m.id, m.id);
    const modelo = m.vinculo.permission_template_id;
    if (modelo && !(await contar(destino, 'permission_templates WHERE id = $1', [modelo]))) {
      const p = (await origem.query('SELECT to_jsonb(p) p FROM permission_templates p WHERE id = $1', [modelo])).rows[0]?.p;
      if (p) await inserir('permission_templates', { ...p, organization_id: orgD.id, is_default: false });
    }
    await inserir('organization_members', { ...m.vinculo, organization_id: orgD.id });
    criadas.push(`${m.name} <${m.email}> (${m.vinculo.role})`);
  }
  return { trocas, criadas, semVinculo, idsMembros: membros.map((m) => trocas.get(m.id)) };
}

async function copiarTabela({ origem, destino, orgO, eO, eD }, tabela, trocas) {
  const where = filtro(tabela, orgO.id);
  const cols = [];
  for (const c of Object.keys(eO[tabela])) {
    if (eD[tabela][c]) { cols.push(c); continue; }
    const perdidas = await contar(origem, `${q(tabela)} WHERE ${where} AND ${q(c)} IS NOT NULL`);
    // Opção antiga com o mesmo valor "desligado" em tudo não é perda
    const desligada = eO[tabela][c].tipo === 'bool' && !(await contar(origem, `${q(tabela)} WHERE ${where} AND ${q(c)}`));
    if (perdidas && !desligada) avisar(`${tabela}: a coluna "${c}" não existe aqui e ficou de fora (${n(perdidas)} linhas).`);
  }
  const lista = cols.map(q).join(', ');
  await origem.query(`DECLARE leitura NO SCROLL CURSOR FOR
    SELECT row_to_json(x)::text j FROM (SELECT ${lista} FROM ${q(tabela)} WHERE ${where}) x`);
  let total = 0;
  for (;;) {
    const { rows } = await origem.query(`FETCH ${LOTE} FROM leitura`);
    if (!rows.length) break;
    // Troca os códigos da empresa e das pessoas em qualquer coluna, inclusive dentro de JSON
    const lote = `[${rows.map((r) => r.j).join(',')}]`.replace(UUID, (id) => trocas.get(id) || id);
    const r = await destino.query(`INSERT INTO ${q(tabela)} (${lista})
      SELECT ${lista} FROM json_populate_recordset(NULL::${q(tabela)}, $1::json)`, [lote]);
    total += r.rowCount;
    if (total % 50000 === 0) console.log(`   ... ${tabela}: ${n(total)}`);
  }
  await origem.query('CLOSE leitura');
  return total;
}

// Ligações que apontam para algo que não veio ou que saiu (ex.: pessoa de fora da empresa)
async function acertarLigacoes(destino, ligacoes, reserva) {
  const removidas = {};
  for (let volta = 0; volta < 10; volta += 1) {
    let mudou = false;
    for (const k of ligacoes) {
      const solta = `t.${q(k.c)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${q(k.rt)} r WHERE r.${q(k.rc)} = t.${q(k.c)})`;
      const soltas = await contar(destino, `${q(k.t)} t WHERE ${solta}`);
      if (!soltas) continue;
      mudou = true;
      const copiada = REGRA.has(k.t);
      if (k.nulo) {
        await destino.query(`UPDATE ${q(k.t)} t SET ${q(k.c)} = NULL WHERE ${solta}`);
        avisar(`${k.t}.${k.c}: ${n(soltas)} ligação(ões) com ${k.rt} ficaram vazias, porque o item ligado não existe aqui.`);
      } else if (copiada && k.rt === 'users' && !SO_PARTICIPANTES.test(k.t)) {
        await destino.query(`UPDATE ${q(k.t)} t SET ${q(k.c)} = $1 WHERE ${solta}`, [reserva.id]);
        avisar(`${k.t}: ${n(soltas)} linha(s) eram de pessoas de fora da empresa e ficaram em nome de ${reserva.email}.`);
      } else if (copiada || PODE_PERDER.has(k.t)) {
        await destino.query(`DELETE FROM ${q(k.t)} t WHERE ${solta}`);
        removidas[k.t] = (removidas[k.t] || 0) + soltas;
      } else {
        throw new Parar(`${k.t} não faz parte da cópia, mas tem ${n(soltas)} linha(s) presas a ${k.rt} que seriam apagadas.`);
      }
    }
    if (!mudou) return removidas;
  }
  throw new Parar('As ligações entre as tabelas não fecharam.');
}

async function copiar(ctx) {
  const { origem, destino, orgO, orgD, eO, eD } = ctx;
  const ligacoes = await lerLigacoes(destino);
  const ativas = TABELAS.map(([t]) => t).filter((t) => eD[t]);
  const outras = Object.keys(eD).filter((t) => !REGRA.has(t));
  await destino.query(`LOCK TABLE ${ativas.map(q).join(', ')} IN SHARE ROW EXCLUSIVE MODE`)
    .catch((e) => { throw new Parar(`O sistema está usando as tabelas agora. Tente de novo em instantes. (${e.message})`); });
  const antes = await contarTodas(destino, outras);

  const reserva = (await destino.query(`SELECT u.id, u.email FROM organization_members m JOIN users u ON u.id = m.user_id
    WHERE m.organization_id = $1 ORDER BY (m.role = 'owner') DESC, (m.role = 'admin') DESC, m.created_at LIMIT 1`, [orgD.id])).rows[0];
  if (!reserva) throw new Parar(`A empresa ${orgD.name} não tem nenhum usuário aqui.`);

  const semEmpresa = await contar(origem, `connections WHERE organization_id IS NULL
    AND user_id IN (SELECT user_id FROM organization_members WHERE organization_id = $1)`, [orgO.id]);
  if (semEmpresa) avisar(`${semEmpresa} conexão(ões) de pessoas da empresa não estão ligadas a nenhuma empresa no Gleego e não vieram.`);

  const fora = (await origem.query(`SELECT c.name, c.provider, count(v.id) conversas, to_char(max(v.last_message_at), 'DD/MM/YYYY') ultima
    FROM connections c LEFT JOIN conversations v ON v.connection_id = c.id
    WHERE c.organization_id = $1 AND c.provider <> $2 GROUP BY c.id, c.name, c.provider ORDER BY 3 DESC, 1`, [orgO.id, PROVEDOR])).rows;
  if (fora.length) {
    const comConversa = fora.filter((c) => Number(c.conversas));
    avisar(`${n(fora.length)} conexão(ões) que não são da UAZAPI não vieram. ${comConversa.length
      ? `Ficam de fora as conversas de: ${comConversa.map((c) => `${c.name} (${c.provider}): ${n(c.conversas)}${c.ultima ? `, última em ${c.ultima}` : ''}`).join('; ')}.`
      : 'Nenhuma delas tem conversas.'}`);
  }
  if (!(await contar(origem, `connections WHERE ${filtro('connections', orgO.id)}`))) {
    throw new Parar(`A empresa ${orgO.name} não tem nenhuma conexão da UAZAPI no Gleego.`);
  }
  const divididas = await contar(origem, `contact_lists WHERE organization_id IS NULL AND connection_id IS NULL
    AND user_id IN (SELECT user_id FROM organization_members WHERE organization_id = $1)
    AND user_id IN (SELECT user_id FROM organization_members WHERE organization_id <> $1)`, [orgO.id]);
  if (divididas) avisar(`${n(divididas)} lista(s) de contatos são de pessoas que participam de mais de uma empresa: só vieram os contatos ligados a negócios desta.`);

  // Conversas cuja conexão foi apagada: nenhum sistema mostra, mas o histórico é avisado para não sumir em silêncio
  const semConexao = await contar(origem, `conversations c WHERE connection_id IS NULL AND (
    COALESCE(assigned_to, accepted_by) IN (SELECT user_id FROM organization_members WHERE organization_id = $1)
    OR department_id IN (SELECT id FROM departments WHERE organization_id = $1)
    OR id IN (SELECT l.conversation_id FROM conversation_tag_links l JOIN conversation_tags e ON e.id = l.tag_id WHERE e.organization_id = $1))`, [orgO.id]);
  if (semConexao) avisar(`${n(semConexao)} conversa(s) são de conexões já apagadas no Gleego, não aparecem nem lá e não vieram.`);

  const listas = (await origem.query(`SELECT id FROM contact_lists WHERE ${filtro('contact_lists', orgO.id)}`)).rows.map((r) => r.id);
  const aqui = (t) => filtro(t, orgD.id, listas);

  // 1. Marca tudo o que sai antes de apagar, porque os filtros dependem das tabelas-mãe
  await destino.query('CREATE TEMP TABLE _ids_antigos (tabela text, id uuid) ON COMMIT DROP');
  for (const [i, t] of ativas.entries()) {
    await destino.query(`CREATE TEMP TABLE _apagar_${i} ON COMMIT DROP AS SELECT ctid c FROM ${q(t)} WHERE ${aqui(t)}`);
    if (eD[t].id?.tipo === 'uuid' && t !== 'chat_messages') {
      await destino.query(`INSERT INTO _ids_antigos SELECT $1, id FROM ${q(t)} WHERE ctid IN (SELECT c FROM _apagar_${i})`, [t]);
    }
  }
  // Sem gatilhos nem cascatas: o que sai e o que entra é só o que está previsto aqui
  await destino.query('SET LOCAL session_replication_role = replica')
    .catch(() => { throw new Parar('O usuário do banco deste sistema precisa ser administrador (normalmente "postgres").'); });
  const apagadas = {};
  for (const [i, t] of ativas.entries()) {
    apagadas[t] = (await destino.query(`DELETE FROM ${q(t)} WHERE ctid IN (SELECT c FROM _apagar_${i})`)).rowCount;
  }

  // 2. Pessoas e cópia
  const modelosAntes = await contar(destino, 'permission_templates');
  const pessoas = await copiarPessoas(ctx);
  const modelosCriados = await contar(destino, 'permission_templates') - modelosAntes;
  const trocas = new Map(pessoas.trocas).set(orgO.id, orgD.id);
  // Motivos de perda padrão existem nos dois sistemas com códigos diferentes: valem pelo nome
  const padroes = new Map((await destino.query('SELECT id, name FROM crm_loss_reasons WHERE organization_id IS NULL')).rows.map((r) => [r.name, r.id]));
  for (const r of (await origem.query('SELECT id, name FROM crm_loss_reasons WHERE organization_id IS NULL')).rows) {
    if (padroes.has(r.name)) trocas.set(r.id, padroes.get(r.name));
  }
  const copiadas = {};
  for (const [t] of TABELAS) {
    if (!eO[t]) continue;
    if (eD[t]) { copiadas[t] = await copiarTabela(ctx, t, trocas); continue; }
    const c = await contar(origem, `${q(t)} WHERE ${filtro(t, orgO.id)}`);
    if (c) avisar(`${t}: não existe neste sistema; ${n(c)} linha(s) ficaram de fora.`);
  }

  for (const t of Object.keys(copiadas).filter((x) => x !== 'message_templates')) {
    const r = await contar(destino, `${q(t)} WHERE ${aqui(t)}`);
    if (r !== copiadas[t]) throw new Parar(`${t}: eram esperadas ${n(copiadas[t])} linhas e há ${n(r)}.`);
  }

  for (const [t, [porExecutar, parado, texto]] of Object.entries(PENDENTES)) {
    if (!copiadas[t]) continue;
    const r = await destino.query(`UPDATE ${q(t)} SET ${parado} WHERE (${porExecutar}) AND ${aqui(t)}`);
    if (r.rowCount) avisar(`${n(r.rowCount)} ${texto}`);
  }

  // 3. Ligações e conferência
  const removidas = await acertarLigacoes(destino, ligacoes.filter((k) => REGRA.has(k.t) || REGRA.has(k.rt)), reserva);
  const depois = await contarTodas(destino, outras);
  const criadas = { users: pessoas.criadas.length, organization_members: pessoas.criadas.length, permission_templates: modelosCriados };
  for (const t of outras) {
    const esperado = antes[t] + (criadas[t] || 0) - (removidas[t] || 0);
    if (depois[t] !== esperado) {
      throw new Parar(`A tabela ${t}, que não faz parte da cópia, mudou de ${n(antes[t])} para ${n(depois[t])} linhas durante o processo. Tente de novo.`);
    }
    if (removidas[t]) avisar(`${t}: ${n(removidas[t])} linha(s) saíram, porque dependiam de conexões, agentes ou tarefas antigas.`);
  }
  const finais = {};
  for (const t of Object.keys(copiadas)) finais[t] = await contar(destino, `${q(t)} WHERE ${aqui(t)}`);

  // Referências sem ligação formal, em telas que não foram copiadas
  for (const t of outras) {
    for (const c of Object.values(eD[t]).filter((x) => x.tipo === 'uuid' && x.c !== 'id' && !ligacoes.some((k) => k.t === t && k.c === x.c))) {
      const { rows } = await destino.query(`SELECT a.tabela, count(*) c FROM ${q(t)} t JOIN _ids_antigos a ON a.id = t.${q(c.c)} GROUP BY 1`);
      for (const x of rows) avisar(`${t}.${c.c}: ${n(x.c)} linha(s) apontam para itens antigos de ${x.tabela}, que saíram.`);
    }
  }
  return { apagadas, copiadas, finais, pessoas };
}

async function relatar({ origem, destino, orgO, orgD, eO }, { apagadas, copiadas, finais, pessoas }) {
  console.log(`${'Tabela'.padEnd(32)}${'saiu'.padStart(10)}${'entrou'.padStart(12)}`);
  for (const [t] of TABELAS) {
    const sai = apagadas[t] || 0;
    const entra = finais[t] || 0;
    if (sai || entra) console.log(`${t.padEnd(32)}${n(sai).padStart(10)}${n(entra).padStart(12)}`);
    if (copiadas[t] > entra) avisar(`${t}: ${n(copiadas[t] - entra)} linha(s) não vieram, porque eram de pessoas ou itens de fora da empresa.`);
  }

  const total = pessoas.idsMembros.length;
  console.log(`\nPessoas da empresa no Gleego: ${total}. Já tinham conta aqui: ${total - pessoas.criadas.length}. Contas criadas: ${pessoas.criadas.length}.`);
  for (const p of pessoas.criadas) console.log(`   + ${p}`);
  console.log('\nConexões copiadas (conversas e data da última mensagem)');
  for (const c of (await destino.query(`SELECT c.name, c.provider, count(v.id) conversas, to_char(max(v.last_message_at), 'DD/MM/YYYY') ultima
    FROM connections c LEFT JOIN conversations v ON v.connection_id = c.id WHERE c.organization_id = $1
    GROUP BY c.id, c.name, c.provider ORDER BY 3 DESC, 1`, [orgD.id])).rows) {
    console.log(`   ${c.name} (${c.provider}): ${n(c.conversas)}${c.ultima ? `, ${c.ultima}` : ''}`);
  }

  if (pessoas.semVinculo.length) avisar(`Têm conta aqui, mas não participam da empresa ${orgD.name}: ${pessoas.semVinculo.join(', ')}.`);
  const semConexao = (await destino.query(`SELECT email FROM users u WHERE id = ANY($1::uuid[])
    AND NOT EXISTS (SELECT 1 FROM connection_members c WHERE c.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM access_group_members g WHERE g.user_id = u.id) ORDER BY 1`, [pessoas.idsMembros])).rows;
  if (semConexao.length) {
    avisar(`Não vão ver conversas até alguém marcar a conexão no cadastro (regra deste sistema): ${semConexao.map((u) => u.email).join(', ')}.`);
  }
  const deFora = [];
  for (const t of Object.keys(eO).filter((x) => !REGRA.has(x) && eO[x].organization_id?.tipo === 'uuid' && x !== 'organization_members')) {
    const c = await contar(origem, `${q(t)} WHERE organization_id = $1`, [orgO.id]);
    if (c) deFora.push(`${t} (${n(c)})`);
  }
  if (deFora.length) avisar(`Têm dados no Gleego, mas não fazem parte desta cópia: ${deFora.join(', ')}.`);
  if (avisos.length) console.log(`\nAVISOS\n${avisos.map((a) => ` - ${a}`).join('\n')}`);
}

async function main() {
  const cfgD = configBanco(process.env.DATABASE_URL, 'DATABASE_URL');
  const cfgO = configBanco(process.env.GLEEGO_DATABASE_URL, 'GLEEGO_DATABASE_URL');
  if (cfgD.host === cfgO.host && cfgD.port === cfgO.port && cfgD.database === cfgO.database) {
    throw new Parar('DATABASE_URL e GLEEGO_DATABASE_URL apontam para o mesmo banco.');
  }
  if (APLICAR && !['true', '1', 'sim', 'on', 'yes'].includes(String(process.env.MODO_TESTE || '').trim().toLowerCase())) {
    throw new Parar('Só gravo com MODO_TESTE=true: as conexões de WhatsApp copiadas poderiam enviar mensagens.');
  }
  const origem = new pg.Client(cfgO);
  const destino = new pg.Client(cfgD);
  try {
    await origem.connect().catch((e) => { throw new Parar(`Não consegui abrir a cópia do Gleego: ${e.message}`); });
    await destino.connect().catch((e) => { throw new Parar(`Não consegui abrir o banco deste sistema: ${e.message}`); });
    await origem.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await origem.query('SET LOCAL statement_timeout = 0');
    await destino.query('BEGIN');
    await destino.query('SET LOCAL statement_timeout = 0');
    await destino.query("SET LOCAL lock_timeout = '30s'");

    const orgO = await acharEmpresa(origem, process.env.GLEEGO_EMPRESA || 'anatriello', 'Gleego', 'GLEEGO_EMPRESA');
    const orgD = await acharEmpresa(destino, process.env.EMPRESA_DESTINO || 'anatriello', 'banco deste sistema', 'EMPRESA_DESTINO');
    console.log(APLICAR ? '\nGRAVANDO' : '\nENSAIO: nada será gravado');
    console.log(`De:   ${orgO.name} (cópia do Gleego em ${cfgO.host}/${cfgO.database})`);
    console.log(`Para: ${orgD.name} (${cfgD.host}/${cfgD.database})\n`);

    const ctx = { origem, destino, orgO, orgD, eO: await lerEstrutura(origem), eD: await lerEstrutura(destino) };
    await relatar(ctx, await copiar(ctx));
    await destino.query(APLICAR ? 'COMMIT' : 'ROLLBACK');
    console.log(APLICAR ? '\nPRONTO: dados gravados.' : '\nENSAIO CONCLUÍDO: deu certo e nada foi gravado. Para gravar, rode de novo com --aplicar');
  } finally {
    await origem.end().catch(() => {});
    await destino.end().catch(() => {}); // conexão fechada sem COMMIT desfaz tudo
  }
}

main().catch((e) => {
  const onde = e.table ? ` (tabela ${e.table}${e.constraint ? `, regra ${e.constraint}` : ''})` : '';
  console.error(`\nPAREI, e nada foi gravado.\n${e instanceof Parar ? e.message : e.message + onde}`);
  process.exitCode = 1;
});
