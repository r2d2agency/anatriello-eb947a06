import { differenceInHours, parseISO } from "date-fns";
import type { CRMDeal } from "@/hooks/use-crm";

export type DealActionFilter = "all" | "needs_action" | "no_next_step" | "overdue" | "stale";

export interface DealActionFlags {
  /** Em aberto, sem tarefa pendente, reunião ou mensagem agendada */
  noNextStep: boolean;
  /** Tem tarefa pendente com prazo vencido */
  overdue: number;
  /** Parado além do limite da etapa */
  stale: boolean;
  needsAction: boolean;
}

/** O que falta fazer nesta negociação. Só vale para negociações em aberto. */
export function dealActionFlags(deal: CRMDeal, now = new Date()): DealActionFlags {
  if (deal.status !== "open") return { noNextStep: false, overdue: 0, stale: false, needsAction: false };
  const pending = Number(deal.pending_tasks) || 0;
  const meetings = Number(deal.upcoming_meetings) || 0;
  const scheduled = Number(deal.scheduled_messages) || 0;
  const overdue = Number(deal.overdue_tasks) || 0;
  const noNextStep = pending === 0 && meetings === 0 && scheduled === 0;
  const stale = !!deal.inactivity_hours && !!deal.last_activity_at
    && differenceInHours(now, parseISO(deal.last_activity_at)) >= deal.inactivity_hours;
  return { noNextStep, overdue, stale, needsAction: noNextStep || overdue > 0 || stale };
}

export function matchesActionFilter(deal: CRMDeal, filter: DealActionFilter, now = new Date()) {
  if (filter === "all") return true;
  const f = dealActionFlags(deal, now);
  if (filter === "needs_action") return f.needsAction;
  if (filter === "no_next_step") return f.noNextStep;
  if (filter === "overdue") return f.overdue > 0;
  return f.stale;
}
