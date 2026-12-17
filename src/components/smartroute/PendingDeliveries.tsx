// O quadro único do que não foi entregue: cada linha pede uma decisão só, reentregar ou devolver
import { useState } from "react";
import { PackageX } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StopDetailBody } from "@/components/smartroute/StopDetailBody";
import { useSRStopSummary } from "@/hooks/use-smartroute-checklists";
import { useDecideRedelivery, useRedeliveries, type PendingDelivery } from "@/hooks/use-smartroute-redelivery";

const br = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const dayName = (d: string) => {
  const diff = Math.round((Date.parse(d) - Date.parse(today())) / 864e5);
  return diff === 1 ? "amanhã" : new Date(`${d}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "long", timeZone: "UTC" }).replace("-feira", "");
};

export function PendingDeliveries() {
  const { data } = useRedeliveries();
  if (!data?.items.length) return null;
  return (
    <Card className="border-amber-400">
      <CardContent className="p-4 space-y-3">
        <div>
          <h2 className="font-semibold flex items-center gap-2"><PackageX className="w-5 h-5 text-amber-600" /> Não entregues: o que fazer? <Badge>{data.items.length}</Badge></h2>
          <p className="text-sm text-muted-foreground">A reentrega entra sozinha na rota do mesmo motorista.</p>
        </div>
        <ul className="divide-y">{data.items.map((x) => <Row key={x.id} x={x} nextDay={data.next_day} />)}</ul>
      </CardContent>
    </Card>
  );
}

function Row({ x, nextDay }: { x: PendingDelivery; nextDay: string }) {
  const decide = useDecideRedelivery();
  const [other, setOther] = useState(false);
  const [date, setDate] = useState("");
  const [detail, setDetail] = useState(false);
  const { data, error } = useSRStopSummary(detail ? x.id : undefined);
  const go = (action: "reentregar" | "devolver", day?: string) => decide.mutate({ id: x.id, action, date: day }, {
    onSuccess: (r) => toast.success(action === "devolver" ? "Marcado como devolvido" : `Reentrega marcada para ${br(day!)}${r.waiting ? ". Entra na rota quando o romaneio do dia for importado, ou às 20h." : ", já na rota."}`),
    onError: (e: any) => { toast.error(e.message); },
  });
  return (
    <li className="py-3 space-y-2 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-sm">
          <div className="font-medium break-words">{x.name || "Cliente removido"}{x.city && <span className="font-normal text-muted-foreground"> · {x.city}</span>}</div>
          <div className="break-words"><b>{x.partial ? "Faltou parte" : "Não entregue"}</b>{x.reason && `: ${x.reason}`}</div>
          <div className="text-xs text-muted-foreground break-words">
            {x.missing} · {br(x.planned_date)}{x.driver_name && ` · ${x.driver_name}`}{x.order_number && ` · pedido ${x.order_number}`}
          </div>
          {x.attempt > 1 && <div className="text-xs font-medium text-red-700 dark:text-red-400">Já foi a {x.attempt}ª tentativa</div>}
        </div>
        <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setDetail(true)} aria-label={`Ver a entrega de ${x.name}`}>Ver</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={decide.isPending} onClick={() => go("reentregar", nextDay)}>Reentregar {dayName(nextDay)} ({br(nextDay)})</Button>
        {other ? (
          <span className="flex gap-2">
            <Input type="date" className="h-9 w-40" aria-label="Data da reentrega" min={today()} value={date} onChange={(e) => setDate(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!date || decide.isPending} onClick={() => go("reentregar", date)}>Marcar</Button>
          </span>
        ) : <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => setOther(true)}>Outro dia</Button>}
        <Button size="sm" variant="outline" disabled={decide.isPending}
          onClick={() => { if (confirm(`Devolver de vez o pedido de ${x.name}? Ele não será reentregue e passa para Devoluções e Trocas, até o depósito conferir.`)) go("devolver"); }}>Devolver</Button>
      </div>
      <Dialog open={detail} onOpenChange={setDetail}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Detalhes da entrega</DialogTitle></DialogHeader>
          <StopDetailBody detail={data} error={error} />
        </DialogContent>
      </Dialog>
    </li>
  );
}
