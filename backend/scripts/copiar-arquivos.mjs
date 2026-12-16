// Traz fotos, áudios e anexos (/uploads) dos servidores antigos e passa os endereços do banco para este.
//
//   node scripts/copiar-arquivos.mjs              ensaio: mostra os servidores e o tamanho; nada muda
//   node scripts/copiar-arquivos.mjs --aplicar    baixa os arquivos e troca os endereços
//
// Ambiente: DATABASE_URL, API_BASE_URL (endereço público DESTE backend) e ARQUIVOS_DE (servidores antigos,
// separados por vírgula, ex.: "https://api.antigo.com,https://outro.com"). Só eles são consultados.
//
// Pode rodar de novo: o que já foi baixado é pulado, e um endereço só muda depois que o arquivo está aqui.
// Só lê dos servidores antigos. Arquivos que nenhuma linha do banco cita não são trazidos.
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import pg from 'pg';

const APLICAR = process.argv.includes('--aplicar');
const PASTA = path.join(process.cwd(), 'uploads');
const AO_MESMO_TEMPO = 8;
const AMOSTRA = 40;
const LOTE = 2000;
const FOLGA = 1024 ** 3; // espaço que precisa sobrar no disco

// 1: servidor (vazio quando o endereço é relativo); 2: caminho depois de /uploads/
const ENDERECO = /(?:(https?:\/\/[a-z0-9.-]+(?::\d+)?)\/|(?<![\w./:%-])\/?)(?:api\/)?uploads\/([\w.%~@+=-]+(?:\/[\w.%~@+=-]+)*)/gi;
const n = (v) => Number(v).toLocaleString('pt-BR');
const mb = (v) => `${n(Math.round(v / 1024 / 1024))} MB`;
const q = (nome) => `"${nome.replace(/"/g, '""')}"`;
class Parar extends Error {}

function origemDe(url, nome) {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.origin.toLowerCase();
  } catch { throw new Parar(`${nome} tem um endereço inválido: ${url}`); }
}

// Caminho do arquivo dentro de uploads, ou null quando não é um arquivo (proxy, meta) ou é suspeito
function localDe(caminho) {
  let partes;
  try { partes = caminho.split('/').map(decodeURIComponent); } catch { return null; }
  if (partes[0] === 'public') partes = partes.slice(1, 2); // public/<guardado>/<nome para baixar>
  if (!partes.length || partes[0] === 'proxy' || partes[0] === 'meta') return null;
  if (partes.some((p) => !p || p.startsWith('.') || /[\\/:\0]/.test(p))) return null;
  return /\.\w{1,8}$/.test(partes.at(-1)) ? partes.join('/') : null;
}

const existe = (local) => fs.promises.stat(path.join(PASTA, local)).then((s) => s.isFile() && s.size > 0, () => false);

async function emParalelo(itens, tarefa) {
  let i = 0;
  await Promise.all(Array.from({ length: AO_MESMO_TEMPO }, async () => {
    while (i < itens.length) await tarefa(itens[i++]);
  }));
}

// Site com página única responde 200 com HTML para qualquer endereço: isso não é o arquivo
function ehArquivo(resposta, local) {
  return resposta.ok && (!/text\/html/i.test(resposta.headers.get('content-type') || '') || /\.html?$/i.test(local));
}

async function baixar(url, local) {
  const r = await fetch(url, { signal: AbortSignal.timeout(300000) });
  if (!ehArquivo(r, local)) {
    await r.body?.cancel();
    return { achou: false, motivo: r.ok ? 'página' : r.status };
  }
  const disco = await fs.promises.statfs(PASTA);
  const tamanho = Number(r.headers.get('content-length') || 0);
  if (disco.bavail * disco.bsize - tamanho < FOLGA) {
    await r.body?.cancel();
    throw new Parar('O disco do servidor está quase cheio. Aumente o espaço e rode de novo: continuo de onde parou.');
  }
  const arquivo = path.join(PASTA, local);
  const parcial = `${arquivo}.part`;
  await fs.promises.mkdir(path.dirname(arquivo), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(parcial));
    const { size } = await fs.promises.stat(parcial);
    if (!size || (tamanho && !r.headers.get('content-encoding') && size !== tamanho)) throw new Error('arquivo incompleto');
    await fs.promises.rename(parcial, arquivo);
    return { achou: true, size };
  } catch (e) {
    await fs.promises.unlink(parcial).catch(() => {});
    throw e;
  }
}

async function lerColunas(db) {
  return (await db.query(`SELECT c.table_name t, c.column_name c, format_type(a.atttypid, a.atttypmod) tipo
    FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
    JOIN pg_attribute a ON a.attrelid = format('%I.%I', c.table_schema, c.table_name)::regclass AND a.attname = c.column_name
    WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER'
      AND c.udt_name IN ('text', 'varchar', 'json', 'jsonb', '_text', '_varchar') ORDER BY 1, 2`)).rows;
}

// Percorre as linhas que citam uploads, em lotes
async function percorrer(db, { t, c }, aoLer) {
  await db.query(`DECLARE leitura NO SCROLL CURSOR FOR SELECT ctid::text id, ${q(c)}::text v FROM ${q(t)} WHERE ${q(c)}::text LIKE '%uploads/%'`);
  for (;;) {
    const { rows } = await db.query(`FETCH ${LOTE} FROM leitura`);
    if (!rows.length) break;
    await aoLer(rows);
  }
  await db.query('CLOSE leitura');
}

function conferirVolume() {
  if (process.platform !== 'linux') return true;
  const real = fs.realpathSync(PASTA);
  return fs.readFileSync('/proc/mounts', 'utf8').split('\n').map((l) => l.split(' ')[1])
    .some((m) => m && m !== '/' && (real === m || real.startsWith(`${m}/`)));
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Parar('Falta a variável DATABASE_URL.');
  if (!process.env.API_BASE_URL) throw new Parar('Falta a variável API_BASE_URL, com o endereço público deste backend.');
  const aqui = origemDe(process.env.API_BASE_URL.trim(), 'API_BASE_URL');
  const antigos = String(process.env.ARQUIVOS_DE || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => origemDe(x, 'ARQUIVOS_DE'));
  if (antigos.includes(aqui)) throw new Parar('ARQUIVOS_DE tem o endereço deste próprio sistema (API_BASE_URL).');
  // http e https do mesmo servidor são a mesma coisa
  const semProtocolo = (o) => o.replace(/^https?:/i, '').toLowerCase();
  const permitidos = new Map(antigos.map((o) => [semProtocolo(o), o]));
  fs.mkdirSync(PASTA, { recursive: true });
  const { default: banco } = await import('../src/db.js').then((m) => ({ default: m.pool }));
  const db = await banco.connect();
  try {
    console.log(APLICAR ? '\nCOPIANDO ARQUIVOS' : '\nENSAIO: nada será baixado nem mudado');
    console.log(`Este sistema: ${aqui}\nServidores antigos: ${antigos.join(', ') || '(nenhum em ARQUIVOS_DE)'}\n`);
    const volume = conferirVolume();
    if (!volume) {
      const texto = 'A pasta uploads não está em um volume: os arquivos sumiriam na próxima implantação. No EasyPanel, crie em Montagens um volume para /app/uploads.';
      if (APLICAR) throw new Parar(texto);
      console.log(`ATENÇÃO: ${texto}\n`);
    }

    // 1. O que o banco cita
    const colunas = await lerColunas(db);
    const servidores = new Map();
    const arquivos = new Map(); // local -> endereços possíveis
    const comAntigos = new Set();
    await db.query('BEGIN READ ONLY');
    await db.query('SET LOCAL statement_timeout = 0');
    for (const col of colunas) {
      await percorrer(db, col, (linhas) => {
        for (const { v } of linhas) {
          for (const [, servidor, caminho] of v.matchAll(ENDERECO)) {
            const local = localDe(caminho);
            if (!local) continue;
            const nome = servidor ? servidor.toLowerCase() : '(sem servidor)';
            if (!servidores.has(nome)) servidores.set(nome, new Set());
            servidores.get(nome).add(local);
            if (servidor && semProtocolo(servidor) === semProtocolo(aqui)) continue;
            const antigo = servidor && permitidos.get(semProtocolo(servidor));
            if (servidor && !antigo) continue;
            if (antigo) comAntigos.add(col);
            if (!arquivos.has(local)) arquivos.set(local, new Set());
            for (const o of antigo ? [antigo] : antigos) arquivos.get(local).add(`${o}/uploads/${local.split('/').map(encodeURIComponent).join('/')}`);
          }
        }
      });
    }
    await db.query('COMMIT');
    console.log('Arquivos citados no banco, por servidor');
    for (const [nome, s] of [...servidores].sort((a, b) => b[1].size - a[1].size)) {
      const situacao = nome === '(sem servidor)' ? 'procurados nos servidores antigos' : semProtocolo(nome) === semProtocolo(aqui) ? 'já são deste sistema'
        : permitidos.has(semProtocolo(nome)) ? 'serão trazidos' : 'NÃO serão trazidos (fora de ARQUIVOS_DE)';
      console.log(`   ${nome}: ${n(s.size)}, ${situacao}`);
    }

    const faltam = [];
    await emParalelo([...arquivos], async ([local, urls]) => { if (urls.size && !(await existe(local))) faltam.push([local, [...urls]]); });
    const disco = await fs.promises.statfs(PASTA);
    console.log(`\nJá estão aqui: ${n(arquivos.size - faltam.length)}. Faltam: ${n(faltam.length)}. Espaço livre: ${mb(disco.bavail * disco.bsize)}.`);

    if (!APLICAR) {
      const amostra = faltam.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).slice(0, AMOSTRA).map((x) => x[1]);
      let achados = 0; let bytes = 0;
      await emParalelo(amostra, async ([local, urls]) => {
        for (const url of urls) {
          const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) }).catch(() => null);
          if (r && ehArquivo(r, local)) { achados += 1; bytes += Number(r.headers.get('content-length') || 0); return; }
        }
      });
      if (amostra.length) {
        console.log(`Teste com ${amostra.length} arquivos: ${achados} encontrados nos servidores antigos.`);
        if (achados) console.log(`Tamanho estimado do que falta: ${mb((bytes / amostra.length) * faltam.length)}.`);
      }
      console.log('\nENSAIO CONCLUÍDO: nada mudou.');
      return;
    }

    // 2. Baixa
    const motivos = {}; const perdidos = [];
    let feitos = 0; let baixados = 0; let bytes = 0; let parar = null;
    await emParalelo(faltam, async ([local, urls]) => {
      if (parar) return;
      let motivo = 'falha';
      for (const url of urls) {
        for (let vez = 0; vez < 3; vez += 1) {
          try {
            const r = await baixar(url, local);
            if (r.achou) { baixados += 1; bytes += r.size; motivo = null; } else motivo = r.motivo;
            if (r.achou || r.motivo === 404 || r.motivo === 'página') break;
          } catch (e) {
            if (e instanceof Parar) { parar = e; return; }
            motivo = 'falha de conexão';
          }
          await new Promise((ok) => { setTimeout(ok, 1000 * (vez + 1)); });
        }
        if (!motivo) break;
      }
      if (motivo) { motivos[motivo] = (motivos[motivo] || 0) + 1; perdidos.push(local); }
      feitos += 1;
      if (feitos % 1000 === 0) console.log(`   ... ${n(feitos)} de ${n(faltam.length)} (${mb(bytes)})`);
    });
    if (parar) throw parar;

    // 3. Troca os endereços, só dos arquivos que já estão aqui
    const prontos = new Set();
    await emParalelo([...arquivos.keys()], async (local) => { if (await existe(local)) prontos.add(local); });
    let trocados = 0;
    for (const col of comAntigos) {
      await db.query('BEGIN');
      await db.query('SET LOCAL statement_timeout = 0');
      await db.query('SET LOCAL session_replication_role = replica'); // não mexe em updated_at nem dispara gatilhos
      await percorrer(db, col, async (linhas) => {
        const mudar = linhas.map(({ id, v }) => ({ id, v, novo: v.replace(ENDERECO, (tudo, servidor, caminho) => {
          if (!servidor || !permitidos.has(semProtocolo(servidor))) return tudo;
          const local = localDe(caminho);
          return local && prontos.has(local) ? aqui + tudo.slice(servidor.length) : tudo;
        }) })).filter((x) => x.novo !== x.v);
        if (!mudar.length) return;
        const r = await db.query(`UPDATE ${q(col.t)} t SET ${q(col.c)} = x.novo${/^(json|.*\[\]$)/.test(col.tipo) ? `::${col.tipo}` : ''}
          FROM unnest($1::text[], $2::text[], $3::text[]) x(id, v, novo) WHERE t.ctid = x.id::tid AND t.${q(col.c)}::text = x.v`,
        [mudar.map((x) => x.id), mudar.map((x) => x.v), mudar.map((x) => x.novo)]);
        trocados += r.rowCount;
      });
      await db.query('COMMIT');
    }

    console.log(`\nBaixados agora: ${n(baixados)} (${mb(bytes)}). Registros com endereço trocado: ${n(trocados)}.`);
    if (perdidos.length) {
      console.log(`Não consegui trazer ${n(perdidos.length)}: ${Object.entries(motivos).map(([m, c]) => `${m === '404' ? 'não existem mais no servidor antigo' : m}: ${n(c)}`).join('; ')}.`);
      console.log(`Exemplos:\n${perdidos.slice(0, 10).map((p) => `   ${p}`).join('\n')}`);
    }
    console.log('\nPRONTO. Pode rodar de novo para tentar o que faltou.');
  } finally {
    db.release(true);
    await banco.end();
  }
}

main().catch((e) => {
  console.error(`\nPAREI. Os arquivos já baixados ficam guardados e dá para continuar depois.\n${e instanceof Parar ? e.message : e.stack}`);
  process.exitCode = 1;
});
