import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCadenceOptions, useCarteiraMutations } from "@/hooks/use-carteira";
import { CheckCircle2, Clock, MessageCircle, Mail } from "lucide-react";
import { HelpInfo } from "@/components/HelpInfo";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prospectIds: string[];
  onDone?: () => void;
}

const unitLabel = (v: number, u: string) =>
  v === 0 ? "na hora" : `${v} ${u === "minutes" ? (v === 1 ? "minuto" : "minutos") : u === "hours" ? (v === 1 ? "hora" : "horas") : v === 1 ? "dia" : "dias"} depois`;

/** Colocar contatos numa cadência de mensagens que para quando respondem. */
export function CadenceDialog({ open, onOpenChange, prospectIds, onDone }: Props) {
  const { data, isLoading } = useCadenceOptions(open);
  const { enrollCadence } = useCarteiraMutations();
  const [sequenceId, setSequenceId] = useState("");
  const [connectionId, setConnectionId] = useState("");

  useEffect(() => {
    if (!open || !data) return;
    setSequenceId((s) => s || data.sequences[0]?.id || "");
    setConnectionId((c) => c || data.connections.find((x) => x.status === "connected")?.id || data.connections[0]?.id || "");
  }, [open, data]);

  const seq = data?.sequences.find((s) => s.id === sequenceId);
  const isMeta = (data?.connections.find((c) => c.id === connectionId)?.provider || "").toLowerCase() === "meta";
  const missingTemplate = isMeta ? (seq?.step_list || []).filter((st) => st.channel === "whatsapp" && !st.template_name) : [];

  const submit = async () => {
    await enrollCadence.mutateAsync({ sequence_id: sequenceId, connection_id: connectionId || null, prospect_ids: prospectIds });
    onOpenChange(false);
    onDone?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Colocar em cadência
            <HelpInfo
              title="Como funciona a cadência"
              steps={[
                "Primeiro crie a cadência em Sequências: uma lista de mensagens com o tempo de espera entre cada uma.",
                "Aqui, escolha a cadência e o número de WhatsApp que vai enviar.",
                "O sistema manda as mensagens sozinho, de segunda a sexta, das 8h às 18h.",
                "Se o contato responder, a cadência para e ele aparece em \"Responderam\" no Meu dia para você continuar a conversa.",
                "Sem resposta 2 dias depois da última mensagem, ele vai para \"Sem resposta\" e volta para a fila em 30 dias.",
              ]}
              tip="Número da API oficial (Meta) só envia template aprovado. Escolha o template em cada mensagem da sequência."
            />
          </DialogTitle>
          <DialogDescription>
            {prospectIds.length === 1 ? "1 contato vai" : `${prospectIds.length} contatos vão`} receber as mensagens da cadência automaticamente.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <p className="text-sm text-muted-foreground py-6 text-center">Carregando...</p>
        ) : !data?.sequences.length ? (
          <div className="text-sm space-y-2 py-2">
            <p>Nenhuma cadência pronta. Crie uma sequência ativa com pelo menos uma mensagem de WhatsApp.</p>
            <Link to="/sequencias" className="text-primary underline" onClick={() => onOpenChange(false)}>Ir para Sequências</Link>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Cadência</Label>
              <Select value={sequenceId} onValueChange={setSequenceId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {data.sequences.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name} · {s.steps} {s.steps === 1 ? "mensagem" : "mensagens"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {seq && (
              <div className="rounded-lg border divide-y max-h-48 overflow-y-auto">
                {seq.step_list.map((st) => (
                  <div key={st.step_order} className="flex gap-3 p-2.5 text-sm">
                    {st.channel === "whatsapp" ? <MessageCircle className="h-4 w-4 mt-0.5 text-green-600 shrink-0" /> : <Mail className="h-4 w-4 mt-0.5 text-blue-600 shrink-0" />}
                    <div className="min-w-0">
                      <p className="text-xs text-muted-foreground">Mensagem {st.step_order} · {unitLabel(st.delay_value, st.delay_unit)}</p>
                      <p className="truncate">
                        {isMeta && st.channel === "whatsapp"
                          ? st.template_name ? `Template: ${st.template_name}` : <span className="text-destructive">Sem template</span>
                          : st.preview || (st.channel === "email" ? "E-mail" : "(mídia)")}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <Label>Enviar pelo número</Label>
              <Select value={connectionId} onValueChange={setConnectionId}>
                <SelectTrigger><SelectValue placeholder="Escolha a conexão" /></SelectTrigger>
                <SelectContent>
                  {data.connections.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}{(c.provider || "").toLowerCase() === "meta" ? " · API oficial" : ""}{c.status === "connected" ? "" : " (desconectado)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {missingTemplate.length > 0 && (
              <p className="text-sm text-destructive rounded-md border border-destructive/30 p-2">
                Este número é da API oficial e só envia template aprovado. Escolha um template na mensagem {missingTemplate.map((m) => m.step_order).join(", ")} em{" "}
                <Link to="/sequencias" className="underline" onClick={() => onOpenChange(false)}>Sequências</Link>, ou use outro número.
              </p>
            )}

            <ul className="text-sm text-muted-foreground space-y-1.5">
              <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-green-600 shrink-0 mt-0.5" />Para sozinha quando o contato responde, e ele aparece em "Responderam".</li>
              <li className="flex gap-2"><Clock className="h-4 w-4 shrink-0 mt-0.5" />Envia de segunda a sexta, das 8h às 18h. Fora disso, espera o próximo horário.</li>
              <li className="flex gap-2"><Clock className="h-4 w-4 shrink-0 mt-0.5" />Sem resposta 2 dias depois da última mensagem, o contato vai para "Sem resposta" e volta para a fila 30 dias depois.</li>
            </ul>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={submit} disabled={!sequenceId || !data?.sequences.length || missingTemplate.length > 0 || enrollCadence.isPending}>
            {enrollCadence.isPending ? "Colocando..." : "Começar cadência"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
