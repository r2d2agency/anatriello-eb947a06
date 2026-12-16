// Ponto, avarias e devoluções registrados pelo app do motorista
import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDriverRecords } from "@/hooks/use-smartroute-occurrences";

const PUNCH: Record<string, string> = { entrada: "Entrada", pausa: "Pausa", retorno: "Retorno", saida: "Saída" };
const when = (d: string) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const Photos = ({ list }: { list: string[] }) => list?.length ? (
  <div className="flex flex-wrap gap-2 mt-2">
    {list.map((p, i) => <a key={i} href={p} target="_blank" rel="noreferrer"><img src={p} alt={`Foto ${i + 1}`} className="w-16 h-16 object-cover rounded border" /></a>)}
  </div>
) : null;

const Empty = () => <p className="text-sm text-muted-foreground text-center py-6">Nada registrado no período.</p>;

export function DriverRecords() {
  const [days, setDays] = useState(7);
  const { data, isLoading, error } = useDriverRecords(days);
  if (error) return <p className="text-sm text-red-700 p-4">{(error as Error).message}</p>;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground p-4">Carregando…</p>;

  return (
    <div className="space-y-4">
      <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
        <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="1">Hoje</SelectItem><SelectItem value="7">Últimos 7 dias</SelectItem><SelectItem value="30">Últimos 30 dias</SelectItem>
        </SelectContent>
      </Select>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle className="text-base">Avarias ({data.damages.length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 max-h-[600px] overflow-y-auto">
            {!data.damages.length && <Empty />}
            {data.damages.map((d: any) => (
              <div key={d.id} className="border rounded p-3 text-sm">
                <div className="flex justify-between gap-2"><b>{d.damage_type}</b><Badge variant="outline" className="capitalize">{d.severity}</Badge></div>
                <div className="text-xs text-muted-foreground">{[d.driver_name, when(d.at), d.route_code].filter(Boolean).join(" · ")}</div>
                {d.description && <div className="text-xs mt-1">{d.description}</div>}
                <Photos list={d.photos} />
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Devoluções ({data.returns.length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 max-h-[600px] overflow-y-auto">
            {!data.returns.length && <Empty />}
            {data.returns.map((d: any) => (
              <div key={d.id} className="border rounded p-3 text-sm">
                <b>{d.reason}</b>
                <div className="text-xs text-muted-foreground">{[d.driver_name, when(d.at), d.pdv_name, d.route_code].filter(Boolean).join(" · ")}</div>
                {(d.items || []).map((it: any, i: number) => <div key={i} className="text-xs mt-1">{it.quantidade} × {it.descricao}</div>)}
                <Photos list={d.photos} />
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Ponto ({data.timeclock.length})</CardTitle></CardHeader>
          <CardContent className="space-y-1 max-h-[600px] overflow-y-auto">
            {!data.timeclock.length && <Empty />}
            {data.timeclock.map((d: any) => (
              <div key={d.id} className="flex justify-between gap-2 border-b py-2 text-sm">
                <span>{d.driver_name}</span><span className="text-muted-foreground text-xs">{PUNCH[d.kind] || d.kind} · {when(d.at)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
