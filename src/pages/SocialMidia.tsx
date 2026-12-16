import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { MainLayout } from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useOrganizations } from "@/hooks/use-organizations";
import { useOrgPublishAccounts, useSocialClientToggle, useSocialOverview } from "@/hooks/use-social-posts";
import { SocialWorkspace, type Member } from "@/components/social/SocialMediaManager";
import { STAGE_COLOR, STAGE_LABEL, STAGES } from "@/components/social/InstagramPreview";
import { Instagram, Loader2, Lock, Settings2, User } from "lucide-react";
import { cn } from "@/lib/utils";

/** Módulo Social Mídia: produção e aprovação de todos os clientes num lugar só */
export default function SocialMidia() {
  const { user, modulesEnabled } = useAuth();
  const [params, setParams] = useSearchParams();
  const clientId = params.get("cliente");
  const mine = params.get("minhas") === "1";
  const postId = params.get("post");
  const { data, isLoading, error } = useSocialOverview(clientId, mine);
  const { getMembers } = useOrganizations();
  const [members, setMembers] = useState<Member[]>([]);
  const [manage, setManage] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (user?.organization_id) {
      getMembers(user.organization_id).then((list) =>
        setMembers(list.filter((m: { is_active?: boolean }) => m.is_active !== false).map((m: { user_id: string; name: string }) => ({ user_id: m.user_id, name: m.name })))
      );
    }
  }, [user?.organization_id, getMembers]);

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete("post");
    setParams(next, { replace: true });
  };

  const clients = data?.clients || [];
  const boards = useMemo(
    () => (clientId ? clients.filter((c) => c.id === clientId) : clients).map((c) => ({ ...c, is_global: false } as never)),
    [clients, clientId]
  );
  const posts = data?.posts || [];
  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of posts) out[p.stage || "creating"] = (out[p.stage || "creating"] || 0) + 1;
    return out;
  }, [posts]);

  const moduleOff = (error instanceof Error && /módulo/i.test(error.message)) || (modulesEnabled && modulesEnabled.social_media === false && !user?.is_superadmin);
  if (moduleOff) {
    return (
      <MainLayout>
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 p-10 text-center">
          <Lock className="h-10 w-10 text-muted-foreground" />
          <h1 className="text-xl font-semibold">Social Mídia não está ativo</h1>
          <p className="text-sm text-muted-foreground">Este módulo é contratado à parte. Fale com o suporte para ativar na sua empresa.</p>
        </div>
      </MainLayout>
    );
  }

  return (
    <MainLayout>
      <div className="flex h-full min-w-0 flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 text-white"><Instagram className="h-5 w-5" /></span>
            <div>
              <h1 className="text-lg font-semibold leading-tight">Social Mídia</h1>
              <p className="text-xs text-muted-foreground">Produção, revisão, aprovação do cliente e agendamento</p>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Select value={clientId || "all"} onValueChange={(v) => setParam("cliente", v === "all" ? null : v)}>
              <SelectTrigger className="h-9 w-56"><SelectValue placeholder="Cliente" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os clientes ({clients.length})</SelectItem>
                {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.client_name || c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button size="sm" variant={mine ? "default" : "outline"} className="h-9" onClick={() => setParam("minhas", mine ? null : "1")}>
              <User className="mr-1.5 h-4 w-4" />Só os meus
            </Button>
            {data?.can_manage && (
              <Button size="sm" variant="outline" className="h-9" onClick={() => setManage(true)}><Settings2 className="mr-1.5 h-4 w-4" />Clientes</Button>
            )}
          </div>
        </div>

        {!editing && posts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {STAGES.filter((s) => counts[s]).map((s) => (
              <span key={s} className="inline-flex items-center gap-1.5 rounded-full border bg-background px-2.5 py-0.5 text-xs">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: STAGE_COLOR[s] }} />{STAGE_LABEL[s]} <b>{counts[s]}</b>
              </span>
            ))}
          </div>
        )}

        {isLoading ? (
          <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : clients.length === 0 ? (
          <div className="mx-auto max-w-md space-y-3 py-16 text-center">
            <p className="text-sm text-muted-foreground">Nenhum cliente com Social Mídia ainda.</p>
            {data?.can_manage && <Button onClick={() => setManage(true)}>Ligar para um cliente</Button>}
          </div>
        ) : (
          <SocialWorkspace
            key={`${clientId || "all"}-${mine}`}
            boards={boards} posts={posts} storage={data?.storage} members={members}
            canManage={!!data?.can_manage} initialPostId={postId} onEditingChange={setEditing}
          />
        )}
      </div>
      <ClientsDialog open={manage} onOpenChange={setManage} clients={clients} others={data?.others || []} />
    </MainLayout>
  );
}

function ClientsDialog({ open, onOpenChange, clients, others }: {
  open: boolean; onOpenChange: (v: boolean) => void;
  clients: { id: string; name: string; client_name: string | null; social_enabled: boolean; social_handle: string | null; client_portal_enabled: boolean; social_ig_page_pk?: string | null; social_fb_page_pk?: string | null }[];
  others: { id: string; name: string; client_name: string | null }[];
}) {
  const toggle = useSocialClientToggle();
  const { data: accData } = useOrgPublishAccounts(open);
  const igAccounts = (accData?.accounts || []).filter((a) => a.kind === "instagram_account");
  const fbAccounts = (accData?.accounts || []).filter((a) => a.kind === "facebook_page");
  const [handles, setHandles] = useState<Record<string, string>>({});
  useEffect(() => { if (open) setHandles(Object.fromEntries(clients.map((c) => [c.id, c.social_handle || ""]))); }, [open, clients]);
  const all = [...clients, ...others.map((o) => ({ ...o, social_enabled: false, social_handle: null, client_portal_enabled: false }))];
  const save = (boardId: string, body: { enabled?: boolean; handle?: string; instagram_asset_id?: string | null; facebook_asset_id?: string | null }, msg: string) =>
    toggle.mutate({ boardId, ...body }, { onSuccess: () => toast.success(msg), onError: (e) => toast.error(e instanceof Error ? e.message : "Erro") });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Clientes do Social Mídia</DialogTitle>
          <DialogDescription>Cada cliente é um quadro do Gestor de Tarefas. O cliente aprova pelo mesmo link do quadro.</DialogDescription>
        </DialogHeader>
        <ul className="min-w-0 space-y-2">
          {all.map((c) => (
            <li key={c.id} className={cn("space-y-2 rounded-md border p-2", !c.social_enabled && "opacity-80")}>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.client_name || c.name}</span>
                {c.social_enabled && !c.client_portal_enabled && <span className="text-[11px] text-amber-700 dark:text-amber-400">Link do cliente desligado</span>}
                <Switch checked={c.social_enabled} disabled={toggle.isPending}
                  onCheckedChange={(v) => save(c.id, { enabled: v }, v ? "Social Mídia ligado para o cliente" : "Social Mídia desligado")} />
              </div>
              {c.social_enabled && (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">@</span>
                  <Input className="h-8" value={handles[c.id] ?? ""} placeholder="perfil no instagram" onChange={(e) => setHandles((h) => ({ ...h, [c.id]: e.target.value }))} />
                  <Button size="sm" variant="outline" className="h-8" disabled={(handles[c.id] ?? "") === (c.social_handle || "")}
                    onClick={() => save(c.id, { handle: handles[c.id] }, "Perfil salvo")}>Salvar</Button>
                </div>
              )}
              {c.social_enabled && (igAccounts.length > 0 || fbAccounts.length > 0) && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Select value={(c as { social_ig_page_pk?: string | null }).social_ig_page_pk || "none"} onValueChange={(v) => save(c.id, { instagram_asset_id: v === "none" ? null : v }, v === "none" ? "Instagram desligado do cliente" : "Instagram ligado ao cliente")}>
                    <SelectTrigger className="h-8 text-xs" aria-label="Instagram para publicar"><SelectValue placeholder="Instagram para publicar" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sem Instagram (não publica)</SelectItem>
                      {igAccounts.map((a) => <SelectItem key={a.id} value={a.id}>Instagram · {a.external_name || a.external_id}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={(c as { social_fb_page_pk?: string | null }).social_fb_page_pk || "none"} onValueChange={(v) => save(c.id, { facebook_asset_id: v === "none" ? null : v }, v === "none" ? "Página desligada do cliente" : "Página ligada ao cliente")}>
                    <SelectTrigger className="h-8 text-xs" aria-label="Página para publicar"><SelectValue placeholder="Página para publicar" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sem Página (não publica)</SelectItem>
                      {fbAccounts.map((a) => <SelectItem key={a.id} value={a.id}>Facebook · {a.external_name || a.external_id}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {c.social_enabled && igAccounts.length === 0 && fbAccounts.length === 0 && accData && (
                <p className="text-[11px] text-muted-foreground">Para publicar direto, conecte o Facebook/Instagram em Conectar Meta.</p>
              )}
            </li>
          ))}
          {all.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Crie um quadro para o cliente no Gestor de Tarefas.</p>}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
