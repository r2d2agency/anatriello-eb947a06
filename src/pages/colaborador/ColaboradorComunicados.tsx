import { useState } from "react";
import { ColaboradorLayout } from "./ColaboradorLayout";
import { usePromotorNotifications, usePromotorDocuments } from "@/hooks/use-promotor";
import { promotorApi } from "@/hooks/use-promotor";
import { resolveMediaUrl } from "@/lib/media";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Megaphone, FileText, CheckCheck, ExternalLink, Loader2 } from "lucide-react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

const TYPE_LABELS: Record<string, string> = {
  info: "Informativo",
  alert: "Alerta",
  document: "Documento",
  notice: "Comunicado",
  timesheet: "Espelho de ponto",
  punch: "Ponto",
};

function safeDate(value: any) {
  if (!value) return "";
  const d = new Date(value);
  return isNaN(d.getTime()) ? "" : format(d, "dd/MM/yyyy HH:mm", { locale: ptBR });
}

export default function ColaboradorComunicados() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: notices, isLoading } = usePromotorNotifications();
  const { data: documents } = usePromotorDocuments();
  const [tab, setTab] = useState<"comunicados" | "documentos">("comunicados");
  const [marking, setMarking] = useState<string | null>(null);

  const docsAsAnnouncements = (documents || []).map((d: any) => ({
    id: `doc-${d.id}`,
    title: d.title,
    message: d.description || "Um novo documento foi enviado para você.",
    type: "document",
    read: !!d.viewed_at,
    created_at: d.sent_at || d.created_at,
    reference_type: "delivery",
    reference_id: d.id,
    file_url: d.file_url,
  }));

  const items = tab === "comunicados"
    ? [
        ...(notices || []).filter((n: any) => n.reference_type !== "delivery").map((n: any) => ({ ...n, file_url: null })),
        ...docsAsAnnouncements,
      ].sort((a: any, b: any) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
    : docsAsAnnouncements;

  async function markRead(n: any) {
    if (!n.read && n.reference_type !== "delivery" && !String(n.id).startsWith("doc-")) {
      setMarking(n.id);
      try {
        await promotorApi(`/api/promotor/notifications/${n.id}/read`, { method: "POST" });
        qc.invalidateQueries({ queryKey: ["promotor-notifications"] });
      } catch { /* não impede a leitura */ }
      finally { setMarking(null); }
    }
    if (n.file_url) {
      const url = resolveMediaUrl(n.file_url);
      if (url) {
        // O ID da notificação não é o ID da entrega: usar n.id aqui marcava
        // como vista a entrega errada (ou falhava em silêncio).
        const deliveryId = String(n.id).startsWith("doc-") ? n.reference_id : n.reference_type === "delivery" ? n.reference_id : null;
        if (deliveryId) {
          promotorApi(`/api/promotor/documents/${deliveryId}/view`, { method: "POST" })
            .then(() => qc.invalidateQueries({ queryKey: ["promotor-documents"] }))
            .catch(() => {});
        }
        window.open(url, "_blank", "noopener,noreferrer");
      } else {
        toast({ title: "Arquivo indisponível", variant: "destructive" });
      }
    }
  }

  return (
    <ColaboradorLayout title="Comunicados" showBack bg="light">
      <div className="px-4 pt-4 pb-24 space-y-4">
        <div className="bg-white rounded-2xl p-3 shadow-sm">
          <p className="text-[13px] text-slate-700 leading-snug">
            Aqui você encontra os recados enviados pelo RH e os documentos compartilhados com você.
          </p>
        </div>

        <div className="flex gap-2">
          <button onClick={() => setTab("comunicados")} className={`flex-1 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 ${tab === "comunicados" ? "bg-slate-900 text-white" : "bg-white text-slate-600"}`}>
            <Megaphone className="h-4 w-4" /> Comunicados
          </button>
          <button onClick={() => setTab("documentos")} className={`flex-1 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 ${tab === "documentos" ? "bg-slate-900 text-white" : "bg-white text-slate-600"}`}>
            <FileText className="h-4 w-4" /> Documentos recebidos
          </button>
        </div>

        <div className="space-y-2">
          {isLoading && <div className="text-center py-10 text-slate-400"><Loader2 className="h-5 w-5 animate-spin mx-auto" /> Carregando…</div>}
          {!isLoading && items.length === 0 && (
            <div className="bg-white rounded-2xl p-8 text-center shadow-sm">
              <Megaphone className="h-8 w-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm text-slate-500">Nenhum comunicado por enquanto.</p>
            </div>
          )}
          {items.map((n: any) => {
            const isDoc = n.type === "document" || n.reference_type === "delivery";
            return (
              <button
                key={`${n.reference_type || "notice"}-${n.id}`}
                onClick={() => markRead(n)}
                className={`w-full text-left bg-white rounded-2xl p-4 shadow-sm border-l-4 ${n.read ? "border-slate-200" : "border-blue-500"} active:bg-slate-50`}
              >
                <div className="flex items-start gap-3">
                  <div className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${isDoc ? "bg-violet-100 text-violet-600" : "bg-blue-100 text-blue-600"}`}>
                    {isDoc ? <FileText className="h-4 w-4" /> : <Megaphone className="h-4 w-4" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-bold text-slate-800">{n.title}</p>
                      {!n.read && <span className="h-2 w-2 rounded-full bg-blue-500" />}
                    </div>
                    <BadgeTipo tipo={n.type} />
                    {n.message && <p className="text-xs text-slate-500 mt-1 whitespace-pre-wrap">{n.message}</p>}
                    <p className="text-[10px] text-slate-400 mt-2">{safeDate(n.created_at)}</p>
                  </div>
                  {marking === n.id ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : isDoc && n.file_url ? <ExternalLink className="h-4 w-4 text-slate-400 shrink-0" /> : n.read ? <CheckCheck className="h-4 w-4 text-slate-300 shrink-0" /> : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </ColaboradorLayout>
  );
}

function BadgeTipo({ tipo }: { tipo?: string }) {
  return (
    <span className="inline-block mt-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
      {TYPE_LABELS[tipo || "info"] || tipo || "Aviso"}
    </span>
  );
}
