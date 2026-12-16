import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { API_URL } from "@/lib/api";
import {
  Bookmark, ChevronLeft, ChevronRight, CircleDashed, Clapperboard, Copy, Heart, MessageCircle, MoreHorizontal, Music2,
  Send, Volume2, VolumeX, X,
} from "lucide-react";

export type SocialFormat = "image" | "carousel" | "reels" | "story";
export const FORMAT_LABEL: Record<SocialFormat, string> = { image: "Foto", carousel: "Carrossel", reels: "Reels", story: "Story" };
export type SocialStatus = "pending" | "approved" | "changes_requested" | "rejected";
export type SocialMedia = { id?: string; url: string; mimetype?: string | null };
export type SocialMark = { id: string; media: number; x: number; y: number; text: string; by: "client" | "team"; author?: string | null; at?: string; done?: boolean };
export type SocialProfile = { name: string; handle: string; avatar_url?: string | null };
export type SocialStage =
  | "requested" | "creating" | "internal_review" | "ready_for_client" | "client_review"
  | "adjust" | "to_schedule" | "scheduled" | "published";
export type SocialEvent = {
  id: string; version: number | null; action: string; from: SocialStage | null; to: SocialStage | null; note: string | null;
  actor: string | null; client_name: string | null; ip: string | null; device: "mobile" | "tablet" | "desktop" | null;
  os: string | null; browser: string | null; user_agent: string | null; hash: string | null;
  extra: Record<string, unknown> | null; at: string;
};
export type SocialPost = {
  id: string; board_id?: string; format: SocialFormat; caption: string | null; scheduled_for: string | null; status: SocialStatus | null;
  client_note: string | null; answered_by_name: string | null; answered_at: string | null; version: number;
  created_at: string; updated_at: string; media: (SocialMedia & { size?: number })[];
  scheduled_done_at?: string | null; scheduled_done_by_name?: string | null;
  stage?: SocialStage; title?: string | null; brief?: string | null; assigned_to?: string | null; assigned_name?: string | null;
  requested_by_client?: string | null; internal_note?: string | null; sent_to_client_at?: string | null;
  published_at?: string | null; published_url?: string | null; media_purged_at?: string | null; stage_changed_at?: string | null;
  history?: { version: number; caption: string | null; media: SocialMedia[]; status: SocialStatus | null; client_note: string | null; answered_by_name: string | null; answered_at: string | null; marks?: SocialMark[] }[];
  marks?: SocialMark[];
  category_id?: string | null; category?: { id: string; name: string; color: string } | null;
  publish_targets?: ("instagram" | "facebook")[] | null; publish_at?: string | null;
  publish_status?: "queued" | "publishing" | "published" | "failed" | null; publish_error?: string | null;
  publish_result?: Partial<Record<"instagram" | "facebook", { id: string; permalink: string | null; at?: string }>>;
  events?: SocialEvent[];
};

export const STAGE_LABEL: Record<SocialStage, string> = {
  requested: "Solicitado",
  creating: "Em criação",
  internal_review: "Revisão interna",
  ready_for_client: "Pronto para o cliente",
  client_review: "Aguardando cliente",
  adjust: "Ajuste",
  to_schedule: "Para agendar",
  scheduled: "Agendado",
  published: "Publicado",
};
export const STAGE_COLOR: Record<SocialStage, string> = {
  requested: "#64748b",
  creating: "#3b82f6",
  internal_review: "#8b5cf6",
  ready_for_client: "#06b6d4",
  client_review: "#f59e0b",
  adjust: "#f97316",
  to_schedule: "#10b981",
  scheduled: "#0ea5e9",
  published: "#22c55e",
};
export const STAGES: SocialStage[] = ["requested", "creating", "internal_review", "ready_for_client", "client_review", "adjust", "to_schedule", "scheduled", "published"];

export const STATUS_LABEL: Record<SocialStatus, string> = {
  pending: "Aguardando aprovação",
  approved: "Aprovado",
  changes_requested: "Ajuste pedido",
  rejected: "Reprovado",
};
export const STATUS_CLASS: Record<SocialStatus, string> = {
  pending: "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200",
  approved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200",
  changes_requested: "bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200",
  rejected: "bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200",
};

export const mediaUrl = (u: string) => (/^(https?:\/\/|data:|blob:)/.test(u) ? u : `${API_URL}${u}`);
export const isVideo = (m: SocialMedia) => (m.mimetype || "").startsWith("video/") || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(m.url);

export function StatusPill({ status, className }: { status: SocialStatus | null; className?: string }) {
  if (!status) return <span className={cn("inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground", className)}>Em ajuste pela equipe</span>;
  return <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold", STATUS_CLASS[status], className)}>{STATUS_LABEL[status]}</span>;
}

function Avatar({ profile, size = 32, ring = true }: { profile: SocialProfile; size?: number; ring?: boolean }) {
  const inner = profile.avatar_url
    ? <img src={mediaUrl(profile.avatar_url)} alt="" className="h-full w-full rounded-full bg-white object-contain" />
    : <span className="flex h-full w-full items-center justify-center rounded-full bg-muted text-xs font-bold uppercase">{profile.name.slice(0, 2)}</span>;
  return (
    <span className={cn("inline-flex shrink-0 rounded-full", ring && "bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 p-[2px]")} style={{ width: size, height: size }}>
      <span className="h-full w-full rounded-full bg-background p-[1.5px]">{inner}</span>
    </span>
  );
}

/** Miniatura do post para a grade (imagem ou primeiro quadro do vídeo) */
export function PostThumb({ post, className, showStatus = true }: { post: SocialPost; className?: string; showStatus?: boolean }) {
  const first = post.media[0];
  return (
    <div className={cn("relative aspect-[4/5] w-full overflow-hidden bg-muted", className)}>
      {first && (isVideo(first)
        ? <video src={`${mediaUrl(first.url)}#t=0.1`} preload="metadata" muted playsInline className="h-full w-full object-cover" />
        : <img src={mediaUrl(first.url)} alt="" loading="lazy" className="h-full w-full object-cover" />)}
      <span className="absolute right-1.5 top-1.5 text-white drop-shadow">
        {post.format === "carousel" && <Copy className="h-4 w-4" />}
        {post.format === "reels" && <Clapperboard className="h-4 w-4" />}
        {post.format === "story" && <CircleDashed className="h-4 w-4" />}
      </span>
      {showStatus && <StatusPill status={post.status} className="absolute bottom-1.5 left-1.5 shadow" />}
    </div>
  );
}

/** Legenda como no Instagram: nome em negrito, corta em 2 linhas com "mais" */
function Caption({ handle, text, light = false }: { handle: string; text: string | null; light?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  const long = text.length > 110 || text.split("\n").length > 2;
  return (
    <div className={cn("text-sm", light && "text-white")}>
      <p className={cn("whitespace-pre-wrap break-words", !open && long && "line-clamp-2")}>
        {handle && <span className="font-semibold">{handle} </span>}
        {text.split(/(#[\p{L}\p{N}_]+|@[\w.]+)/u).map((part, i) =>
          /^[#@]/.test(part) ? <span key={i} className={light ? "font-medium" : "text-blue-700 dark:text-blue-300"}>{part}</span> : part)}
      </p>
      {long && (
        <button type="button" onClick={() => setOpen(!open)} className={light ? "text-white/80" : "text-muted-foreground"}>
          {open ? "menos" : "mais"}
        </button>
      )}
    </div>
  );
}

function Carousel({ media }: { media: SocialMedia[] }) {
  const [i, setI] = useState(0);
  const [ratio, setRatio] = useState(4 / 5);
  const touch = useRef<number | null>(null);
  useEffect(() => setI(0), [media]);
  const go = (d: number) => setI((v) => Math.min(media.length - 1, Math.max(0, v + d)));
  return (
    <>
    <div
      className="relative w-full overflow-hidden bg-black"
      style={{ aspectRatio: String(ratio) }}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1);
        touch.current = null;
      }}
    >
      <div className="flex h-full transition-transform duration-300" style={{ transform: `translateX(-${i * 100}%)` }}>
        {media.map((m, idx) => (
          <div key={idx} className="h-full w-full shrink-0">
            {isVideo(m)
              ? <video src={mediaUrl(m.url)} controls playsInline className="h-full w-full object-contain" />
              : <img
                  src={mediaUrl(m.url)} alt={`Imagem ${idx + 1}`} className="h-full w-full object-cover"
                  onLoad={idx === 0 ? (e) => {
                    const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                    if (w && h) setRatio(Math.min(1.91, Math.max(0.8, w / h)));
                  } : undefined}
                />}
          </div>
        ))}
      </div>
      {media.length > 1 && (
        <>
          <span className="absolute right-3 top-3 rounded-full bg-black/70 px-2 py-0.5 text-xs font-medium text-white">{i + 1}/{media.length}</span>
          {i > 0 && (
            <button type="button" aria-label="Anterior" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/90 p-1 text-black shadow">
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          {i < media.length - 1 && (
            <button type="button" aria-label="Próxima" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/90 p-1 text-black shadow">
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </>
      )}
    </div>
    {media.length > 1 && <Dots n={media.length} i={i} className="pt-2.5" />}
    </>
  );
}

function Dots({ n, i, className }: { n: number; i: number; className?: string }) {
  return (
    <div className={cn("flex justify-center gap-1", className)}>
      {Array.from({ length: n }).map((_, k) => (
        <span key={k} className={cn("h-1.5 w-1.5 rounded-full", k === i ? "bg-blue-500" : "bg-muted-foreground/40")} />
      ))}
    </div>
  );
}

function Reels({ post, profile }: { post: Pick<SocialPost, "media" | "caption">; profile: SocialProfile }) {
  const [muted, setMuted] = useState(true);
  const v = post.media[0];
  return (
    <div className="relative mx-auto aspect-[9/16] w-full max-w-[340px] overflow-hidden rounded-xl bg-black">
      {v && <video src={mediaUrl(v.url)} autoPlay loop muted={muted} playsInline className="h-full w-full object-cover" />}
      <button type="button" aria-label={muted ? "Ligar som" : "Tirar som"} onClick={() => setMuted(!muted)}
        className="absolute right-3 top-3 rounded-full bg-black/60 p-1.5 text-white">
        {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
      </button>
      <div className="absolute bottom-24 right-3 flex flex-col items-center gap-5 text-white drop-shadow">
        <Heart className="h-6 w-6" /><MessageCircle className="h-6 w-6" /><Send className="h-6 w-6" /><MoreHorizontal className="h-6 w-6" />
      </div>
      <div className="absolute inset-x-0 bottom-0 space-y-2 bg-gradient-to-t from-black/80 to-transparent p-3 pr-14 pt-16">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Avatar profile={profile} size={28} ring={false} />{profile.handle}
          <span className="rounded-md border border-white/70 px-2 py-0.5 text-[11px] font-semibold">Seguir</span>
        </div>
        <Caption handle="" text={post.caption} light />
        <p className="flex items-center gap-1 text-xs text-white/90"><Music2 className="h-3 w-3" />Áudio original</p>
      </div>
    </div>
  );
}

/** Story: tela vertical cheia, sem legenda */
function Story({ post, profile }: { post: Pick<SocialPost, "media">; profile: SocialProfile }) {
  const m = post.media[0];
  return (
    <div className="relative mx-auto aspect-[9/16] w-full max-w-[340px] overflow-hidden rounded-xl bg-black">
      {m && (isVideo(m)
        ? <video src={mediaUrl(m.url)} autoPlay loop muted playsInline className="h-full w-full object-cover" />
        : <img src={mediaUrl(m.url)} alt="" className="h-full w-full object-cover" />)}
      <div className="absolute inset-x-0 top-0 space-y-2 bg-gradient-to-b from-black/60 to-transparent p-3 pb-8">
        <div className="h-0.5 w-full rounded bg-white/40"><div className="h-full w-1/3 rounded bg-white" /></div>
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Avatar profile={profile} size={28} ring={false} />{profile.handle}
          <span className="text-xs font-normal text-white/80">agora</span>
          <X className="ml-auto h-5 w-5" />
        </div>
      </div>
      <div className="absolute inset-x-3 bottom-3 flex items-center gap-2 text-white">
        <span className="flex-1 rounded-full border border-white/70 px-3 py-2 text-xs text-white/80">Enviar mensagem</span>
        <Heart className="h-6 w-6" /><Send className="h-6 w-6" />
      </div>
    </div>
  );
}

/** Como o post fica no Instagram */
export function InstagramPreview({ post, profile }: { post: Pick<SocialPost, "format" | "media" | "caption" | "scheduled_for">; profile: SocialProfile }) {
  if (post.format === "reels") return <Reels post={post} profile={profile} />;
  if (post.format === "story") return <Story post={post} profile={profile} />;
  const when = post.scheduled_for
    ? new Date(post.scheduled_for).toLocaleDateString("pt-BR", { day: "numeric", month: "long" })
    : "Agora";
  return (
    <div className="mx-auto w-full max-w-[470px] overflow-hidden rounded-xl border bg-background">
      <div className="flex items-center gap-2 px-3 py-2">
        <Avatar profile={profile} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-semibold">{profile.handle}</p>
        </div>
        <MoreHorizontal className="h-5 w-5" />
      </div>
      {post.media.length > 0
        ? <Carousel media={post.media} />
        : <div className="flex aspect-[4/5] items-center justify-center bg-muted text-sm text-muted-foreground">Sem imagem</div>}
      <div className="space-y-1.5 px-3 pb-3 pt-2.5">
        <div className={cn("flex items-center gap-4", post.media.length > 1 && "-mt-5")}>
          <Heart className="h-6 w-6" /><MessageCircle className="h-6 w-6" /><Send className="h-6 w-6" />
          <span className="flex-1" />
          <Bookmark className="h-6 w-6" />
        </div>
        <div>
          <Caption handle={profile.handle} text={post.caption} />
        </div>
        <p className="text-[11px] uppercase text-muted-foreground">{when}</p>
      </div>
    </div>
  );
}
