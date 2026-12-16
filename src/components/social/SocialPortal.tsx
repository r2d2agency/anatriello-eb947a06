import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { CalendarDays, Check, ChevronLeft, ChevronRight, CircleDashed, Clapperboard, Copy, ImageIcon, Loader2, Pencil, Plus, ThumbsDown } from "lucide-react";
import { FORMAT_LABEL, InstagramPreview, PostThumb, SocialFormat, SocialPost, SocialProfile, SocialStage, SocialStatus, StatusPill, isVideo, mediaUrl } from "./InstagramPreview";
import { ImageMark, ImageMarks, filledMarks } from "./ImageMarks";

type ClientRequest = { id: string; title: string | null; format: SocialFormat; scheduled_for: string | null; created_at: string; stage: SocialStage; status: SocialStatus | null; requested_by_client: string; is_calendar: boolean };
type SocialData = { profile: SocialProfile; posts: SocialPost[]; counts: Record<SocialStatus, number> & { total: number }; requests?: ClientRequest[] };
type Tab = "pending" | "all" | "requests";

/** Situação do pedido como o cliente entende */
const REQUEST_STATE: Record<SocialStage, { label: string; color: string }> = {
  requested: { label: "Recebido", color: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200" },
  creating: { label: "Em produção", color: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300" },
  internal_review: { label: "Em produção", color: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300" },
  ready_for_client: { label: "Em produção", color: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300" },
  client_review: { label: "Para você aprovar", color: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  adjust: { label: "Em ajuste", color: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300" },
  to_schedule: { label: "Aprovado", color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  scheduled: { label: "Agendado", color: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" },
  published: { label: "Publicado", color: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" },
};
const FORMAT_ICON: Record<SocialFormat, typeof ImageIcon> = { image: ImageIcon, carousel: Copy, reels: Clapperboard, story: CircleDashed };
const NAME_KEY = "portal-tarefas:nome";
const PAGE = 9;

/** Dados do aparelho para o registro da aprovação (o IP e o navegador o servidor já vê) */
const deviceInfo = () => ({
  screen: `${window.screen?.width || 0}x${window.screen?.height || 0}`,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  language: navigator.language,
  platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform,
  touch: "ontouchstart" in window || navigator.maxTouchPoints > 0,
});

/** Social Mídia no link do cliente: grade estilo Instagram e aprovação de cada post */
export function SocialPortal({ token, onChanged }: { token: string; onChanged?: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["portal-social", token],
    queryFn: () => api<SocialData>(`/api/task-portal/${token}/social`, { auth: false }),
    refetchInterval: 30000,
  });
  const [tab, setTab] = useState<Tab>("pending");
  const [shown, setShown] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  // Começa em "Todos" quando não há nada para aprovar
  const pendingCount = data?.counts.pending ?? 0;
  useEffect(() => { if (data && pendingCount === 0) setTab((t) => (t === "pending" ? "all" : t)); }, [data, pendingCount]);
  useEffect(() => setShown(PAGE), [tab]);

  const list = useMemo(() => (data?.posts || []).filter((p) => tab === "all" || p.status === "pending"), [data, tab]);
  const requests = data?.requests || [];
  const openRequests = requests.filter((r) => !["published", "to_schedule", "scheduled"].includes(r.stage)).length;
  const current = list.find((p) => p.id === openId) || data?.posts.find((p) => p.id === openId) || null;
  const idx = current ? list.findIndex((p) => p.id === current.id) : -1;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["portal-social", token] });
    onChanged?.();
  };

  if (isLoading) return <div className="flex justify-center py-20"><Loader2 className="h-7 w-7 animate-spin text-muted-foreground" /></div>;
  if (error || !data) return <p className="py-20 text-center text-sm text-muted-foreground">Social Mídia indisponível neste link.</p>;

  const { profile, counts } = data;
  return (
    <div className="mx-auto max-w-[935px] space-y-4">
      <div className="flex items-center gap-5 px-2 sm:gap-10 sm:px-8">
        <span className="inline-flex shrink-0 rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 p-[3px]">
          <span className="block h-20 w-20 rounded-full bg-background p-[3px] sm:h-28 sm:w-28">
            {profile.avatar_url
              ? <img src={mediaUrl(profile.avatar_url)} alt="" className="h-full w-full rounded-full bg-white object-contain" />
              : <span className="flex h-full w-full items-center justify-center rounded-full bg-muted text-2xl font-bold uppercase">{profile.name.slice(0, 2)}</span>}
          </span>
        </span>
        <div className="min-w-0 space-y-2">
          <p className="truncate text-xl">{profile.handle}</p>
          <div className="flex gap-5 text-sm">
            <span><b>{counts.total}</b> posts</span>
            <span><b className={cn(counts.pending && "text-amber-600")}>{counts.pending}</b> para aprovar</span>
            <span className="hidden sm:inline"><b>{counts.approved}</b> aprovados</span>
          </div>
          <p className="text-sm font-semibold">{profile.name}</p>
        </div>
      </div>

      <div className="flex justify-center px-2">
        <Button variant="outline" size="sm" onClick={() => setAsking(true)}><Plus className="mr-1.5 h-4 w-4" />Fazer um pedido</Button>
      </div>

      <div className="flex justify-center gap-10 border-t text-xs font-semibold uppercase tracking-wider">
        {([["pending", `Para aprovar${counts.pending ? ` (${counts.pending})` : ""}`], ["all", "Todos"], ["requests", `Meus pedidos${openRequests ? ` (${openRequests})` : ""}`]] as const).map(([v, label]) => (
          <button key={v} type="button" onClick={() => setTab(v)}
            className={cn("-mt-px border-t py-3", tab === v ? "border-foreground text-foreground" : "border-transparent text-muted-foreground")}>
            {label}
          </button>
        ))}
      </div>

      {tab === "requests" ? (
        requests.length === 0 ? (
          <div className="space-y-3 py-16 text-center text-sm text-muted-foreground">
            <p>Você ainda não fez nenhum pedido.</p>
            <Button variant="outline" size="sm" onClick={() => setAsking(true)}><Plus className="mr-1.5 h-4 w-4" />Fazer um pedido</Button>
          </div>
        ) : (
          <ul className="space-y-2 px-2">
            {requests.map((r) => {
              const st = REQUEST_STATE[r.stage] || REQUEST_STATE.requested;
              const Icon = r.is_calendar ? CalendarDays : FORMAT_ICON[r.format] || ImageIcon;
              const canOpen = data.posts.some((p) => p.id === r.id);
              return (
                <li key={r.id}>
                  <button type="button" disabled={!canOpen} onClick={() => canOpen && setOpenId(r.id)}
                    className={cn("flex w-full items-center gap-3 rounded-lg border p-3 text-left", canOpen && "hover:bg-muted/50")}>
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted"><Icon className="h-5 w-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{r.title || "Pedido"}</span>
                      <span className="block text-xs text-muted-foreground">
                        {r.is_calendar ? "Calendário editorial" : FORMAT_LABEL[r.format]} · pedido por {r.requested_by_client} em {new Date(r.created_at).toLocaleDateString("pt-BR")}
                        {r.scheduled_for ? ` · para ${new Date(r.scheduled_for).toLocaleDateString("pt-BR")}` : ""}
                      </span>
                    </span>
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", st.color)}>{st.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : list.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">{tab === "pending" ? "Tudo em dia! Nenhum post esperando você." : "Nenhum post ainda."}</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-0.5 sm:gap-1">
            {list.slice(0, shown).map((p) => (
              <button key={p.id} type="button" onClick={() => setOpenId(p.id)} className="relative transition hover:opacity-90" aria-label="Abrir post">
                <PostThumb post={p} showStatus={tab === "all" || p.status !== "pending"} />
                {p.status === "pending" && tab === "all" && <span className="absolute inset-0 ring-2 ring-inset ring-amber-400" />}
              </button>
            ))}
          </div>
          {list.length > shown && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={() => setShown((s) => s + PAGE)}>Ver mais {Math.min(PAGE, list.length - shown)}</Button>
            </div>
          )}
        </>
      )}

      <RequestDialog token={token} open={asking} onOpenChange={setAsking} onSent={() => { refresh(); setTab("requests"); }} />
      <PostDialog
        token={token} post={current} profile={profile}
        onClose={() => setOpenId(null)}
        onPrev={idx > 0 ? () => setOpenId(list[idx - 1].id) : undefined}
        onNext={idx >= 0 && idx < list.length - 1 ? () => setOpenId(list[idx + 1].id) : undefined}
        onAnswered={async (id) => {
          await refresh();
          // Segue para o próximo que ainda espera aprovação
          const next = list.find((p) => p.id !== id && p.status === "pending");
          setOpenId(next ? next.id : null);
        }}
      />
    </div>
  );
}

function PostDialog({ token, post, profile, onClose, onPrev, onNext, onAnswered }: {
  token: string; post: SocialPost | null; profile: SocialProfile; onClose: () => void;
  onPrev?: () => void; onNext?: () => void; onAnswered: (id: string) => void;
}) {
  const [mode, setMode] = useState<null | "changes" | "reject">(null);
  const [note, setNote] = useState("");
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) || "");
  const [sending, setSending] = useState(false);
  const [marks, setMarks] = useState<ImageMark[]>([]);
  const hasName = !!localStorage.getItem(NAME_KEY);
  useEffect(() => { setMode(null); setNote(""); setMarks([]); }, [post?.id]);
  // Dá para marcar na imagem quando o post tem alguma foto
  const canMark = !!post && post.media.some((m) => !isVideo(m));
  const filled = filledMarks(marks);

  const answer = async (decision: "approve" | "changes" | "reject") => {
    if (!post) return;
    if (!name.trim()) return toast.error("Informe seu nome");
    setSending(true);
    try {
      await api(`/api/task-portal/${token}/social/${post.id}/answer`, {
        method: "POST", auth: false, body: {
          decision, note: decision === "approve" ? undefined : note, author_name: name, device: deviceInfo(),
          marks: decision === "approve" ? undefined : filled.map(({ id, media, x, y, text }) => ({ id, media, x, y, text })),
        },
      });
      localStorage.setItem(NAME_KEY, name.trim());
      toast.success(decision === "approve" ? "Post aprovado!" : decision === "changes" ? "Ajuste enviado para a equipe" : "Post reprovado. A equipe foi avisada.");
      onAnswered(post.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao enviar");
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={!!post} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[94vh] max-w-[520px] overflow-y-auto p-4 sm:p-6">
        <DialogTitle className="sr-only">Post</DialogTitle>
        <DialogDescription className="sr-only">Prévia do post e aprovação</DialogDescription>
        {post && (
          <div className="min-w-0 space-y-4">
            <div className="flex items-center justify-between gap-2 pr-6">
              <StatusPill status={post.status} />
              <span className="text-xs text-muted-foreground">
                {post.format === "carousel" ? `Carrossel · ${post.media.length} itens` : FORMAT_LABEL[post.format]}
                {post.version > 1 ? ` · versão ${post.version}` : ""}
              </span>
            </div>

            {mode !== null && canMark ? (
              <ImageMarks
                media={post.media} marks={marks} onChange={setMarks} canAdd author={name}
                hint="Toque na imagem no ponto que quer mudar e escreva a nota."
              />
            ) : (
            <div className="relative">
              <InstagramPreview post={post} profile={profile} />
              {onPrev && (
                <button type="button" aria-label="Post anterior" onClick={onPrev} className="absolute -left-3 top-1/2 hidden -translate-y-1/2 rounded-full border bg-background p-1.5 shadow sm:block">
                  <ChevronLeft className="h-4 w-4" />
                </button>
              )}
              {onNext && (
                <button type="button" aria-label="Próximo post" onClick={onNext} className="absolute -right-3 top-1/2 hidden -translate-y-1/2 rounded-full border bg-background p-1.5 shadow sm:block">
                  <ChevronRight className="h-4 w-4" />
                </button>
              )}
            </div>
            )}

            {post.scheduled_for && (
              <p className="text-center text-xs text-muted-foreground">
                Publicação prevista: {new Date(post.scheduled_for).toLocaleString("pt-BR", { day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" })}
              </p>
            )}

            {post.status === "pending" ? (
              <div className="space-y-3 rounded-lg border p-3">
                {!hasName && <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Seu nome" maxLength={120} />}
                {mode === null ? (
                  <div className="grid grid-cols-3 gap-2">
                    <Button onClick={() => answer("approve")} disabled={sending} className="bg-emerald-600 hover:bg-emerald-700">
                      {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Check className="mr-1.5 h-4 w-4" />}Aprovar
                    </Button>
                    <Button variant="outline" onClick={() => setMode("changes")} disabled={sending}><Pencil className="mr-1.5 h-4 w-4" />Ajustar</Button>
                    <Button variant="outline" onClick={() => setMode("reject")} disabled={sending} className="text-red-600 hover:text-red-700"><ThumbsDown className="mr-1.5 h-4 w-4" />Reprovar</Button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm font-medium">{mode === "changes" ? "O que precisa ajustar?" : "Por que reprovou?"}</p>
                    {canMark && <p className="text-xs text-muted-foreground">Escreva aqui ou marque os pontos direto na imagem acima.</p>}
                    <Textarea
                      autoFocus rows={4} value={note} onChange={(e) => setNote(e.target.value)} maxLength={5000}
                      placeholder={mode === "changes" ? "Ex: trocar a foto 2 e corrigir o preço na legenda" : "Ex: não combina com a campanha deste mês"}
                    />
                    <div className="flex gap-2">
                      <Button onClick={() => answer(mode)} disabled={sending || (!note.trim() && !filled.length)} className={mode === "reject" ? "bg-red-600 hover:bg-red-700" : undefined}>
                        {sending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{mode === "changes" ? "Enviar ajuste" : "Reprovar post"}
                      </Button>
                      <Button variant="ghost" onClick={() => setMode(null)}>Voltar</Button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-1 rounded-lg border p-3 text-sm">
                <p><b>{post.answered_by_name}</b> <span className="text-muted-foreground">respondeu em {post.answered_at ? new Date(post.answered_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}</span></p>
                {post.client_note && <p className="whitespace-pre-wrap">"{post.client_note}"</p>}
                {!!post.marks?.length && (
                  <div className="pt-2">
                    <p className="mb-2 text-xs font-medium text-muted-foreground">Notas na imagem</p>
                    <ImageMarks media={post.media} marks={post.marks} />
                  </div>
                )}
                {post.status !== "approved" && <p className="text-xs text-muted-foreground">A equipe vai mandar uma nova versão aqui.</p>}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RequestDialog({ token, open, onOpenChange, onSent }: { token: string; open: boolean; onOpenChange: (v: boolean) => void; onSent?: () => void }) {
  const [kind, setKind] = useState<"post" | "calendar">("post");
  const [format, setFormat] = useState<SocialFormat>("image");
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [date, setDate] = useState("");
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) || "");
  const [sending, setSending] = useState(false);
  useEffect(() => { if (open) { setTitle(""); setBrief(""); setDate(""); setKind("post"); setFormat("image"); } }, [open]);
  const send = async () => {
    setSending(true);
    try {
      await api(`/api/task-portal/${token}/social/requests`, {
        method: "POST", auth: false,
        body: { kind, format: kind === "post" ? format : undefined, title, brief, desired_date: date || null, author_name: name, device: deviceInfo() },
      });
      localStorage.setItem(NAME_KEY, name.trim());
      toast.success("Pedido enviado! Acompanhe em Meus pedidos");
      onOpenChange(false);
      onSent?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao enviar");
    } finally {
      setSending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle>O que você precisa?</DialogTitle>
        <DialogDescription>A equipe recebe o pedido e você acompanha por aqui quando as artes chegarem para aprovar.</DialogDescription>
        <div className="min-w-0 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {([["post", "Um conteúdo"], ["calendar", "Calendário editorial"]] as const).map(([v, l]) => (
              <Button key={v} type="button" variant={kind === v ? "default" : "outline"} onClick={() => setKind(v)}>{l}</Button>
            ))}
          </div>
          {kind === "post" && (
            <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Tipo de conteúdo">
              {(["image", "carousel", "reels", "story"] as SocialFormat[]).map((f) => {
                const Icon = FORMAT_ICON[f];
                return (
                  <button key={f} type="button" role="radio" aria-checked={format === f} onClick={() => setFormat(f)}
                    className={cn("flex flex-col items-center gap-1 rounded-md border p-2 text-xs", format === f ? "border-primary bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted")}>
                    <Icon className="h-5 w-5" />{f === "image" ? "Post" : FORMAT_LABEL[f]}
                  </button>
                );
              })}
            </div>
          )}
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200}
            placeholder={kind === "calendar" ? "Ex: Calendário de janeiro" : "Ex: Post da promoção de sábado"} />
          <Textarea rows={4} value={brief} onChange={(e) => setBrief(e.target.value)} maxLength={5000}
            placeholder={kind === "calendar" ? "Temas, datas importantes, quantos posts por semana..." : "Detalhes: texto, preço, foto que quer usar..."} />
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="rq-date">{kind === "calendar" ? "A partir de quando" : "Para quando"} (opcional)</label>
            <Input id="rq-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Seu nome" />
          <Button className="w-full" onClick={send} disabled={sending || !title.trim() || !name.trim()}>
            {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Enviar pedido
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
