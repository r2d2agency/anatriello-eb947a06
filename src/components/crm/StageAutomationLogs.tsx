import { format, parseISO } from "date-fns";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { useStageAutomationLogs } from "@/hooks/use-crm-automation";
import { History, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

const ACTION_LABELS: Record<string, string> = {
  card_copied: "Card copiado",
  card_moved: "Card movido",
  card_action_skipped: "Ação de card ignorada",
  card_action_failed: "Erro na ação de card",
  automation_started: "Automação iniciada",
  automation_failed: "Erro na automação",
  connection_selected: "Conexão escolhida",
  flow_triggered: "Fluxo disparado",
  flow_failed: "Erro ao disparar fluxo",
  outside_hours_flow_triggered: "Fluxo fora do horário disparado",
  follow_up_sent: "Follow-up enviado",
  message_received: "Lead respondeu",
  timeout_move: "Movido por falta de resposta",
  manual_cancel: "Automação cancelada",
  condition_matched: "Condição atendida",
  notification_queued: "E-mail na fila de envio",
  notification_email_sent: "E-mail de notificação enviado",
  notification_sent: "Notificação enviada no WhatsApp",
  notification_skipped: "Notificação não enviada",
  notification_failed: "Erro na notificação",
  welcome_message_sent: "Boas-vindas enviada",
  welcome_message_skipped: "Boas-vindas não enviada",
  welcome_message_failed: "Erro na mensagem de boas-vindas",
};

// Motivos gravados como código pelo envio de boas-vindas
const REASON_LABELS: Record<string, string> = {
  no_assigned_user: "Card sem vendedor responsável",
  no_default_connection: "Vendedor sem conexão padrão conectada (UAZAPI ou Meta)",
  meta_template_missing: "Conexão Meta: escolha um template na mensagem de boas-vindas",
  welcome_text_missing: "Conexão UAZAPI: escreva o texto da mensagem de boas-vindas",
  notification_template_missing: "Conexão Meta: escolha um template na notificação",
  notification_text_missing: "Conexão UAZAPI: escreva a mensagem da notificação",
  no_default_uazapi_connection: "Vendedor sem conexão UAZAPI padrão conectada",
};

export function StageAutomationLogs({ stageId, enabled }: { stageId: string; enabled: boolean }) {
  const { data: logs, isLoading, isFetching, error, refetch } = useStageAutomationLogs(stageId, enabled);

  return (
    <div className="space-y-1 pt-2 border-t">
      <div className="flex items-center justify-between">
        <Label className="text-xs flex items-center gap-1 font-medium">
          <History className="h-3 w-3" />
          Últimas execuções
        </Label>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => refetch()} aria-label="Atualizar execuções">
          <RefreshCw className={cn("h-3 w-3", isFetching && "animate-spin")} />
        </Button>
      </div>

      {error && <p className="text-[10px] text-destructive">Erro ao carregar: {(error as Error).message}</p>}
      {!isLoading && !error && !logs?.length && (
        <p className="text-[10px] text-muted-foreground">Nenhuma execução registrada nesta etapa.</p>
      )}

      <div className="max-h-48 overflow-y-auto space-y-1">
        {logs?.map((log) => {
          const details = log.details || {};
          const warnings = Array.isArray(details.warnings) ? `Não copiado: ${details.warnings.join("; ")}` : null;
          const owner = details.owner_name ? `Responsável: ${details.owner_name}` : details.owner_warning;
          const info = [details.target, owner, REASON_LABELS[String(details.reason)] || details.reason, details.error, warnings].filter(Boolean).join(" · ");
          return (
            <div key={log.id} className="text-[10px] p-1.5 bg-background rounded border">
              <div className="flex justify-between gap-2">
                <span className={cn("font-medium", log.action.endsWith("_failed") && "text-destructive")}>
                  {ACTION_LABELS[log.action] || log.action}
                </span>
                <span className="text-muted-foreground shrink-0">
                  {format(parseISO(log.created_at), "dd/MM HH:mm")}
                </span>
              </div>
              <p className="text-muted-foreground break-words">
                {log.deal_title}{info && `: ${info}`}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
