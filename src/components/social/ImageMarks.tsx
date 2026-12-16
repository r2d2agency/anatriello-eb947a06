import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Textarea } from "@/components/ui/textarea";
import { Check, ChevronLeft, ChevronRight, MapPin, Trash2 } from "lucide-react";
import { SocialMedia, isVideo, mediaUrl } from "./InstagramPreview";

/** Nota marcada num ponto da arte (x e y de 0 a 1 sobre a imagem) */
export type ImageMark = {
  id: string; media: number; x: number; y: number; text: string;
  by: "client" | "team"; author?: string | null; at?: string; done?: boolean;
};

const newId = () => Math.random().toString(36).slice(2, 10);
export const openMarks = (marks?: ImageMark[] | null) => (marks || []).filter((m) => !m.done).length;
/** Só as notas com texto vão para o servidor */
export const filledMarks = (marks: ImageMark[]) => marks.filter((m) => m.text.trim());

/**
 * Mostra a arte com as notas numeradas por cima.
 * Com canAdd, um clique na imagem cria uma nota naquele ponto.
 */
export function ImageMarks({ media, marks, onChange, canAdd = false, newBy = "client", author, isEditable = () => true, showDone = false, hint }: {
  media: SocialMedia[]; marks: ImageMark[]; onChange?: (marks: ImageMark[]) => void;
  canAdd?: boolean; newBy?: ImageMark["by"]; author?: string | null; isEditable?: (m: ImageMark) => boolean;
  showDone?: boolean; hint?: string;
}) {
  const [cur, setCur] = useState(() => (marks[0]?.media ?? 0));
  const [active, setActive] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => { if (cur >= media.length) setCur(0); }, [media.length, cur]);

  const item = media[cur];
  const video = item ? isVideo(item) : false;
  const editable = (m: ImageMark) => !!onChange && isEditable(m);
  const update = (id: string, patch: Partial<ImageMark>) => onChange?.(marks.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  const remove = (id: string) => onChange?.(marks.filter((m) => m.id !== id));

  const add = (e: React.MouseEvent) => {
    if (!canAdd || !onChange || !imgRef.current || video) return;
    const r = imgRef.current.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    // Uma nota vazia já aberta muda de lugar em vez de criar outra
    const empty = marks.find((m) => m.id === active && !m.text.trim() && m.media === cur);
    if (empty) { update(empty.id, { x, y }); return; }
    const id = newId();
    onChange([...marks, { id, media: cur, x, y, text: "", by: newBy, author: author || null, done: false }]);
    setActive(id);
  };

  // Ao criar uma nota, leva o cursor para o texto dela
  useEffect(() => {
    if (!active) return;
    const el = listRef.current?.querySelector<HTMLTextAreaElement>(`[data-mark="${active}"] textarea`);
    if (el && !el.value) el.focus();
  }, [active, marks.length]);

  const select = (m: ImageMark) => { setCur(m.media); setActive(m.id); };
  if (!media.length) return null;

  return (
    <div className="space-y-3">
      {hint && canAdd && !video && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><MapPin className="h-3.5 w-3.5" />{hint}</p>}
      <div className="relative flex justify-center rounded-lg bg-black/90 p-1">
        {video ? (
          <div className="w-full">
            <video src={mediaUrl(item.url)} controls playsInline className="mx-auto max-h-[60vh] w-auto" />
            {canAdd && <p className="p-2 text-center text-xs text-white/70">Em vídeo, escreva o ajuste no texto.</p>}
          </div>
        ) : (
          <div className={cn("relative inline-block select-none", canAdd && "cursor-crosshair")} onClick={add}>
            <img ref={imgRef} src={mediaUrl(item.url)} alt={`Imagem ${cur + 1}`} draggable={false} className="block max-h-[60vh] w-auto max-w-full" />
            {marks.map((m, i) => m.media === cur && (
              <button
                key={m.id} type="button" aria-label={`Nota ${i + 1}`}
                onClick={(e) => { e.stopPropagation(); select(m); }}
                style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }}
                className={cn(
                  "absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow-lg transition",
                  m.done ? "bg-slate-500/80" : m.by === "team" ? "bg-violet-600" : "bg-orange-500",
                  active === m.id && "scale-125 ring-2 ring-white ring-offset-2 ring-offset-black/40",
                )}
              >
                {m.done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </button>
            ))}
          </div>
        )}
        {media.length > 1 && (
          <>
            <span className="absolute right-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs font-medium text-white">{cur + 1}/{media.length}</span>
            {cur > 0 && (
              <button type="button" aria-label="Imagem anterior" onClick={() => setCur(cur - 1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/90 p-1 text-black shadow">
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            {cur < media.length - 1 && (
              <button type="button" aria-label="Próxima imagem" onClick={() => setCur(cur + 1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/90 p-1 text-black shadow">
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </>
        )}
      </div>

      {media.length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {media.map((m, i) => {
            const n = marks.filter((k) => k.media === i).length;
            return (
              <button key={i} type="button" onClick={() => setCur(i)} aria-label={`Imagem ${i + 1}`}
                className={cn("relative h-14 w-12 shrink-0 overflow-hidden rounded border-2", i === cur ? "border-primary" : "border-transparent opacity-70")}>
                {isVideo(m) ? <video src={`${mediaUrl(m.url)}#t=0.1`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={mediaUrl(m.url)} alt="" className="h-full w-full object-cover" />}
                {n > 0 && <span className="absolute right-0.5 top-0.5 rounded-full bg-orange-500 px-1 text-[9px] font-bold text-white">{n}</span>}
              </button>
            );
          })}
        </div>
      )}

      {marks.length > 0 && (
        <ol ref={listRef} className="space-y-2">
          {marks.map((m, i) => (
            <li key={m.id} data-mark={m.id} onClick={() => select(m)}
              className={cn("flex gap-2 rounded-md border p-2 text-sm", active === m.id && "border-primary", m.done && "opacity-60")}>
              <span className={cn(
                "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white",
                m.done ? "bg-slate-500" : m.by === "team" ? "bg-violet-600" : "bg-orange-500",
              )}>{i + 1}</span>
              <div className="min-w-0 flex-1 space-y-1">
                {editable(m) ? (
                  <Textarea
                    rows={2} value={m.text} maxLength={500} placeholder="O que mudar aqui?"
                    onChange={(e) => update(m.id, { text: e.target.value })}
                    className={cn("min-h-0 text-sm", !m.text.trim() && "border-orange-400")}
                  />
                ) : (
                  <p className={cn("whitespace-pre-wrap break-words", m.done && "line-through")}>{m.text}</p>
                )}
                <p className="text-[11px] text-muted-foreground">
                  {[media.length > 1 ? `Imagem ${m.media + 1}` : null, m.by === "team" ? `Equipe${m.author ? ` · ${m.author}` : ""}` : m.author ? `Cliente · ${m.author}` : "Cliente"]
                    .filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                {showDone && onChange && (
                  <button type="button" onClick={(e) => { e.stopPropagation(); update(m.id, { done: !m.done }); }}
                    className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]", m.done ? "border-emerald-500 text-emerald-600" : "text-muted-foreground hover:bg-muted")}>
                    <Check className="h-3 w-3" />{m.done ? "Feito" : "Marcar feito"}
                  </button>
                )}
                {editable(m) && (
                  <button type="button" aria-label="Apagar nota" onClick={(e) => { e.stopPropagation(); remove(m.id); if (active === m.id) setActive(null); }}
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
