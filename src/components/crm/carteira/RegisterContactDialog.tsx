import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { CHANNELS, OUTCOMES, CarteiraProspect, Temperature, useCarteiraMutations } from "@/hooks/use-carteira";
import { businessDaysAhead, formatNextAction, fromLocalInput, toLocalInput, TEMPERATURES } from "./carteira-utils";

interface Props {
  prospect: CarteiraProspect | null;
  onOpenChange: (open: boolean) => void;
  defaultChannel?: string;
}

const QUICK = [
  { key: "1", label: "Amanhã", days: 1 },
  { key: "2", label: "Em 2 dias", days: 2 },
  { key: "7", label: "Em 1 semana", days: 7 },
];

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "px-3 py-1.5 rounded-full border text-sm transition-colors",
        active ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted"
      )}
    >
      {children}
    </button>
  );
}

/** Registrar um contato feito com o prospect e já deixar o próximo passo marcado. */
export function RegisterContactDialog({ prospect, onOpenChange, defaultChannel = "whatsapp" }: Props) {
  const { registerContact } = useCarteiraMutations();
  const [channel, setChannel] = useState(defaultChannel);
  const [outcome, setOutcome] = useState("sem_resposta");
  const [notes, setNotes] = useState("");
  const [nextMode, setNextMode] = useState<string>("2");
  const [nextCustom, setNextCustom] = useState("");
  const [nextNote, setNextNote] = useState("");
  const [temperature, setTemperature] = useState<Temperature | "">("");

  useEffect(() => {
    if (!prospect) return;
    setChannel(defaultChannel);
    setOutcome("sem_resposta");
    setNotes("");
    setNextMode("2");
    setNextCustom(toLocalInput(businessDaysAhead(3)));
    setNextNote("");
    setTemperature(prospect.temperature || "");
  }, [prospect, defaultChannel]);

  // Sugestão de prazo conforme o resultado
  const pickOutcome = (v: string) => {
    setOutcome(v);
    if (v === "sem_resposta") setNextMode("2");
    if (v === "respondeu" || v === "interessado") setNextMode("1");
  };

  const finished = outcome === "sem_interesse";
  const nextDate =
    nextMode === "none" ? null
      : nextMode === "custom" ? fromLocalInput(nextCustom)
        : businessDaysAhead(Number(nextMode)).toISOString();

  const submit = async () => {
    if (!prospect) return;
    if (finished && !notes.trim()) return;
    await registerContact.mutateAsync({
      id: prospect.id,
      channel,
      outcome,
      notes: notes.trim() || undefined,
      next_action_at: finished ? null : nextDate,
      next_action_note: finished ? undefined : nextNote.trim() || undefined,
      lost_reason: finished ? notes.trim() : undefined,
      temperature: temperature || undefined,
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={!!prospect} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Registrar contato</DialogTitle>
          <DialogDescription>{prospect?.name}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
          <div className="space-y-2">
            <Label>Como foi o contato</Label>
            <div className="flex flex-wrap gap-2">
              {CHANNELS.map((c) => (
                <Chip key={c.value} active={channel === c.value} onClick={() => setChannel(c.value)}>{c.label}</Chip>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label>Resultado</Label>
            <div className="flex flex-wrap gap-2">
              {OUTCOMES.map((o) => (
                <Chip key={o.value} active={outcome === o.value} onClick={() => pickOutcome(o.value)}>{o.label}</Chip>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="contact-notes">{finished ? "Motivo de não ter interesse *" : "O que aconteceu"}</Label>
            <Textarea
              id="contact-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={finished ? "Ex.: já tem fornecedor, sem orçamento agora..." : "Ex.: mandei a apresentação, pediu para chamar depois do almoço..."}
              rows={3}
            />
          </div>

          <div className="space-y-2">
            <Label>Temperatura</Label>
            <div className="flex flex-wrap gap-2">
              {TEMPERATURES.map((t) => (
                <Chip key={t.value} active={temperature === t.value} onClick={() => setTemperature(temperature === t.value ? "" : t.value)}>
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn("h-2 w-2 rounded-full", t.dot)} />
                    {t.label}
                  </span>
                </Chip>
              ))}
            </div>
          </div>

          {!finished && (
            <div className="space-y-2 rounded-lg border p-3 bg-muted/30">
              <Label>Próximo passo</Label>
              <div className="flex flex-wrap gap-2">
                {QUICK.map((q) => (
                  <Chip key={q.key} active={nextMode === q.key} onClick={() => setNextMode(q.key)}>{q.label}</Chip>
                ))}
                <Chip active={nextMode === "custom"} onClick={() => setNextMode("custom")}>Escolher data</Chip>
                <Chip active={nextMode === "none"} onClick={() => setNextMode("none")}>Sem próximo passo</Chip>
              </div>
              {nextMode === "custom" && (
                <Input type="datetime-local" value={nextCustom} onChange={(e) => setNextCustom(e.target.value)} />
              )}
              {nextMode !== "none" && (
                <>
                  {nextDate && <p className="text-xs text-muted-foreground">{formatNextAction(nextDate)} (fim de semana passa para segunda)</p>}
                  <Input
                    value={nextNote}
                    onChange={(e) => setNextNote(e.target.value)}
                    placeholder="O que fazer. Ex.: cobrar retorno da proposta"
                  />
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button
            onClick={submit}
            disabled={registerContact.isPending || (finished && !notes.trim()) || (nextMode === "custom" && !nextDate && !finished)}
          >
            {registerContact.isPending ? "Salvando..." : "Salvar"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
