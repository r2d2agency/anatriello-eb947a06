import { useEffect, useState } from "react";
import { ScreenInfo } from "@/components/smartroute/ScreenInfo";
import { Link, useSearchParams } from "react-router-dom";
import { DndContext, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertTriangle, ArrowDown, ArrowUp, ChevronDown, ChevronUp, GripVertical, History, Loader2, Map as MapIcon, Pin, Route as RouteIcon,
  Send, Sparkles, Star, Trash2, Undo2, Upload, Wand2,
} from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/layout/MainLayout";
import { PendingDeliveries } from "@/components/smartroute/PendingDeliveries";
import { StopDetailBody } from "@/components/smartroute/StopDetailBody";
import { useSRStopSummary } from "@/hooks/use-smartroute-checklists";
import { RouteMapPreview } from "@/components/smartroute/RouteMapPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSRDrivers, useSRRemoveStop, useSRRouteGeometry, useSRVehicles } from "@/hooks/use-smartroute";
import {
  isPreparing, useDayBoard, useMoveStop, useOrganizeRoute, useReviewRoute, useRouteHistory, useStopRule, useUpdateRoutePlan,
  type BoardRoute, type BoardStop, type RouteReview,
} from "@/hooks/use-smartroute-board";

const spDay = (add = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() + add * 864e5));
const hour = (m: number | null) => (m == null ? "—" : `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const length = (m: number) => `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, "0")}`;
const money = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const WINDOWS: Record<string, string> = { manha: "só de manhã", tarde: "só à tarde", noite: "só à noite" };
const SERIOUS = ["dia", "atraso", "cd", "motorista"];

function rule(s: BoardStop) {
  if (s.delivery_window_start || s.delivery_window_end) {
    return `recebe ${s.delivery_window_start ? `das ${s.delivery_window_start.slice(0, 5)} ` : ""}${s.delivery_window_end ? `até ${s.delivery_window_end.slice(0, 5)}` : "em diante"}`;
  }
  return WINDOWS[s.delivery_window || ""] || null;
}

function stage(r: BoardRoute) {
  if (r.status === "concluida") return { label: "Concluída", className: "bg-emerald-600 text-white" };
  if (r.status === "em_andamento") return { label: "Na rua", className: "bg-blue-600 text-white" };
  if (r.released_at) return { label: "Liberada para o motorista", className: "bg-emerald-100 text-emerald-800" };
  return { label: "Em ajuste", className: "bg-amber-100 text-amber-800" };
}

const fail = (e: any) => { toast.error(e?.message || "Não deu certo. Tente de novo."); };

export default function SmartRouteRotasDoDia() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("data") || "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : spDay(1);
  const { data, isLoading, error } = useDayBoard(date);
  const organize = useOrganizeRoute();
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyAll, setBusyAll] = useState(false);
  const routes = data?.routes || [];
  const adjusting = routes.filter((r) => !r.released_at && r.status === "planejada");
  const value = routes.reduce((t, r) => t + r.stops.reduce((x, s) => x + (s.value_cents || 0), 0), 0);
  const setDate = (d: string) => { if (d) setParams({ data: d }, { replace: true }); };

  const organizeAll = async () => {
    setBusyAll(true);
    let done = 0;
    for (const r of adjusting) {
      try { await organize.mutateAsync({ id: r.id }); done += 1; } catch (e: any) { toast.error(`${r.code}: ${e.message}`); }
    }
    setBusyAll(false);
    if (done) toast.success(`${done} rota(s) organizada(s)`);
  };

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2"><RouteIcon className="w-6 h-6" /> Rotas do Dia <ScreenInfo /></h1>
            <p className="text-sm text-muted-foreground">Confira quem faz cada rota e ajuste a ordem das entregas.</p>
          </div>
          <div className="flex gap-2 flex-wrap">
            {date !== spDay() && <Button variant="outline" onClick={() => setDate(spDay())}>Hoje</Button>}
            {date !== spDay(1) && <Button variant="outline" onClick={() => setDate(spDay(1))}>Amanhã</Button>}
            <Input type="date" aria-label="Data das rotas" className="w-40" value={date} onChange={(e) => setDate(e.target.value)} />
            <Button asChild><Link to="/smartroute/importar-romaneio"><Upload className="w-4 h-4 mr-1" /> Importar romaneio</Link></Button>
          </div>
        </div>

        <PendingDeliveries />

        {(data?.returns_open || 0) > 0 && (
          <Link to="/smartroute/devolucoes" className="block text-sm rounded-lg border p-3 hover:bg-muted">
            <b>{data!.returns_open} {data!.returns_open === 1 ? "devolução ou troca" : "devoluções e trocas"} em aberto.</b> <span className="underline">Ver o que falta</span>
          </Link>
        )}

        {(data?.redeliveries_waiting.length || 0) > 0 && (
          <p className="text-sm rounded-lg border p-3">
            <b>{data!.redeliveries_waiting.length} reentrega(s) ou troca(s) marcada(s) para este dia:</b> {data!.redeliveries_waiting.map((x) => x.name).join(", ")}.
            {" "}Entram na rota do mesmo motorista quando o romaneio for importado. Sem romaneio até as 20h da véspera, o sistema cria uma rota para elas.
          </p>
        )}

        {routes.length > 0 && (
          <Card>
            <CardContent className="p-4 flex items-center justify-between flex-wrap gap-3">
              <p className="text-sm">
                <b>{routes.length}</b> rota(s) · <b>{routes.reduce((t, r) => t + r.stops.length, 0)}</b> entregas · <b>{money(value)}</b>
                {adjusting.length > 0 && date === spDay(1) && !data?.past_rule && (
                  <span className="block text-muted-foreground">Às 20h o sistema organiza e libera para os motoristas o que ainda estiver em ajuste.</span>
                )}
              </p>
              {adjusting.length > 0 && (
                <Button variant="outline" onClick={organizeAll} disabled={busyAll}>
                  {busyAll ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Wand2 className="w-4 h-4 mr-1" />} Organizar todas em ajuste
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {isLoading && <p className="text-center py-12 text-muted-foreground">Carregando…</p>}
        {error && <p className="text-center py-12 text-destructive">{(error as Error).message}</p>}
        {!isLoading && !error && !routes.length && (
          <Card><CardContent className="py-12 text-center text-muted-foreground">Nenhuma rota nesta data. Importe um romaneio para começar.</CardContent></Card>
        )}
        {routes.map((r) => (
          <RouteCard key={r.id} route={r} open={openId === r.id || routes.length === 1} onToggle={() => setOpenId(openId === r.id ? null : r.id)} />
        ))}
      </div>
    </MainLayout>
  );
}

function RouteCard({ route, open, onToggle }: { route: BoardRoute; open: boolean; onToggle: () => void }) {
  const { data: drivers = [] } = useSRDrivers();
  const { data: vehicles = [] } = useSRVehicles();
  const organize = useOrganizeRoute();
  const update = useUpdateRoutePlan();
  const move = useMoveStop();
  const review = useReviewRoute();
  const [showMap, setShowMap] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [stops, setStops] = useState(route.stops);
  useEffect(() => { setStops(route.stops); }, [route.stops]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
  );

  const st = stage(route);
  const ended = route.status === "concluida";
  const pending = stops.filter((s) => s.status === "pendente");
  const alerts = route.plan_alerts || [];
  const serious = alerts.filter((a) => SERIOUS.includes(a.type)).length;
  const busy = organize.isPending || update.isPending || move.isPending;
  const nickname = route.romaneio_driver?.toLowerCase();
  const swapped = nickname && route.driver_name
    && !route.driver_name.toLowerCase().includes(nickname)
    && drivers.find((d: any) => d.id === route.driver_id)?.romaneio_name?.toLowerCase() !== nickname;

  const save = (next: BoardStop[], movedId: string) => {
    setStops(next);
    move.mutate({ id: route.id, stop_ids: next.map((s) => s.id), moved_id: movedId }, {
      onError: (e) => { setStops(route.stops); fail(e); },
    });
  };
  const moveTo = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= stops.length || stops[to].status !== "pendente") return;
    save(arrayMove(stops, from, to), stops[from].id);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    moveTo(stops.findIndex((s) => s.id === active.id), stops.findIndex((s) => s.id === over.id));
  };
  const change = (body: Parameters<typeof update.mutate>[0], ok: string) => update.mutate(body, { onSuccess: () => toast.success(ok), onError: fail });

  return (
    <Card>
      <CardContent className="p-4 space-y-4">
        <button type="button" className="w-full flex items-start justify-between gap-3 text-left" onClick={onToggle} aria-expanded={open}>
          <div className="min-w-0">
            <div className="font-semibold flex items-center gap-2 flex-wrap">
              {route.driver_name || <span className="text-destructive">Sem motorista</span>}
              <Badge className={st.className}>{st.label}</Badge>
              {serious > 0 && <Badge variant="destructive" className="gap-1"><AlertTriangle className="w-3 h-3" /> {serious}</Badge>}
            </div>
            <div className="text-sm text-muted-foreground">
              {route.romaneio_number ? `Romaneio ${route.romaneio_number.replace(/^0+/, "")}` : route.code}
              {" · "}{route.status === "planejada" ? `${stops.length} entregas` : `${stops.length - pending.length} de ${stops.length} entregas atendidas`}
              {Number(route.total_distance_km) > 0 && ` · ${Math.round(Number(route.total_distance_km))} km`}
              {!!route.estimated_duration_min && ` · ${length(route.estimated_duration_min)} com a volta`}
            </div>
            {swapped && <div className="text-xs text-amber-700 dark:text-amber-400">No romaneio estava {route.romaneio_driver}</div>}
          </div>
          {open ? <ChevronUp className="w-5 h-5 shrink-0" /> : <ChevronDown className="w-5 h-5 shrink-0" />}
        </button>

        {open && (
          <>
            {isPreparing(route) && (
              <p className="text-sm flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Localizando os clientes no mapa e montando uma ordem sugerida…</p>
            )}

            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs text-muted-foreground">Motorista</label>
                <Select value={route.driver_id || "none"} disabled={ended || busy}
                  onValueChange={(v) => change({ id: route.id, driver_id: v === "none" ? null : v }, "Motorista alterado")}>
                  <SelectTrigger aria-label="Motorista"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sem motorista</SelectItem>
                    {drivers.filter((d: any) => d.active !== false || d.id === route.driver_id).map((d: any) => <SelectItem key={d.id} value={d.id}>{d.full_name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Veículo</label>
                <Select value={route.vehicle_id || "none"} disabled={ended || busy}
                  onValueChange={(v) => change({ id: route.id, vehicle_id: v === "none" ? null : v }, "Veículo alterado")}>
                  <SelectTrigger aria-label="Veículo"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sem veículo</SelectItem>
                    {vehicles.map((v: any) => <SelectItem key={v.id} value={v.id}>{v.plate} {v.model ? `— ${v.model}` : ""}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs text-muted-foreground" htmlFor={`data-${route.id}`}>Data da rota</label>
                <Input id={`data-${route.id}`} type="date" defaultValue={route.planned_date} disabled={route.status !== "planejada" || busy}
                  onBlur={(e) => {
                    if (e.target.value && e.target.value !== route.planned_date) {
                      change({ id: route.id, planned_date: e.target.value }, `Rota passou para ${e.target.value.split("-").reverse().join("/")}`);
                    }
                  }} />
              </div>
            </div>

            <div className="flex gap-2 flex-wrap">
              {!ended && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => organize.mutate({ id: route.id }, { onSuccess: () => toast.success("Rota organizada"), onError: fail })}>
                  {organize.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Wand2 className="w-4 h-4 mr-1" />} Organizar
                </Button>
              )}
              {!ended && pending.length > 1 && (
                <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => review.mutate(route.id, { onError: fail })}>
                  {review.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Sparkles className="w-4 h-4 mr-1" />} Analisar com IA
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setShowMap((v) => !v)}><MapIcon className="w-4 h-4 mr-1" /> {showMap ? "Esconder mapa" : "Ver no mapa"}</Button>
              <Button size="sm" variant="ghost" onClick={() => setShowHistory(true)}><History className="w-4 h-4 mr-1" /> Quem mudou</Button>
              {route.status === "planejada" && !route.released_at && (
                <Button size="sm" disabled={busy || !route.driver_id} onClick={() => change({ id: route.id, released: true }, "Rota liberada para o motorista")}>
                  <Send className="w-4 h-4 mr-1" /> Liberar agora
                </Button>
              )}
              {route.status === "planejada" && route.released_at && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => change({ id: route.id, released: false }, "Rota voltou para ajuste")}>
                  <Undo2 className="w-4 h-4 mr-1" /> Voltar para ajuste
                </Button>
              )}
            </div>

            {alerts.length > 0 && !ended && <Alerts alerts={alerts} />}
            {route.ai_review && !ended && <Review route={route} review={route.ai_review} pendingIds={pending.map((s) => s.id)} />}
            {showMap && <RouteMap routeId={route.id} />}

            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              <SortableContext items={pending.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                <ol className="border rounded-lg divide-y">
                  {stops.map((s, i) => (
                    <StopRow key={s.id} route={route} stop={s} index={i} canEdit={!ended && s.status === "pendente"}
                      alert={alerts.find((a) => a.stop_id === s.id && a.type !== "rua")?.text}
                      canUp={i > 0 && stops[i - 1].status === "pendente"} canDown={i < stops.length - 1 && stops[i + 1].status === "pendente"}
                      busy={busy} onMove={(d) => moveTo(i, i + d)} />
                  ))}
                </ol>
              </SortableContext>
            </DndContext>
            {!ended && (
              <p className="text-xs text-muted-foreground">
                Arraste pelos pontinhos ou use as setas. O que você muda de lugar fica fixado <Pin className="inline w-3 h-3" /> e a regra das 20h não mexe.
                {" "}A estrela <Star className="inline w-3 h-3" /> põe o cliente o quanto antes na próxima vez que a rota for organizada.
              </p>
            )}
          </>
        )}
        <HistoryDialog routeId={showHistory ? route.id : null} onClose={() => setShowHistory(false)} />
      </CardContent>
    </Card>
  );
}

function StopRow({ route, stop: s, index, canEdit, canUp, canDown, busy, alert, onMove }: {
  route: BoardRoute; stop: BoardStop; index: number; canEdit: boolean; canUp: boolean; canDown: boolean; busy: boolean; alert?: string; onMove: (d: -1 | 1) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: s.id, disabled: !canEdit || busy });
  const setRule = useStopRule();
  const remove = useSRRemoveStop();
  const urgent = (s.priority || 0) >= 8;
  const info = rule(s);
  const [detail, setDetail] = useState(false);
  const { data, error } = useSRStopSummary(detail ? s.id : undefined);
  const done = s.status === "concluida" ? (s.partial ? "Entregue em parte" : "Entregue") : s.status === "em_atendimento" ? "Em atendimento" : "Não entregue";
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`p-2 flex items-center gap-2 bg-card ${isDragging ? "relative z-10 shadow-lg" : ""} ${canEdit ? "" : "bg-muted/40"}`}>
      {canEdit && (
        <button type="button" className="p-2 cursor-grab touch-none text-muted-foreground" {...attributes} {...listeners} aria-label={`Arrastar ${s.name}`}>
          <GripVertical className="w-4 h-4" />
        </button>
      )}
      <div className="w-8 h-8 shrink-0 rounded-full bg-primary/10 text-primary flex items-center justify-center text-sm font-bold">{index + 1}</div>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-sm break-words">{s.name || "Cliente removido"}</div>
        <div className="text-xs text-muted-foreground break-words">{[s.address, s.city].filter(Boolean).join(" · ")}</div>
        <div className="text-xs">
          {s.status === "pendente" ? <>Chega <b>{hour(s.eta_min)}</b></> : <b>{done}</b>}
          {s.is_redelivery && <> · <b className="text-blue-700 dark:text-blue-400">reentrega</b></>}
          {s.is_exchange && <> · <b className="text-blue-700 dark:text-blue-400">troca</b></>}
          {s.redelivery_status && ` · ${{ aguardando: "espera sua decisão", reagendada: "reentrega marcada", devolvida: "devolvido" }[s.redelivery_status]}`}
          {info && ` · ${info}`}{s.order_number && ` · pedido ${s.order_number}`}
        </div>
        {alert && canEdit && <div className="text-xs text-amber-700 dark:text-amber-400">{alert.replace(`${s.name}: `, "")}</div>}
      </div>
      {canEdit && (
        <div className="flex flex-wrap justify-end shrink-0 max-w-[4.5rem] sm:max-w-none">
          <Button size="icon" variant="ghost" className="h-9 w-9" disabled={busy || !canUp} aria-label={`Subir ${s.name}`} onClick={() => onMove(-1)}><ArrowUp className="w-4 h-4" /></Button>
          <Button size="icon" variant="ghost" className="h-9 w-9" disabled={busy || !canDown} aria-label={`Descer ${s.name}`} onClick={() => onMove(1)}><ArrowDown className="w-4 h-4" /></Button>
          <Button size="icon" variant="ghost" className="h-9 w-9" aria-pressed={s.locked} aria-label={s.locked ? "Soltar posição" : "Fixar posição"} title={s.locked ? "Soltar posição" : "Fixar posição"}
            onClick={() => setRule.mutate({ id: route.id, stopId: s.id, locked: !s.locked }, { onError: fail })}>
            <Pin className={`w-4 h-4 ${s.locked ? "fill-primary text-primary" : "text-muted-foreground"}`} />
          </Button>
          <Button size="icon" variant="ghost" className="h-9 w-9" aria-pressed={urgent} aria-label={urgent ? "Tirar prioridade" : "Dar prioridade"} title={urgent ? "Tirar prioridade" : "Dar prioridade"}
            onClick={() => setRule.mutate({ id: route.id, stopId: s.id, urgent: !urgent }, {
              onSuccess: () => toast.success(urgent ? "Prioridade retirada" : "Prioridade marcada. Toque em Organizar para aplicar agora."), onError: fail,
            })}>
            <Star className={`w-4 h-4 ${urgent ? "fill-amber-400 text-amber-500" : "text-muted-foreground"}`} />
          </Button>
          <Button size="icon" variant="ghost" className="h-9 w-9" disabled={busy || remove.isPending} aria-label={`Tirar ${s.name} da rota`} title="Tirar da rota"
            onClick={() => { if (confirm(s.is_redelivery ? `Tirar a reentrega de ${s.name} desta rota? Ela volta para o quadro de não entregues.` : s.is_exchange ? `Tirar a troca de ${s.name} desta rota? Ela volta para Devoluções e Trocas, para escolher outra data.` : `Tirar ${s.name} desta rota? O pedido volta para a lista de pendentes.`)) remove.mutate({ routeId: route.id, stopId: s.id }, { onError: fail }); }}>
            <Trash2 className="w-4 h-4 text-destructive" />
          </Button>
        </div>
      )}
      {s.status !== "pendente" && (
        <Button size="sm" variant="outline" className="shrink-0" aria-label={`Ver a entrega de ${s.name}`} onClick={() => setDetail(true)}>Ver</Button>
      )}
      <Dialog open={detail} onOpenChange={setDetail}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Detalhes da entrega</DialogTitle></DialogHeader>
          <StopDetailBody detail={data} error={error} />
        </DialogContent>
      </Dialog>
    </li>
  );
}

function Alerts({ alerts }: { alerts: NonNullable<BoardRoute["plan_alerts"]> }) {
  const main = alerts.filter((a) => SERIOUS.includes(a.type));
  const place = alerts.filter((a) => !SERIOUS.includes(a.type));
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200 p-3 text-sm space-y-2">
      {main.length > 0 && <ul className="list-disc pl-4">{main.map((a, i) => <li key={i}>{a.text}</li>)}</ul>}
      {place.length > 0 && (
        <details>
          <summary className="cursor-pointer">{place.length} cliente(s) com localização incompleta</summary>
          <ul className="list-disc pl-4 mt-1">{place.map((a, i) => <li key={i}>{a.text}</li>)}</ul>
          <p className="mt-1">Corrija em <Link className="underline" to="/smartroute/pdvs">PDVs / Clientes</Link>, ou o sistema aprende no primeiro check-in do motorista.</p>
        </details>
      )}
    </div>
  );
}

function Review({ route, review, pendingIds }: { route: BoardRoute; review: RouteReview; pendingIds: string[] }) {
  const move = useMoveStop();
  const tip = review.sugestao;
  const totals = (x: { km: number; minutos: number; atraso: number }) => `${Math.round(x.km)} km, ${length(x.minutos)}${x.atraso ? `, ${x.atraso} min de atraso` : ", sem atraso"}`;
  const names = new Map(route.stops.map((s) => [s.id, s.name]));
  const done = route.stops.filter((s) => s.status !== "pendente").map((s) => s.id);
  if (review.order_key !== pendingIds.join(",")) {
    return <p className="text-sm text-muted-foreground">A ordem mudou depois da última análise. Toque em <b>Analisar com IA</b> para refazer.</p>;
  }
  return (
    <div className="rounded-lg border p-3 text-sm space-y-2">
      <div className="font-semibold flex items-center gap-2"><Sparkles className="w-4 h-4 text-primary" /> {review.ia_erro ? "Conferência do cálculo" : "Análise da IA"}{review.nota != null && <Badge variant="secondary">Nota {review.nota}</Badge>}</div>
      {review.ia_erro && <p className="text-muted-foreground">A IA não respondeu agora ({review.ia_erro}). Abaixo, só a comparação por distância e horário.</p>}
      {review.resumo && <p>{review.resumo}</p>}
      {review.pontos.length > 0 && <ul className="list-disc pl-4">{review.pontos.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      {tip ? (
        <div className="rounded-md bg-muted p-3 space-y-2">
          <p><b>Agora:</b> {totals(review.atual)}<br /><b>Sugestão {tip.origem === "ia" ? "da IA" : "do cálculo"}:</b> {totals(tip)}</p>
          {tip.motivo && <p>{tip.motivo}</p>}
          <details>
            <summary className="cursor-pointer">Ver a ordem sugerida</summary>
            <ol className="list-decimal pl-5 mt-1">{tip.stop_ids.map((id) => <li key={id}>{names.get(id)}</li>)}</ol>
          </details>
          <Button size="sm" disabled={move.isPending} onClick={() => move.mutate({ id: route.id, stop_ids: [...done, ...tip.stop_ids], from_ai: true }, {
            onSuccess: () => toast.success("Ordem sugerida aplicada"), onError: fail,
          })}>Usar esta ordem</Button>
        </div>
      ) : <p className="text-emerald-700 dark:text-emerald-400">Não encontrei uma ordem melhor: {totals(review.atual)}.</p>}
      {review.aproximado && <p className="text-xs text-muted-foreground">Distâncias estimadas em linha reta: o serviço de mapas não respondeu.</p>}
    </div>
  );
}

function RouteMap({ routeId }: { routeId: string }) {
  const { data, isLoading } = useSRRouteGeometry(routeId, true);
  if (isLoading) return <p className="text-sm text-muted-foreground text-center py-8">Desenhando o caminho…</p>;
  if (!data?.points?.length) return <p className="text-sm text-muted-foreground text-center py-8">Nenhum cliente desta rota tem localização no mapa ainda.</p>;
  return (
    <div className="space-y-1 relative z-0">
      <RouteMapPreview points={data.points} legs={data.legs} />
      {data.missing_coords?.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">{data.missing_coords.length} cliente(s) sem localização não aparecem no mapa.</p>}
    </div>
  );
}

function HistoryDialog({ routeId, onClose }: { routeId: string | null; onClose: () => void }) {
  const { data = [], isLoading } = useRouteHistory(routeId);
  return (
    <Dialog open={!!routeId} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Quem mudou esta rota</DialogTitle><DialogDescription>Da mudança mais recente para a mais antiga.</DialogDescription></DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Carregando…</p> : !data.length ? <p className="text-sm text-muted-foreground">Nenhuma mudança registrada.</p> : (
          <ul className="space-y-3 text-sm">
            {data.map((h) => (
              <li key={h.id}>
                <div><b>{h.acao}</b>{h.detalhe && `: ${h.detalhe}`}</div>
                <div className="text-xs text-muted-foreground">{h.quem} · {new Date(h.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
