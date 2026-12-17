import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { RotateCcw } from "lucide-react";
import { ScreenInfo } from "@/components/smartroute/ScreenInfo";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDriverAuth, useDriverSync, driverApi } from "@/contexts/DriverAuthContext";
import { useMyReturns } from "@/hooks/use-smartroute-journey";
import { ReturnForm } from "@/components/entregador/ReturnForm";
import DriverBottomNav from "@/components/entregador/DriverBottomNav";

export default function EntregadorDevolucao() {
  const { driver, loading } = useDriverAuth();
  const { version } = useDriverSync();
  const [stops, setStops] = useState<any[] | null>(null);
  const [stopId, setStopId] = useState("");
  const { data: mine = [] } = useMyReturns();

  useEffect(() => {
    if (!driver) return;
    (async () => {
      const routes = (await driverApi<any[]>("/api/smartroute/driver/my-routes")).filter((r) => !r.is_tomorrow);
      const all = await Promise.all(routes.map((r) => driverApi<any>(`/api/smartroute/driver/routes/${r.id}`).then((x) => x.stops || []).catch(() => [])));
      setStops(all.flat());
    })().catch(() => setStops([]));
  }, [driver, version]);

  if (loading) return null;
  if (!driver) return <Navigate to="/entregador/login" replace />;
  const stop = stops?.find((s) => s.id === stopId);

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      <div className="bg-gradient-to-br from-purple-600 to-fuchsia-700 text-white p-4 flex items-center gap-3">
        <RotateCcw className="w-6 h-6" />
        <div><div className="text-sm opacity-80">Registrar</div><div className="font-bold">Devolução ou troca</div></div>
        <ScreenInfo className="ml-auto text-white hover:bg-white/10" />
      </div>

      <div className="p-4 space-y-3 max-w-md mx-auto">
        <Card><CardContent className="p-4 space-y-4">
          {stops && !stops.length ? <p className="text-sm text-muted-foreground text-center py-4">Você não tem entregas hoje.</p> : (
            <div className="space-y-2">
              <p className="text-sm font-medium">Qual cliente?</p>
              <Select value={stopId} onValueChange={setStopId}>
                <SelectTrigger className="h-11" aria-label="Cliente"><SelectValue placeholder="Escolha o cliente" /></SelectTrigger>
                <SelectContent>{(stops || []).map((s) => <SelectItem key={s.id} value={s.id}>{s.sequence}. {s.pdv_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {stop && <ReturnForm key={stop.id} stopId={stop.id} items={Array.isArray(stop.items) ? stop.items : []} onDone={() => setStopId("")} />}
        </CardContent></Card>

        <Card><CardContent className="p-4">
          <p className="text-sm font-semibold mb-2">Meus registros</p>
          {!mine.length && <p className="text-sm text-muted-foreground text-center py-4">Nenhum registro.</p>}
          <ul className="divide-y">
            {mine.slice(0, 20).map((m) => (
              <li key={m.id} className="py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium min-w-0 break-words">{m.pdv_name || stops?.find((s) => s.id === m.stop_id)?.pdv_name || "Sem cliente"}</span>
                  <Badge variant="outline" className="shrink-0">{m.closed_at ? "Resolvido" : m.received_at ? "Conferido no depósito" : m.needs_receipt === false ? "Em andamento" : "Entregar no depósito"}</Badge>
                </div>
                <div className="text-xs text-muted-foreground break-words">
                  {m.kind === "troca" ? "Troca" : "Devolução"} · {m.reason} · {new Date(m.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
                </div>
                <div className="text-xs text-muted-foreground break-words">{(m.items || []).map((i) => `${i.qty} × ${i.description}`).join("; ")}</div>
              </li>
            ))}
          </ul>
        </CardContent></Card>
      </div>
      <DriverBottomNav />
    </div>
  );
}
