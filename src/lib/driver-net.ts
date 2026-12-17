// Conversa do aplicativo do motorista com o servidor. A fila e as cópias do celular ficam em driver-offline.ts.
export type ApiError = Error & { data?: any; status?: number };

export class NetError extends Error {
  constructor() { super("Sem internet. Tente de novo quando o sinal voltar."); }
}

export const TOKEN_KEY = "smartroute_driver_token";
export const DRIVER_KEY = "smartroute_driver";

export async function netFetch<T = any>(path: string, opts: { method?: string; body?: any; headers?: Record<string, string>; timeout?: number } = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), opts.timeout || 30000);
  let res: Response; let data: any;
  try {
    res = await fetch(path, {
      method: opts.method || "GET", signal: stop.signal,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...opts.headers },
      body: opts.body != null ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    try { data = text ? JSON.parse(text) : {}; } catch { data = null; }
  } catch { throw new NetError(); } finally { clearTimeout(timer); }
  // Página de erro no lugar da resposta: servidor reiniciando ou rede que pede login (Wi-Fi de loja)
  if (data == null || [502, 504].includes(res.status)) throw new NetError();
  if (!res.ok) {
    // Acesso vencido ou desativado: volta para a entrada. O que está na fila continua guardado.
    if (res.status === 401 && token && !path.endsWith("/login")) expiredSession();
    const err = new Error(data.error || "O sistema não respondeu. Tente de novo em instantes.") as ApiError;
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

export function expiredSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(DRIVER_KEY);
  window.location.replace("/entregador/login");
}
