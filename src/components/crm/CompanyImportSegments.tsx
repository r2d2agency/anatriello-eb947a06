import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CRMSegment } from "@/hooks/use-crm-config";
import { findSegment, segmentKey } from "@/lib/segment-match";
import { ArrowRight, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/** Um segmento da planilha e o que fazer com ele */
export interface SegmentRow {
  key: string;
  /** Primeira grafia encontrada na planilha */
  label: string;
  count: number;
  match: "exact" | "similar" | "none";
  /** "" = falta escolher */
  choice: "" | "link" | "create" | "ignore";
  segmentId: string | null;
  /** Cadastrado parecido: só sugestão, não é vinculado sem a pessoa escolher */
  suggestedId: string | null;
  newName: string;
}

/** Agrupa as grafias da planilha e procura cada uma nos segmentos cadastrados. */
export function buildSegmentRows(values: string[], segments: CRMSegment[]): SegmentRow[] {
  const rows = new Map<string, SegmentRow>();
  // Novos da própria planilha: grafias parecidas já saem com o mesmo nome
  const newSegments: { id: string; name: string }[] = [];
  for (const value of values) {
    const key = segmentKey(value);
    if (!key) continue;
    const row = rows.get(key);
    if (row) { row.count++; continue; }
    const found = findSegment(value, segments);
    const sibling = found?.exact ? null : findSegment(value, newSegments);
    if (!found?.exact && !sibling) newSegments.push({ id: value, name: value });
    rows.set(key, {
      key, label: value, count: 1,
      match: !found ? "none" : found.exact ? "exact" : "similar",
      choice: found?.exact ? "link" : "",
      segmentId: found?.exact ? found.id : null,
      suggestedId: found && !found.exact ? found.id : null,
      newName: (sibling?.id || value).slice(0, 100),
    });
  }
  const order = { none: 0, similar: 1, exact: 2 };
  return [...rows.values()].sort((a, b) => order[a.match] - order[b.match] || a.label.localeCompare(b.label));
}

export const isSegmentRowPending = (r: SegmentRow) => !r.choice || (r.choice === "create" && !segmentKey(r.newName));

const MATCH_LABELS = { exact: "Já cadastrado", similar: "Não cadastrado, há um parecido", none: "Não cadastrado" };

interface Props {
  rows: SegmentRow[];
  segments: CRMSegment[];
  canCreate: boolean;
  onChange: (rows: SegmentRow[]) => void;
}

export function CompanyImportSegments({ rows, segments, canCreate, onChange }: Props) {
  const setRow = (key: string, patch: Partial<SegmentRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const pending = rows.filter((r) => !r.choice).length;
  const pendingSuggestions = rows.filter((r) => !r.choice && r.suggestedId).length;
  const segmentName = (id: string | null) => segments.find((s) => s.id === id)?.name || "";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {pending > 0
            ? `${pending} ${pending === 1 ? "segmento precisa" : "segmentos precisam"} de uma escolha.`
            : "Todos os segmentos estão definidos. Confira e continue."}
        </p>
        {pending > 0 && (
          <div className="flex flex-wrap gap-2">
            {pendingSuggestions > 0 && (
              <Button size="sm" variant="outline"
                onClick={() => onChange(rows.map((r) => (r.choice || !r.suggestedId ? r : { ...r, choice: "link", segmentId: r.suggestedId })))}>
                Vincular {pendingSuggestions} aos parecidos
              </Button>
            )}
            {canCreate && (
              <Button size="sm" variant="outline"
                onClick={() => onChange(rows.map((r) => (r.choice ? r : { ...r, choice: "create" })))}>
                <Plus className="mr-1 h-4 w-4" />Cadastrar todos os que faltam
              </Button>
            )}
            <Button size="sm" variant="ghost"
              onClick={() => onChange(rows.map((r) => (r.choice ? r : { ...r, choice: "ignore" })))}>
              Deixar sem segmento
            </Button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {rows.map((row) => (
          <div key={row.key} data-testid="segment-row"
            className={cn("grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center",
              isSegmentRowPending(row) && "border-destructive/60")}>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium" title={row.label}>{row.label}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Badge variant={row.match === "exact" ? "secondary" : "outline"} className="text-[10px]">{MATCH_LABELS[row.match]}</Badge>
                <span className="text-xs text-muted-foreground">{row.count} {row.count === 1 ? "empresa" : "empresas"}</span>
              </div>
            </div>
            <ArrowRight className="hidden h-4 w-4 text-muted-foreground sm:block" />
            <div className="min-w-0 space-y-2">
              <Select
                value={row.choice === "link" ? row.segmentId || "" : row.choice}
                onValueChange={(v) => setRow(row.key, v === "create" || v === "ignore"
                  ? { choice: v, segmentId: null }
                  : { choice: "link", segmentId: v })}
              >
                <SelectTrigger aria-label={`Destino de ${row.label}`}><SelectValue placeholder="O que fazer?" /></SelectTrigger>
                <SelectContent>
                  {canCreate && <SelectItem value="create">+ Cadastrar como novo</SelectItem>}
                  <SelectItem value="ignore">Deixar sem segmento</SelectItem>
                  {segments.map((s) => (
                    <SelectItem key={s.id} value={s.id}>Vincular a: {s.name}{s.is_active === false ? " (inativo)" : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!row.choice && row.suggestedId && (
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="secondary" className="h-7 text-xs"
                    onClick={() => setRow(row.key, { choice: "link", segmentId: row.suggestedId })}>
                    Vincular a {segmentName(row.suggestedId)}
                  </Button>
                  {canCreate && (
                    <Button size="sm" variant="outline" className="h-7 text-xs"
                      onClick={() => setRow(row.key, { choice: "create", segmentId: null })}>
                      <Plus className="mr-1 h-3 w-3" />Cadastrar "{row.label}"
                    </Button>
                  )}
                </div>
              )}
              {row.choice === "create" && (
                <Input value={row.newName} maxLength={100} aria-label={`Nome do novo segmento para ${row.label}`}
                  onChange={(e) => setRow(row.key, { newName: e.target.value })} className="h-8" />
              )}
              {row.choice === "create" && rows.some((r) =>
                r.key !== row.key && r.choice === "create" && segmentKey(r.newName) === segmentKey(row.newName)) && (
                <p className="text-xs text-muted-foreground">
                  Junto com outro segmento da planilha. Para separar, mude o nome.
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Maiúsculas, acentos e plural já são tratados como o mesmo segmento. Para juntar dois novos, use o mesmo nome nos dois.
        {!canCreate && " Seu perfil não cadastra segmentos novos: vincule a um existente ou peça a um admin ou gerente."}
      </p>
    </div>
  );
}
