import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ArrowRightLeft, CheckCircle2, CircleDashed, Loader2, Phone, PhoneIncoming, PhoneOutgoing, Repeat, Trophy, XCircle } from "lucide-react";

type Deal = {
  id: string; title: string; value: string | number | null; status: "open" | "won" | "lost"; created_at: string;
  won_at: string | null; lost_at: string | null; lost_reason: string | null;
  funnel_name: string | null; stage_name: string | null; stage_color: string | null; owner_name: string | null;
};
type Call = { id: string; call_type: string | null; outcome: string | null; duration_seconds: number | null; notes: string | null; created_at: string; contact_name: string | null; user_name: string | null; deal_title: string | null };
type Enrollment = {
  id: string; status: string; current_step: number | null; next_step_at: string | null; enrolled_at: string; completed_at: string | null;
  paused_at: string | null; pause_reason: string | null; sequence_name: string; contact_name: string | null; total_steps: number;
};
type Task = { id: string; title: string; type: string | null; status: string; due_date: string | null; completed_at: string | null; created_at: string; assigned_name: string | null };
type Change = { id: string; action: string; from_value: string | null; to_value: string | null; notes: string | null; created_at: string; user_name: string | null; deal_title: string | null };
type History = {
  summary: { open: number; won: number; lost: number; open_value: number; won_value: number; calls: number; active_nurturing: number; pending_tasks: number };
  deals: Deal[]; calls: Call[]; nurturing: Enrollment[]; tasks: Task[]; changes: Change[];
};

const money = (v: number | string | null) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const date = (d: string | null) => (d ? new Date(d).toLocaleDateString("pt-BR") : "");
const dateTime = (d: string) => new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
const duration = (s: number | null) => (!s ? "" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}min${s % 60 ? ` ${s % 60}s` : ""}`);

const OUTCOME: Record<string, string> = {
  answered: "Atendeu", no_answer: "Não atendeu", busy: "Ocupado", voicemail: "Caixa postal", wrong_number: "Número errado",
  callback: "Pediu retorno", not_interested: "Sem interesse", interested: "Interessado",
};
const NURTURE: Record<string, { label: string; cls: string }> = {
  active: { label: "Ativa", cls: "text-emerald-700 bg-emerald-50 dark:bg-emerald-950 dark:text-emerald-300" },
  paused: { label: "Pausada", cls: "text-amber-700 bg-amber-50 dark:bg-amber-950 dark:text-amber-300" },
  completed: { label: "Concluída", cls: "text-slate-600 bg-slate-100 dark:bg-slate-800 dark:text-slate-300" },
  cancelled: { label: "Cancelada", cls: "text-slate-600 bg-slate-100 dark:bg-slate-800 dark:text-slate-300" },
  stopped: { label: "Parada", cls: "text-slate-600 bg-slate-100 dark:bg-slate-800 dark:text-slate-300" },
};
const ACTION: Record<string, string> = {
  stage_changed: "mudou de etapa", moved: "mudou de etapa", created: "criada", won: "ganha", lost: "perdida", reopened: "reaberta",
  owner_changed: "trocou de responsável", value_changed: "mudou o valor", status_changed: "mudou a situação",
};

function Stat({ label, value, sub, tone }: { label: string; value: number; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg border p-2.5">
      <p className={cn("text-lg font-semibold leading-tight", tone)}>{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold">{title}{count !== undefined && <span className="ml-1 font-normal text-muted-foreground">({count})</span>}</h4>
      {children}
    </section>
  );
}

export function CompanyHistory({ companyId }: { companyId: string }) {
  const navigate = useNavigate();
  const { data, isLoading, error } = useQuery({
    queryKey: ["crm-company-history", companyId],
    queryFn: () => api<History>(`/api/crm/companies/${companyId}/history`),
  });
  if (isLoading) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (error || !data) return <p className="py-10 text-center text-sm text-muted-foreground">Não foi possível carregar o histórico.</p>;
  const { summary: s } = data;
  const groups: Array<[string, Deal[]]> = [
    ["Abertas", data.deals.filter((d) => d.status === "open")],
    ["Ganhas", data.deals.filter((d) => d.status === "won")],
    ["Perdidas", data.deals.filter((d) => d.status === "lost")],
  ];

  // Linha do tempo: ligações, mudanças nas negociações e tarefas concluídas
  const timeline = [
    ...data.calls.map((c) => ({ at: c.created_at, key: `c${c.id}`, kind: "call" as const, c })),
    ...data.changes.map((h) => ({ at: h.created_at, key: `h${h.id}`, kind: "change" as const, h })),
    ...data.tasks.filter((t) => t.completed_at).map((t) => ({ at: t.completed_at as string, key: `t${t.id}`, kind: "task" as const, t })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 80);
  const pending = data.tasks.filter((t) => t.status !== "completed");

  return (
    <div className="space-y-5 p-1">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Negociações abertas" value={s.open} sub={s.open ? money(s.open_value) : undefined} tone="text-blue-600" />
        <Stat label="Ganhas" value={s.won} sub={s.won ? money(s.won_value) : undefined} tone="text-emerald-600" />
        <Stat label="Perdidas" value={s.lost} tone="text-red-600" />
        <Stat label="Ligações" value={s.calls} />
      </div>

      <Section title="Nutrição" count={data.nurturing.length}>
        {data.nurturing.length === 0 ? (
          <p className="text-sm text-muted-foreground">Não está em nenhuma sequência de nutrição.</p>
        ) : (
          <ul className="space-y-1.5">
            {data.nurturing.map((e) => {
              const st = NURTURE[e.status] || { label: e.status, cls: "bg-muted" };
              return (
                <li key={e.id} className="flex items-start gap-2 rounded-md border p-2 text-sm">
                  <Repeat className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{e.sequence_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {e.contact_name ? `${e.contact_name} · ` : ""}passo {Math.min((e.current_step || 0) + 1, e.total_steps || 1)} de {e.total_steps || "?"} · entrou em {date(e.enrolled_at)}
                      {e.status === "active" && e.next_step_at ? ` · próximo envio ${dateTime(e.next_step_at)}` : ""}
                      {e.status === "paused" && e.pause_reason ? ` · ${e.pause_reason}` : ""}
                      {e.completed_at ? ` · terminou em ${date(e.completed_at)}` : ""}
                    </p>
                  </div>
                  <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", st.cls)}>{st.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Negociações" count={data.deals.length}>
        {data.deals.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma negociação com esta empresa.</p>}
        {groups.filter(([, list]) => list.length).map(([label, list]) => (
          <div key={label} className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
            {list.map((d) => (
              <button key={d.id} type="button" onClick={() => navigate(`/crm/negociacoes?deal=${d.id}`)}
                className="flex w-full items-start gap-2 rounded-md border p-2 text-left text-sm hover:bg-muted/50">
                {d.status === "won" ? <Trophy className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  : d.status === "lost" ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
                    : <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{d.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {[d.funnel_name, d.status === "open" ? d.stage_name : null, d.owner_name].filter(Boolean).join(" · ")}
                    {d.status === "won" && d.won_at ? ` · ganha em ${date(d.won_at)}` : ""}
                    {d.status === "lost" && d.lost_at ? ` · perdida em ${date(d.lost_at)}` : ""}
                    {d.status === "open" ? ` · aberta em ${date(d.created_at)}` : ""}
                  </p>
                  {d.status === "lost" && d.lost_reason && <p className="text-xs text-red-600">Motivo: {d.lost_reason}</p>}
                </div>
                <span className="shrink-0 text-sm font-medium">{money(d.value)}</span>
              </button>
            ))}
          </div>
        ))}
      </Section>

      {pending.length > 0 && (
        <Section title="Tarefas pendentes" count={pending.length}>
          <ul className="space-y-1">
            {pending.map((t) => (
              <li key={t.id} className="flex items-center gap-2 text-sm">
                <CircleDashed className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span className="flex-1 truncate">{t.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{[t.assigned_name, t.due_date ? `até ${date(t.due_date)}` : null].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Linha do tempo">
        {timeline.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma ligação ou movimentação registrada.</p>
        ) : (
          <ol className="space-y-2 border-l pl-4">
            {timeline.map((it) => (
              <li key={it.key} className="relative text-sm">
                <span className="absolute -left-[1.4rem] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-background">
                  {it.kind === "call" ? (it.c.call_type === "incoming" ? <PhoneIncoming className="h-3.5 w-3.5 text-sky-600" /> : <PhoneOutgoing className="h-3.5 w-3.5 text-sky-600" />)
                    : it.kind === "task" ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      : <ArrowRightLeft className="h-3.5 w-3.5 text-muted-foreground" />}
                </span>
                {it.kind === "call" && (
                  <>
                    <p>
                      <Phone className="mr-1 inline h-3 w-3" />
                      Ligação {it.c.call_type === "incoming" ? "recebida" : "feita"}{it.c.user_name ? ` por ${it.c.user_name}` : ""}
                      {it.c.outcome ? ` · ${OUTCOME[it.c.outcome] || it.c.outcome}` : ""}{it.c.duration_seconds ? ` · ${duration(it.c.duration_seconds)}` : ""}
                    </p>
                    {(it.c.contact_name || it.c.deal_title) && <p className="text-xs text-muted-foreground">{[it.c.contact_name, it.c.deal_title].filter(Boolean).join(" · ")}</p>}
                    {it.c.notes && <p className="text-xs text-muted-foreground">"{it.c.notes}"</p>}
                  </>
                )}
                {it.kind === "change" && (
                  <p>
                    {it.h.deal_title ? <b className="font-medium">{it.h.deal_title}</b> : "Negociação"} {ACTION[it.h.action] || it.h.action.replace(/_/g, " ")}
                    {it.h.from_value || it.h.to_value ? `: ${[it.h.from_value, it.h.to_value].filter(Boolean).join(" → ")}` : ""}
                    {it.h.user_name ? <span className="text-muted-foreground"> · {it.h.user_name}</span> : ""}
                  </p>
                )}
                {it.kind === "task" && <p>Tarefa concluída: {it.t.title}{it.t.assigned_name ? <span className="text-muted-foreground"> · {it.t.assigned_name}</span> : ""}</p>}
                <p className="text-[11px] text-muted-foreground">{dateTime(it.at)}</p>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}
