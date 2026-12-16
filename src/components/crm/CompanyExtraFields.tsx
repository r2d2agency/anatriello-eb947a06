import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Plus, X } from "lucide-react";

export type ExtraField = { key: string; value: string };

/** custom_fields da empresa como lista editável (só os de texto; o resto é mantido) */
export const extrasFromCustom = (custom?: Record<string, unknown> | null): ExtraField[] =>
  Object.entries(custom || {})
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([key, value]) => ({ key, value: String(value) }));

export const customFromExtras = (extras: ExtraField[], original?: Record<string, unknown> | null) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(original || {})) if (typeof v !== "string" && typeof v !== "number") out[k] = v;
  for (const e of extras) if (e.key.trim() && e.value.trim()) out[e.key.trim()] = e.value.trim();
  return out;
};

const isLink = (v: string) => /^https?:\/\//i.test(v);

/** "Outras informações": colunas extras da importação e campos livres */
export function CompanyExtraFields({ value, onChange }: { value: ExtraField[]; onChange: (v: ExtraField[]) => void }) {
  const set = (i: number, patch: Partial<ExtraField>) => onChange(value.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  return (
    <div className="space-y-2 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-base font-semibold">Outras informações</Label>
        <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => onChange([...value, { key: "", value: "" }])}>
          <Plus className="mr-1 h-3.5 w-3.5" />Adicionar
        </Button>
      </div>
      {value.length === 0 ? (
        <p className="text-xs text-muted-foreground">Campos extras da empresa (ex.: Instagram, Celular, Ranking). As colunas extras da planilha aparecem aqui.</p>
      ) : (
        <div className="space-y-2">
          {value.map((e, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_32px] items-center gap-2">
              <Input value={e.key} onChange={(ev) => set(i, { key: ev.target.value })} placeholder="Campo" className="h-8 text-xs font-medium" maxLength={100} />
              <div className="relative">
                <Input value={e.value} onChange={(ev) => set(i, { value: ev.target.value })} placeholder="Valor" className="h-8 text-xs" maxLength={2000} />
                {isLink(e.value) && (
                  <a href={e.value} target="_blank" rel="noreferrer" className="absolute right-2 top-1.5 text-[10px] text-primary underline">abrir</a>
                )}
              </div>
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Remover ${e.key}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
