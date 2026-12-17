// Aplicativo do motorista sem internet.
//
// Leitura: cada consulta que dá certo fica guardada no celular; sem rede, a tela usa a cópia.
// Gravação: todo registro entra primeiro em uma fila no celular (IndexedDB) e só sai dela quando o servidor confirma.
// Enquanto está na fila, o registro é aplicado por cima da cópia, então a pessoa vê a entrega como ela deixou.
// O envio segue a ordem em que tudo aconteceu, e cada registro tem um identificador: repetir não duplica.
import { netFetch, NetError, type ApiError } from "@/lib/driver-net";

const BASE = "/api/smartroute/driver";
// Sinal fraco: quanto a tela espera antes de seguir com o que está no celular
const WAIT = { post: 8000, get: 10000, offline: 2000 };

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Op { id?: number; op: string; driver: string; path: string; body: Json; at: number; route?: string; tries: number; deferred: boolean }

// ---------- Banco do celular ----------
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
    const rq = indexedDB.open("anatriello-entregador", 1);
    rq.onupgradeneeded = () => { rq.result.createObjectStore("cache"); rq.result.createObjectStore("queue", { keyPath: "id", autoIncrement: true }); };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  }).catch((e) => { dbp = null; throw e; });
  return dbp;
}
async function store<T>(name: "cache" | "queue", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = d.transaction(name, mode);
    const rq = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(rq ? rq.result : (undefined as T));
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
const readCache = (key: string) => store<Json>("cache", "readonly", (s) => s.get(key)).catch(() => undefined);
const writeCache = (key: string, data: Json) => store("cache", "readwrite", (s) => { s.put(data, key); }).catch(() => undefined);

// ---------- Estado mostrado na tela ----------
export interface SyncState { online: boolean; pending: number; sending: boolean; savedAt: number | null; problems: number; version: number }
let ops: Op[] = [];
let state: SyncState = { online: navigator.onLine, pending: 0, sending: false, savedAt: null, problems: 0, version: 0 };
const listeners = new Set<() => void>();
export const subscribeSync = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const getSyncState = () => state;
const me = (): string => { try { return JSON.parse(localStorage.getItem("smartroute_driver") || "{}").id || ""; } catch { return ""; } };
const mine = () => { const id = me(); return ops.filter((o) => o.driver === id); };
function emit(patch: Partial<SyncState> = {}) {
  state = { ...state, ...patch, pending: mine().length };
  listeners.forEach((l) => l());
}
export const dismissProblems = () => emit({ problems: 0 });

const loaded = (async () => {
  try { ops = await store<Op[]>("queue", "readonly", (s) => s.getAll()); ops.forEach((o) => { o.deferred = true; }); } catch { /* celular sem espaço ou navegação anônima: segue só com internet */ }
  emit({ savedAt: (await readCache("savedAt")) ?? null });
})();

// ---------- Registros por cima da cópia ----------
const parts = (path: string) => path.slice(BASE.length + 1).split("/"); // stops/ID/checkin
const iso = (o: Op) => new Date(o.at).toISOString();

function stopPatch(action: string, o: Op): Json {
  const b = o.body || {};
  if (action === "checkin") return { status: "em_atendimento", state: "CHECKED_IN", checkin_at: iso(o), arrived_at: iso(o) };
  if (action === "fail") return { status: "nao_entregue", checkout_at: iso(o), notes: b.reason };
  if (action === "signature") return b.receiver_name ? { receiver_name: b.receiver_name } : {};
  if (action === "checkout") {
    return {
      status: "concluida", checkout_at: iso(o), partial: !!b.partial_reason, partial_reason: b.partial_reason || null,
      ...(b.receiver_name ? { receiver_name: b.receiver_name } : {}), ...(b.notes ? { notes: b.notes } : {}),
      ...(b.receiver_document ? { receiver_document: b.receiver_document } : {}),
    };
  }
  return null;
}

/** Muda `d` (cópia da consulta `key`) como se o servidor já tivesse recebido o registro. */
function apply(key: string, d: Json, o: Op) {
  const [kind, id, action, , itemId] = parts(o.path);
  const b = o.body || {};
  if (kind === "stops") {
    const patch = stopPatch(action, o);
    if (key === `/stops/${id}`) {
      if (patch) Object.assign(d, patch);
      const photo = (k: string, url?: string) => {
        if (url && !d.media.some((m: Json) => m.id === `${o.op}`)) d.media.push({ id: o.op, kind: k, url, taken_at: iso(o) });
      };
      if (action === "checkin") photo("facade", b.photo);
      if (action === "media") photo(b.kind, b.url);
      if (action === "signature") photo("signature", b.signature_url);
      if (action === "fail" || action === "occurrence") photo("photo", b.photo);
    } else if (key === `/stops/${id}/checklist`) {
      if (action === "checklist") {
        const item = d.items.find((i: Json) => i.id === itemId);
        if (item) item.response = { item_id: itemId, value: b.value, ocr_json: b.ocr_json ?? null, answered_at: iso(o) };
      }
      if (action === "freezer" && d.ask_freezer) Object.assign(d, { ask_freezer: false }, b.has_freezer ? d.if_yes : d.if_no);
    } else if (key.startsWith("/routes/") && patch) {
      const s = (d.stops || []).find((x: Json) => x.id === id);
      if (s) Object.assign(s, patch);
    } else if (key === "/my-routes" && action === "checkout") {
      const r = d.find((x: Json) => x.id === o.route);
      if (r) r.completed_stops = Math.min(r.total_stops, (r.completed_stops || 0) + 1);
    }
  } else if (kind === "routes" && (action === "start" || action === "finish")) {
    const r = key === `/routes/${id}` ? d : key === "/my-routes" ? d.find((x: Json) => x.id === id) : null;
    if (r) r.status = action === "start" ? "em_andamento" : "concluida";
  } else if (kind === "timeclock" && key === "/timeclock/today") d.push({ id: o.op, kind: b.kind, punched_at: iso(o), lat: b.lat });
  else if (kind === "damages" && key === "/damages/mine") d.unshift({ id: o.op, ...b, created_at: iso(o) });
  else if (kind === "returns" && key === "/returns/mine") d.unshift({ id: o.op, ...b, photos: undefined, created_at: iso(o) });
}

function overlay(key: string, data: Json, except?: Op) {
  const list = mine().filter((o) => o !== except);
  if (!list.length || data == null) return data;
  const d = structuredClone(data);
  for (const o of list) apply(key, d, o);
  return d;
}

/** A cópia do celular com o que ainda está na fila por cima. */
async function local(key: string, except?: Op) { return overlay(key, await readCache(key), except); }

let settled = 0;

// Confirmado pelo servidor: passa a fazer parte da cópia, para não voltar atrás se a rede cair de novo
async function settle(o: Op) {
  settled += 1;
  const [kind, id] = parts(o.path);
  const keys = kind === "stops" ? [`/stops/${id}`, `/stops/${id}/checklist`, `/routes/${o.route}`, "/my-routes"]
    : kind === "routes" ? [`/routes/${id}`, "/my-routes"] : [`/${kind}/${kind === "timeclock" ? "today" : "mine"}`];
  for (const k of keys) {
    const d = await readCache(k);
    if (d) { apply(k, d, o); await writeCache(k, d); }
  }
}

// ---------- Conferência feita no celular quando não há internet ----------
const fail = (message: string, data?: Json) => Object.assign(new Error(message), { data, status: 422 });

function meters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (v: number) => (v * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// Mesmas regras do servidor (smartroute-driver.js e sr-journey.js)
async function check(o: Op) {
  const [kind, id, action] = parts(o.path);
  const b = o.body || {};
  const route = kind === "routes" ? await local(`/routes/${id}`, o) : kind === "stops" ? await local(`/routes/${o.route}`, o) : null;
  if (kind === "routes") {
    if (!route) throw fail("Sem internet, e esta rota não está guardada no celular.");
    if (action === "start" && route.is_tomorrow) throw fail("Esta rota é de amanhã.");
    if (action === "finish" && route.stops.some((s: Json) => !["concluida", "nao_entregue"].includes(s.status))) throw fail("Ainda há entrega em aberto nesta rota.");
    return;
  }
  if (kind !== "stops") return;
  const s = await local(`/stops/${id}`, o);
  if (!s || !route) throw fail("Sem internet, e esta entrega não está guardada no celular.");
  if (route.status !== "em_andamento") throw fail("Inicie a rota antes de mexer nas entregas.");
  if (["concluida", "nao_entregue"].includes(s.status)) throw fail("Esta entrega já foi finalizada.");
  const cfg = s.operation || {};
  if (action === "checkin") {
    if (cfg.require_facade_photo && !b.photo) throw fail("Foto da fachada é obrigatória para o check-in.");
    if (s.pdv_lat != null && s.geocode_precision !== "rua") {
      if (b.lat == null) throw fail("Não consegui ver onde você está. Ligue a localização do celular e tente de novo.");
      const max = cfg.max_checkin_distance_m || 30;
      const slack = (s.geocode_precision === "numero" ? Math.max(max, 500) : max) + Math.min(Math.max(Number(b.accuracy) || 0, 0), 100);
      const d = meters(b, { lat: Number(s.pdv_lat), lng: Number(s.pdv_lng) });
      if (d > slack) throw fail("Você está longe do cliente.", { error: "Você está longe do cliente.", distance_m: Math.round(d), max_distance_m: Math.round(slack) });
    }
  }
  if (action === "checkout") {
    const has = (k: string) => s.media.some((m: Json) => m.kind === k);
    const list = await local(`/stops/${id}/checklist`, o);
    const blockers = [
      !s.checkin_at && "Check-in não realizado",
      cfg.require_facade_photo && !has("facade") && "Foto da fachada obrigatória",
      cfg.require_invoice_photo && !has("invoice") && "Foto da nota fiscal obrigatória",
      cfg.require_signature && !has("signature") && "Assinatura do cliente obrigatória",
      s.pod?.required && !s.receiver_document && !b.receiver_document && `${String(s.pod.type || "cpf").toUpperCase()} do recebedor obrigatório`,
      list?.ask_freezer && "Checklist: informe se o cliente tem freezer",
      ...(list?.items || []).filter((i: Json) => i.required && !i.response).map((i: Json) => `Checklist: ${i.label}`),
    ].filter(Boolean);
    if (blockers.length) throw fail("Pendências obrigatórias", { blockers });
  }
}

// ---------- Fila ----------
const waiting = new Map<string, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
let flushing: Promise<void> | null = null;

async function drop(list: Op[]) {
  const ids = new Set(list.map((o) => o.op));
  ops = ops.filter((o) => !ids.has(o.op));
  await store("queue", "readwrite", (s) => { list.forEach((o) => o.id != null && s.delete(o.id)); }).catch(() => undefined);
}
// Parou no meio da fila: quem está esperando na tela segue sem esperar mais
const release = (e: Error) => waiting.forEach((w) => w.reject(e));
const keep = (o: Op) => store("queue", "readwrite", (s) => { s.put(o); }).catch(() => undefined);

const LABEL: Record<string, string> = {
  checkin: "Chegada", media: "Foto", signature: "Assinatura", checkout: "Conclusão da entrega", fail: "Não entregue", occurrence: "Ocorrência",
  checklist: "Checklist", freezer: "Resposta do freezer", start: "Início da rota", finish: "Fim da rota",
  timeclock: "Ponto", damages: "Avaria", returns: "Devolução ou troca",
};

// O servidor recusou algo que a pessoa já tinha como feito: tira da fila o que era da mesma entrega e avisa o supervisor
async function giveUp(o: Op, reason: string) {
  const [kind, id, action] = parts(o.path);
  if (kind === "sync-problem") { await drop([o]); return; }
  const group = kind === "stops" ? mine().filter((x) => x.path.startsWith(`${BASE}/stops/${id}/`)) : [o];
  const what = [...new Set(group.map((x) => { const p = parts(x.path); return LABEL[p[2]] || LABEL[p[0]] || "Registro"; }))].join(", ");
  await drop(group);
  const report: Op = {
    op: crypto.randomUUID(), driver: o.driver, path: `${BASE}/sync-problem`, at: o.at, tries: 0, deferred: true,
    body: { stop_id: kind === "stops" ? id : o.body?.stop_id || null, what: what || LABEL[action], error: reason },
  };
  report.id = (await store<IDBValidKey>("queue", "readwrite", (s) => s.add(report)).catch(() => undefined)) as number | undefined;
  ops.push(report);
  emit({ problems: state.problems + 1 });
}

async function run() {
  await loaded;
  let sent = 0;
  for (let o = mine()[0]; o; o = mine()[0]) {
    const wait = waiting.get(o.op);
    const offline = o.deferred;
    try {
      const data = await netFetch(o.path, {
        method: "POST", body: o.body, timeout: 60000,
        headers: { "X-Op-Id": o.op, "X-Op-Age": String(Math.max(0, Date.now() - o.at)), ...(offline ? { "X-Op-Offline": "1" } : {}) },
      });
      await drop([o]);
      await settle(o);
      sent += 1;
      wait?.resolve(data);
      emit({ online: true });
    } catch (e) {
      const err = e as ApiError;
      const last = ops.find((x) => x.op === o.op);
      if (!last) continue;
      last.tries += 1;
      if (e instanceof NetError || err.status === 503) { await keep(last); if (e instanceof NetError) emit({ online: false }); release(new NetError()); break; }
      if (err.status === 401) { release(err); break; }
      if ((err.status || 500) >= 500) {
        // Problema do servidor: tenta de novo depois, mas não deixa um registro travar os outros para sempre
        await keep(last);
        if (last.tries >= 10) { await giveUp(last, err.message); continue; }
        release(err);
        break;
      }
      if (!last.deferred) { await drop([last]); wait?.reject(err); continue; } // a pessoa ainda está na tela: ela corrige
      if (!offline) continue; // ficou para depois durante o envio: repete dizendo que foi sem internet
      if (err.data?.code === "ja_finalizada" && (last.tries > 1 || parts(last.path)[0] === "timeclock")) { await drop([last]); continue; }
      await giveUp(last, err.message);
    }
  }
  emit(sent ? { version: state.version + 1 } : {});
}

export function flush(): Promise<void> {
  if (!mine().length) return Promise.resolve();
  if (flushing) return flushing;
  emit({ sending: true });
  // Duas abas abertas: só uma envia por vez, e relê a fila antes
  const work = navigator.locks
    ? navigator.locks.request("anatriello-entregador-fila", async () => {
      const before = new Set(ops.map((o) => o.op));
      const saved = await store<Op[]>("queue", "readonly", (s) => s.getAll()).catch(() => null);
      if (saved) {
        const known = new Set(saved.map((o) => o.op));
        const others = saved.filter((o) => !ops.some((x) => x.op === o.op)).map((o) => ({ ...o, deferred: true }));
        ops = [...ops.filter((o) => known.has(o.op) || !before.has(o.op)), ...others].sort((x, y) => x.at - y.at || (x.id || 0) - (y.id || 0));
      }
      await run();
    }) : run();
  flushing = Promise.resolve(work).catch(() => undefined).finally(() => { flushing = null; emit({ sending: false }); });
  return flushing;
}

async function post(path: string, body: Json): Promise<Json> {
  await loaded;
  const [kind, id] = parts(path);
  const route = kind === "stops" ? (await readCache(`/stops/${id}`))?.route_id : undefined;
  const o: Op = { op: crypto.randomUUID(), driver: me(), path, body: body ?? {}, at: Date.now(), route, tries: 0, deferred: false };
  if (!navigator.onLine) await check(o);
  try { o.id = (await store<IDBValidKey>("queue", "readwrite", (s) => s.add(o))) as number; }
  catch {
    // Sem espaço no celular: só dá para enviar direto
    return netFetch(path, { method: "POST", body, timeout: 60000 });
  }
  ops.push(o);
  emit();
  const answer = new Promise<Json>((resolve, reject) => { waiting.set(o.op, { resolve, reject }); });
  const later = new Promise<"later">((ok) => { setTimeout(() => ok("later"), state.online ? WAIT.post : WAIT.offline); });
  // Se já havia um envio em andamento ele pode terminar antes de ver este registro: garante outra volta
  void flush().then(() => { if (ops.includes(o) && waiting.has(o.op)) return flush(); });
  try {
    const r = await Promise.race([answer, later]);
    if (r !== "later") return r;
  } catch (e) {
    const err = e as ApiError;
    if (!(e instanceof NetError) && (err.status || 500) < 500) throw e;
    try { await check(o); } catch (bad) { await drop([o]); emit(); throw bad; }
  } finally { waiting.delete(o.op); }
  const still = ops.find((x) => x.op === o.op);
  if (still) { still.deferred = true; await keep(still); emit(); }
  return { ok: true, queued: true };
}

async function get(path: string): Promise<Json> {
  await loaded;
  const key = path.slice(BASE.length);
  const saved = await readCache(key);
  const seq = settled;
  try {
    if (!navigator.onLine) throw new NetError();
    const data = await netFetch(path, { timeout: saved === undefined ? 30000 : state.online ? WAIT.get : WAIT.offline });
    if (seq === settled) await writeCache(key, data); // um registro confirmado no meio do caminho deixa esta resposta velha
    if (!state.online) emit({ online: true });
    return overlay(key, data);
  } catch (e) {
    const err = e as ApiError;
    if (!(e instanceof NetError) && (err.status || 500) < 500) throw e;
    if (e instanceof NetError && state.online) emit({ online: false });
    if (saved === undefined) throw e;
    return overlay(key, saved);
  }
}

// Estas precisam de resposta na hora: não fazem sentido na fila
const DIRECT = /\/(login|location|ocr|navigate|offline)$/;

export function driverRequest<T = Json>(path: string, opts: { method?: string; body?: Json } = {}): Promise<T> {
  if (DIRECT.test(path)) return netFetch(path, opts);
  return (opts.method || "GET") === "GET" ? get(path) : post(path, opts.body);
}

// ---------- Guardar o dia inteiro ----------
let saving = false;
export async function saveDay() {
  if (saving || !navigator.onLine || !me()) return;
  saving = true;
  await loaded;
  const seq = settled; const queue = ops.length; const who = me();
  try {
    const { files } = await netFetch(`${BASE}/offline`, { timeout: 60000 });
    // Enviou algo, ou trocou a pessoa, enquanto baixava: este pacote pode estar velho
    if (seq !== settled || queue !== ops.length || who !== me()) return;
    const old = await store<IDBValidKey[]>("cache", "readonly", (s) => s.getAllKeys());
    await store("cache", "readwrite", (s) => {
      old.forEach((k) => { if (/^\/(routes|stops)\//.test(String(k)) && !(String(k) in files)) s.delete(k); });
      Object.entries(files).forEach(([k, v]) => s.put(v, k));
      s.put(Date.now(), "savedAt");
    });
    void navigator.storage?.persist?.();
    emit({ online: true, savedAt: Date.now() });
  } catch { /* tenta de novo na próxima volta */ }
  finally { saving = false; }
}

/** Ao entrar ou sair: os dados de uma pessoa não ficam para a próxima. A fila de envios nunca é apagada aqui. */
export async function clearDay() {
  await store("cache", "readwrite", (s) => { s.clear(); }).catch(() => undefined);
  emit({ savedAt: null, problems: 0 });
}

/** Liga o envio automático enquanto o aplicativo está aberto. Devolve a função que desliga. */
export function startSync() {
  const go = () => { void loaded.then(flush).then(() => {
    // Sem sinal há pouco: buscar o dia de novo também serve para descobrir que a internet voltou
    if (!state.online || Date.now() - (state.savedAt || 0) > 5 * 60000) void saveDay();
  }); };
  const back = () => { emit({ online: true }); go(); };
  const lost = () => emit({ online: false });
  const seen = () => { if (document.visibilityState === "visible") go(); };
  window.addEventListener("online", back);
  window.addEventListener("offline", lost);
  document.addEventListener("visibilitychange", seen);
  const timer = setInterval(go, 20000);
  void loaded.then(flush).then(saveDay);
  return () => {
    window.removeEventListener("online", back); window.removeEventListener("offline", lost);
    document.removeEventListener("visibilitychange", seen); clearInterval(timer);
  };
}
