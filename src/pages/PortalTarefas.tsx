import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { SocialPortal } from "@/components/social/SocialPortal";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { api, API_URL } from "@/lib/api";
import { toast } from "sonner";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { TaskTypeBadge } from "@/components/tasks/TaskTypeManager";
import {
  AlertTriangle, Bell, CalendarDays, CheckCircle2, Clock, FileText, Loader2, MessageSquare, Paperclip,
  Plus, Search, Send, ThumbsUp, User, X,
} from "lucide-react";

type Column = { id: string; name: string; color: string; position: number; is_done_column: boolean };
type Approval = "pending" | "approved" | "changes_requested" | null;
type PortalCard = {
  id: string; column_id: string; title: string; type_id: string | null; type_name: string | null; type_color: string | null; description: string | null; priority: string;
  due_date: string | null; status: string; completed_at: string | null; client_requested: boolean;
  requester_name: string | null; requester_department: string | null; created_at: string; updated_at: string;
  checklist_total: number; checklist_done: number; attachment_count: number; comment_count: number;
  client_event_at: string | null; client_event: string | null; responsible: string | null;
  approval_status: Approval; approval_note: string | null; approval_requested_at: string | null; approval_answered_at: string | null;
};
type PortalData = {
  board: { name: string; client_name: string | null; logo_url: string | null; welcome: string | null; team_name: string | null; social_enabled?: boolean; social_pending?: number };
  columns: Column[];
  cards: PortalCard[];
  types: TaskTypeOption[];
};
type TaskTypeOption = { id: string; name: string; color: string };
type Attachment = { id: string; file_url: string; file_name: string | null; file_type: string | null; from_client: boolean; created_at: string };
type Comment = { id: string; content: string; created_at: string; from_client: boolean; author: string };
type CardDetail = PortalCard & { comments: Comment[]; attachments: Attachment[] };
type Uploaded = { url: string; filename: string; mimetype: string; size: number };

const NAME_KEY = "portal-tarefas:nome";
const ACCEPT = "image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip";
const DAY = 86400e3;
const fullUrl = (u: string) => (/^(https?:\/\/|data:|blob:)/.test(u) ? u : `${API_URL}${u}`);
const when = (d: string | null) => (d ? new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "");
const shortDay = (d: string | null) => (d ? new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "");

type Period = "todos" | "7" | "30" | "90" | "mes" | "custom";
type Situation = "todos" | "abertos" | "concluidos" | "aprovacao" | "novidades" | "atrasados";

/** Cards que o cliente já abriu, para marcar o que é novidade */
function useSeen(token: string) {
  const key = `portal-tarefas:visto:${token}`;
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; }
  });
  const markSeen = useCallback((id: string) => {
    setSeen((prev) => {
      const next = { ...prev, [id]: Date.now() };
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  }, [key]);
  // Sem registro de visita, conta como novidade o que aconteceu nos últimos 7 dias
  const isNew = useCallback((c: PortalCard) => {
    if (!c.client_event_at) return false;
    const base = seen[c.id] ?? Date.now() - 7 * DAY;
    return new Date(c.client_event_at).getTime() > base;
  }, [seen]);
  return { isNew, markSeen };
}

async function uploadFiles(token: string, files: File[]): Promise<Uploaded[]> {
  if (!files.length) return [];
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f));
  const res = await fetch(`${API_URL}/api/task-portal/${token}/upload`, { method: "POST", body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Erro ao enviar arquivos");
  return data.items;
}

function FilePicker({ files, setFiles }: { files: File[]; setFiles: (f: File[]) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      <input
        ref={ref} type="file" multiple accept={ACCEPT} className="hidden"
        onChange={(e) => { setFiles([...files, ...Array.from(e.target.files || [])].slice(0, 10)); e.target.value = ""; }}
      />
      <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()} disabled={files.length >= 10}>
        <Paperclip className="h-4 w-4 mr-2" />Anexar fotos, vídeos ou arquivos
      </Button>
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-1 text-xs max-w-full">
              <span className="truncate max-w-[180px]">{f.name}</span>
              <button type="button" aria-label={`Remover ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function AttachmentView({ a }: { a: Attachment }) {
  const url = fullUrl(a.file_url);
  const type = a.file_type || "";
  if (type.startsWith("image/")) {
    return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={a.file_name || ""} className="h-28 w-28 rounded-md border object-cover" /></a>;
  }
  if (type.startsWith("video/")) {
    return <video src={url} controls className="h-28 max-w-[220px] rounded-md border bg-black" />;
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className="flex h-28 w-28 flex-col items-center justify-center gap-1 rounded-md border p-2 text-center text-xs hover:bg-muted">
      <FileText className="h-6 w-6 text-muted-foreground" />
      <span className="line-clamp-2 break-all">{a.file_name || "arquivo"}</span>
    </a>
  );
}

function ApprovalBadge({ status }: { status: Approval }) {
  if (!status) return null;
  const cfg = {
    pending: ["Aguardando sua aprovação", "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"],
    approved: ["Aprovado", "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"],
    changes_requested: ["Ajuste pedido", "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"],
  }[status];
  return <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold", cfg[1])}>{cfg[0]}</span>;
}

function Stat({ label, value, tone, onClick, active }: { label: string; value: string | number; tone?: string; onClick?: () => void; active?: boolean }) {
  return (
    <button
      type="button" onClick={onClick} disabled={!onClick}
      className={cn("rounded-lg border bg-background p-3 text-left transition", onClick && "hover:border-primary/50", active && "border-primary ring-1 ring-primary")}
    >
      <p className={cn("text-2xl font-bold leading-none", tone)}>{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
    </button>
  );
}

export default function PortalTarefas() {
  const { token = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const view = params.get("aba") === "social" ? "social" : "pedidos";
  const setView = (v: "social" | "pedidos") => setParams(v === "social" ? { aba: "social" } : {}, { replace: true });
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["portal-tarefas", token],
    queryFn: () => api<PortalData>(`/api/task-portal/${token}`, { auth: false }),
    refetchInterval: 30000,
    retry: false,
  });
  const { isNew, markSeen } = useSeen(token);
  const [openCard, setOpenCard] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [period, setPeriod] = useState<Period>("todos");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [situation, setSituation] = useState<Situation>("todos");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("todos");

  const doneCols = useMemo(() => new Set((data?.columns || []).filter((c) => c.is_done_column).map((c) => c.id)), [data]);
  const isDone = useCallback((c: PortalCard) => doneCols.has(c.column_id), [doneCols]);
  const isLate = useCallback((c: PortalCard) => !!c.due_date && !isDone(c) && new Date(c.due_date).getTime() < Date.now(), [isDone]);

  // Período (pela data do pedido)
  const inPeriod = useMemo(() => {
    const now = new Date();
    let start = 0;
    let end = Infinity;
    if (period === "7" || period === "30" || period === "90") start = now.getTime() - Number(period) * DAY;
    if (period === "mes") start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    if (period === "custom") {
      if (from) start = new Date(`${from}T00:00:00`).getTime();
      if (to) end = new Date(`${to}T23:59:59`).getTime();
    }
    return (data?.cards || []).filter((c) => {
      const t = new Date(c.created_at).getTime();
      return t >= start && t <= end;
    });
  }, [data, period, from, to]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return inPeriod.filter((c) => {
      if (term && !`${c.title} ${c.description || ""} ${c.requester_name || ""}`.toLowerCase().includes(term)) return false;
      if (typeFilter !== "todos" && c.type_id !== typeFilter) return false;
      switch (situation) {
        case "abertos": return !isDone(c);
        case "concluidos": return isDone(c);
        case "aprovacao": return c.approval_status === "pending";
        case "novidades": return isNew(c);
        case "atrasados": return isLate(c);
        default: return true;
      }
    });
  }, [inPeriod, search, situation, typeFilter, isDone, isNew, isLate]);

  const stats = useMemo(() => {
    const done = inPeriod.filter(isDone);
    const times = done.filter((c) => c.completed_at).map((c) => new Date(c.completed_at!).getTime() - new Date(c.created_at).getTime());
    const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length / DAY : null;
    return {
      total: inPeriod.length,
      open: inPeriod.length - done.length,
      done: done.length,
      late: inPeriod.filter(isLate).length,
      approval: (data?.cards || []).filter((c) => c.approval_status === "pending").length,
      news: (data?.cards || []).filter(isNew).length,
      avg: avg === null ? "—" : avg < 1 ? "< 1 dia" : `${avg.toFixed(avg < 10 ? 1 : 0).replace(".", ",")} dias`,
    };
  }, [inPeriod, data, isDone, isLate, isNew]);

  const byColumn = useMemo(() => {
    const m: Record<string, PortalCard[]> = {};
    for (const c of visible) (m[c.column_id] ||= []).push(c);
    return m;
  }, [visible]);

  const title = data?.board.client_name || data?.board.name || "Seus pedidos";
  const socialPending = data?.board.social_enabled ? data.board.social_pending || 0 : 0;
  const alerts = stats.approval + stats.news + socialPending;
  useEffect(() => { document.title = `${alerts ? `(${alerts}) ` : ""}${title} · Pedidos`; }, [title, alerts]);

  const open = (id: string) => { setOpenCard(id); markSeen(id); };
  const toggleSituation = (s: Situation) => setSituation((cur) => (cur === s ? "todos" : s));

  if (isLoading) {
    return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }
  if (error || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-center">
        <div>
          <p className="text-lg font-semibold">Link inválido ou desativado</p>
          <p className="text-sm text-muted-foreground">Peça um link novo para quem te atende.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-muted/30">
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-7xl flex-wrap items-start justify-between gap-4 px-4 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {data.board.logo_url && (
              <img src={fullUrl(data.board.logo_url)} alt={title} className="h-14 w-14 shrink-0 rounded-lg border bg-white object-contain p-1" />
            )}
            <div className="min-w-0">
              <h1 className="truncate text-xl font-bold">{title}</h1>
              {data.board.welcome && <p className="mt-0.5 max-w-2xl whitespace-pre-wrap text-sm text-muted-foreground">{data.board.welcome}</p>}
              {data.board.team_name && (
                <p className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground"><User className="h-3 w-3" />Atendimento: {data.board.team_name}</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            {view === "pedidos" && <Button onClick={() => setNewOpen(true)}><Plus className="h-4 w-4 mr-2" />Nova solicitação</Button>}
          </div>
        </div>
        {data.board.social_enabled && (
          <nav className="mx-auto flex max-w-7xl gap-1 px-4" aria-label="Seções">
            {([["pedidos", "Pedidos", 0], ["social", "Social Mídia", socialPending]] as const).map(([v, label, n]) => (
              <button key={v} type="button" onClick={() => setView(v)}
                className={cn("-mb-px inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium",
                  view === v ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {label}
                {n > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">{n}</span>}
              </button>
            ))}
          </nav>
        )}
      </header>

      {view === "social" && data.board.social_enabled ? (
        <main className="px-2 py-6 sm:px-4">
          <SocialPortal token={token} onChanged={() => qc.invalidateQueries({ queryKey: ["portal-tarefas", token] })} />
        </main>
      ) : (
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-4">
        {socialPending > 0 && (
          <button type="button" onClick={() => setView("social")}
            className="inline-flex items-center gap-2 rounded-lg border border-pink-300 bg-pink-50 px-3 py-2 text-sm font-medium text-pink-900 hover:bg-pink-100 dark:border-pink-800 dark:bg-pink-950/40 dark:text-pink-200">
            <ThumbsUp className="h-4 w-4" />
            {socialPending} {socialPending === 1 ? "post aguarda" : "posts aguardam"} sua aprovação no Social Mídia
          </button>
        )}
        {(stats.approval > 0 || stats.news > 0) && (
          <div className="flex flex-wrap gap-2">
            {stats.approval > 0 && (
              <button type="button" onClick={() => setSituation("aprovacao")}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <ThumbsUp className="h-4 w-4" />
                {stats.approval} {stats.approval === 1 ? "pedido aguarda" : "pedidos aguardam"} sua aprovação
              </button>
            )}
            {stats.news > 0 && (
              <button type="button" onClick={() => setSituation("novidades")}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-900 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
                <Bell className="h-4 w-4" />
                {stats.news} {stats.news === 1 ? "pedido com novidade" : "pedidos com novidade"}
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar pedido" className="pl-8" />
          </div>
          <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
            <SelectTrigger className="w-[170px]" aria-label="Período"><CalendarDays className="h-4 w-4 mr-1" /><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todo o período</SelectItem>
              <SelectItem value="7">Últimos 7 dias</SelectItem>
              <SelectItem value="30">Últimos 30 dias</SelectItem>
              <SelectItem value="90">Últimos 90 dias</SelectItem>
              <SelectItem value="mes">Este mês</SelectItem>
              <SelectItem value="custom">Escolher datas</SelectItem>
            </SelectContent>
          </Select>
          {period === "custom" && (
            <>
              <div className="space-y-1">
                <Label htmlFor="pt-from" className="text-xs">De</Label>
                <Input id="pt-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-[150px]" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pt-to" className="text-xs">Até</Label>
                <Input id="pt-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-[150px]" />
              </div>
            </>
          )}
          {data.types?.length > 0 && (
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-[160px]" aria-label="Tipo"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos os tipos</SelectItem>
                {data.types.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />{t.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={situation} onValueChange={(v) => setSituation(v as Situation)}>
            <SelectTrigger className="w-[190px]" aria-label="Situação"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todas as situações</SelectItem>
              <SelectItem value="abertos">Em aberto</SelectItem>
              <SelectItem value="concluidos">Concluídos</SelectItem>
              <SelectItem value="aprovacao">Aguardando aprovação</SelectItem>
              <SelectItem value="novidades">Com novidade</SelectItem>
              <SelectItem value="atrasados">Atrasados</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Pedidos no período" value={stats.total} onClick={() => setSituation("todos")} active={situation === "todos"} />
          <Stat label="Em aberto" value={stats.open} tone="text-blue-600" onClick={() => toggleSituation("abertos")} active={situation === "abertos"} />
          <Stat label="Concluídos" value={stats.done} tone="text-emerald-600" onClick={() => toggleSituation("concluidos")} active={situation === "concluidos"} />
          <Stat label="Atrasados" value={stats.late} tone={stats.late ? "text-red-600" : undefined} onClick={() => toggleSituation("atrasados")} active={situation === "atrasados"} />
          <Stat label="Aguardando você" value={stats.approval} tone={stats.approval ? "text-amber-600" : undefined} onClick={() => toggleSituation("aprovacao")} active={situation === "aprovacao"} />
          <Stat label="Tempo médio de entrega" value={stats.avg} />
        </div>

        {data.columns.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">Este quadro ainda não está pronto.</p>
        ) : (
          <div className="flex snap-x gap-3 overflow-x-auto pb-4">
            {data.columns.map((col) => {
              const list = byColumn[col.id] || [];
              return (
                <section key={col.id} className="flex w-[85vw] max-w-[300px] shrink-0 snap-start flex-col rounded-lg border bg-muted/50 sm:w-[280px]">
                  <div className="flex items-center gap-2 border-b p-3" style={{ borderTop: `4px solid ${col.color}`, borderRadius: "8px 8px 0 0" }}>
                    <h2 className="truncate text-sm font-semibold">{col.name}</h2>
                    <Badge variant="secondary" className="text-xs">{list.length}</Badge>
                    {col.is_done_column && <CheckCircle2 className="ml-auto h-4 w-4 text-emerald-600" />}
                  </div>
                  <div className="space-y-2 p-2">
                    {list.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">Nada aqui</p>}
                    {list.map((c) => {
                      const fresh = isNew(c);
                      const late = isLate(c);
                      return (
                        <button
                          key={c.id} type="button" onClick={() => open(c.id)}
                          className={cn("w-full rounded-md border bg-background p-3 text-left shadow-sm transition hover:border-primary/50",
                            c.approval_status === "pending" && "border-amber-400", fresh && "ring-1 ring-blue-400")}
                        >
                          {(fresh || c.approval_status || c.type_name) && (
                            <div className="mb-1.5 flex flex-wrap items-center gap-1">
                              <TaskTypeBadge name={c.type_name} color={c.type_color} />
                              {fresh && <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-800 dark:bg-blue-900/40 dark:text-blue-300"><span className="h-1.5 w-1.5 rounded-full bg-blue-600" />Novidade</span>}
                              <ApprovalBadge status={c.approval_status} />
                            </div>
                          )}
                          <p className={cn("text-sm font-medium", isDone(c) && "text-muted-foreground")}>{c.title}</p>
                          {fresh && c.client_event && <p className="mt-0.5 text-xs text-blue-700 dark:text-blue-300">{c.client_event}</p>}
                          <p className="mt-1 text-xs text-muted-foreground">
                            Pedido em {shortDay(c.created_at)}{c.requester_name ? ` por ${c.requester_name}` : ""}{c.requester_department ? ` · ${c.requester_department}` : ""}
                          </p>
                          {c.checklist_total > 0 && (
                            <div className="mt-2">
                              <div className="h-1.5 rounded-full bg-muted">
                                <div className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.round((c.checklist_done / c.checklist_total) * 100)}%` }} />
                              </div>
                              <p className="mt-1 text-[11px] text-muted-foreground">{c.checklist_done} de {c.checklist_total} etapas feitas</p>
                            </div>
                          )}
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                            {c.due_date && (
                              <span className={cn("inline-flex items-center gap-1", late && "font-semibold text-red-600")}>
                                {late ? <AlertTriangle className="h-3 w-3" /> : <CalendarDays className="h-3 w-3" />}
                                {late ? "Atrasado · " : "Prazo "}{shortDay(c.due_date)}
                              </span>
                            )}
                            {isDone(c) && c.completed_at && <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="h-3 w-3" />Entregue {shortDay(c.completed_at)}</span>}
                            {c.responsible && <span className="inline-flex items-center gap-1"><User className="h-3 w-3" />{c.responsible}</span>}
                            {c.comment_count > 0 && <span className="inline-flex items-center gap-1"><MessageSquare className="h-3 w-3" />{c.comment_count}</span>}
                            {c.attachment_count > 0 && <span className="inline-flex items-center gap-1"><Paperclip className="h-3 w-3" />{c.attachment_count}</span>}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </main>
      )}

      <NewRequestDialog token={token} types={data.types || []} open={newOpen} onOpenChange={setNewOpen} onDone={() => qc.invalidateQueries({ queryKey: ["portal-tarefas", token] })} />
      <CardDialog token={token} cardId={openCard} columns={data.columns} onClose={() => setOpenCard(null)}
        onChanged={() => qc.invalidateQueries({ queryKey: ["portal-tarefas", token] })} />
    </div>
  );
}

function NewRequestDialog({ token, types, open, onOpenChange, onDone }: {
  token: string; types: TaskTypeOption[]; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void;
}) {
  const [typeId, setTypeId] = useState("");
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) || "");
  const [department, setDepartment] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);

  const submit = async () => {
    setSending(true);
    try {
      const attachments = await uploadFiles(token, files);
      await api(`/api/task-portal/${token}/requests`, {
        method: "POST", auth: false,
        body: { requester_name: name, department, title, description, attachments, type_id: typeId || undefined },
      });
      localStorage.setItem(NAME_KEY, name.trim());
      toast.success("Pedido enviado! Você acompanha o andamento por aqui.");
      setTitle(""); setDescription(""); setFiles([]); setTypeId("");
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao enviar");
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Nova solicitação</DialogTitle>
          <DialogDescription>Conte o que precisa. Pode mandar prints, fotos, vídeos e arquivos.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 min-w-0">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="pt-name">Seu nome *</Label>
              <Input id="pt-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pt-dept">Setor</Label>
              <Input id="pt-dept" value={department} onChange={(e) => setDepartment(e.target.value)} maxLength={120} placeholder="Opcional" />
            </div>
          </div>
          {types.length > 0 && (
            <div className="space-y-2">
              <Label>Tipo do pedido</Label>
              <div className="flex flex-wrap gap-2">
                {types.map((t) => (
                  <button
                    key={t.id} type="button" onClick={() => setTypeId(typeId === t.id ? "" : t.id)}
                    aria-pressed={typeId === t.id}
                    className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition",
                      typeId === t.id ? "text-white" : "hover:bg-muted")}
                    style={typeId === t.id ? { backgroundColor: t.color, borderColor: t.color } : undefined}
                  >
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: typeId === t.id ? "white" : t.color }} />{t.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="pt-title">O que você precisa? *</Label>
            <Input id="pt-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} placeholder="Ex: Trocar o banner da página inicial" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pt-desc">Detalhes</Label>
            <Textarea id="pt-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={5} placeholder="Explique com suas palavras: onde, como e para quando." />
          </div>
          <FilePicker files={files} setFiles={setFiles} />
          <Button className="w-full" onClick={submit} disabled={sending || !name.trim() || !title.trim()}>
            {sending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
            {sending ? "Enviando..." : "Enviar pedido"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CardDialog({ token, cardId, columns, onClose, onChanged }: {
  token: string; cardId: string | null; columns: Column[]; onClose: () => void; onChanged: () => void;
}) {
  const { data: card, refetch, isLoading } = useQuery({
    queryKey: ["portal-tarefas-card", token, cardId],
    queryFn: () => api<CardDetail>(`/api/task-portal/${token}/cards/${cardId}`, { auth: false }),
    enabled: !!cardId,
    refetchInterval: cardId ? 30000 : false,
  });
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) || "");
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [changes, setChanges] = useState<string | null>(null);
  const column = columns.find((c) => c.id === card?.column_id);

  useEffect(() => { if (!cardId) { setMessage(""); setFiles([]); setChanges(null); } }, [cardId]);

  const remember = () => localStorage.setItem(NAME_KEY, name.trim());

  const send = async () => {
    setSending(true);
    try {
      const attachments = await uploadFiles(token, files);
      await api(`/api/task-portal/${token}/cards/${cardId}/comments`, {
        method: "POST", auth: false, body: { content: message, author_name: name, attachments },
      });
      remember();
      setMessage(""); setFiles([]);
      await refetch();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao enviar");
    } finally {
      setSending(false);
    }
  };

  const answer = async (decision: "approve" | "changes") => {
    if (!name.trim()) return toast.error("Informe seu nome");
    setSending(true);
    try {
      await api(`/api/task-portal/${token}/cards/${cardId}/approval`, {
        method: "POST", auth: false, body: { decision, note: decision === "changes" ? changes : undefined, author_name: name },
      });
      remember();
      toast.success(decision === "approve" ? "Aprovado! A equipe foi avisada." : "Pedido de ajuste enviado para a equipe.");
      setChanges(null);
      await refetch();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao enviar");
    } finally {
      setSending(false);
    }
  };

  const needsName = !localStorage.getItem(NAME_KEY);

  return (
    <Dialog open={!!cardId} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        {isLoading || !card ? (
          <div className="flex h-40 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="pr-6 break-words">{card.title}</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {column && (
                    <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium text-foreground">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: column.color }} />{column.name}
                    </span>
                  )}
                  <TaskTypeBadge name={card.type_name} color={card.type_color} />
                  <ApprovalBadge status={card.approval_status} />
                  <span>Pedido em {day(card.created_at)}{card.requester_name ? ` por ${card.requester_name}` : ""}</span>
                  {card.due_date && <span>· Prazo: {day(card.due_date)}</span>}
                  {card.responsible && <span>· Responsável: {card.responsible}</span>}
                </div>
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-5 min-w-0">
              {card.approval_status === "pending" && (
                <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
                  <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">A equipe pediu a sua aprovação</p>
                  {card.approval_note && <p className="whitespace-pre-wrap text-sm">{card.approval_note}</p>}
                  {needsName && <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Seu nome" maxLength={120} className="bg-background" />}
                  {changes === null ? (
                    <div className="flex flex-wrap gap-2">
                      <Button onClick={() => answer("approve")} disabled={sending} className="bg-emerald-600 hover:bg-emerald-700"><ThumbsUp className="h-4 w-4 mr-2" />Aprovar</Button>
                      <Button variant="outline" onClick={() => setChanges("")} disabled={sending}>Pedir ajuste</Button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Textarea value={changes} onChange={(e) => setChanges(e.target.value)} rows={3} placeholder="O que precisa mudar?" className="bg-background" />
                      <div className="flex gap-2">
                        <Button onClick={() => answer("changes")} disabled={sending || !changes.trim()}>Enviar ajuste</Button>
                        <Button variant="ghost" onClick={() => setChanges(null)}>Voltar</Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {card.description && <p className="whitespace-pre-wrap break-words text-sm">{card.description}</p>}

              {card.checklist_total > 0 && (
                <div>
                  <div className="h-2 rounded-full bg-muted">
                    <div className="h-2 rounded-full bg-primary" style={{ width: `${Math.round((card.checklist_done / card.checklist_total) * 100)}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{card.checklist_done} de {card.checklist_total} etapas feitas</p>
                </div>
              )}

              {card.attachments.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-medium">Arquivos</h3>
                  <div className="flex flex-wrap gap-2">{card.attachments.map((a) => <AttachmentView key={a.id} a={a} />)}</div>
                </div>
              )}

              <div className="space-y-3">
                <h3 className="text-sm font-medium">Conversa</h3>
                {card.comments.length === 0 && <p className="text-xs text-muted-foreground">Nenhuma mensagem ainda.</p>}
                {card.comments.map((c) => (
                  <div key={c.id} className={cn("max-w-[85%] rounded-lg px-3 py-2 text-sm", c.from_client ? "ml-auto bg-primary/10" : "bg-muted")}>
                    <p className="text-xs font-medium">{c.from_client ? c.author : `${c.author} · equipe`} <span className="font-normal text-muted-foreground">{when(c.created_at)}</span></p>
                    <p className="whitespace-pre-wrap break-words">{c.content}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-2 rounded-lg border p-3">
                {needsName && card.approval_status !== "pending" && (
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Seu nome" maxLength={120} />
                )}
                <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} placeholder="Escreva uma mensagem para a equipe..." />
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <FilePicker files={files} setFiles={setFiles} />
                  <Button onClick={send} disabled={sending || !name.trim() || (!message.trim() && files.length === 0)}>
                    {sending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}Enviar
                  </Button>
                </div>
              </div>

              <p className="flex items-center gap-1 text-[11px] text-muted-foreground"><Clock className="h-3 w-3" />Última atualização: {when(card.updated_at)}</p>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
