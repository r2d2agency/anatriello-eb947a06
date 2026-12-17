import { useEffect, useState } from "react";
import { ScreenInfo } from "@/components/smartroute/ScreenInfo";
import { useParams, Link, Navigate } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, MapPin, Phone, Play, Flag, Clock, ChevronRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useDriverAuth, useDriverSync, driverApi } from "@/contexts/DriverAuthContext";
import DriverBottomNav from "@/components/entregador/DriverBottomNav";
import { getPos, isStopDone, ROUTE_STATUS, stopStatus, windowText } from "@/lib/driver-utils";

const hm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

export default function EntregadorRota() {
  const { id } = useParams<{ id: string }>();
  const { driver, loading } = useDriverAuth();
  const [route, setRoute] = useState<any>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { version } = useDriverSync();

  const reload = () => driverApi(`/api/smartroute/driver/routes/${id}`)
    .then((r) => { setRoute(r); setError(""); })
    .catch((e) => { if (e.status === 404) setRoute(null); setError(e.status === 404 ? "Esta rota não está mais com você." : e.message); });
  // O supervisor pode mudar a ordem a qualquer momento
  useEffect(() => {
    reload();
    const timer = setInterval(reload, 60000);
    return () => clearInterval(timer);
  }, [id, version]);

  if (loading) return null;
  if (!driver) return <Navigate to="/entregador/login" replace />;
  if (!route) return (
    <div className="p-6 text-center text-sm text-muted-foreground space-y-3">
      <div>{error || "Carregando…"}</div>
      {error && <Button variant="outline" asChild><Link to="/entregador/home">Voltar ao início</Link></Button>}
    </div>
  );

  const run = async (path: string, msg: string) => {
    setBusy(true);
    try {
      await driverApi(`/api/smartroute/driver/routes/${id}/${path}`, { method: "POST", body: await getPos() });
      toast.success(msg);
    } catch (e: any) { toast.error(e.message); }
    await reload();
    setBusy(false);
  };

  const stops: any[] = route.stops || [];
  const done = stops.filter((s) => s.status === "concluida").length;
  const failed = stops.filter((s) => s.status === "nao_entregue").length;
  const started = route.status === "em_andamento";
  const nextId = started ? (stops.find((s) => s.status === "em_atendimento") || stops.find((s) => s.status === "pendente"))?.id : null;

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      <div className="bg-gradient-to-br from-blue-600 to-indigo-700 text-white p-4">
        <div className="flex items-center gap-3">
          <Link to="/entregador/home" aria-label="Voltar" className="p-2 -ml-2 rounded hover:bg-white/10"><ArrowLeft className="w-5 h-5" /></Link>
          <div className="flex-1 min-w-0">
            <div className="text-sm opacity-80">{route.is_tomorrow ? "Rota de amanhã" : "Rota de hoje"}</div>
            <div className="font-bold truncate">{route.code}</div>
          </div>
          <ScreenInfo className="text-white hover:bg-white/10" />
          <Badge className="bg-white/20 text-white border-white/30 shrink-0">{ROUTE_STATUS[route.status] || route.status}</Badge>
        </div>
        <div className="mt-3 text-sm opacity-90">
          {done} de {stops.length} entregues{failed > 0 && ` · ${failed} não entregue${failed > 1 ? "s" : ""}`}
        </div>
      </div>

      <div className="p-4 space-y-3">
        {error && <div className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm text-center">{error}</div>}
        {route.status === "planejada" && route.is_tomorrow && (
          <div className="rounded-lg border bg-white text-slate-900 p-3 text-sm text-center">Esta rota é de amanhã. A ordem ainda pode mudar.</div>
        )}
        {route.status === "planejada" && !route.is_tomorrow && (
          <Button onClick={() => run("start", "Rota iniciada")} disabled={busy} className="w-full h-12" size="lg">
            {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Play className="w-4 h-4 mr-2" />} Iniciar rota
          </Button>
        )}
        {started && !nextId && (
          <Button onClick={() => run("finish", "Rota concluída")} disabled={busy} className="w-full h-12" size="lg">
            {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Flag className="w-4 h-4 mr-2" />} Concluir rota
          </Button>
        )}

        {stops.map((s) => {
          const st = stopStatus(s);
          const win = windowText(s);
          return (
            <Card key={s.id} className={s.id === nextId ? "border-blue-500 border-2" : isStopDone(s.status) ? "opacity-70" : ""}>
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-bold text-sm shrink-0">{s.sequence}</div>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold leading-tight">{s.pdv_name}</div>
                    <div className="text-xs text-muted-foreground flex items-start gap-1 mt-1"><MapPin className="w-3 h-3 mt-0.5 shrink-0" />{[s.pdv_address, s.pdv_city].filter(Boolean).join(" · ")}</div>
                    {win && <div className="text-xs font-medium text-amber-700 flex items-center gap-1 mt-1"><Clock className="w-3 h-3" />{win}</div>}
                    {s.eta_min != null && s.status === "pendente" && <div className="mt-1 text-xs font-bold">Chegada prevista {hm(s.eta_min)}</div>}
                    {s.order_number && <div className="mt-1 text-xs text-muted-foreground">Pedido {s.order_number}</div>}
                    {s.is_redelivery && <div className="mt-1 text-xs font-medium text-blue-700">Reentrega</div>}
                    {s.is_exchange && <div className="mt-1 text-xs font-medium text-blue-700">Troca: levar produto novo</div>}
                  </div>
                  <Badge className={`shrink-0 ${st.color}`}>{st.label}</Badge>
                </div>
                {(started || s.contact_phone) && (
                  <div className="mt-3 flex gap-2">
                    {s.contact_phone && (
                      <Button variant="outline" className="h-11" asChild><a href={`tel:${s.contact_phone}`} aria-label={`Ligar para ${s.pdv_name}`}><Phone className="w-4 h-4" /></a></Button>
                    )}
                    {started && (
                      <Button variant={s.id === nextId ? "default" : "outline"} className="flex-1 h-11" asChild>
                        <Link to={`/entregador/entrega/${s.id}`}>
                          {isStopDone(s.status) ? "Ver" : s.status === "em_atendimento" ? "Continuar entrega" : s.id === nextId ? "Ir para esta entrega" : "Abrir"}
                          <ChevronRight className="w-4 h-4 ml-1" />
                        </Link>
                      </Button>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
      <DriverBottomNav />
    </div>
  );
}
