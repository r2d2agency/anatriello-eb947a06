import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MainLayout } from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  Bot, Check, EyeOff, Eye, ExternalLink, Facebook, Instagram, Loader2, MessageCircle, Pencil, Plus, Reply, RotateCcw, Search, Trash2,
} from "lucide-react";

type Account = { id: string; kind: "instagram_account" | "facebook_page"; external_name: string | null };
type CommentReply = { id: string; author_name: string | null; text: string; from_page: boolean; at: string; by: string | null; auto: boolean };
type SocialComment = {
  id: string; platform: "instagram" | "facebook"; media_permalink: string | null; media_caption: string | null; media_thumb: string | null;
  author_name: string | null; text: string; hidden: boolean; status: "new" | "replied" | "done"; handled_at: string | null; commented_at: string;
  handled_by_name: string | null; auto_rule_name: string | null; account_id: string; account_name: string | null; replies: CommentReply[];
};
type Rule = {
  id: string; name: string; instagram_account_id: string | null; trigger_type: "any_comment" | "keyword"; trigger_value: string | null;
  reply_text: string | null; dm_text: string | null; is_active: boolean; settings: { hide?: boolean; media_id?: string | null }; hits: number;
  account_name?: string | null;
};
type ListResponse = { comments: SocialComment[]; total: number; new_count: number; accounts: Account[]; can_manage: boolean };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Erro");
const when = (d: string) => new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const PlatformIcon = ({ p, className }: { p: "instagram" | "facebook"; className?: string }) =>
  p === "instagram" ? <Instagram className={cn("text-pink-600", className)} /> : <Facebook className={cn("text-blue-600", className)} />;

function CommentCard({ c, onChanged }: { c: SocialComment; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [priv, setPriv] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (key: string, path: string, body: object, ok: string) => {
    setBusy(key);
    try {
      await api(`/api/social-comments/${c.id}/${path}`, { method: "POST", body, auth: true });
      toast.success(ok);
      if (key === "reply") { setReply(""); setPriv(""); setOpen(false); }
      onChanged();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(null); }
  };
  return (
    <div className={cn("rounded-lg border bg-card p-3", c.status === "new" && "border-l-4 border-l-primary", c.hidden && "opacity-70")}>
      <div className="flex gap-3">
        {c.media_thumb ? (
          <a href={c.media_permalink || undefined} target="_blank" rel="noreferrer" className="shrink-0">
            <img src={c.media_thumb} alt="" className="h-14 w-14 rounded object-cover" loading="lazy" />
          </a>
        ) : <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded bg-muted"><PlatformIcon p={c.platform} className="h-5 w-5" /></div>}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <PlatformIcon p={c.platform} className="h-3.5 w-3.5" />
            <span className="font-medium text-foreground">{c.author_name || "Alguém"}</span>
            <span>em {c.account_name}</span>
            <span>· {when(c.commented_at)}</span>
            {c.hidden && <span className="inline-flex items-center gap-0.5 text-amber-700"><EyeOff className="h-3 w-3" />oculto</span>}
            {c.status !== "new" && (
              <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400">
                <Check className="h-3 w-3" />{c.status === "replied" ? "respondido" : "resolvido"}{c.auto_rule_name ? ` (automático: ${c.auto_rule_name})` : c.handled_by_name ? ` por ${c.handled_by_name.split(" ")[0]}` : ""}
              </span>
            )}
          </div>
          <p className="whitespace-pre-wrap break-words text-sm">{c.text}</p>
          {c.media_caption && (
            <p className="truncate text-[11px] text-muted-foreground">
              No post: {c.media_caption}
              {c.media_permalink && <a href={c.media_permalink} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center gap-0.5 underline">abrir<ExternalLink className="h-3 w-3" /></a>}
            </p>
          )}
          {c.replies.length > 0 && (
            <div className="mt-1 space-y-1 border-l-2 pl-3">
              {c.replies.map((r) => (
                <div key={r.id} className="text-sm">
                  <span className={cn("text-xs font-medium", r.from_page && "text-primary")}>
                    {r.from_page ? (r.auto ? "Resposta automática" : r.by ? `Você (${r.by.split(" ")[0]})` : "Sua conta") : r.author_name || "Alguém"}
                  </span>
                  <span className="ml-1 text-[11px] text-muted-foreground">{when(r.at)}</span>
                  <p className="whitespace-pre-wrap break-words">{r.text}</p>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5 pt-1">
            <Button size="sm" variant={open ? "secondary" : "outline"} className="h-7 text-xs" onClick={() => setOpen((v) => !v)}><Reply className="mr-1 h-3.5 w-3.5" />Responder</Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={!!busy} onClick={() => act("hide", "hide", { hidden: !c.hidden }, c.hidden ? "Comentário visível de novo" : "Comentário ocultado")}>
              {busy === "hide" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : c.hidden ? <Eye className="mr-1 h-3.5 w-3.5" /> : <EyeOff className="mr-1 h-3.5 w-3.5" />}{c.hidden ? "Mostrar" : "Ocultar"}
            </Button>
            {c.status === "new" ? (
              <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={!!busy} onClick={() => act("status", "status", { status: "done" }, "Marcado como resolvido")}><Check className="mr-1 h-3.5 w-3.5" />Resolvido</Button>
            ) : (
              <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={!!busy} onClick={() => act("status", "status", { status: "new" }, "Voltou para Novos")}><RotateCcw className="mr-1 h-3.5 w-3.5" />Reabrir</Button>
            )}
          </div>
          {open && (
            <div className="space-y-2 pt-1">
              <Textarea rows={2} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Resposta pública no comentário" />
              <Textarea rows={2} value={priv} onChange={(e) => setPriv(e.target.value)} placeholder="Mensagem no privado (opcional): chega no direct / Messenger da pessoa" />
              <Button size="sm" disabled={(!reply.trim() && !priv.trim()) || !!busy} onClick={() => act("reply", "reply", { text: reply, private_text: priv }, "Resposta enviada")}>
                {busy === "reply" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Enviar
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const blankRule = (): Partial<Rule> => ({ name: "", instagram_account_id: null, trigger_type: "keyword", trigger_value: "", reply_text: "", dm_text: "", is_active: true, settings: { hide: false } });

function RulesDialog({ open, onOpenChange, accounts, canManage }: { open: boolean; onOpenChange: (v: boolean) => void; accounts: Account[]; canManage: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["comment-rules"], queryFn: () => api<{ rules: Rule[] }>("/api/social-comments/rules", { auth: true }), enabled: open });
  const [edit, setEdit] = useState<Partial<Rule> | null>(null);
  const save = useMutation({
    mutationFn: (r: Partial<Rule>) => api(r.id ? `/api/social-comments/rules/${r.id}` : "/api/social-comments/rules", { method: r.id ? "PUT" : "POST", body: r, auth: true }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["comment-rules"] }); setEdit(null); toast.success("Resposta automática salva"); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/social-comments/rules/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["comment-rules"] }); toast.success("Apagada"); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const set = (p: Partial<Rule>) => setEdit((e) => ({ ...e, ...p }));
  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) setEdit(null); }}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Respostas automáticas</DialogTitle>
          <DialogDescription>Quando alguém comenta, a primeira regra que combinar responde sozinha (uma vez por comentário). Use {"{nome}"} para o nome da pessoa.</DialogDescription>
        </DialogHeader>
        {edit ? (
          <div className="space-y-3">
            <div className="space-y-1"><Label>Nome</Label><Input value={edit.name || ""} onChange={(e) => set({ name: e.target.value })} placeholder="Ex.: Preço no privado" /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Conta</Label>
                <Select value={edit.instagram_account_id || "all"} onValueChange={(v) => set({ instagram_account_id: v === "all" ? null : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas as contas</SelectItem>
                    {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.kind === "instagram_account" ? "Instagram" : "Facebook"} · {a.external_name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Quando</Label>
                <Select value={edit.trigger_type} onValueChange={(v) => set({ trigger_type: v as Rule["trigger_type"] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="keyword">O comentário tiver uma palavra</SelectItem>
                    <SelectItem value="any_comment">Qualquer comentário</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {edit.trigger_type === "keyword" && (
              <div className="space-y-1"><Label>Palavras (separe por vírgula)</Label><Input value={edit.trigger_value || ""} onChange={(e) => set({ trigger_value: e.target.value })} placeholder="preço, valor, quanto custa" /></div>
            )}
            <div className="space-y-1"><Label>Resposta pública</Label><Textarea rows={2} value={edit.reply_text || ""} onChange={(e) => set({ reply_text: e.target.value })} placeholder="Oi {nome}! Te mandei no direct 😉" /></div>
            <div className="space-y-1"><Label>Mensagem no privado (opcional)</Label><Textarea rows={3} value={edit.dm_text || ""} onChange={(e) => set({ dm_text: e.target.value })} placeholder="Oi {nome}, o valor é..." /></div>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={!!edit.settings?.hide} onCheckedChange={(v) => set({ settings: { ...edit.settings, hide: !!v } })} />Ocultar o comentário depois de responder</label>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEdit(null)}>Voltar</Button>
              <Button disabled={save.isPending} onClick={() => save.mutate(edit)}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salvar</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-2">
            {isLoading && <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>}
            {data?.rules.map((r) => (
              <div key={r.id} className="flex items-start gap-3 rounded-md border p-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.trigger_type === "keyword" ? `Quando tiver: ${r.trigger_value}` : "Qualquer comentário"} · {r.account_name || "todas as contas"} · usada {r.hits}x
                  </p>
                  <p className="truncate text-xs">{[r.reply_text && "responde em público", r.dm_text && "manda no privado", r.settings?.hide && "oculta"].filter(Boolean).join(", ")}</p>
                </div>
                {canManage && (
                  <div className="flex items-center gap-1">
                    <Switch checked={r.is_active} onCheckedChange={(v) => save.mutate({ id: r.id, is_active: v })} aria-label="Ligada" />
                    <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setEdit(r)} aria-label="Editar"><Pencil className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => remove.mutate(r.id)} aria-label="Apagar"><Trash2 className="h-4 w-4" /></Button>
                  </div>
                )}
              </div>
            ))}
            {data && data.rules.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">Nenhuma resposta automática ainda.</p>}
            {canManage && <Button onClick={() => setEdit(blankRule())}><Plus className="mr-2 h-4 w-4" />Nova resposta automática</Button>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function Comentarios() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<"new" | "handled" | "all">("new");
  const [account, setAccount] = useState("all");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [rulesOpen, setRulesOpen] = useState(false);
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 400); return () => clearTimeout(t); }, [search]);
  useEffect(() => setPage(0), [status, account, q]);
  const params = new URLSearchParams({ status, limit: "50", offset: String(page * 50) });
  if (account !== "all") params.set("account", account);
  if (q) params.set("q", q);
  const { data, isLoading } = useQuery({
    queryKey: ["social-comments", status, account, q, page],
    queryFn: () => api<ListResponse>(`/api/social-comments?${params}`, { auth: true }),
    refetchInterval: 30000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["social-comments"] });
  const pages = data ? Math.max(1, Math.ceil(data.total / 50)) : 1;
  return (
    <MainLayout>
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-xl font-semibold"><MessageCircle className="h-5 w-5" />Comentários</h1>
            <p className="text-sm text-muted-foreground">Instagram e Páginas conectados. {data ? `${data.new_count} sem resposta.` : ""}</p>
          </div>
          <Button variant="outline" onClick={() => setRulesOpen(true)}><Bot className="mr-2 h-4 w-4" />Respostas automáticas</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="new">Sem resposta</SelectItem>
              <SelectItem value="handled">Respondidos</SelectItem>
              <SelectItem value="all">Todos</SelectItem>
            </SelectContent>
          </Select>
          <Select value={account} onValueChange={setAccount}>
            <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as contas</SelectItem>
              {data?.accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.kind === "instagram_account" ? "Instagram" : "Facebook"} · {a.external_name}</SelectItem>)}
            </SelectContent>
          </Select>
          <div className="relative min-w-[180px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar no texto ou nome" />
          </div>
        </div>
        {isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>}
        {data && data.accounts.length === 0 && (
          <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">Conecte o Facebook e o Instagram em Conectar Meta para ver os comentários aqui.</p>
        )}
        {data && data.accounts.length > 0 && data.comments.length === 0 && (
          <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">{status === "new" ? "Tudo respondido por aqui 🎉" : "Nenhum comentário."}</p>
        )}
        <div className="space-y-2">{data?.comments.map((c) => <CommentCard key={c.id} c={c} onChanged={refresh} />)}</div>
        {data && pages > 1 && (
          <div className="flex items-center justify-center gap-2 text-sm">
            <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>‹</Button>
            <span>Página {page + 1} de {pages}</span>
            <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>›</Button>
          </div>
        )}
      </div>
      <RulesDialog open={rulesOpen} onOpenChange={setRulesOpen} accounts={data?.accounts || []} canManage={!!data?.can_manage} />
    </MainLayout>
  );
}
