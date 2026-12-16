import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { CRMFunnel } from "@/hooks/use-crm";
import { ConditionOutcome, ConditionRules, ConditionRule, RuleCondition } from "@/hooks/use-crm-automation";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { FunnelStageSelect } from "./StageCardActions";
import { StageOwnerSelect, getOwnerError } from "./StageOwnerSelect";

const STANDARD_FIELDS = [
  { field_name: "deal_title", label: "Título" },
  { field_name: "deal_value", label: "Valor" },
  { field_name: "deal_status", label: "Status" },
  { field_name: "deal_stage_name", label: "Etapa" },
  { field_name: "deal_funnel_name", label: "Funil" },
  { field_name: "deal_company_name", label: "Empresa" },
  { field_name: "deal_source", label: "Origem" },
  { field_name: "deal_probability", label: "Probabilidade" },
];

const OPERATORS = [
  { value: "equals", label: "Igual a" },
  { value: "not_equals", label: "Diferente de" },
  { value: "contains", label: "Contém" },
  { value: "not_contains", label: "Não contém" },
  { value: "greater_than", label: "Maior que" },
  { value: "greater_than_or_equal", label: "Maior ou igual a" },
  { value: "less_than", label: "Menor que" },
  { value: "less_than_or_equal", label: "Menor ou igual a" },
  { value: "is_empty", label: "Está vazio" },
  { value: "is_not_empty", label: "Não está vazio" },
];

type Field = { field_name: string; label: string };

let lastId = 0;
const newId = (prefix: string) => `${prefix}_${Date.now()}_${++lastId}`;
const newCondition = (): RuleCondition => ({ id: newId("c"), join: "and", variable: "", operator: "equals", value: "" });

export const DEFAULT_OUTCOME: ConditionOutcome = { action: "default", flow_id: null, funnel_id: null, stage_id: null, owner: null };
export const newConditionRule = (): ConditionRule => ({
  ...DEFAULT_OUTCOME, id: newId("r"), action: "move", conditions: [newCondition()],
});

/** Primeiro problema que impede salvar, ou null. */
export function getConditionRulesError({ rules, else: otherwise }: ConditionRules) {
  if (!rules.length) return null;
  const outcomeError = (o: ConditionOutcome) =>
    o.action === "flow" && !o.flow_id ? "escolha o fluxo"
    : o.action === "move" && !o.stage_id ? "escolha o funil e a etapa de destino"
    : o.action === "move" ? getOwnerError(o.owner)
    : null;
  for (const [i, rule] of rules.entries()) {
    const error = rule.conditions.some((c) => !c.variable.trim()) ? "escolha o campo da condição" : outcomeError(rule);
    if (error) return `Regra ${i + 1}: ${error}`;
  }
  const error = outcomeError(otherwise);
  return error && `Senão: ${error}`;
}

interface Props {
  stageId: string;
  value: ConditionRules;
  onChange: (value: ConditionRules) => void;
  funnels: CRMFunnel[];
  flows: Array<{ id: string; name: string }>;
  customFields: Field[];
  webhookFields: Field[];
}

/** Regras "Se... então...", avaliadas de cima para baixo, com um "Senão" no fim. */
export function StageConditionRules({ stageId, value, onChange, funnels, flows, customFields, webhookFields }: Props) {
  const { rules } = value;
  const groups = [
    { label: "Card", fields: STANDARD_FIELDS },
    { label: "Campos personalizados", fields: customFields },
    { label: "Campos do webhook", fields: webhookFields.filter((w) => !customFields.some((c) => c.field_name === w.field_name)) },
  ].filter((g) => g.fields.length > 0);

  const setRules = (next: ConditionRule[]) => onChange({ ...value, rules: next });
  const setRule = (id: string, patch: Partial<ConditionRule>) =>
    setRules(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const swap = (i: number, j: number) => {
    const next = [...rules];
    [next[i], next[j]] = [next[j], next[i]];
    setRules(next);
  };
  const outcomeProps = { stageId, funnels, flows };

  return (
    <div className="space-y-2">
      <p className="text-[10px] text-muted-foreground">
        As regras são testadas de cima para baixo. Vale a primeira que for atendida.
      </p>

      {rules.map((rule, i) => (
        <div key={rule.id} className="space-y-2 rounded border bg-muted/50 p-2" data-testid="condition-rule">
          <div className="flex items-center gap-1">
            <span className="flex-1 text-xs font-medium">Regra {i + 1}</span>
            <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={i === 0}
              onClick={() => swap(i, i - 1)} aria-label={`Subir regra ${i + 1}`}>
              <ArrowUp className="h-3 w-3" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={i === rules.length - 1}
              onClick={() => swap(i, i + 1)} aria-label={`Descer regra ${i + 1}`}>
              <ArrowDown className="h-3 w-3" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-destructive"
              onClick={() => setRules(rules.filter((r) => r.id !== rule.id))} aria-label={`Remover regra ${i + 1}`}>
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>

          {rule.conditions.map((c, ci) => {
            const setCondition = (patch: Partial<RuleCondition>) =>
              setRule(rule.id, { conditions: rule.conditions.map((x) => (x.id === c.id ? { ...x, ...patch } : x)) });
            const isKnown = groups.some((g) => g.fields.some((f) => f.field_name === c.variable));
            return (
              <div key={c.id} className="space-y-1">
                <div className="flex items-center gap-1">
                  {ci === 0 ? (
                    <span className="w-16 shrink-0 text-xs font-medium">Se</span>
                  ) : (
                    <Select value={c.join} onValueChange={(v) => setCondition({ join: v as RuleCondition["join"] })}>
                      <SelectTrigger className="h-8 w-16 shrink-0 text-xs" aria-label="Ligação com a condição anterior">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="and">E</SelectItem>
                        <SelectItem value="or">OU</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  <Select value={c.variable} onValueChange={(v) => setCondition({ variable: v })}>
                    <SelectTrigger className="h-8 min-w-0 flex-1 text-xs"><SelectValue placeholder="Campo" /></SelectTrigger>
                    <SelectContent>
                      {c.variable && !isKnown && <SelectItem value={c.variable}>{c.variable}</SelectItem>}
                      {groups.map((g) => (
                        <SelectGroup key={g.label}>
                          <SelectLabel className="text-[10px]">{g.label}</SelectLabel>
                          {g.fields.map((f) => (
                            <SelectItem key={f.field_name} value={f.field_name}>{f.label || f.field_name}</SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                  {rule.conditions.length > 1 && (
                    <Button type="button" variant="ghost" size="icon" className="h-6 w-6 shrink-0"
                      onClick={() => setRule(rule.id, { conditions: rule.conditions.filter((x) => x.id !== c.id) })}
                      aria-label={`Remover condição ${ci + 1} da regra ${i + 1}`}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1 pl-[68px]">
                  <Select value={c.operator} onValueChange={(v) => setCondition({ operator: v })}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {OPERATORS.map((op) => <SelectItem key={op.value} value={op.value}>{op.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {!["is_empty", "is_not_empty"].includes(c.operator) && (
                    <Input value={c.value} onChange={(e) => setCondition({ value: e.target.value })}
                      placeholder="Valor" className="h-8 text-xs" />
                  )}
                </div>
              </div>
            );
          })}

          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-[10px]"
            onClick={() => setRule(rule.id, { conditions: [...rule.conditions, newCondition()] })}>
            <Plus className="mr-1 h-3 w-3" />Adicionar condição (E / OU)
          </Button>
          {rule.conditions.some((c, ci) => ci > 0 && c.join === "or") && rule.conditions.some((c, ci) => ci > 0 && c.join === "and") && (
            <p className="text-[10px] text-muted-foreground">O E é avaliado antes do OU: "A E B OU C" vale se (A e B) ou se C.</p>
          )}

          <Outcome label="Então" value={rule} onChange={(patch) => setRule(rule.id, patch)} {...outcomeProps} />
        </div>
      ))}

      <Button type="button" variant="outline" size="sm" className="h-8 w-full text-xs"
        onClick={() => setRules([...rules, newConditionRule()])}>
        <Plus className="mr-1 h-3 w-3" />Adicionar regra
      </Button>

      <div className="rounded border p-2">
        <Outcome label="Senão (nenhuma regra atendida)" value={value.else}
          onChange={(patch) => onChange({ ...value, else: { ...value.else, ...patch } })} {...outcomeProps} />
      </div>
    </div>
  );
}

interface OutcomeProps {
  label: string;
  value: ConditionOutcome;
  onChange: (patch: Partial<ConditionOutcome>) => void;
  stageId: string;
  funnels: CRMFunnel[];
  flows: Array<{ id: string; name: string }>;
}

function Outcome({ label, value, onChange, stageId, funnels, flows }: OutcomeProps) {
  return (
    <div className="space-y-1">
      <Label className="text-xs font-medium">{label}</Label>
      <Select
        value={value.action}
        onValueChange={(v) => onChange({ ...DEFAULT_OUTCOME, action: v as ConditionOutcome["action"] })}
      >
        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="move">Mover o card</SelectItem>
          <SelectItem value="flow">Enviar um fluxo</SelectItem>
          <SelectItem value="default">Seguir as outras automações da etapa</SelectItem>
          <SelectItem value="none">Não enviar fluxo nem contar prazo</SelectItem>
        </SelectContent>
      </Select>
      {value.action === "flow" && (
        <Select value={value.flow_id || ""} onValueChange={(v) => onChange({ flow_id: v })}>
          <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Escolha o fluxo" /></SelectTrigger>
          <SelectContent>
            {flows.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {value.action === "move" && (
        <>
          <FunnelStageSelect stageId={stageId} funnels={funnels} funnelId={value.funnel_id} targetId={value.stage_id} onChange={onChange} />
          <StageOwnerSelect value={value.owner} onChange={(owner) => onChange({ owner })} />
        </>
      )}
    </div>
  );
}
