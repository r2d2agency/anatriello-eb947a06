// Modo de teste (homologação): MODO_TESTE=true no ambiente do backend.
//
// Serve para subir o sistema sobre uma CÓPIA do banco sem falar com ninguém de verdade.
// Com ele ligado, o processo só abre conexão com o próprio servidor e com o banco da
// DATABASE_URL; WhatsApp, Meta, e-mail, cobrança, push e IA são recusados na origem.
// Os agendadores (campanhas, cobranças, lembretes...) também não são iniciados, em index.js.
// Exceção: conexões da UAZAPI liberadas uma a uma na tela Conexões (connections.liberada_teste).
//
// Precisa ser importado logo depois do dotenv, antes de qualquer módulo que use a rede.
import net from 'net';

const flag = String(process.env.MODO_TESTE || '').trim().toLowerCase();
export const isTestMode = ['true', '1', 'sim', 'on', 'yes'].includes(flag);

// Servidores da UAZAPI que uma conexão liberada para teste já pode usar (ver uazapi-provider.js,
// que confere o token da conexão em cada chamada). Vazio enquanto nenhuma conexão for liberada.
const releasedHosts = new Set();
export function releaseHostInTestMode(url) {
  const u = new URL(url);
  releasedHosts.add(`${u.hostname}:${u.port || (u.protocol === 'http:' ? 80 : 443)}`.toLowerCase());
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function databaseEndpoint() {
  // Mesma ideia do parser de db.js: a senha pode ter "@", então vale o último
  const match = String(process.env.DATABASE_URL || '').match(/@([^@:/?]+)(?::(\d+))?(?:\/[^@]*)?$/);
  return match ? { host: match[1].toLowerCase(), port: Number(match[2] || 5432) } : null;
}

if (isTestMode) {
  const db = databaseEndpoint();
  const originalConnect = net.Socket.prototype.connect;
  const alreadyLogged = new Set();

  net.Socket.prototype.connect = function connectInTestMode(...args) {
    // Formas aceitas pelo Node: (opções), (porta, host), (caminho) e a forma interna [opções, cb]
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = first && typeof first === 'object'
      ? first
      : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
    const host = String(options.host || 'localhost').toLowerCase();
    const isDatabase = db && host === db.host && Number(options.port) === db.port;

    const isReleased = releasedHosts.has(`${host}:${options.port}`);

    if (LOOPBACK.has(host) || isDatabase || isReleased) return originalConnect.apply(this, args);

    if (!alreadyLogged.has(host)) {
      alreadyLogged.add(host);
      console.warn(`🧪 [MODO TESTE] conexão externa bloqueada: ${host}`);
    }
    const error = new Error(`Modo de teste: envio externo bloqueado (${host})`);
    error.code = 'ETESTMODE';
    process.nextTick(() => this.destroy(error));
    return this;
  };

  console.log('🧪 MODO TESTE ligado: envios externos bloqueados e agendadores desligados');
}
