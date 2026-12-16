import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import {
  ArrowRight, Building2, CalendarClock, MessageCircle, MessageSquareReply, Phone, StickyNote, UserRound, Repeat, Flag, StopCircle, Send, RotateCcw, Layers,
} from "lucide-react";
import {
  CHANNELS, OUTCOMES, STATUS_INFO, STATUS_ORDER, CarteiraProspect, ProspectActivity, ProspectStatus,
  useCarteiraMutations, useOrgUsers, useProspectDetail,
} from "@/hooks/use-carteira";
import { formatCnpj, formatNextAction, formatPhone, fromLocalInput, toLocalInput, TEMPERATURES } from "./carteira-utils";
import { CarteiraChip } from "./CarteiraBadges";

interface Props {
  prospectId: string | null;
  onOpenChange: (open: boolean) => void;
  onRegisterContact: (p: CarteiraProspect) => void;
  onConvert: (p: CarteiraProspect) => void;
  onCadence: (p: CarteiraProspect) => void;
  onOpenProspect?: (id: string) => void;
}

const channelLabel = (v?: string | null) => CHANNELS.find((c) => c.value === v)?.label || "Contato";
const outcomeLabel = (v?: string | null) => OUTCOMES.find((o) => o.value === v)?.label;
const statusLabel = (v?: string | null) => (v && STATUS_INFO[v as ProspectStatus]?.label) || v || "";

function describe(a: ProspectActivity) {
  switch (a.type) {
    case "contact":
      return { icon: Phone, text: `${channelLabel(a.channel)}${outcomeLabel(a.outcome) ? ` · ${outcomeLabel(a.outcome)}` : ""}` };
    case "reply":
      return { icon: MessageSquareReply, text: "O contato respondeu" };
    case "note":
      return { icon: StickyNote, text: "Nota" };
    case "status_change":
      return { icon: Repeat, text: `${statusLabel(a.from_value)} → ${statusLabel(a.to_value)}` };
    case "assigned":
      return { icon: UserRound, text: a.to_value ? `Responsável: ${a.to_value}` : "Ficou sem responsável" };
    case "converted":
      return { icon: Flag, text: "Virou negociação" };
    case "cadence":
      return { icon: Send, text: a.to_value ? `Cadência: ${a.to_value}` : "Cadência" };
    case "reactivated":
      return { icon: RotateCcw, text: "Voltou para a fila" };
    case "carteira":
      return { icon: Layers, text: a.notes?.startsWith("Copiado") ? `Copiado da carteira ${a.from_value || ""}` : `Carteira: ${a.from_value || "?"} → ${a.to_value || "?"}` };
    default:
      return { icon: StickyNote, text: a.type };
  }
}

export function ProspectDetailSheet({ prospectId, onOpenChange, onRegisterContact, onConvert, onCadence, onOpenProspect }: Props) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { data, isLoading } = useProspectDetail(prospectId);
  const { data: users = [] } = useOrgUsers();
  const { update, stopCadence } = useCarteiraMutations();
  const [nextAt, setNextAt] = useState("");
  const [nextNote, setNextNote] = useState("");
  const [note, setNote] = useState("");
  const [lostReason, setLostReason] = useState("");
  const [pendingStatus, setPendingStatus] = useState<ProspectStatus | null>(null);

  const p = data?.prospect;
  useEffect(() => {
    setNextAt(toLocalInput(p?.next_action_at));
    setNextNote(p?.next_action_note || "");
    setPendingStatus(null);
    setLostReason("");
  }, [p?.id, p?.next_action_at, p?.next_action_note]);
  useEffect(() => setNote(""), [prospectId]);

  const canEdit = !!data?.can_edit && p?.status !== "convertido";
  const save = (body: Record<string, unknown>) => p && update.mutateAsync({ id: p.id, ...body });
  const [cnpjInput, setCnpjInput] = useState<string | null>(null);

  const changeStatus = async (s: ProspectStatus) => {
    if (s === "sem_interesse" && !p?.lost_reason) {
      setPendingStatus(s);
      return;
    }
    await save({ status: s });
  };

  const openChat = () => {
    if (!p) return;
    onOpenChange(false);
    navigate(data?.conversation_id ? `/chat?conversation=${data.conversation_id}` : `/chat?phone=${p.phone}`);
  };

  return (
    <Sheet open={!!prospectId} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
        {isLoading || !p ? (
          <p className="text-sm text-muted-foreground py-10 text-center">Carregando...</p>
        ) : (
          <div className="space-y-5">
            <SheetHeader className="text-left space-y-1">
              <SheetTitle className="flex items-center gap-2 flex-wrap pr-6">
                {p.name}
                <Badge variant="outline" className={STATUS_INFO[p.status].className}>{STATUS_INFO[p.status].label}</Badge>
              </SheetTitle>
              <SheetDescription className="flex flex-wrap gap-x-3 gap-y-1 items-center">
                <CarteiraChip name={p.carteira_name} color={p.carteira_color} />
                <span>{formatPhone(p.phone)}</span>
                {p.company_name && <span className="inline-flex items-center gap-1"><Building2 className="h-3.5 w-3.5" />{p.company_name}</span>}
                {p.source && <span>Origem: {p.source}</span>}
                <span>{p.attempts} {p.attempts === 1 ? "tentativa" : "tentativas"}</span>
              </SheetDescription>
            </SheetHeader>

            <div className="space-y-1 rounded-lg border p-3 text-sm">
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-xs text-muted-foreground">CNPJ</span>
                {cnpjInput === null ? (
                  <>
                    <span className="flex-1">{p.cnpj ? formatCnpj(p.cnpj) : <span className="text-muted-foreground">Não informado</span>}</span>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setCnpjInput(p.cnpj || "")}>{p.cnpj ? "Alterar" : "Informar"}</Button>
                  </>
                ) : (
                  <>
                    <Input className="h-8 flex-1" inputMode="numeric" autoFocus value={cnpjInput} onChange={(e) => setCnpjInput(e.target.value)} placeholder="00.000.000/0000-00" />
                    <Button size="sm" className="h-8" disabled={update.isPending} onClick={async () => { try { await save({ cnpj: cnpjInput }); setCnpjInput(null); } catch { /* erro já avisado */ } }}>Salvar</Button>
                    <Button size="sm" variant="ghost" className="h-8" onClick={() => setCnpjInput(null)}>Cancelar</Button>
                  </>
                )}
              </div>
              {p.linked_company_name && (
                <div className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-xs text-muted-foreground">Empresa</span>
                  <span className="inline-flex items-center gap-1"><Building2 className="h-3.5 w-3.5" />{p.linked_company_name}</span>
                </div>
              )}
              {p.segment_name && (
                <div className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-xs text-muted-foreground">Segmento</span>
                  <span className="rounded px-1.5 py-0.5 text-[11px] font-medium text-white" style={{ background: p.segment_color || "#6366f1" }}>{p.segment_name}</span>
                </div>
              )}
              {(p.city || p.state) && (
                <div className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-xs text-muted-foreground">Região</span>
                  <span>{[p.city, p.state].filter(Boolean).join(" / ")}</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={openChat}>
                <MessageCircle className="h-4 w-4 mr-2" />Abrir conversa
              </Button>
              {canEdit && (
                <Button size="sm" onClick={() => onRegisterContact(p)}>
                  <Phone className="h-4 w-4 mr-2" />Registrar contato
                </Button>
              )}
              {p.status !== "convertido" && canEdit && (
                <Button size="sm" variant="outline" onClick={() => onConvert(p)}>
                  <ArrowRight className="h-4 w-4 mr-2" />Virar negociação
                </Button>
              )}
              {p.status === "convertido" && p.converted_deal_id && (
                <Button size="sm" variant="outline" onClick={() => navigate(`/crm/negociacoes?deal=${p.converted_deal_id}`)}>
                  <ArrowRight className="h-4 w-4 mr-2" />Ver negociação
                </Button>
              )}
            </div>

            {(p.other_carteiras?.length || 0) > 0 && (
              <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-3 space-y-2">
                <p className="text-sm font-medium flex items-center gap-2 text-sky-800">
                  <Layers className="h-4 w-4" />Este contato também está em outra carteira
                </p>
                {p.other_carteiras!.map((o) => (
                  <button
                    key={o.prospect_id}
                    type="button"
                    disabled={!onOpenProspect}
                    onClick={() => onOpenProspect?.(o.prospect_id)}
                    className="w-full flex items-center gap-2 text-sm text-left rounded-md bg-background border px-2 py-1.5 hover:bg-muted disabled:cursor-default"
                  >
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: o.color || "#6366f1" }} />
                    <span className="font-medium">{o.name}</span>
                    <Badge variant="outline" className={cn("ml-auto", STATUS_INFO[o.status]?.className)}>{STATUS_INFO[o.status]?.label || o.status}</Badge>
                    <span className="text-xs text-muted-foreground">{o.responsible_name || "sem responsável"}</span>
                  </button>
                ))}
              </div>
            )}

            {!data?.can_edit && (
              <p className="text-sm text-muted-foreground rounded-md border p-2">
                Este contato é de {p.responsible_name || "outro responsável"}. Você pode ver, mas não alterar.
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Situação</Label>
                <Select value={p.status} onValueChange={(v) => changeStatus(v as ProspectStatus)} disabled={!canEdit}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {STATUS_ORDER.filter((s) => s !== "convertido" || p.status === "convertido").map((s) => (
                      <SelectItem key={s} value={s}>{STATUS_INFO[s].label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Responsável</Label>
                {data?.can_manage ? (
                  <Select
                    value={p.responsible_user_id || "none"}
                    onValueChange={(v) => save({ responsible_user_id: v === "none" ? null : v })}
                    disabled={p.status === "convertido"}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sem responsável</SelectItem>
                      {users.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : p.responsible_user_id ? (
                  <p className="text-sm h-10 flex items-center">{p.responsible_name}</p>
                ) : (
                  <Button variant="outline" className="w-full" onClick={() => save({ responsible_user_id: user?.id })}>
                    Pegar para mim
                  </Button>
                )}
              </div>
            </div>

            {pendingStatus === "sem_interesse" && (
              <div className="space-y-2 rounded-lg border border-rose-200 p-3">
                <Label>Motivo de não ter interesse *</Label>
                <Input value={lostReason} onChange={(e) => setLostReason(e.target.value)} placeholder="Ex.: já tem fornecedor" />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPendingStatus(null)}>Cancelar</Button>
                  <Button size="sm" disabled={!lostReason.trim()} onClick={async () => { await save({ status: "sem_interesse", lost_reason: lostReason.trim() }); setPendingStatus(null); }}>
                    Confirmar
                  </Button>
                </div>
              </div>
            )}
            {p.status === "sem_interesse" && p.lost_reason && (
              <p className="text-sm"><span className="text-muted-foreground">Motivo:</span> {p.lost_reason}</p>
            )}

            <div className="space-y-1.5">
              <Label>Temperatura</Label>
              <div className="flex gap-2">
                {TEMPERATURES.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => save({ temperature: p.temperature === t.value ? null : t.value })}
                    className={cn(
                      "px-3 py-1.5 rounded-full border text-sm inline-flex items-center gap-1.5 disabled:opacity-60",
                      p.temperature === t.value ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"
                    )}
                  >
                    <span className={cn("h-2 w-2 rounded-full", t.dot)} />{t.label}
                  </button>
                ))}
              </div>
            </div>

            {p.cadence_name ? (
              <div className="space-y-2 rounded-lg border border-violet-200 bg-violet-50/60 p-3">
                <Label className="flex items-center gap-2 text-violet-800"><Repeat className="h-4 w-4" />Em cadência: {p.cadence_name}</Label>
                <p className="text-sm">
                  {Math.min(p.cadence_step || 0, p.cadence_total || 0)} de {p.cadence_total} mensagens enviadas
                  {(p.cadence_step || 0) >= (p.cadence_total || 0)
                    ? " · esperando resposta"
                    : p.cadence_next_at ? ` · próxima ${formatNextAction(p.cadence_next_at)}` : ""}
                </p>
                <p className="text-xs text-muted-foreground">Para sozinha se o contato responder.</p>
                {canEdit && (
                  <Button size="sm" variant="outline" onClick={() => stopCadence.mutate(p.id)} disabled={stopCadence.isPending}>
                    <StopCircle className="h-4 w-4 mr-2" />Parar cadência
                  </Button>
                )}
              </div>
            ) : canEdit && ["novo", "em_contato", "sem_resposta"].includes(p.status) ? (
              <Button size="sm" variant="outline" onClick={() => onCadence(p)}>
                <Repeat className="h-4 w-4 mr-2" />Colocar em cadência
              </Button>
            ) : null}

            {STATUS_INFO[p.status].active && (
              <div className="space-y-2 rounded-lg border p-3 bg-muted/30">
                <Label className="flex items-center gap-2"><CalendarClock className="h-4 w-4" />Próximo passo</Label>
                {p.next_action_at ? (
                  <p className={cn("text-sm font-medium", p.is_overdue && "text-rose-600")}>
                    {formatNextAction(p.next_action_at)}{p.is_overdue ? " · atrasado" : ""}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">Nenhum próximo passo marcado</p>
                )}
                {canEdit && (
                  <>
                    <div className="grid grid-cols-[1fr_auto] gap-2">
                      <Input type="datetime-local" value={nextAt} onChange={(e) => setNextAt(e.target.value)} />
                      <Button
                        variant="outline"
                        onClick={() => save({ next_action_at: fromLocalInput(nextAt), next_action_note: nextNote })}
                        disabled={update.isPending}
                      >
                        Salvar
                      </Button>
                    </div>
                    <Input value={nextNote} onChange={(e) => setNextNote(e.target.value)} placeholder="O que fazer" />
                  </>
                )}
                {!canEdit && p.next_action_note && <p className="text-sm">{p.next_action_note}</p>}
              </div>
            )}

            {canEdit && (
              <div className="space-y-2">
                <Label>Adicionar nota</Label>
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Algo importante sobre este contato" />
                <div className="flex justify-end">
                  <Button size="sm" variant="outline" disabled={!note.trim() || update.isPending} onClick={async () => { await save({ note }); setNote(""); }}>
                    Salvar nota
                  </Button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label>Histórico</Label>
              {data?.activities.length === 0 && <p className="text-sm text-muted-foreground">Nada registrado ainda.</p>}
              <div className="space-y-3">
                {data?.activities.map((a) => {
                  const d = describe(a);
                  const Icon = d.icon;
                  return (
                    <div key={a.id} className="flex gap-3 text-sm">
                      <div className="mt-0.5 h-7 w-7 shrink-0 rounded-full bg-muted flex items-center justify-center">
                        <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between gap-2">
                          <span className="font-medium">{d.text}</span>
                          <span className="text-xs text-muted-foreground shrink-0">{format(parseISO(a.created_at), "dd/MM HH:mm")}</span>
                        </div>
                        {a.user_name && <p className="text-xs text-muted-foreground">{a.user_name}</p>}
                        {a.notes && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{a.notes}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
