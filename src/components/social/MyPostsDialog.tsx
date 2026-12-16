import { useMemo } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMyPosts } from "@/hooks/use-social-posts";
import { STAGE_COLOR, STAGE_LABEL, isVideo, mediaUrl } from "./InstagramPreview";

/** "Minhas artes": tudo que está com o usuário, em todos os clientes */
export function MyPostsDialog({ open, onOpenChange, onOpenPost }: {
  open: boolean; onOpenChange: (v: boolean) => void; onOpenPost: (boardId: string, postId: string) => void;
}) {
  const { data = [], isLoading } = useMyPosts();
  const groups = useMemo(() => {
    const m = new Map<string, typeof data>();
    for (const p of data) {
      const k = p.client_name || p.board_name;
      m.set(k, [...(m.get(k) || []), p]);
    }
    return [...m.entries()];
  }, [data]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Minhas artes</DialogTitle>
          <DialogDescription>Posts com você em todos os clientes. Ajustes pedidos aparecem primeiro.</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : data.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Nada com você agora.</p>
        ) : (
          <div className="min-w-0 space-y-4">
            {groups.map(([client, list]) => (
              <section key={client} className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{client} · {list.length}</p>
                {list.map((p) => {
                  const m = p.media[0];
                  const late = p.scheduled_for && new Date(p.scheduled_for).getTime() < Date.now();
                  return (
                    <button key={p.id} type="button" onClick={() => { onOpenPost(p.board_id!, p.id); onOpenChange(false); }}
                      className="flex w-full items-center gap-3 rounded-md border p-2 text-left hover:bg-muted/50">
                      <div className="h-11 w-11 shrink-0 overflow-hidden rounded bg-muted">
                        {m && (isVideo(m) ? <video src={`${mediaUrl(m.url)}#t=0.1`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={mediaUrl(m.url)} alt="" className="h-full w-full object-cover" />)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{p.title || (p.caption || "").split("\n")[0] || "Post"}</p>
                        {(p.stage === "adjust" && p.client_note) || p.internal_note ? (
                          <p className="truncate text-xs text-orange-700 dark:text-orange-400">"{p.stage === "adjust" ? p.client_note : p.internal_note}"</p>
                        ) : p.brief ? <p className="truncate text-xs text-muted-foreground">{p.brief}</p> : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold text-white" style={{ backgroundColor: STAGE_COLOR[p.stage || "creating"] }}>{STAGE_LABEL[p.stage || "creating"]}</span>
                        {p.scheduled_for && <span className={cn("text-[10px] text-muted-foreground", late && "font-semibold text-red-600")}>{new Date(p.scheduled_for).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}</span>}
                      </div>
                    </button>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
