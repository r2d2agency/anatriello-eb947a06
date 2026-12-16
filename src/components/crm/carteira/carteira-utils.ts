import { format, formatDistanceToNowStrict, isToday, isTomorrow, isYesterday, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";

/** Data N dias à frente às 9h, pulando sábado e domingo. */
export function businessDaysAhead(days: number, hour = 9) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

/** Valor para <input type="datetime-local"> no horário local. */
export function toLocalInput(d: Date | string | null | undefined) {
  if (!d) return "";
  const date = typeof d === "string" ? parseISO(d) : d;
  return format(date, "yyyy-MM-dd'T'HH:mm");
}

export function fromLocalInput(v: string) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function formatNextAction(iso?: string | null) {
  if (!iso) return "";
  const d = parseISO(iso);
  const time = format(d, "HH:mm");
  if (isToday(d)) return `Hoje, ${time}`;
  if (isTomorrow(d)) return `Amanhã, ${time}`;
  if (isYesterday(d)) return `Ontem, ${time}`;
  return format(d, "EEE dd/MM, HH:mm", { locale: ptBR });
}

export function formatAgo(iso?: string | null) {
  if (!iso) return "";
  return formatDistanceToNowStrict(parseISO(iso), { locale: ptBR, addSuffix: true });
}

/** 12345678000190 → 12.345.678/0001-90 */
export function formatCnpj(v?: string | null) {
  const d = String(v || "").replace(/\D/g, "");
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : d;
}

export const UFS = ["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"];

export function formatPhone(phone: string) {
  const d = phone.replace(/\D/g, "");
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const n = d.slice(4);
    return `(${ddd}) ${n.length === 9 ? `${n.slice(0, 5)}-${n.slice(5)}` : `${n.slice(0, 4)}-${n.slice(4)}`}`;
  }
  return phone;
}

export const TEMPERATURES = [
  { value: "frio", label: "Frio", dot: "bg-sky-400" },
  { value: "morno", label: "Morno", dot: "bg-amber-400" },
  { value: "quente", label: "Quente", dot: "bg-rose-500" },
] as const;
