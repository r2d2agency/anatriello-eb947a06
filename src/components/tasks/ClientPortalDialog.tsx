import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Bell, Check, Instagram, Copy, ExternalLink, Eye, EyeOff, ImagePlus, Loader2, MessageCircle, RefreshCw, Trash2 } from "lucide-react";
import { useUpload } from "@/hooks/use-upload";
import { useAuth } from "@/contexts/AuthContext";
import { useConnections } from "@/hooks/use-connections";
import { toast } from "sonner";
import { TaskBoard, TaskBoardColumn, useClientPortal, useTaskColumnMutations } from "@/hooks/use-task-boards";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  board: TaskBoard;
  columns: TaskBoardColumn[];
  columnMut: ReturnType<typeof useTaskColumnMutations>;
}

/** Compartilhar o quadro com o cliente: link, nome do cliente e o que ele enxerga */
export function ClientPortalDialog({ open, onOpenChange, board, columns, columnMut }: Props) {
  const portal = useClientPortal();
  const { user, modulesEnabled } = useAuth();
  const socialModule = modulesEnabled?.social_media === true || user?.is_superadmin === true;
  const [clientName, setClientName] = useState(board.client_name || "");
  const [copied, setCopied] = useState(false);
  const [welcome, setWelcome] = useState(board.client_welcome || "");
  const [phones, setPhones] = useState(board.client_whatsapp || "");
  const [handle, setHandle] = useState(board.social_handle || "");
  const { uploadFile, isUploading } = useUpload();
  const { data: connections = [] } = useConnections({ scope: "organization" });
  const sendable = connections.filter((c) => c.provider !== "meta");

  useEffect(() => {
    if (!open) return;
    setClientName(board.client_name || "");
    setWelcome(board.client_welcome || "");
    setPhones(board.client_whatsapp || "");
    setHandle(board.social_handle || "");
  }, [open, board.id, board.client_name, board.client_welcome, board.client_whatsapp]);

  const save = (body: Omit<Parameters<typeof portal.mutate>[0], "boardId">) =>
    portal.mutate({ boardId: board.id, ...body });

  const uploadLogo = async (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast.error("Envie uma imagem (PNG, JPG ou SVG)");
    const url = await uploadFile(file);
    if (url) save({ client_logo_url: url });
  };

  const enabled = !!board.client_portal_enabled;
  const link = board.client_portal_token ? `${window.location.origin}/t/${board.client_portal_token}` : "";
  const sorted = [...columns].sort((a, b) => a.position - b.position);

  const toggle = (value: boolean) =>
    portal.mutate(
      { boardId: board.id, enabled: value, client_name: clientName || board.name },
      { onSuccess: () => toast.success(value ? "Link do cliente ligado" : "Link desligado: o cliente não acessa mais") }
    );

  const saveName = () => {
    if ((board.client_name || "") === clientName.trim()) return;
    portal.mutate({ boardId: board.id, client_name: clientName });
  };

  const regenerate = () => {
    if (!confirm("Gerar um link novo? O link antigo para de funcionar na hora.")) return;
    portal.mutate({ boardId: board.id, regenerate: true }, { onSuccess: () => toast.success("Link novo gerado") });
  };

  const copy = async () => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
    toast.success("Link copiado");
    setTimeout(() => setCopied(false), 1500);
  };

  const whatsappText = encodeURIComponent(
    `Olá${clientName ? `, ${clientName}` : ""}! Por este link você abre seus pedidos (com texto, fotos, vídeos e arquivos) e acompanha o andamento de cada um: ${link}`
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Link do cliente</DialogTitle>
          <DialogDescription>
            O cliente abre pedidos e acompanha cada um no Kanban. Só a sua equipe muda etapa, prazo e responsável.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 min-w-0">
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Compartilhar este quadro</p>
              <p className="text-xs text-muted-foreground">{enabled ? "Quem tiver o link vê os cards liberados." : "Desligado: o link não abre."}</p>
            </div>
            <Switch checked={enabled} onCheckedChange={toggle} disabled={portal.isPending} aria-label="Compartilhar com o cliente" />
          </div>

          <div className="space-y-2">
            <Label htmlFor="portal-client-name">Nome do cliente</Label>
            <Input id="portal-client-name" value={clientName} onChange={(e) => setClientName(e.target.value)} onBlur={saveName} placeholder="Ex: Padaria Sol" maxLength={255} />
          </div>

          <div className="space-y-2">
            <Label>Logo do cliente</Label>
            <div className="flex items-center gap-3">
              <div className="h-14 w-14 shrink-0 rounded-md border bg-muted/40 flex items-center justify-center overflow-hidden">
                {board.client_logo_url ? <img src={board.client_logo_url} alt="Logo" className="h-full w-full object-contain" /> : <ImagePlus className="h-5 w-5 text-muted-foreground" />}
              </div>
              <label>
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { uploadLogo(e.target.files?.[0]); e.target.value = ""; }} />
                <Button variant="outline" size="sm" asChild>
                  <span>{isUploading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <ImagePlus className="h-4 w-4 mr-2" />}{board.client_logo_url ? "Trocar logo" : "Enviar logo"}</span>
                </Button>
              </label>
              {board.client_logo_url && (
                <Button variant="ghost" size="icon" aria-label="Remover logo" onClick={() => save({ client_logo_url: null })}><Trash2 className="h-4 w-4" /></Button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="portal-welcome">Mensagem no topo do link</Label>
            <Textarea
              id="portal-welcome" rows={2} value={welcome} maxLength={2000}
              onChange={(e) => setWelcome(e.target.value)}
              onBlur={() => { if ((board.client_welcome || "") !== welcome.trim()) save({ client_welcome: welcome }); }}
              placeholder="Ex: Olá! Aqui você pede ajustes e acompanha cada entrega. Respondemos em até 1 dia útil."
            />
          </div>

          {enabled && link && (
            <div className="space-y-2 min-w-0">
              <Label>Link</Label>
              <div className="flex gap-2 min-w-0">
                <Input value={link} readOnly className="font-mono text-xs min-w-0" onFocus={(e) => e.target.select()} />
                <Button variant="outline" size="icon" onClick={copy} aria-label="Copiar link" className="shrink-0">
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild>
                  <a href={`https://wa.me/?text=${whatsappText}`} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-2" />Enviar no WhatsApp</a>
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <a href={link} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4 mr-2" />Ver como o cliente</a>
                </Button>
                <Button variant="ghost" size="sm" onClick={regenerate} disabled={portal.isPending}>
                  <RefreshCw className="h-4 w-4 mr-2" />Gerar outro link
                </Button>
              </div>
            </div>
          )}

          {socialModule && <div className="space-y-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium flex items-center gap-2"><Instagram className="h-4 w-4" />Social Mídia</p>
                <p className="text-xs text-muted-foreground">O cliente aprova, pede ajuste ou reprova as artes (foto, carrossel e Reels) vendo como fica no Instagram.</p>
              </div>
              <Switch checked={!!board.social_enabled} onCheckedChange={(v) => save({ social_enabled: v })} aria-label="Ligar Social Mídia" />
            </div>
            {board.social_enabled && (
              <div className="space-y-1">
                <Label htmlFor="portal-handle" className="text-xs">@ do Instagram do cliente</Label>
                <Input
                  id="portal-handle" value={handle} placeholder="padariasol" maxLength={60}
                  onChange={(e) => setHandle(e.target.value)}
                  onBlur={() => { if ((board.social_handle || "") !== handle.replace(/^@+/, "").trim()) save({ social_handle: handle }); }}
                />
                <p className="text-[10px] text-muted-foreground">Aparece na prévia. A foto do perfil é a logo do cliente.</p>
              </div>
            )}
          </div>}

          <div className="space-y-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium flex items-center gap-2"><Bell className="h-4 w-4" />Avisar o cliente no WhatsApp</p>
                <p className="text-xs text-muted-foreground">Quando o card muda de etapa, recebe mensagem ou arquivo seu, ou pede aprovação. No máximo 1 aviso por card a cada 10 min.</p>
              </div>
              <Switch
                checked={!!board.client_notify_enabled}
                onCheckedChange={(v) => save({ client_notify_enabled: v })}
                aria-label="Avisar o cliente no WhatsApp"
              />
            </div>
            {board.client_notify_enabled && (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="portal-phones" className="text-xs">WhatsApp do cliente</Label>
                  <Input
                    id="portal-phones" value={phones} onChange={(e) => setPhones(e.target.value)} placeholder="(11) 98888-7777"
                    onBlur={() => { if ((board.client_whatsapp || "") !== phones.trim()) save({ client_whatsapp: phones }); }}
                  />
                  <p className="text-[10px] text-muted-foreground">Mais de um? Separe por vírgula.</p>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Enviar pela conexão</Label>
                  <Select value={board.client_notify_connection_id || ""} onValueChange={(v) => save({ client_notify_connection_id: v })}>
                    <SelectTrigger><SelectValue placeholder="Escolha" /></SelectTrigger>
                    <SelectContent>
                      {sendable.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.name}{c.status !== "connected" ? " (desconectada)" : ""}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground">Conexões da API oficial (Meta) não entram: exigem template.</p>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label>O que o cliente vê</Label>
            <p className="text-xs text-muted-foreground">
              Esconda colunas internas e, se quiser, dê outro nome para a etapa. Pedidos novos entram na primeira coluna visível.
            </p>
            <div className="rounded-lg border divide-y">
              {sorted.map((col) => {
                const visible = col.client_visible !== false;
                return (
                  <div key={col.id} className="flex items-center gap-2 p-2 min-w-0">
                    <Button
                      variant="ghost" size="icon" className="h-8 w-8 shrink-0"
                      onClick={() => columnMut.updateColumn.mutate({ id: col.id, client_visible: !visible })}
                      title={visible ? "O cliente vê esta coluna. Clique para esconder." : "Escondida do cliente. Clique para mostrar."}
                      aria-label={visible ? `Esconder ${col.name} do cliente` : `Mostrar ${col.name} ao cliente`}
                    >
                      {visible ? <Eye className="h-4 w-4 text-primary" /> : <EyeOff className="h-4 w-4 text-muted-foreground" />}
                    </Button>
                    <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: col.color }} />
                    <span className={visible ? "text-sm w-28 truncate shrink-0" : "text-sm w-28 truncate shrink-0 text-muted-foreground line-through"}>{col.name}</span>
                    <Input
                      key={`${col.id}-${col.client_label ?? ""}`}
                      defaultValue={col.client_label || ""}
                      disabled={!visible}
                      placeholder={`Para o cliente: ${col.name}`}
                      className="h-8 text-xs flex-1 min-w-0"
                      onBlur={(e) => {
                        if ((col.client_label || "") !== e.target.value.trim()) columnMut.updateColumn.mutate({ id: col.id, client_label: e.target.value });
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">Dentro de cada card você escolhe quais comentários e anexos o cliente vê.</p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
