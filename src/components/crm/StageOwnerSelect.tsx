import { useQuery } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { OwnerAssignment } from "@/hooks/use-crm-automation";
import { api } from "@/lib/api";

/** Primeiro problema que impede salvar, ou null. */
export function getOwnerError(owner?: OwnerAssignment | null) {
  if (owner?.mode === "fixed" && !owner.user_ids.length) return "escolha o novo responsável";
  if (owner?.mode === "round_robin" && owner.user_ids.length < 2) return "escolha pelo menos 2 pessoas para o rodízio";
  return null;
}

/** Trecho do resumo da automação, vazio quando o responsável é mantido. */
export function getOwnerSummary(owner?: OwnerAssignment | null) {
  if (!owner) return "";
  return owner.mode === "fixed" ? " · troca o responsável" : ` · rodízio entre ${owner.user_ids.length}`;
}

interface Props {
  value?: OwnerAssignment | null;
  onChange: (owner: OwnerAssignment | null) => void;
}

/** Responsável do card ao chegar no destino: manter, uma pessoa fixa ou rodízio. */
export function StageOwnerSelect({ value, onChange }: Props) {
  const { data: users = [], isLoading } = useQuery({
    queryKey: ["crm-owner-options"],
    queryFn: () => api<Array<{ id: string; name: string }>>("/api/crm/map-users"),
    enabled: !!value,
    staleTime: 60000,
  });
  const selected = value?.user_ids || [];
  // Quem saiu da organização continua na lista para poder ser desmarcado
  const options = isLoading ? [] : [
    ...users,
    ...selected.filter((id) => !users.some((u) => u.id === id)).map((id) => ({ id, name: "Usuário removido" })),
  ];

  return (
    <div className="space-y-1">
      <Label className="text-[10px] text-muted-foreground">Responsável pelo card</Label>
      <Select
        value={value?.mode || "keep"}
        onValueChange={(v) => onChange(v === "keep" ? null : { mode: v as OwnerAssignment["mode"], user_ids: [] })}
      >
        <SelectTrigger className="h-8 text-xs" aria-label="Responsável pelo card"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="keep">Manter o responsável atual</SelectItem>
          <SelectItem value="fixed">Mudar para uma pessoa</SelectItem>
          <SelectItem value="round_robin">Distribuir em rodízio (round robin)</SelectItem>
        </SelectContent>
      </Select>

      {value?.mode === "fixed" && (
        <Select value={selected[0] || ""} onValueChange={(id) => onChange({ mode: "fixed", user_ids: [id] })}>
          <SelectTrigger className="h-8 text-xs" aria-label="Novo responsável">
            <SelectValue placeholder={isLoading ? "Carregando..." : "Escolha a pessoa"} />
          </SelectTrigger>
          <SelectContent>
            {options.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
          </SelectContent>
        </Select>
      )}

      {value?.mode === "round_robin" && (
        <>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded border bg-background p-2">
            {isLoading && <p className="text-[10px] text-muted-foreground">Carregando...</p>}
            {options.map((u) => {
              const turn = selected.indexOf(u.id);
              return (
                <label key={u.id} className="flex cursor-pointer items-center gap-2 text-xs">
                  <Checkbox
                    checked={turn >= 0}
                    onCheckedChange={(checked) => onChange({
                      mode: "round_robin",
                      user_ids: checked ? [...selected, u.id] : selected.filter((id) => id !== u.id),
                    })}
                  />
                  <span className="min-w-0 flex-1 truncate">{u.name}</span>
                  {turn >= 0 && <span className="text-[10px] text-muted-foreground">{turn + 1}º</span>}
                </label>
              );
            })}
          </div>
          <p className="text-[10px] text-muted-foreground">
            Cada card vai para a próxima pessoa, na ordem em que você marcou. Usuário inativo é pulado.
          </p>
        </>
      )}
    </div>
  );
}
