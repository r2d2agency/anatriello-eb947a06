import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { PainelRow, usePainel } from "@/hooks/use-carteira";

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);

function Rate({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">-</span>;
  return <span className={cn("font-medium", value >= 30 ? "text-green-600" : value >= 15 ? "text-amber-600" : "text-rose-600")}>{value}%</span>;
}

function Warn({ n }: { n: number }) {
  return <span className={cn(n > 0 ? "text-rose-600 font-medium" : "text-muted-foreground")}>{n}</span>;
}

interface Props {
  onOpenPerson: (userId: string | null) => void;
  carteira?: string;
}

/** Painel do gestor: como cada SDR e cada origem estão indo no período. */
export function CarteiraPainel({ onOpenPerson, carteira = "" }: Props) {
  const [days, setDays] = useState(7);
  const { data, isLoading } = usePainel(days, true, carteira);
  const t = data?.total;

  const kpis = t
    ? [
        { label: "Contatos feitos", value: t.contatos, hint: `${t.contatados} pessoas diferentes` },
        { label: "Taxa de resposta", value: pct(t.responderam, t.contatados), suffix: "%", hint: `${t.responderam} responderam` },
        { label: "Viraram negociação", value: t.convertidos, hint: `${pct(t.convertidos, t.contatados) ?? 0}% dos contatados` },
        { label: "Esperando retorno", value: t.aguardando, hint: "responderam e ninguém voltou", warn: t.aguardando > 0 },
        { label: "Atrasados agora", value: t.atrasados, hint: `${t.sem_proximo} sem próximo passo`, warn: t.atrasados > 0 },
      ]
    : [];

  const table = (rows: PainelRow[], firstCol: string, clickable: boolean) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{firstCol}</TableHead>
          <TableHead className="text-right">Na carteira</TableHead>
          <TableHead className="text-right">Em cadência</TableHead>
          <TableHead className="text-right">Contatos</TableHead>
          <TableHead className="text-right">Resposta</TableHead>
          <TableHead className="text-right">Negociações</TableHead>
          <TableHead className="text-right">Sem interesse</TableHead>
          <TableHead className="text-right">Esperando retorno</TableHead>
          <TableHead className="text-right">Atrasados</TableHead>
          <TableHead className="text-right">Sem próximo passo</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow
            key={r.key || "none"}
            className={cn(clickable && "cursor-pointer")}
            onClick={clickable ? () => onOpenPerson(r.key) : undefined}
          >
            <TableCell className="font-medium">{r.label}</TableCell>
            <TableCell className="text-right">{r.ativos}</TableCell>
            <TableCell className="text-right">{r.em_cadencia}</TableCell>
            <TableCell className="text-right">{r.contatos}</TableCell>
            <TableCell className="text-right"><Rate value={pct(r.responderam, r.contatados)} /></TableCell>
            <TableCell className="text-right">{r.convertidos}</TableCell>
            <TableCell className="text-right">{r.sem_interesse}</TableCell>
            <TableCell className="text-right"><Warn n={r.aguardando} /></TableCell>
            <TableCell className="text-right"><Warn n={r.atrasados} /></TableCell>
            <TableCell className="text-right"><Warn n={r.sem_proximo} /></TableCell>
          </TableRow>
        ))}
        {rows.length === 0 && (
          <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground py-6">Sem dados no período</TableCell></TableRow>
        )}
      </TableBody>
    </Table>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">Período</span>
        <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Últimos 7 dias</SelectItem>
            <SelectItem value="15">Últimos 15 dias</SelectItem>
            <SelectItem value="30">Últimos 30 dias</SelectItem>
            <SelectItem value="90">Últimos 90 dias</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">"Na carteira", "esperando", "atrasados" e "sem próximo passo" são de agora.</span>
      </div>

      {isLoading || !data ? (
        <p className="text-sm text-muted-foreground py-10 text-center">Carregando...</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {kpis.map((k) => (
              <Card key={k.label}>
                <CardContent className="p-3">
                  <p className="text-sm text-muted-foreground">{k.label}</p>
                  <p className={cn("text-2xl font-bold", k.warn && "text-rose-600")}>
                    {k.value === null ? "-" : `${k.value}${k.suffix || ""}`}
                  </p>
                  <p className="text-xs text-muted-foreground">{k.hint}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Por responsável</CardTitle></CardHeader>
            <CardContent className="p-0 overflow-x-auto">{table(data.by_user, "Responsável", true)}</CardContent>
          </Card>
          <p className="text-xs text-muted-foreground -mt-2">Clique numa pessoa para ver o dia dela.</p>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Por origem da lista</CardTitle></CardHeader>
            <CardContent className="p-0 overflow-x-auto">{table(data.by_source, "Origem", false)}</CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
