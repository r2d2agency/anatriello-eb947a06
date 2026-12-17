// Devoluções e trocas: cada caso mostra só o que ainda falta e fecha sozinho quando não falta nada
import { useDeferredValue, useState } from "react";
import { CheckCircle2, Circle, Repeat2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/layout/MainLayout";
import { ScreenInfo } from "@/components/smartroute/ScreenInfo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useReturnPhotos, useReturnStep, useReturns, type ReturnAction, type ReturnCase } from "@/hooks/use-smartroute-returns";

const br = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
const when = (d: string) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

const needs = {
  deposito: (x: ReturnCase) => x.needs_receipt && !x.received_at,
  produto: (x: ReturnCase) => x.kind === "troca" && !x.replaced && !x.replacement_date,
  desconto: (x: ReturnCase) => x.finance === null || x.finance === "pendente",
};
const FILTERS = [["todos", "Tudo"], ["deposito", "Conferir no depósito"], ["produto", "Marcar produto novo"], ["desconto", "Ver desconto"]] as const;

export default function SmartRouteDevolucoes() {
  const [closed, setClosed] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("todos");
  const { data, isLoading, error } = useReturns(closed, useDeferredValue(search.trim()));
  const all = data?.items || [];
  const list = closed || filter === "todos" ? all : all.filter(needs[filter]);

  return (
    <MainLayout>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><RotateCcw className="w-6 h-6" /> Devoluções e Trocas <ScreenInfo /></h1>
          <p className="text-sm text-muted-foreground">Cada caso fica aberto até resolver tudo o que falta.</p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <Tabs value={closed ? "1" : "0"} onValueChange={(v) => setClosed(v === "1")}>
            <TabsList><TabsTrigger value="0">Em aberto</TabsTrigger><TabsTrigger value="1">Resolvidos</TabsTrigger></TabsList>
          </Tabs>
          <Input className="w-full sm:w-80" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Cliente, produto, motorista ou motivo" aria-label="Buscar" />
        </div>
        {!closed && all.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {FILTERS.map(([key, label]) => (
              <Button key={key} size="sm" variant={filter === key ? "default" : "outline"} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label} ({key === "todos" ? all.length : all.filter(needs[key]).length})
              </Button>
            ))}
          </div>
        )}
        {isLoading && <p className="text-sm text-muted-foreground py-8 text-center">Carregando…</p>}
        {error && <p className="text-destructive py-8 text-center">{(error as Error).message}</p>}
        {data && !list.length && (
          <Card><CardContent className="py-12 text-center text-muted-foreground">{search || (filter !== "todos" && !closed) ? "Nenhum caso encontrado." : closed ? "Nenhum caso resolvido ainda." : "Nada em aberto."}</CardContent></Card>
        )}
        {list.map((x) => <CaseCard key={x.id} x={x} nextDay={data!.next_day} />)}
      </div>
    </MainLayout>
  );
}

function Step({ done, title, children }: { done: boolean; title: string; children?: React.ReactNode }) {
  return (
    <li className="flex gap-2 text-sm">
      {done ? <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" aria-label="Feito" /> : <Circle className="w-5 h-5 shrink-0 text-amber-600" aria-label="Falta" />}
      <div className="min-w-0 flex-1 space-y-2"><div className={done ? "text-muted-foreground" : "font-medium"}>{title}</div>{children}</div>
    </li>
  );
}

const depositTitle = (x: ReturnCase) => !x.needs_receipt ? "Sem produto para conferir"
  : !x.received_at ? "O produto chegou ao depósito?"
    : `Conferido por ${x.received_by}: ${x.destination === "estoque" ? "voltou ao estoque" : "descarte"}`;
const replacementTitle = (x: ReturnCase) => x.replaced_now ? "Produto novo já ficou com o cliente"
  : x.replaced ? "Produto novo entregue"
    : !x.replacement_date ? "Quando levar o produto novo?"
      : ["nao_entregue", "concluida"].includes(x.replacement_status || "") ? "Produto novo não foi entregue: decida em Rotas do Dia"
        : `Produto novo marcado para ${br(x.replacement_route_date || x.replacement_date)}, ${x.replacement_route_date ? "já na rota" : "espera a rota do dia"}`;
const financeTitle = (x: ReturnCase) => x.finance === null ? "O cliente precisa de desconto ou crédito?"
  : x.finance === "pendente" ? "Fazer o desconto ou crédito" : x.finance === "feito" ? "Desconto ou crédito feito" : "Sem desconto";

function CaseCard({ x, nextDay }: { x: ReturnCase; nextDay: string }) {
  const step = useReturnStep();
  const [ask, setAsk] = useState<{ action: ReturnAction; title: string; required: boolean } | null>(null);
  const [note, setNote] = useState("");
  const [date, setDate] = useState<string | null>(null);
  const [detail, setDetail] = useState(false);
  const photos = useReturnPhotos(detail && x.photos ? x.id : undefined);
  const go = (action: ReturnAction, extra: object = {}, ok = "Registrado") => step.mutate({ id: x.id, action, ...extra }, {
    onSuccess: () => { toast.success(ok); setAsk(null); setNote(""); setDate(null); }, onError: (e: any) => { toast.error(e.message); },
  });
  const busy = step.isPending;
  const exchange = x.kind === "troca";
  const open = !x.closed_at;
  const late = open && x.days_open >= 3;

  return (
    <Card className={late ? "border-amber-400" : ""}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={exchange ? "default" : "secondary"}>{exchange ? <Repeat2 className="w-3 h-3 mr-1" /> : <RotateCcw className="w-3 h-3 mr-1" />}{exchange ? "Troca" : "Devolução"}</Badge>
              <b className="break-words">{x.name || "Sem cliente"}</b>{x.city && <span className="text-muted-foreground">{x.city}</span>}
            </div>
            <div className="mt-1 break-words"><b>{x.reason}</b>{x.items.length > 0 && `: ${x.items.map((i) => `${i.qty ?? i.quantidade} ${i.unit || "×"} ${i.description || i.descricao}`).join("; ")}`}</div>
            {x.note && <div className="break-words">{x.note}</div>}
            <div className="text-xs text-muted-foreground">
              {[when(x.created_at), x.driver_name].filter(Boolean).join(" · ")}
              {late && <b className="text-amber-700 dark:text-amber-400"> · aberto há {x.days_open} dias</b>}
            </div>
          </div>
          <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setDetail(true)} aria-label={`Ver detalhes de ${x.name || "registro"}`}>Ver{x.photos > 0 && " foto"}</Button>
        </div>

        {open ? (
          <ul className="space-y-3 border-t pt-3">
            <Step done={!needs.deposito(x)} title={depositTitle(x)}>
              {needs.deposito(x) && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy} onClick={() => go("receber", { destination: "descarte" }, "Conferido: descarte")}>Chegou, descartar</Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => go("receber", { destination: "estoque" }, "Conferido: voltou ao estoque")}>Chegou, volta ao estoque</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsk({ action: "nao_chegou", title: "O produto não chegou. O que aconteceu?", required: true })}>Não chegou</Button>
                </div>
              )}
            </Step>
            {exchange && (
              <Step done={x.replaced} title={replacementTitle(x)}>
                {needs.produto(x) && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => go("produto_novo", { date: nextDay }, `Marcado para ${br(nextDay)}`)}>Levar em {br(nextDay)}</Button>
                    {date === null ? <Button size="sm" variant="outline" onClick={() => setDate("")}>Outro dia</Button> : (
                      <span className="flex gap-2">
                        <Input type="date" className="h-9 w-40" aria-label="Data da entrega" min={today()} value={date} onChange={(e) => setDate(e.target.value)} />
                        <Button size="sm" variant="outline" disabled={!date || busy} onClick={() => go("produto_novo", { date }, `Marcado para ${br(date)}`)}>Marcar</Button>
                      </span>
                    )}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsk({ action: "sem_troca", title: "Não vai mais trocar? O caso vira devolução.", required: false })}>Não vai trocar</Button>
                  </div>
                )}
              </Step>
            )}
            {!exchange && (
              <Step done={!needs.desconto(x)} title={financeTitle(x)}>
                {x.finance === null && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => go("financeiro", { needed: true }, "Fica aberto até o desconto ser feito")}>Sim, precisa</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => go("financeiro", { needed: false })}>Não precisa</Button>
                  </div>
                )}
                {x.finance === "pendente" && <Button size="sm" disabled={busy} onClick={() => setAsk({ action: "financeiro_feito", title: "Desconto ou crédito feito", required: false })}>Já foi feito</Button>}
              </Step>
            )}
          </ul>
        ) : <p className="text-sm text-emerald-700 dark:text-emerald-400 flex items-center gap-1"><CheckCircle2 className="w-4 h-4" /> Resolvido em {when(x.closed_at!)}</p>}
      </CardContent>

      <Dialog open={!!ask} onOpenChange={(o) => { if (!o) setAsk(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{ask?.title}</DialogTitle></DialogHeader>
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Anotação"
            placeholder={ask?.action === "financeiro_feito" ? "Valor, número da nota ou do boleto (opcional)" : ask?.required ? "Escreva aqui*" : "Observação (opcional)"} />
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setAsk(null)}>Voltar</Button>
            <Button disabled={busy || (ask?.required && !note.trim())} onClick={() => go(ask!.action, { note })}>Confirmar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={detail} onOpenChange={setDetail}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{x.name || "Registro"}</DialogTitle></DialogHeader>
          {photos.data?.map((p, i) => <img key={i} src={p} alt={`Foto ${i + 1} do produto`} className="rounded border max-h-96 mx-auto" />)}
          <ol className="text-sm space-y-2">
            {x.history.map((h, i) => (
              <li key={i} className="border-l-2 pl-3"><div>{h.acao}{h.detalhe && `: ${h.detalhe}`}</div><div className="text-xs text-muted-foreground">{when(h.at)} · {h.quem}</div></li>
            ))}
          </ol>
          <DialogFooter className="gap-2">
            {!open && <Button variant="outline" disabled={busy} onClick={() => { if (confirm("Reabrir este caso? Os passos voltam para o começo.")) go("reabrir", {}, "Caso reaberto"); }}>Reabrir</Button>}
            <Button variant="outline" onClick={() => { setDetail(false); setAsk({ action: "anotar", title: "Anotar neste caso", required: true }); }}>Anotar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
