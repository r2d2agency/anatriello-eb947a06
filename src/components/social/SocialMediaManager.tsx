import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useUpload } from "@/hooks/use-upload";
import {
  downloadSocialMedia, formatBytes, PlanItem, PublishTarget, SocialStorage, useBoardPublishAccounts, useSocialCategories, useSocialPostMutations,
  useSocialPosts, useStorageCandidates, useStorageSettings,
} from "@/hooks/use-social-posts";
import { CategoryTag, SocialSettingsDialog } from "./SocialSettingsDialog";
import type { TaskBoard } from "@/hooks/use-task-boards";
import {
  InstagramPreview, PostThumb, SocialEvent, SocialFormat, SocialMedia, SocialPost, SocialProfile, SocialStage, StatusPill,
  STAGE_COLOR, STAGE_LABEL, STAGES, isVideo, mediaUrl,
} from "./InstagramPreview";
import { ImageMark, ImageMarks, filledMarks, openMarks } from "./ImageMarks";
import { api } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowRight, CalendarCheck, CalendarDays, CalendarPlus, Check, Clapperboard, ClipboardCopy, Copy, Download,
  ExternalLink, HardDrive, History, ImageIcon, KanbanSquare, LayoutGrid, Loader2, Monitor, Plus, Send, ShieldCheck,
  MapPin, Settings2, Smartphone, Tablet, Trash2, Upload, User, X, Instagram, Facebook, Rocket, AlertTriangle,
} from "lucide-react";

export type Member = { user_id: string; name: string };
type Board = Pick<TaskBoard, "id" | "name"> & Partial<TaskBoard>;

const FORMATS: { value: SocialFormat; label: string; icon: typeof ImageIcon; hint: string }[] = [
  { value: "image", label: "Foto", icon: ImageIcon, hint: "1 imagem" },
  { value: "carousel", label: "Carrossel", icon: Copy, hint: "2 a 20 itens" },
  { value: "reels", label: "Reels", icon: Clapperboard, hint: "1 vídeo vertical" },
  { value: "story", label: "Story", icon: Smartphone, hint: "1 imagem ou vídeo vertical, sem legenda" },
];
/** Para onde cada etapa pode ir (igual ao servidor) */
const MOVES: Record<SocialStage, SocialStage[]> = {
  requested: ["creating"],
  creating: ["internal_review", "requested"],
  internal_review: ["ready_for_client", "creating"],
  ready_for_client: ["creating", "internal_review"],
  client_review: ["ready_for_client"],
  adjust: ["internal_review", "creating"],
  to_schedule: ["scheduled"],
  scheduled: ["published", "to_schedule"],
  published: ["scheduled"],
};
const needsNote = (from: SocialStage, to: SocialStage) =>
  (from === "internal_review" && to === "creating") || (from === "ready_for_client" && to !== "client_review") || (from === "adjust" && to === "creating");

const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const day = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "");
const postLabel = (p: SocialPost) => p.title || (p.caption || "").split("\n")[0].slice(0, 60) || "Post sem título";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Erro ao salvar");

export function profileFromBoard(board: Board): SocialProfile {
  const name = board.client_name || board.name;
  const handle = board.social_handle || name.toLowerCase().normalize("NFD").replace(/[^a-z0-9._]/g, "").slice(0, 30) || "cliente";
  return { name, handle, avatar_url: board.client_logo_url };
}

function StorageBar({ s, compact = false }: { s?: SocialStorage; compact?: boolean }) {
  if (!s) return null;
  const tone = s.percent >= 100 ? "bg-red-500" : s.percent >= 80 ? "bg-amber-500" : "bg-primary";
  return (
    <div className={cn("space-y-1", compact ? "w-40" : "w-full")}>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className={cn("h-full", tone)} style={{ width: `${Math.max(2, s.percent)}%` }} /></div>
      <p className={cn("text-[10px]", s.percent >= 80 ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
        {formatBytes(s.used_bytes)} de {formatBytes(s.limit_bytes)}{s.over ? " · cheio" : s.percent >= 80 ? " · quase cheio" : ""}
      </p>
    </div>
  );
}

// ---------------- Registro (linha do tempo) ----------------

const ACTION_LABEL: Record<string, string> = {
  created: "Criou o post",
  client_requested: "Cliente pediu",
  moved: "Moveu",
  returned: "Devolveu",
  sent_to_client: "Enviou ao cliente",
  client_approved: "Cliente aprovou",
  client_changes: "Cliente pediu ajuste",
  client_rejected: "Cliente reprovou",
  new_version: "Nova versão",
  edited: "Editou",
  assigned: "Trocou o responsável",
  team_marks: "Marcou notas na arte",
  media_purged: "Apagou os arquivos (espaço)",
  planned: "Virou calendário",
  publish_requested: "Mandou publicar agora",
  publish_scheduled: "Agendou a publicação",
  publish_cancelled: "Cancelou a publicação",
  publish_failed: "A publicação falhou",
  deleted: "Excluiu",
};
const DeviceIcon = ({ d }: { d: SocialEvent["device"] }) =>
  d === "mobile" ? <Smartphone className="h-3 w-3" /> : d === "tablet" ? <Tablet className="h-3 w-3" /> : <Monitor className="h-3 w-3" />;
const DEVICE_LABEL = { mobile: "Celular", tablet: "Tablet", desktop: "Computador" } as const;

function Timeline({ events }: { events: SocialEvent[] }) {
  if (!events.length) return null;
  return (
    <div className="space-y-2 border-t pt-4">
      <p className="flex items-center gap-2 text-sm font-medium"><History className="h-4 w-4" />Registro</p>
      <ol className="space-y-2">
        {[...events].reverse().map((e) => {
          const isClient = e.action.startsWith("client_");
          const extra = (e.extra || {}) as Record<string, string | boolean | undefined>;
          return (
            <li key={e.id} className={cn("rounded-md border p-2 text-xs", isClient && "border-primary/40 bg-primary/5")}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium">{ACTION_LABEL[e.action] || e.action}</span>
                {e.to && e.action !== "created" && <span className="text-muted-foreground">→ {STAGE_LABEL[e.to]}</span>}
                {e.version && <span className="text-muted-foreground">v{e.version}</span>}
                <span className="ml-auto text-muted-foreground">{e.actor}{e.client_name ? ` (${e.client_name})` : ""} · {when(e.at)}</span>
              </div>
              {e.note && <p className="mt-1 whitespace-pre-wrap break-words">"{e.note}"</p>}
              {isClient && (e.ip || e.device) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1"><ShieldCheck className="h-3 w-3" />Registro da resposta</span>
                  {e.device && <span className="inline-flex items-center gap-1"><DeviceIcon d={e.device} />{DEVICE_LABEL[e.device]}</span>}
                  {(e.os || e.browser) && <span>{[e.os, e.browser].filter(Boolean).join(" · ")}</span>}
                  {e.ip && <span>IP {e.ip}</span>}
                  {extra.screen && <span>Tela {String(extra.screen)}</span>}
                  {extra.timezone && <span>{String(extra.timezone)}</span>}
                  {e.hash && <span title={e.hash} className="font-mono">Impressão {e.hash.slice(0, 12)}…</span>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---------------- Pronto para agendar ----------------

const TARGET_LABEL: Record<PublishTarget, string> = { instagram: "Instagram", facebook: "Facebook" };
const targetsText = (t: PublishTarget[] | null | undefined) => (t || []).map((x) => TARGET_LABEL[x]).join(" e ");

/** Publicar direto no Instagram / Página, agora ou numa data */
function PublishBox({ board, post }: { board: Board; post: SocialPost }) {
  const boardId = post.board_id || board.id;
  const { data: acc, isLoading } = useBoardPublishAccounts(boardId);
  const { publish, cancelPublish } = useSocialPostMutations(boardId);
  const future = post.scheduled_for && new Date(post.scheduled_for).getTime() > Date.now() + 120000 ? post.scheduled_for : null;
  const [at, setAt] = useState(toLocalInput(post.publish_at || future));
  const available = (["instagram", "facebook"] as PublishTarget[]).filter((t) => acc?.[t]);
  const [targets, setTargets] = useState<PublishTarget[]>([]);
  useEffect(() => { setTargets(post.publish_targets?.length ? post.publish_targets : available); }, [acc, post.publish_targets?.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  if (isLoading) return null;
  if (!available.length) {
    return <p className="text-xs text-muted-foreground">Para publicar direto daqui, ligue o Instagram ou a Página deste cliente em Social Mídia → Clientes.</p>;
  }
  const status = post.publish_status;
  const go = (when: string | null) => publish.mutate({ id: post.id, targets, at: when }, {
    onSuccess: () => toast.success(when ? `Agendado para ${when ? new Date(when).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}` : "Publicando… avisamos quando sair"),
    onError: (e) => toast.error(errMsg(e)),
  });
  const done = post.publish_result || {};
  return (
    <div className="space-y-2 rounded-md border bg-background p-3">
      <p className="flex items-center gap-1.5 text-sm font-medium"><Rocket className="h-4 w-4 text-primary" />Publicar direto</p>
      {status === "queued" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300"><CalendarCheck className="h-4 w-4" />Vai publicar em {when(post.publish_at)} no {targetsText(post.publish_targets)}</span>
          <Button size="sm" variant="ghost" disabled={cancelPublish.isPending} onClick={() => cancelPublish.mutate(post.id, { onSuccess: () => toast.success("Publicação cancelada"), onError: (e) => toast.error(errMsg(e)) })}>Cancelar</Button>
        </div>
      )}
      {status === "publishing" && <p className="inline-flex items-center gap-2 text-sm text-sky-700 dark:text-sky-300"><Loader2 className="h-4 w-4 animate-spin" />Publicando no {targetsText(post.publish_targets)}… pode levar alguns minutos em vídeos</p>}
      {status === "failed" && (
        <div className="space-y-1 rounded border border-red-300 bg-red-50 p-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          <p className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{post.publish_error}</p>
          {Object.keys(done).length > 0 && <p className="text-xs">Já saiu no {targetsText(Object.keys(done) as PublishTarget[])}: tentar de novo não repete.</p>}
        </div>
      )}
      {status !== "queued" && status !== "publishing" && (
        <>
          <div className="flex flex-wrap gap-3">
            {available.map((t) => (
              <label key={t} className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={targets.includes(t)} onCheckedChange={(v) => setTargets((s) => (v ? [...new Set([...s, t])] : s.filter((x) => x !== t)))} />
                {t === "instagram" ? <Instagram className="h-4 w-4 text-pink-600" /> : <Facebook className="h-4 w-4 text-blue-600" />}
                <span className="truncate">{acc?.[t]?.name}</span>
                {done[t] && <span className="text-[11px] text-emerald-600">já publicado</span>}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!targets.length || publish.isPending} onClick={() => go(null)}>
              {publish.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Rocket className="mr-2 h-4 w-4" />}{status === "failed" ? "Tentar de novo agora" : "Publicar agora"}
            </Button>
            <span className="text-xs text-muted-foreground">ou</span>
            <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="h-8 w-auto" aria-label="Data da publicação" />
            <Button size="sm" variant="outline" disabled={!targets.length || !at || publish.isPending} onClick={() => go(new Date(at).toISOString())}>
              <CalendarCheck className="mr-2 h-4 w-4" />Agendar
            </Button>
            {status === "failed" && (
              <Button size="sm" variant="ghost" onClick={() => cancelPublish.mutate(post.id, { onError: (e) => toast.error(errMsg(e)) })}>Desistir</Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function ReadyPanel({ board, post }: { board: Board; post: SocialPost }) {
  const { move } = useSocialPostMutations(board.id);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [url, setUrl] = useState("");
  const dl = async (ids: string[]) => {
    setBusy(ids.length > 1 ? "all" : ids[0]);
    try {
      for (const id of ids) await downloadSocialMedia(id);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const copy = async () => {
    await navigator.clipboard.writeText(post.caption || "");
    setCopied(true);
    toast.success("Legenda copiada");
    setTimeout(() => setCopied(false), 2000);
  };
  const ids = post.media.map((m) => m.id).filter(Boolean) as string[];
  const stage = post.stage;
  return (
    <div className="space-y-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
          {stage === "published" ? "Publicado" : stage === "scheduled" ? "Agendado" : "Aprovado: pronto para agendar"}
        </p>
        <span className="text-xs text-muted-foreground">Aprovado por {post.answered_by_name} · {when(post.answered_at)}</span>
      </div>
      {post.client_note && <p className="text-sm">"{post.client_note}"</p>}
      {post.media_purged_at ? (
        <p className="text-xs text-muted-foreground">Os arquivos deste post foram apagados para liberar espaço em {when(post.media_purged_at)}.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="bg-background" onClick={copy} disabled={!post.caption}>
            {copied ? <Check className="mr-2 h-4 w-4" /> : <ClipboardCopy className="mr-2 h-4 w-4" />}Copiar legenda
          </Button>
          <Button size="sm" variant="outline" className="bg-background" onClick={() => dl(ids)} disabled={!!busy || !ids.length}>
            {busy === "all" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            {ids.length > 1 ? `Baixar os ${ids.length} arquivos` : post.format === "reels" ? "Baixar vídeo" : "Baixar imagem"}
          </Button>
        </div>
      )}
      {(stage === "to_schedule" || stage === "scheduled") && !post.media_purged_at && <PublishBox board={board} post={post} />}
      {stage === "to_schedule" && (
        <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" disabled={move.isPending}
          onClick={() => move.mutate({ id: post.id, stage: "scheduled" }, { onSuccess: () => toast.success("Marcado como agendado"), onError: (e) => toast.error(errMsg(e)) })}>
          <CalendarCheck className="mr-2 h-4 w-4" />Marcar como agendado
        </Button>
      )}
      {stage === "scheduled" && (
        <div className="space-y-2">
          <p className="flex items-center gap-1 text-xs text-emerald-800 dark:text-emerald-300">
            <CalendarCheck className="h-3.5 w-3.5" />Agendado por {post.scheduled_done_by_name || "alguém da equipe"} em {when(post.scheduled_done_at)}
          </p>
          <p className="text-sm font-medium">{post.publish_status ? "Ou, se postou por fora:" : "Foi postado?"}</p>
          <div className="flex flex-wrap gap-2">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Link do post (opcional)" className="h-8 max-w-xs bg-background" />
            <Button size="sm" disabled={move.isPending}
              onClick={() => move.mutate({ id: post.id, stage: "published", published_url: url || undefined }, { onSuccess: () => toast.success("Confirmado como publicado"), onError: (e) => toast.error(errMsg(e)) })}>
              <Check className="mr-2 h-4 w-4" />Confirmar que foi postado
            </Button>
            <Button size="sm" variant="ghost" onClick={() => move.mutate({ id: post.id, stage: "to_schedule" })}>Desmarcar agendado</Button>
          </div>
        </div>
      )}
      {stage === "published" && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-emerald-800 dark:text-emerald-300">
          <Check className="h-3.5 w-3.5" />Publicado em {when(post.published_at)}
          {post.publish_result && Object.keys(post.publish_result).length > 0
            ? (Object.entries(post.publish_result) as [PublishTarget, { permalink: string | null }][]).map(([t, r]) => r.permalink && (
                <a key={t} href={r.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">ver no {TARGET_LABEL[t]}<ExternalLink className="h-3 w-3" /></a>
              ))
            : post.published_url && <a href={post.published_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">ver post<ExternalLink className="h-3 w-3" /></a>}
        </p>
      )}
      {ids.length > 1 && !post.media_purged_at && (
        <div className="flex flex-wrap gap-2">
          {post.media.map((m, i) => m.id && (
            <button key={m.id} type="button" onClick={() => dl([m.id!])} disabled={!!busy} title={`Baixar item ${i + 1}`}
              className="group relative h-16 w-14 overflow-hidden rounded border bg-muted">
              {isVideo(m) ? <video src={`${mediaUrl(m.url)}#t=0.1`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={mediaUrl(m.url)} alt="" className="h-full w-full object-cover" />}
              <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition group-hover:opacity-100">
                {busy === m.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              </span>
              <span className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[9px] text-white">{i + 1}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- Ações da etapa ----------------

/** Notas na arte: as do cliente (laranja) e as da equipe (roxo, o cliente não vê) */
function MarksPanel({ post }: { post: SocialPost }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const saved = useMemo(() => (post.marks || []) as ImageMark[], [post.marks]);
  const [marks, setMarks] = useState<ImageMark[]>(saved);
  const [open, setOpen] = useState(saved.length > 0);
  const [saving, setSaving] = useState(false);
  const savedKey = JSON.stringify(saved);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setMarks(saved), [savedKey]);
  const images = post.media.some((m) => !isVideo(m));
  if (!images) return null;
  const dirty = JSON.stringify(filledMarks(marks).map(({ id, x, y, text, done }) => [id, x, y, text, !!done]))
    !== JSON.stringify(saved.map(({ id, x, y, text, done }) => [id, x, y, text, !!done]));
  const pending = openMarks(saved);

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/social-posts/posts/${post.id}/marks`, { method: "PUT", auth: true, body: { marks: filledMarks(marks) } });
      toast.success("Notas salvas");
      ["social-posts", "social-mine", "social-overview"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-2 text-left">
        <span className="flex items-center gap-2 text-sm font-medium">
          <MapPin className="h-4 w-4" />Notas na arte
          {pending > 0 && <span className="rounded-full bg-orange-500 px-1.5 text-[10px] font-bold text-white">{pending} abertas</span>}
        </span>
        <span className="text-xs text-muted-foreground">{open ? "Fechar" : saved.length ? "Ver" : "Marcar na arte"}</span>
      </button>
      {open && (
        <>
          <ImageMarks
            media={post.media} marks={marks} onChange={setMarks} canAdd newBy="team" author={user?.name}
            isEditable={(m) => m.by === "team"} showDone
            hint="Clique na imagem para deixar uma nota para a equipe. O cliente não vê as notas roxas."
          />
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={save} disabled={saving || !dirty}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salvar notas
            </Button>
            {dirty && <Button size="sm" variant="ghost" onClick={() => setMarks(saved)}>Desfazer</Button>}
            <span className="text-[11px] text-muted-foreground"><span className="text-orange-600">●</span> cliente <span className="ml-1 text-violet-600">●</span> equipe</span>
          </div>
        </>
      )}
    </div>
  );
}

function StageActions({ board, post, members, onDone }: { board: Board; post: SocialPost; members: Member[]; onDone: () => void }) {
  const { move } = useSocialPostMutations(board.id);
  const [noteFor, setNoteFor] = useState<SocialStage | null>(null);
  const [note, setNote] = useState("");
  const [who, setWho] = useState(post.assigned_to || "");
  const stage = post.stage || "creating";
  const go = (to: SocialStage, extra: { note?: string; assigned_to?: string } = {}) =>
    move.mutate({ id: post.id, stage: to, ...extra }, {
      onSuccess: () => { toast.success(`Movido para "${STAGE_LABEL[to]}"`); setNoteFor(null); setNote(""); onDone(); },
      onError: (e) => toast.error(errMsg(e)),
    });

  if (noteFor) {
    return (
      <div className="space-y-2 rounded-lg border border-orange-300 bg-orange-50 p-3 dark:border-orange-800 dark:bg-orange-950/30">
        <p className="text-sm font-medium">Por que volta para "{STAGE_LABEL[noteFor]}"?</p>
        <Textarea autoFocus rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex: aumentar o logo e trocar a foto 2" className="bg-background" />
        <div className="flex gap-2">
          <Button size="sm" onClick={() => go(noteFor, { note })} disabled={!note.trim() || move.isPending}>Devolver</Button>
          <Button size="sm" variant="ghost" onClick={() => setNoteFor(null)}>Cancelar</Button>
        </div>
      </div>
    );
  }

  const btn = (to: SocialStage, label: string, primary = false) => (
    <Button key={to} size="sm" variant={primary ? "default" : "outline"} disabled={move.isPending}
      onClick={() => (needsNote(stage, to) ? setNoteFor(to) : go(to))}>
      {label}
    </Button>
  );

  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <div className="flex items-center gap-2 text-sm">
        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: STAGE_COLOR[stage] }} />
        <span className="font-medium">{STAGE_LABEL[stage]}</span>
        {post.stage_changed_at && <span className="text-xs text-muted-foreground">desde {when(post.stage_changed_at)}</span>}
      </div>
      {stage === "requested" && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={who} onValueChange={setWho}>
            <SelectTrigger className="h-8 w-48"><SelectValue placeholder="Quem vai criar?" /></SelectTrigger>
            <SelectContent>{members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" disabled={!who || move.isPending} onClick={() => go("creating", { assigned_to: who })}>Aceitar e mandar criar</Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {stage === "creating" && btn("internal_review", "Enviar para revisão interna", true)}
        {stage === "adjust" && btn("internal_review", "Ajustei: enviar para revisão", true)}
        {stage === "internal_review" && <>{btn("ready_for_client", "Aprovar internamente", true)}{btn("creating", "Devolver ao designer")}</>}
        {stage === "ready_for_client" && <>{btn("creating", "Devolver ao designer")}<span className="self-center text-xs text-muted-foreground">Envie ao cliente pelo botão "Enviar ao cliente", junto com os outros da semana.</span></>}
        {stage === "client_review" && <>{btn("ready_for_client", "Recolher (tirar do cliente)")}<span className="self-center text-xs text-muted-foreground">Esperando o cliente responder.</span></>}
      </div>
    </div>
  );
}

// ---------------- Editor ----------------

function Editor({ board, post, members, onClose }: { board: Board; post: SocialPost | null; members: Member[]; onClose: () => void }) {
  const { create, update, remove } = useSocialPostMutations(board.id);
  const { uploadFileMeta, isUploading } = useUpload();
  const fileRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(post?.title || "");
  const [brief, setBrief] = useState(post?.brief || "");
  const [assignee, setAssignee] = useState(post?.assigned_to || "");
  const [category, setCategory] = useState(post?.category_id || "");
  const { data: categories = [] } = useSocialCategories();
  const [format, setFormat] = useState<SocialFormat>(post?.format || "image");
  const [media, setMedia] = useState<SocialMedia[]>(post?.media || []);
  const [caption, setCaption] = useState(post?.caption || "");
  const [date, setDate] = useState(toLocalInput(post?.scheduled_for));
  const saving = create.isPending || update.isPending;
  const stage = post?.stage;
  const locked = stage === "client_review";
  const answered = !!post?.status && post.status !== "pending";

  const upload = async (files: FileList | null) => {
    const list = Array.from(files || []);
    if (!list.length) return;
    const out: SocialMedia[] = [];
    for (const f of list) {
      if (!/^(image|video)\//.test(f.type)) { toast.error(`${f.name}: envie imagem ou vídeo`); continue; }
      const r = await uploadFileMeta(f);
      if (r) out.push({ url: r.url, mimetype: r.mimetype || f.type });
    }
    if (!out.length) return;
    if (format === "carousel") setMedia((m) => [...m, ...out].slice(0, 20));
    else if (out.length > 1 && format === "image") { setFormat("carousel"); setMedia(out.slice(0, 20)); toast.info("Várias imagens: virou carrossel"); }
    else setMedia([out[0]]);
  };

  const move = (i: number, d: number) => setMedia((m) => {
    const n = [...m];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    return n;
  });

  const save = (opts: { send_now?: boolean; stage?: SocialStage } = {}) => {
    const body = {
      title, brief, format, media, caption, assigned_to: assignee || null, category_id: category || null,
      scheduled_for: date ? new Date(date).toISOString() : null,
    };
    if (post) {
      update.mutate({ id: post.id, ...body }, {
        onSuccess: () => { toast.success(answered && post.status !== "approved" ? "Nova versão salva. Mande para revisão quando terminar." : "Salvo"); onClose(); },
        onError: (e) => toast.error(errMsg(e)),
      });
    } else {
      create.mutate({ ...body, ...opts }, {
        onSuccess: () => { toast.success(opts.send_now ? "Enviado direto para o cliente" : "Post criado"); onClose(); },
        onError: (e) => toast.error(errMsg(e)),
      });
    }
  };

  const profile = profileFromBoard(board);
  const accept = format === "reels" ? "video/*" : format === "image" ? "image/*" : "image/*,video/*";
  const single = format !== "carousel" && format !== "image";
  const clientFeedback = post && (post.status === "changes_requested" || post.status === "rejected");

  return (
    <div className="grid min-w-0 gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <div className="min-w-0 space-y-4">
        <Button variant="ghost" size="sm" onClick={onClose} className="-ml-2"><ArrowLeft className="mr-2 h-4 w-4" />Voltar</Button>

        {post && <StageActions board={board} post={post} members={members} onDone={onClose} />}

        {post?.internal_note && (stage === "creating" || stage === "adjust") && (
          <div className="rounded-lg border border-orange-300 bg-orange-50 p-3 text-sm dark:border-orange-800 dark:bg-orange-950/30">
            <p className="text-xs font-medium text-orange-800 dark:text-orange-300">Voltou da revisão interna</p>
            <p className="whitespace-pre-wrap">"{post.internal_note}"</p>
          </div>
        )}
        {clientFeedback && (
          <div className="space-y-1 rounded-lg border border-orange-300 bg-orange-50 p-3 text-sm dark:border-orange-800 dark:bg-orange-950/30">
            <div className="flex flex-wrap items-center gap-2"><StatusPill status={post.status} /><span className="text-xs text-muted-foreground">{post.answered_by_name} · {when(post.answered_at)}</span></div>
            {post.client_note && <p className="whitespace-pre-wrap">"{post.client_note}"</p>}
            <p className="text-xs text-muted-foreground">Ao mudar a arte ou a legenda, vira a versão {post.version + 1}.</p>
          </div>
        )}
        {post && post.media.length > 0 && <MarksPanel post={post} />}
        {post && (stage === "to_schedule" || stage === "scheduled" || stage === "published") && <ReadyPanel board={board} post={post} />}
        {post?.requested_by_client && stage === "requested" && (
          <p className="text-xs text-muted-foreground">Pedido do cliente por <b>{post.requested_by_client}</b> em {when(post.created_at)}</p>
        )}
        {locked && <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">Com o cliente. Para mudar, recolha o post primeiro.</p>}

        <fieldset disabled={locked} className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
            <div className="space-y-1">
              <Label htmlFor="sp-title">Tema / título interno</Label>
              <Input id="sp-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Ex: Promo de Natal" />
            </div>
            <div className="space-y-1">
              <Label>Responsável</Label>
              <Select value={assignee || "none"} onValueChange={(v) => setAssignee(v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Ninguém</SelectItem>
                  {members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          {categories.length > 0 && (
            <div className="space-y-1">
              <Label>Categoria</Label>
              <Select value={category || "none"} onValueChange={(v) => setCategory(v === "none" ? "" : v)}>
                <SelectTrigger className="sm:w-[260px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sem categoria</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <span className="inline-flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.color }} />{c.name}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="sp-brief">Briefing (interno)</Label>
            <Textarea id="sp-brief" rows={2} value={brief} onChange={(e) => setBrief(e.target.value)} maxLength={5000} placeholder="O que o post precisa ter" />
          </div>

          <div className="space-y-2">
            <Label>Formato</Label>
            <div className="grid grid-cols-3 gap-2">
              {FORMATS.map((f) => (
                <button key={f.value} type="button" onClick={() => { setFormat(f.value); if (f.value !== "carousel") setMedia((m) => m.slice(0, 1)); }}
                  className={cn("flex flex-col items-center gap-1 rounded-lg border p-3 text-sm transition", format === f.value ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted")}>
                  <f.icon className="h-5 w-5" /><span className="font-medium">{f.label}</span><span className="text-[10px] text-muted-foreground">{f.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label>{format === "reels" ? "Vídeo" : format === "carousel" ? "Imagens e vídeos (na ordem)" : format === "story" ? "Imagem ou vídeo vertical (9:16)" : "Imagem"}</Label>
            <input ref={fileRef} type="file" multiple={!single} accept={accept} className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
            {post?.media_purged_at && media.length === 0 && <p className="text-xs text-muted-foreground">Arquivos apagados para liberar espaço.</p>}
            <div className="flex flex-wrap gap-2">
              {media.map((m, i) => (
                <div key={`${m.url}-${i}`} className="relative h-24 w-20 overflow-hidden rounded-md border bg-muted">
                  {isVideo(m) ? <video src={`${mediaUrl(m.url)}#t=0.1`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={mediaUrl(m.url)} alt="" className="h-full w-full object-cover" />}
                  {format === "carousel" && <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] text-white">{i + 1}</span>}
                  <button type="button" aria-label="Remover" onClick={() => setMedia((x) => x.filter((_, j) => j !== i))} className="absolute right-1 top-1 rounded-full bg-black/70 p-0.5 text-white"><X className="h-3 w-3" /></button>
                  {format === "carousel" && media.length > 1 && (
                    <div className="absolute inset-x-0 bottom-0 flex justify-between bg-black/50 p-0.5">
                      <button type="button" aria-label="Mover para a esquerda" disabled={i === 0} onClick={() => move(i, -1)} className="text-white disabled:opacity-30"><ArrowLeft className="h-3.5 w-3.5" /></button>
                      <button type="button" aria-label="Mover para a direita" disabled={i === media.length - 1} onClick={() => move(i, 1)} className="text-white disabled:opacity-30"><ArrowRight className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                </div>
              ))}
              {(format === "carousel" ? media.length < 20 : media.length === 0) && (
                <button type="button" onClick={() => fileRef.current?.click()} disabled={isUploading}
                  className="flex h-24 w-20 flex-col items-center justify-center gap-1 rounded-md border border-dashed text-xs text-muted-foreground hover:bg-muted">
                  {isUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}{isUploading ? "Enviando" : "Enviar"}
                </button>
              )}
              {format !== "carousel" && media.length === 1 && (
                <Button variant="outline" size="sm" className="self-end" onClick={() => fileRef.current?.click()} disabled={isUploading}>Trocar</Button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="sp-caption">Legenda</Label>
              <span className={cn("text-xs", caption.length > 2200 ? "text-destructive" : "text-muted-foreground")}>{caption.length}/2200</span>
            </div>
            <Textarea id="sp-caption" rows={6} value={caption} maxLength={2200} onChange={(e) => setCaption(e.target.value)} placeholder="Escreva a legenda com emojis e #hashtags" />
          </div>

          <div className="space-y-2">
            <Label htmlFor="sp-date">Data prevista para publicar</Label>
            <Input id="sp-date" type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} className="w-auto" />
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!locked && (
            <Button onClick={() => save()} disabled={saving || isUploading}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{post ? "Salvar" : "Criar post"}
            </Button>
          )}
          {!post && (
            <Button variant="outline" onClick={() => save({ send_now: true })} disabled={saving || isUploading || media.length === 0 || !board.social_enabled}
              title={board.social_enabled ? "Pula a revisão interna" : "Ligue o Social Mídia no link do cliente"}>
              <Send className="mr-2 h-4 w-4" />Enviar direto ao cliente
            </Button>
          )}
          {post && (
            <Button variant="ghost" className="text-destructive" onClick={() => { if (confirm("Excluir este post? Os arquivos são apagados e o cliente deixa de ver. O registro fica guardado.")) remove.mutate(post.id, { onSuccess: onClose }); }}>
              <Trash2 className="mr-2 h-4 w-4" />Excluir
            </Button>
          )}
        </div>

        {post?.history && post.history.length > 0 && (
          <div className="space-y-2 border-t pt-4">
            <p className="flex items-center gap-2 text-sm font-medium"><History className="h-4 w-4" />Versões anteriores</p>
            {post.history.map((h) => (
              <div key={h.version} className="flex gap-3 rounded-md border p-2 text-xs">
                {h.media[0] && (isVideo(h.media[0])
                  ? <video src={`${mediaUrl(h.media[0].url)}#t=0.1`} muted preload="metadata" className="h-16 w-14 shrink-0 rounded object-cover" />
                  : <img src={mediaUrl(h.media[0].url)} alt="" className="h-16 w-14 shrink-0 rounded object-cover" />)}
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">Versão {h.version}</span>{h.status && <StatusPill status={h.status} />}</div>
                  {h.client_note && <p className="break-words">"{h.client_note}" <span className="text-muted-foreground">({h.answered_by_name})</span></p>}
                  {!!h.marks?.length && <p className="text-muted-foreground">{h.marks.length} nota(s) na arte: {h.marks.map((m, i) => `${i + 1}. ${m.text}`).join(" · ")}</p>}
                  {h.caption && <p className="line-clamp-2 break-words text-muted-foreground">{h.caption}</p>}
                </div>
              </div>
            ))}
          </div>
        )}

        {post?.events && <Timeline events={post.events} />}
      </div>

      <div className="min-w-0 md:sticky md:top-0 md:self-start">
        <p className="mb-2 text-xs font-medium text-muted-foreground">Como o cliente vai ver</p>
        <InstagramPreview post={{ format, media, caption, scheduled_for: date ? new Date(date).toISOString() : null }} profile={profile} />
      </div>
    </div>
  );
}

// ---------------- Kanban ----------------

function KanbanCard({ post, client, onOpen, onDragStart }: { post: SocialPost; client?: string; onOpen: () => void; onDragStart: (e: React.DragEvent) => void }) {
  const first = post.media[0];
  const late = post.scheduled_for && new Date(post.scheduled_for).getTime() < Date.now() && !["scheduled", "published"].includes(post.stage || "");
  return (
    <button type="button" draggable onDragStart={onDragStart} onClick={onOpen}
      className="w-full overflow-hidden rounded-md border bg-background text-left shadow-sm transition hover:border-primary/50">
      {first && (
        <div className="relative h-24 w-full bg-muted">
          {isVideo(first) ? <video src={`${mediaUrl(first.url)}#t=0.1`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={mediaUrl(first.url)} alt="" loading="lazy" className="h-full w-full object-cover" />}
          <span className="absolute right-1 top-1 text-white drop-shadow">
            {post.format === "carousel" && <Copy className="h-3.5 w-3.5" />}
            {post.format === "reels" && <Clapperboard className="h-3.5 w-3.5" />}
            {post.format === "story" && <Smartphone className="h-3.5 w-3.5" />}
          </span>
        </div>
      )}
      <div className="space-y-1 p-2">
        {client && <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-primary">{client}</p>}
        <CategoryTag category={post.category} />
        <p className="line-clamp-2 text-xs font-medium">{postLabel(post)}</p>
        {post.stage === "adjust" && post.client_note && <p className="line-clamp-2 text-[11px] text-orange-700 dark:text-orange-400">Cliente: "{post.client_note}"</p>}
        {openMarks(post.marks as ImageMark[]) > 0 && <p className="inline-flex items-center gap-0.5 text-[11px] text-orange-700 dark:text-orange-400"><MapPin className="h-3 w-3" />{openMarks(post.marks as ImageMark[])} nota(s) na arte</p>}
        {post.internal_note && post.stage === "creating" && <p className="line-clamp-2 text-[11px] text-orange-700 dark:text-orange-400">Voltou: "{post.internal_note}"</p>}
        {post.requested_by_client && post.stage === "requested" && <p className="text-[11px] text-muted-foreground">Pedido por {post.requested_by_client}</p>}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
          {post.scheduled_for && <span className={cn("inline-flex items-center gap-0.5", late && "font-semibold text-red-600")}><CalendarDays className="h-3 w-3" />{day(post.scheduled_for)}</span>}
          {post.assigned_name && <span className="inline-flex items-center gap-0.5"><User className="h-3 w-3" />{post.assigned_name.split(" ")[0]}</span>}
          {post.version > 1 && <span>v{post.version}</span>}
        </div>
        {post.publish_status === "queued" && <p className="inline-flex items-center gap-0.5 text-[11px] text-sky-700 dark:text-sky-300"><Rocket className="h-3 w-3" />Publica {when(post.publish_at)}</p>}
        {post.publish_status === "publishing" && <p className="inline-flex items-center gap-0.5 text-[11px] text-sky-700 dark:text-sky-300"><Loader2 className="h-3 w-3 animate-spin" />Publicando…</p>}
        {post.publish_status === "failed" && <p className="inline-flex items-center gap-0.5 text-[11px] font-medium text-red-600"><AlertTriangle className="h-3 w-3" />Não publicou</p>}
      </div>
    </button>
  );
}

function Kanban({ posts, onOpen, onDrop, readyCount, onSend, clientOf }: {
  posts: SocialPost[]; onOpen: (id: string) => void; onDrop: (post: SocialPost, to: SocialStage) => void; readyCount: number; onSend: () => void;
  clientOf?: (p: SocialPost) => string | undefined;
}) {
  const [over, setOver] = useState<SocialStage | null>(null);
  const [drag, setDrag] = useState<SocialPost | null>(null);
  return (
    <div className="flex gap-2 overflow-x-auto pb-2">
      {STAGES.map((s) => {
        const list = posts.filter((p) => (p.stage || "creating") === s);
        const allowed = drag ? MOVES[drag.stage || "creating"].includes(s) : false;
        return (
          <section key={s}
            onDragOver={(e) => { if (allowed) { e.preventDefault(); setOver(s); } }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); setOver(null); if (drag && allowed) onDrop(drag, s); setDrag(null); }}
            className={cn("flex w-52 shrink-0 flex-col rounded-lg border bg-muted/40", drag && !allowed && drag.stage !== s && "opacity-50", over === s && "ring-2 ring-primary")}>
            <div className="flex items-center gap-1.5 border-b p-2" style={{ borderTop: `3px solid ${STAGE_COLOR[s]}`, borderRadius: "8px 8px 0 0" }}>
              <span className="truncate text-xs font-semibold">{STAGE_LABEL[s]}</span>
              <span className="ml-auto rounded-full bg-background px-1.5 text-[10px] font-medium">{list.length}</span>
            </div>
            {s === "ready_for_client" && readyCount > 0 && (
              <Button size="sm" className="m-2 h-7 text-xs" onClick={onSend}><Send className="mr-1.5 h-3.5 w-3.5" />Enviar ao cliente</Button>
            )}
            <div className="max-h-[calc(100vh-280px)] min-h-[120px] space-y-2 overflow-y-auto p-2">
              {list.length === 0 && <p className="py-4 text-center text-[11px] text-muted-foreground">Vazio</p>}
              {list.map((p) => (
                <KanbanCard key={p.id} post={p} client={clientOf?.(p)} onOpen={() => onOpen(p.id)}
                  onDragStart={(e) => { setDrag(p); e.dataTransfer.effectAllowed = "move"; }} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---------------- Diálogos ----------------

function NoteDialog({ open, title, placeholder, required, onCancel, onConfirm }: {
  open: boolean; title: string; placeholder: string; required: boolean; onCancel: () => void; onConfirm: (v: string) => void;
}) {
  const [v, setV] = useState("");
  useEffect(() => { if (open) setV(""); }, [open]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className="sr-only">{title}</DialogDescription></DialogHeader>
        <Textarea autoFocus rows={3} value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
          <Button onClick={() => onConfirm(v.trim())} disabled={required && !v.trim()}>Confirmar</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Period = "week" | "next_week" | "15" | "all" | "custom";
function SendDialog({ open, onOpenChange, board, posts }: { open: boolean; onOpenChange: (v: boolean) => void; board: Board; posts: SocialPost[] }) {
  const { sendToClient } = useSocialPostMutations(board.id);
  const [period, setPeriod] = useState<Period>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const ready = useMemo(() => posts.filter((p) => p.stage === "ready_for_client"), [posts]);
  const inRange = useMemo(() => {
    const now = new Date();
    const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    let a = -Infinity;
    let b = Infinity;
    if (period === "week") { a = startOfWeek.getTime(); b = a + 7 * 864e5; }
    if (period === "next_week") { a = startOfWeek.getTime() + 7 * 864e5; b = a + 7 * 864e5; }
    if (period === "15") { a = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(); b = a + 15 * 864e5; }
    if (period === "custom") { if (from) a = new Date(`${from}T00:00`).getTime(); if (to) b = new Date(`${to}T23:59:59`).getTime(); }
    return ready.filter((p) => {
      if (period === "all") return true;
      if (!p.scheduled_for) return false;
      const t = new Date(p.scheduled_for).getTime();
      return t >= a && t < b;
    });
  }, [ready, period, from, to]);
  useEffect(() => { setPicked(new Set(inRange.map((p) => p.id))); }, [inRange]);
  const send = () => sendToClient.mutate([...picked], {
    onSuccess: (r) => { toast.success(`${r.sent} ${r.sent === 1 ? "post enviado" : "posts enviados"} ao cliente${r.notified ? " e avisado no WhatsApp" : ""}`); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Enviar ao cliente</DialogTitle>
          <DialogDescription>Os posts escolhidos vão juntos para aprovação, com um aviso só no WhatsApp.</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-1">
            {([["week", "Esta semana"], ["next_week", "Próxima semana"], ["15", "Próximos 15 dias"], ["all", "Todos prontos"], ["custom", "Datas"]] as const).map(([v, l]) => (
              <Button key={v} size="sm" variant={period === v ? "default" : "outline"} className="h-7 text-xs" onClick={() => setPeriod(v)}>{l}</Button>
            ))}
          </div>
          {period === "custom" && (
            <div className="flex gap-2">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="De" />
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Até" />
            </div>
          )}
          {inRange.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Nenhum post pronto nesse período.</p>
          ) : (
            <ul className="space-y-1">
              {inRange.map((p) => (
                <li key={p.id}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-md border p-2 hover:bg-muted/50">
                    <Checkbox checked={picked.has(p.id)} onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(p.id); else n.delete(p.id); return n; })} />
                    <PostThumb post={p} showStatus={false} className="!aspect-square w-10 shrink-0 rounded" />
                    <span className="min-w-0 flex-1 truncate text-sm">{postLabel(p)}</span>
                    <span className="text-xs text-muted-foreground">{p.scheduled_for ? day(p.scheduled_for) : "sem data"}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <Button className="w-full" onClick={send} disabled={!picked.size || sendToClient.isPending}>
            {sendToClient.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            Enviar {picked.size} {picked.size === 1 ? "post" : "posts"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PlanDialog({ open, onOpenChange, board, members, request }: {
  open: boolean; onOpenChange: (v: boolean) => void; board: Board; members: Member[]; request?: SocialPost | null;
}) {
  const { plan } = useSocialPostMutations(board.id);
  const blank = (): PlanItem => ({ title: "", scheduled_for: null, format: "image", assigned_to: null });
  const [rows, setRows] = useState<PlanItem[]>([blank(), blank(), blank()]);
  useEffect(() => { if (open) setRows([blank(), blank(), blank()]); }, [open]);
  const set = (i: number, patch: Partial<PlanItem>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const valid = rows.filter((r) => r.title.trim());
  const submit = () => plan.mutate({ items: valid.map((r) => ({ ...r, scheduled_for: r.scheduled_for ? new Date(r.scheduled_for).toISOString() : null })), request_post_id: request?.id }, {
    onSuccess: (r) => { toast.success(`${r.created} posts criados no calendário`); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Planejar calendário editorial</DialogTitle>
          <DialogDescription>
            {request ? <>A partir do pedido <b>{request.title}</b>{request.requested_by_client ? ` de ${request.requested_by_client}` : ""}. </> : null}
            Cada linha vira um post "Em criação" para o responsável.
          </DialogDescription>
        </DialogHeader>
        {request?.brief && <p className="whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{request.brief}</p>}
        <div className="min-w-0 space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-md border p-2 sm:grid-cols-[minmax(0,1fr)_170px_120px_150px_32px]">
              <Input value={r.title} onChange={(e) => set(i, { title: e.target.value })} placeholder={`Tema do post ${i + 1}`} maxLength={200} />
              <Input type="datetime-local" value={r.scheduled_for || ""} onChange={(e) => set(i, { scheduled_for: e.target.value || null })} aria-label="Data" />
              <Select value={r.format} onValueChange={(v) => set(i, { format: v as SocialFormat })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{FORMATS.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
              </Select>
              <Select value={r.assigned_to || "none"} onValueChange={(v) => set(i, { assigned_to: v === "none" ? null : v })}>
                <SelectTrigger><SelectValue placeholder="Responsável" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sem responsável</SelectItem>
                  {members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button variant="ghost" size="icon" aria-label="Remover linha" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} disabled={rows.length === 1}><X className="h-4 w-4" /></Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="outline" size="sm" onClick={() => setRows((x) => [...x, { ...blank(), assigned_to: x[x.length - 1]?.assigned_to || null }])}><Plus className="mr-1 h-4 w-4" />Mais um post</Button>
            <Button onClick={submit} disabled={!valid.length || plan.isPending}>
              {plan.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Criar {valid.length} {valid.length === 1 ? "post" : "posts"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StorageDialog({ open, onOpenChange, storage, canManage, boardId }: {
  open: boolean; onOpenChange: (v: boolean) => void; storage?: SocialStorage; canManage: boolean; boardId: string;
}) {
  const { data: list = [], isLoading } = useStorageCandidates(open && canManage);
  const { purge } = useSocialPostMutations(boardId);
  const settings = useStorageSettings();
  const [days, setDays] = useState(String(storage?.auto_cleanup_days || ""));
  useEffect(() => { if (open) setDays(String(storage?.auto_cleanup_days || "")); }, [open, storage?.auto_cleanup_days]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Espaço do Social Mídia</DialogTitle>
          <DialogDescription>Imagens e vídeos de todos os clientes da empresa. O limite é definido pelo administrador do sistema.</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <StorageBar s={storage} />
          {!canManage ? (
            <p className="text-sm text-muted-foreground">Peça a um administrador ou gestor para liberar espaço.</p>
          ) : (
            <>
              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-sm font-medium">Limpeza automática</p>
                <p className="text-xs text-muted-foreground">Apaga sozinho os arquivos de posts <b>já publicados</b> há mais de X dias. O card, a legenda e o registro da aprovação ficam.</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={days || "off"} onValueChange={(v) => setDays(v === "off" ? "" : v)}>
                    <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="off">Desligada</SelectItem>
                      {["30", "60", "90", "180", "365"].map((d) => <SelectItem key={d} value={d}>Publicados há {d} dias</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button size="sm" variant="outline" disabled={settings.isPending || days === String(storage?.auto_cleanup_days || "")}
                    onClick={() => settings.mutate(days ? Number(days) : null, { onSuccess: () => toast.success("Limpeza automática salva") })}>Salvar</Button>
                </div>
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Liberar espaço agora</p>
                <p className="text-xs text-muted-foreground">Publicados primeiro, depois os mais antigos. Apagar tira só os arquivos: o card e o registro ficam.</p>
                {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div> : list.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">Nada para apagar.</p>
                ) : (
                  <ul className="space-y-1">
                    {list.map((c) => (
                      <li key={c.id} className="flex items-center gap-3 rounded-md border p-2">
                        <div className="h-10 w-10 shrink-0 overflow-hidden rounded bg-muted">
                          {c.thumb && ((c.thumb_type || "").startsWith("video/") ? <video src={`${mediaUrl(c.thumb)}#t=0.1`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={mediaUrl(c.thumb)} alt="" className="h-full w-full object-cover" />)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">{c.title || (c.caption || "").split("\n")[0] || "Post"}</p>
                          <p className="text-[11px] text-muted-foreground">{c.client_name || c.board_name} · {STAGE_LABEL[c.stage]}{c.published_at ? ` em ${day(c.published_at)}` : ""}</p>
                        </div>
                        <span className="text-xs font-medium">{formatBytes(Number(c.size_bytes))}</span>
                        <Button size="sm" variant="ghost" className="text-destructive" disabled={purge.isPending}
                          onClick={() => { if (confirm("Apagar os arquivos deste post? Não dá para desfazer.")) purge.mutate(c.id, { onSuccess: (r) => toast.success(`${formatBytes(r.freed_bytes)} liberados`) }); }}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- Área de trabalho (modal do quadro e página do módulo) ----------------

type Filter = "all" | "to_schedule" | "pending" | "adjust" | "approved";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "pending", label: "Com o cliente" },
  { value: "adjust", label: "Ajuste" },
  { value: "to_schedule", label: "Para agendar" },
  { value: "approved", label: "Aprovados" },
];
const matches = (p: SocialPost, f: Filter) =>
  f === "all" || (f === "to_schedule" ? p.stage === "to_schedule" : f === "pending" ? p.stage === "client_review" : f === "adjust" ? p.stage === "adjust" : p.status === "approved");

type Action = "new" | "plan" | "send";
const ACTION_TITLE: Record<Action, string> = { new: "Novo post para qual cliente?", plan: "Calendário de qual cliente?", send: "Enviar para qual cliente?" };

/**
 * Kanban de produção. Com um cliente só (modal do quadro) ou vários (página do módulo,
 * onde cada card mostra o cliente e as ações perguntam para qual cliente é).
 */
export function SocialWorkspace({ boards, posts, storage, isLoading, members, canManage, initialPostId, onEditingChange }: {
  boards: Board[]; posts: SocialPost[]; storage?: SocialStorage; isLoading?: boolean; members: Member[]; canManage: boolean;
  initialPostId?: string | null; onEditingChange?: (editing: boolean) => void;
}) {
  const single = boards.length === 1 ? boards[0] : null;
  const byId = useMemo(() => new Map(boards.map((b) => [b.id, b])), [boards]);
  const { move } = useSocialPostMutations(single?.id || null);
  const [view, setView] = useState<"kanban" | "grid">("kanban");
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<{ id: string | "new"; boardId: string } | null>(null);
  const [send, setSend] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ boardId: string; request?: SocialPost | null } | null>(null);
  const [pick, setPick] = useState<Action | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [pending, setPending] = useState<{ post: SocialPost; to: SocialStage } | null>(null);
  const [cat, setCat] = useState("all");
  const [settings, setSettings] = useState(false);
  const { data: categories = [] } = useSocialCategories();
  // Filtro por categoria vale para o fluxo e a grade
  const visible = useMemo(() => (cat === "all" ? posts : posts.filter((p) => (cat === "none" ? !p.category_id : p.category_id === cat))), [posts, cat]);

  useEffect(() => {
    if (!initialPostId) return;
    const p = posts.find((x) => x.id === initialPostId);
    if (p?.board_id) setEditing({ id: p.id, boardId: p.board_id });
  }, [initialPostId, posts]);
  useEffect(() => { onEditingChange?.(!!editing); }, [editing, onEditingChange]);

  const shown = useMemo(() => visible.filter((p) => matches(p, filter)), [visible, filter]);
  const ready = posts.filter((p) => p.stage === "ready_for_client");
  const current = editing && editing.id !== "new" ? posts.find((p) => p.id === editing.id) || null : null;
  const editBoard = editing ? byId.get(editing.boardId) : undefined;
  const clientOf = (p: SocialPost) => (single ? undefined : byId.get(p.board_id || "")?.client_name || byId.get(p.board_id || "")?.name);
  const open = (id: string) => {
    const p = posts.find((x) => x.id === id);
    if (p?.board_id) setEditing({ id, boardId: p.board_id });
  };
  const start = (a: Action, boardId?: string) => {
    const id = boardId || single?.id;
    if (!id) return setPick(a);
    if (a === "new") setEditing({ id: "new", boardId: id });
    if (a === "plan") setPlan({ boardId: id });
    if (a === "send") setSend(id);
  };
  const pickable = (a: Action) => (a === "send"
    ? boards.filter((b) => ready.some((p) => p.board_id === b.id))
    : boards.filter((b) => b.social_enabled !== false));

  const doMove = (post: SocialPost, to: SocialStage, extra: { note?: string; published_url?: string } = {}) =>
    move.mutate({ id: post.id, stage: to, ...extra }, {
      onSuccess: () => toast.success(`"${postLabel(post)}" → ${STAGE_LABEL[to]}`),
      onError: (e) => toast.error(errMsg(e)),
    });
  const onDrop = (post: SocialPost, to: SocialStage) => {
    const from = post.stage || "creating";
    if (from === "requested" && to === "creating") {
      if (/calend/i.test(`${post.title} ${post.brief}`)) setPlan({ boardId: post.board_id!, request: post });
      else open(post.id);
      return;
    }
    if (needsNote(from, to) || to === "published") setPending({ post, to });
    else doMove(post, to);
  };

  if (editing && editBoard) {
    return (
      <div className="min-w-0 space-y-3">
        {!single && <p className="text-sm text-muted-foreground">Cliente: <b className="text-foreground">{editBoard.client_name || editBoard.name}</b></p>}
        {current?.stage === "requested" && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-2 text-sm">
            <CalendarPlus className="h-4 w-4" />Pedido de vários posts?
            <Button size="sm" variant="outline" onClick={() => setPlan({ boardId: editBoard.id, request: current })}>Transformar em calendário</Button>
          </div>
        )}
        <Editor key={editing.id} board={editBoard} post={current} members={members} onClose={() => setEditing(null)} />
        <PlanDialog open={!!plan} onOpenChange={(v) => { if (!v) { if (plan?.request) setEditing(null); setPlan(null); } }}
          board={byId.get(plan?.boardId || "") || editBoard} members={members} request={plan?.request} />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border p-0.5">
          <Button size="sm" variant={view === "kanban" ? "secondary" : "ghost"} className="h-7" onClick={() => setView("kanban")}><KanbanSquare className="mr-1.5 h-4 w-4" />Fluxo</Button>
          <Button size="sm" variant={view === "grid" ? "secondary" : "ghost"} className="h-7" onClick={() => setView("grid")}><LayoutGrid className="mr-1.5 h-4 w-4" />Grade</Button>
        </div>
        <button type="button" onClick={() => setStorageOpen(true)} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-muted" title="Espaço usado">
          <HardDrive className="h-4 w-4 text-muted-foreground" /><StorageBar s={storage} compact />
        </button>
        {categories.length > 0 && (
          <Select value={cat} onValueChange={setCat}>
            <SelectTrigger className="h-8 w-[180px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as categorias</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  <span className="inline-flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.color }} />{c.name}</span>
                </SelectItem>
              ))}
              <SelectItem value="none">Sem categoria</SelectItem>
            </SelectContent>
          </Select>
        )}
        {canManage && (
          <Button size="sm" variant="ghost" className="h-8" onClick={() => setSettings(true)}><Settings2 className="mr-1.5 h-4 w-4" />Categorias e avisos</Button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => start("plan")} disabled={!boards.length}><CalendarPlus className="mr-2 h-4 w-4" />Planejar calendário</Button>
          {ready.length > 0 && <Button size="sm" variant="outline" onClick={() => start("send")}><Send className="mr-2 h-4 w-4" />Enviar ao cliente ({ready.length})</Button>}
          <Button size="sm" onClick={() => start("new")} disabled={storage?.over || !boards.length}><Plus className="mr-2 h-4 w-4" />Novo post</Button>
        </div>
      </div>
      {storage?.over && (
        <p className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
          O espaço acabou. <button type="button" className="underline" onClick={() => setStorageOpen(true)}>Libere espaço</button> para subir novas artes.
        </p>
      )}

      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : view === "kanban" ? (
        <Kanban posts={visible} onOpen={open} onDrop={onDrop} readyCount={ready.length} onSend={() => start("send")} clientOf={clientOf} />
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {FILTERS.map((f) => (
              <Button key={f.value} size="sm" variant={filter === f.value ? "default" : "outline"} onClick={() => setFilter(f.value)} className="h-8">{f.label}</Button>
            ))}
          </div>
          {shown.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">Nada aqui.</div>
          ) : (
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-5">
              {shown.map((p) => (
                <button key={p.id} type="button" onClick={() => open(p.id)} className="text-left transition hover:opacity-90">
                  <div className="relative">
                    <PostThumb post={p} showStatus={false} />
                    <span className="absolute bottom-1.5 left-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white shadow" style={{ backgroundColor: STAGE_COLOR[p.stage || "creating"] }}>
                      {STAGE_LABEL[p.stage || "creating"]}
                    </span>
                  </div>
                  <p className="truncate px-1 py-1 text-[11px] text-muted-foreground">{clientOf(p) ? `${clientOf(p)} · ` : ""}{postLabel(p)}{p.scheduled_for ? ` · ${day(p.scheduled_for)}` : ""}</p>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {canManage && <SocialSettingsDialog open={settings} onOpenChange={setSettings} members={members} clients={boards.map((b) => ({ id: b.id, name: b.name, client_name: b.client_name }))} />}

      <Dialog open={!!pick} onOpenChange={(v) => !v && setPick(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{pick ? ACTION_TITLE[pick] : ""}</DialogTitle><DialogDescription className="sr-only">Escolha o cliente</DialogDescription></DialogHeader>
          <div className="min-w-0 space-y-1">
            {pick && pickable(pick).map((b) => (
              <button key={b.id} type="button" onClick={() => { const a = pick; setPick(null); start(a, b.id); }}
                className="flex w-full items-center justify-between gap-2 rounded-md border p-2 text-left text-sm hover:bg-muted/50">
                <span className="truncate">{b.client_name || b.name}</span>
                {pick === "send" && <span className="text-xs text-muted-foreground">{ready.filter((p) => p.board_id === b.id).length} prontos</span>}
              </button>
            ))}
            {pick && pickable(pick).length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">Nenhum cliente com o Social Mídia ligado.</p>}
          </div>
        </DialogContent>
      </Dialog>
      {send && byId.get(send) && (
        <SendDialog open onOpenChange={(v) => !v && setSend(null)} board={byId.get(send)!} posts={posts.filter((p) => p.board_id === send)} />
      )}
      {plan && byId.get(plan.boardId) && (
        <PlanDialog open onOpenChange={(v) => !v && setPlan(null)} board={byId.get(plan.boardId)!} members={members} request={plan.request} />
      )}
      <StorageDialog open={storageOpen} onOpenChange={setStorageOpen} storage={storage} canManage={canManage} boardId={single?.id || ""} />
      <NoteDialog
        open={!!pending}
        title={pending?.to === "published" ? "Confirmar que foi postado" : `Por que volta para "${pending ? STAGE_LABEL[pending.to] : ""}"?`}
        placeholder={pending?.to === "published" ? "Link do post (opcional)" : "Escreva o motivo"}
        required={pending?.to !== "published"}
        onCancel={() => setPending(null)}
        onConfirm={(v) => {
          if (!pending) return;
          doMove(pending.post, pending.to, pending.to === "published" ? { published_url: v || undefined } : { note: v });
          setPending(null);
        }}
      />
    </div>
  );
}

/** Modal do Social Mídia dentro do quadro de tarefas */
export function SocialMediaManager({ board, open, onOpenChange, members = [], initialPostId }: {
  board: Board; open: boolean; onOpenChange: (v: boolean) => void; members?: Member[]; initialPostId?: string | null;
}) {
  const { user } = useAuth();
  const canManage = user?.is_superadmin === true || ["owner", "admin", "manager"].includes(user?.role || "");
  const { data, isLoading } = useSocialPosts(open ? board.id : null);
  const boards = useMemo(() => [board], [board]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-[min(96vw,1400px)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Social Mídia · {board.client_name || board.name}</DialogTitle>
          <DialogDescription>Do pedido à publicação: criação, revisão interna, aprovação do cliente e agendamento.</DialogDescription>
        </DialogHeader>
        {open && (
          <SocialWorkspace boards={boards} posts={data?.posts || []} storage={data?.storage} isLoading={isLoading}
            members={members} canManage={canManage} initialPostId={initialPostId} />
        )}
      </DialogContent>
    </Dialog>
  );
}
