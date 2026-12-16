import { useQuery } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StageNotification } from "@/hooks/use-crm-automation";
import { useSMTPStatus } from "@/hooks/use-email";
import { api } from "@/lib/api";
import { BellRing, Mail } from "lucide-react";
import { StageAutomationItem } from "./StageAutomationItem";
import { StageWelcomeTemplate, isWelcomeTemplateIncomplete } from "./StageWelcomeTemplate";

const VARIABLES = ["nome", "telefone", "email", "empresa", "vendedor", "deal_title", "deal_value", "deal_funnel_name", "deal_stage_name"];

/** Primeiro problema que impede salvar, ou null. */
export function getNotificationError(n: StageNotification) {
  if (n.channel === "email") {
    if (!n.to.trim()) return "Informe o e-mail de destino";
    if (!n.subject.trim()) return "Escreva o assunto";
    return n.message.trim() ? null : "Escreva a mensagem";
  }
  if (!n.to.trim()) return "Digite o número de destino";
  if (isWelcomeTemplateIncomplete(n.meta_template)) return "Preencha os campos do template";
  return n.message.trim() || n.meta_template ? null : "Escreva a mensagem";
}

interface Props {
  notification: StageNotification;
  customFields: Array<{ field_name: string; label: string }>;
  open: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<StageNotification>) => void;
  onRemove: () => void;
}

/** Avisa alguém de fora do card por e-mail (SMTP) ou WhatsApp. */
export function StageNotificationItem({ notification: n, customFields, open, onToggle, onChange, onRemove }: Props) {
  const isEmail = n.channel === "email";

  return (
    <StageAutomationItem
      icon={isEmail ? Mail : BellRing}
      title={isEmail ? "Notificar por e-mail" : "Notificar no WhatsApp"}
      summary={`${n.trigger === "deal_won" ? "Ao marcar como Ganho" : "Ao entrar na coluna"} → ${n.to}`}
      error={getNotificationError(n)}
      open={open}
      onToggle={onToggle}
      onRemove={onRemove}
    >
      {isEmail && <SmtpNotice />}

      <Label className="text-[10px] text-muted-foreground">Quando</Label>
      <Select value={n.trigger} onValueChange={(v) => onChange({ trigger: v as StageNotification["trigger"] })}>
        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="stage_enter">O card acabou de entrar nesta coluna</SelectItem>
          <SelectItem value="deal_won">O card desta coluna for marcado como Ganho</SelectItem>
        </SelectContent>
      </Select>

      <Label className="text-[10px] text-muted-foreground" htmlFor={`to-${n.id}`}>
        {isEmail ? "E-mails de destino (separe por vírgula)" : "Números de destino com DDD (separe por vírgula)"}
      </Label>
      <Input
        id={`to-${n.id}`}
        className="h-8 text-xs"
        value={n.to}
        onChange={(e) => onChange({ to: e.target.value })}
        placeholder={isEmail ? "gerente@empresa.com, {vendedor_email}" : "(11) 99999-9999"}
      />

      {isEmail && (
        <>
          <Label className="text-[10px] text-muted-foreground" htmlFor={`subject-${n.id}`}>Assunto</Label>
          <Input
            id={`subject-${n.id}`}
            className="h-8 text-xs"
            value={n.subject}
            onChange={(e) => onChange({ subject: e.target.value })}
            placeholder="Novo card: {deal_title}"
          />
        </>
      )}

      {!isEmail && <ConnectionSelect value={n.connection_id} onChange={(connection_id) => onChange({ connection_id })} />}

      <Label className="text-[10px] text-muted-foreground" htmlFor={`message-${n.id}`}>
        {isEmail ? "Mensagem" : "Mensagem (conexão UAZAPI)"}
      </Label>
      <Textarea
        id={`message-${n.id}`}
        className="text-xs"
        rows={4}
        value={n.message}
        onChange={(e) => onChange({ message: e.target.value })}
        placeholder="O lead {nome} ({telefone}) entrou em {deal_stage_name}. Vendedor: {vendedor}"
      />
      <div className="flex flex-wrap gap-1">
        {[...VARIABLES, ...customFields.map((f) => f.field_name).filter((f) => /^[\w.]+$/.test(f))].map((v) => (
          <button key={v} type="button" onClick={() => onChange({ message: `${n.message}{${v}}` })}>
            <Badge variant="secondary" className="h-4 px-1 text-[9px] hover:bg-primary hover:text-primary-foreground">{`{${v}}`}</Badge>
          </button>
        ))}
      </div>

      {!isEmail && (
        <StageWelcomeTemplate value={n.meta_template} onChange={(meta_template) => onChange({ meta_template })} />
      )}

      <p className="text-[10px] text-muted-foreground">
        Cada card gera este aviso uma única vez, em qualquer dia e horário.
        {!isEmail && " Conexão UAZAPI envia a mensagem; conexão Meta API envia o template."}
      </p>
    </StageAutomationItem>
  );
}

function SmtpNotice() {
  const { data } = useSMTPStatus();
  if (!data || data.configured) return null;
  return (
    <p className="text-[10px] text-destructive">
      SMTP não configurado: os e-mails não serão enviados até você configurar.
    </p>
  );
}

interface Connection { id: string; name: string; provider: string; status: string }

function ConnectionSelect({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { data = [], error } = useQuery({
    queryKey: ["connections-organization"],
    queryFn: () => api<Connection[]>("/api/connections?scope=organization"),
  });
  const connections = data.filter((c) => c.id === value || c.provider === "uazapi" || c.provider === "meta");

  return (
    <div className="space-y-1">
      <Label className="text-[10px] text-muted-foreground">Enviar pela conexão</Label>
      <Select value={value || "seller"} onValueChange={(v) => onChange(v === "seller" ? null : v)}>
        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="seller">Conexão padrão do vendedor do card</SelectItem>
          {connections.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name} ({c.provider === "meta" ? "Meta API" : "UAZAPI"}){c.status === "connected" ? "" : " · desconectada"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error && <p className="text-[10px] text-destructive">Não foi possível carregar as conexões.</p>}
    </div>
  );
}
