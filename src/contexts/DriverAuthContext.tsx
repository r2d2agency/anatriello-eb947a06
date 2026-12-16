import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { getPos } from "@/lib/driver-utils";

interface Driver { id: string; full_name: string; phone?: string; email?: string; cpf?: string; plate?: string; model?: string; }
interface Ctx { driver: Driver | null; token: string | null; loading: boolean; login: (login: string, password: string) => Promise<void>; logout: () => void; }

const DriverAuthContext = createContext<Ctx>({} as any);
export const useDriverAuth = () => useContext(DriverAuthContext);

const TOKEN_KEY = "smartroute_driver_token";
const DRIVER_KEY = "smartroute_driver";
let lastSent = 0;

export function DriverAuthProvider({ children }: { children: ReactNode }) {
  const [driver, setDriver] = useState<Driver | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const t = localStorage.getItem(TOKEN_KEY);
    const d = localStorage.getItem(DRIVER_KEY);
    if (t) setToken(t);
    if (d) try { setDriver(JSON.parse(d)); } catch { /* noop */ }
    setLoading(false);
  }, []);

  // Com o app aberto, em qualquer tela, o supervisor vê onde a pessoa está
  useEffect(() => {
    if (!driver) return;
    const send = async () => {
      if (Date.now() - lastSent < 55000) return;
      lastSent = Date.now();
      const { lat, lng } = await getPos();
      if (lat != null) driverApi("/api/smartroute/driver/location", { method: "POST", body: { lat, lng } }).catch(() => {});
    };
    send();
    const timer = setInterval(send, 60000);
    return () => clearInterval(timer);
  }, [driver]);

  const login = async (loginId: string, password: string) => {
    const data = await driverApi("/api/smartroute/driver/login", { method: "POST", body: { login: loginId.trim(), password } });
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(DRIVER_KEY, JSON.stringify(data.driver));
    setToken(data.token); setDriver(data.driver);
  };

  const logout = () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(DRIVER_KEY);
    setToken(null); setDriver(null);
  };

  return <DriverAuthContext.Provider value={{ driver, token, loading, login, logout }}>{children}</DriverAuthContext.Provider>;
}

export async function driverApi<T = any>(path: string, opts: Omit<RequestInit, "body"> & { body?: any } = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  let res: Response;
  try { res = await fetch(path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body != null && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body,
  }); } catch { throw new Error("Sem internet. Nada foi enviado: tente de novo quando o sinal voltar."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Acesso vencido ou desativado: volta para a entrada
    if (res.status === 401 && token && !path.endsWith("/login")) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(DRIVER_KEY);
      window.location.replace("/entregador/login");
    }
    const err = new Error(data.error || "O sistema não respondeu. Tente de novo em instantes.") as Error & { data?: any; status?: number };
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}
