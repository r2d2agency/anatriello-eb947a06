import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CRMFunnel, useCRMFunnel } from "@/hooks/use-crm";
import { CardActionRule } from "@/hooks/use-crm-automation";
import { ArrowRightLeft, Copy } from "lucide-react";
import { StageAutomationItem } from "./StageAutomationItem";
import { StageOwnerSelect, getOwnerError, getOwnerSummary } from "./StageOwnerSelect";

interface FunnelStageSelectProps {
  /** Etapa atual, que não pode ser o destino */
  stageId: string;
  funnels: CRMFunnel[];
  funnelId: string | null;
  targetId: string | null;
  onChange: (patch: { funnel_id?: string; stage_id: string | null }) => void;
}

/** Destino do card: funil e, dentro dele, a etapa. */
export function FunnelStageSelect({ stageId, funnels, funnelId, targetId, onChange }: FunnelStageSelectProps) {
  const { data: funnel, isLoading } = useCRMFunnel(funnelId);
  const stages = (funnel?.stages || []).filter((s) => s.id && s.id !== stageId);

  return (
    <div className="grid grid-cols-2 gap-1">
      <Select value={funnelId || ""} onValueChange={(v) => onChange({ funnel_id: v, stage_id: null })}>
        <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Funil" /></SelectTrigger>
        <SelectContent>
          {funnels.map((f) => (
            <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={targetId || ""}
        onValueChange={(v) => onChange({ stage_id: v })}
        disabled={!funnelId || isLoading}
      >
        <SelectTrigger className="h-8 text-xs">
          <SelectValue placeholder={funnelId && isLoading ? "Carregando..." : "Etapa"} />
        </SelectTrigger>
        <SelectContent>
          {stages.map((s) => (
            <SelectItem key={s.id} value={s.id!}>{s.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Primeiro problema que impede salvar, ou null. */
export function getCardActionError(rule: CardActionRule) {
  if (!rule.funnel_id || !rule.stage_id) return "Escolha o funil e a etapa de destino do card";
  const ownerError = getOwnerError(rule.owner);
  return ownerError && `Responsável: ${ownerError}`;
}

interface StageCardActionItemProps {
  stageId: string;
  rule: CardActionRule;
  funnels: CRMFunnel[];
  open: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<CardActionRule>) => void;
  onRemove: () => void;
}

/** Automação que move ou copia o card para outra etapa, deste ou de outro funil. */
export function StageCardActionItem({
  stageId, rule, funnels, open, onToggle, onChange, onRemove,
}: StageCardActionItemProps) {
  const { data: funnel } = useCRMFunnel(rule.funnel_id);
  const isMove = rule.action === "move";

  const when = rule.trigger === "deal_won" ? "Ao marcar como Ganho" : "Ao entrar na coluna";
  const funnelName = funnels.find((f) => f.id === rule.funnel_id)?.name || "";
  const stageName = funnel?.stages?.find((s) => s.id === rule.stage_id)?.name || "";

  return (
    <StageAutomationItem
      icon={isMove ? ArrowRightLeft : Copy}
      title={isMove ? "Mover card" : "Copiar card"}
      summary={`${when} → ${funnelName} / ${stageName}${getOwnerSummary(rule.owner)}`}
      error={getCardActionError(rule)}
      open={open}
      onToggle={onToggle}
      onRemove={onRemove}
    >
      <Label className="text-[10px] text-muted-foreground">Quando</Label>
      <Select value={rule.trigger} onValueChange={(v) => onChange({ trigger: v as CardActionRule["trigger"] })}>
        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="stage_enter">O card acabou de entrar nesta coluna</SelectItem>
          <SelectItem value="deal_won">O card desta coluna for marcado como Ganho</SelectItem>
        </SelectContent>
      </Select>

      <Label className="text-[10px] text-muted-foreground">{isMove ? "Mover para" : "Criar uma cópia em"}</Label>
      <FunnelStageSelect
        stageId={stageId}
        funnels={funnels}
        funnelId={rule.funnel_id}
        targetId={rule.stage_id}
        onChange={onChange}
      />

      <StageOwnerSelect value={rule.owner} onChange={(owner) => onChange({ owner })} />

      <p className="text-[10px] text-muted-foreground">
        {isMove
          ? "O card sai desta coluna na hora, em qualquer dia e horário."
          : "O card original fica aqui. A cópia nasce aberta, com contatos, valor, campos e itens, uma única vez por destino."}
      </p>
    </StageAutomationItem>
  );
}
