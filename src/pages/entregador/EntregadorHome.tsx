import { useEffect, useState } from "react";
import { ScreenInfo } from "@/components/smartroute/ScreenInfo";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Truck, MapPin, LogOut, Route as RouteIcon, ChevronRight, CheckCircle2 } from "lucide-react";
import { useDriverAuth, useDriverSync, driverApi } from "@/contexts/DriverAuthContext";
import { toast } from "sonner";
import DriverBottomNav from "@/components/entregador/DriverBottomNav";
import { ROUTE_STATUS } from "@/lib/driver-utils";


export default function EntregadorHome() {
  const { driver, logout, loading } = useDriverAuth();
  const nav = useNavigate();
  const [routes, setRoutes] = useState<any[]>([]);
  const [loadingR, setLoadingR] = useState(true);
  const [error, setError] = useState("");
  const { pending, savedAt, version } = useDriverSync();

  useEffect(() => {
    if (!driver) return;
    const load = () => driverApi<any[]>("/api/smartroute/driver/my-routes").then((r) => { setRoutes(r); setError(""); }).catch((e) => setError(e.message)).finally(() => setLoadingR(false));
    load();
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, [driver, version]);

  // Sair com registro na fila deixaria a entrega sem chegar ao supervisor
  const leave = () => {
    if (pending) return toast.error("Ainda há registros para enviar. Espere a internet voltar antes de sair.");
    logout(); nav("/entregador/login");
  };

  if (loading) return null;
  if (!driver) return <Navigate to="/entregador/login" replace />;

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      <div className="bg-gradient-to-br from-blue-600 to-indigo-700 text-white p-4 pb-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full bg-white/20 flex items-center justify-center"><Truck className="w-6 h-6" /></div>
            <div>
              <div className="text-sm opacity-80">Olá,</div>
              <div className="font-bold">{driver.full_name}</div>
            </div>
          </div>
          <ScreenInfo className="ml-auto text-white hover:bg-white/10" />
          <Button size="icon" variant="ghost" aria-label="Sair" className="text-white hover:bg-white/10" onClick={leave}>
            <LogOut className="w-5 h-5" />
          </Button>
        </div>
        {driver.plate && <div className="mt-3 text-sm opacity-90">{driver.plate} · {driver.model}</div>}
      </div>

      <div className="px-4 -mt-4 space-y-3">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-3">
              <RouteIcon className="w-4 h-4 text-blue-600" />
              <h2 className="font-semibold">Minhas rotas</h2>
            </div>
            {loadingR && <p className="text-sm text-muted-foreground">Carregando…</p>}
            {error && <p className="text-sm text-red-700 mb-2">{error}</p>}
            {!loadingR && !error && !routes.length && <p className="text-sm text-muted-foreground text-center py-6">Nenhuma rota para hoje. A de amanhã aparece aqui depois das 20h.</p>}
            <div className="space-y-2">
              {routes.map((r) => (
                <Link key={r.id} to={`/entregador/rota/${r.id}`} className="flex items-center gap-3 p-3 border rounded-lg hover:bg-slate-50">
                  <div className="w-10 h-10 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center"><MapPin className="w-5 h-5" /></div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{r.is_tomorrow ? "Amanhã" : "Hoje"}</span>
                      <Badge variant="outline">{ROUTE_STATUS[r.status] || r.status}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {r.status === "planejada" ? `${r.total_stops} entregas` : `${r.completed_stops} de ${r.total_stops} entregues`}{r.vehicle_plate && ` · ${r.vehicle_plate}`}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">{r.code}</div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </Link>
              ))}
            </div>
            {savedAt && routes.length > 0 && (
              <p className="mt-3 text-xs text-muted-foreground flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Guardado no celular às {new Date(savedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}. Funciona sem internet.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <DriverBottomNav />
    </div>
  );
}

