import { createContext, useContext, useState, useEffect, useSyncExternalStore, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getPos } from "@/lib/driver-utils";
import { DRIVER_KEY, TOKEN_KEY, netFetch } from "@/lib/driver-net";
import { clearDay, driverRequest, getSyncState, saveDay, startSync, subscribeSync } from "@/lib/driver-offline";
import { SyncBar } from "@/components/entregador/SyncBar";

interface Driver { id: string; full_name: string; phone?: string; email?: string; cpf?: string; plate?: string; model?: string; }
interface Ctx { driver: Driver | null; token: string | null; loading: boolean; login: (login: string, password: string) => Promise<void>; logout: () => void; }

const DriverAuthContext = createContext<Ctx>({} as any);
export const useDriverAuth = () => useContext(DriverAuthContext);

/** Situação da internet e da fila de envios. `version` muda quando algo guardado foi enviado: use para recarregar a tela. */
export const useDriverSync = () => useSyncExternalStore(subscribeSync, getSyncState);

let lastSent = 0;

export function DriverAuthProvider({ children }: { children: ReactNode }) {
  const [driver, setDriver] = useState<Driver | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();
  const { version } = useDriverSync();

  useEffect(() => (driver ? startSync() : undefined), [driver]);
  useEffect(() => { if (version) void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("sr-stop") }); }, [version, qc]);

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
      if (lat != null) netFetch("/api/smartroute/driver/location", { method: "POST", body: { lat, lng } }).catch(() => {});
    };
    send();
    const timer = setInterval(send, 60000);
    return () => clearInterval(timer);
  }, [driver]);

  const login = async (loginId: string, password: string) => {
    const data = await netFetch("/api/smartroute/driver/login", { method: "POST", body: { login: loginId.trim(), password } });
    await clearDay();
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(DRIVER_KEY, JSON.stringify(data.driver));
    setToken(data.token); setDriver(data.driver);
    void saveDay();
  };

  const logout = () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(DRIVER_KEY);
    void clearDay();
    setToken(null); setDriver(null);
  };

  return <DriverAuthContext.Provider value={{ driver, token, loading, login, logout }}>{driver && <SyncBar />}{children}</DriverAuthContext.Provider>;
}

export const driverApi = driverRequest;
