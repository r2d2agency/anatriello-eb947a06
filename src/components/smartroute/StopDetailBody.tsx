// O que aconteceu em uma entrega: usado na Torre de Controle e no Replay
import { Badge } from "@/components/ui/badge";
import { CheckCircle2 } from "lucide-react";
import { brDate, expiryWarning, stopStatus } from "@/lib/driver-utils";

const MEDIA_LABEL: Record<string, string> = { facade: "Fachada", invoice: "Nota fiscal", signature: "Assinatura", photo: "Foto" };

function Answer({ c }: { c: any }) {
  const v = c.value;
  if (v === true || v === false) return <span className={v ? "" : "text-red-700 font-medium"}>{v ? "Sim" : "Não"}</span>;
  if (c.field_type === "ocr" && v?.url) {
    const warning = expiryWarning(v.expires_at);
    return (
      <div className="flex gap-2 mt-1">
        <a href={v.url} target="_blank" rel="noreferrer"><img src={v.url} alt={c.label} className="h-20 rounded border" /></a>
        <div>
          <div>{[v.product, v.brand].filter(Boolean).join(" · ") || "Produto não informado"}</div>
          <div>Lote: {v.batch || "não informado"}</div>
          <div>Validade: {brDate(v.expires_at) || "não informada"}</div>
          {warning && <div className="text-red-700 font-medium">{warning}</div>}
        </div>
      </div>
    );
  }
  if (v?.url) return <a href={v.url} target="_blank" rel="noreferrer"><img src={v.url} alt={c.label} className="h-20 rounded border mt-1" /></a>;
  if (v?.value != null) {
    const { min, max } = c.config || {};
    const out = (min != null && v.value < min) || (max != null && v.value > max);
    return <span className={out ? "text-red-700 font-medium" : ""}>{String(v.value).replace(".", ",")}{c.field_type === "temperature" ? " °C" : ""}{out ? " (fora do normal)" : ""}</span>;
  }
  if (v?.lat != null) return <span>{v.lat.toFixed(5)}, {v.lng.toFixed(5)}</span>;
  const text = v?.text ?? v?.choice ?? v?.code;
  return <span>{text || "—"}</span>;
}

const Title = ({ children }: { children: React.ReactNode }) => <div className="font-medium text-xs uppercase text-muted-foreground mb-2">{children}</div>;

export function StopDetailBody({ detail, error }: { detail: any; error?: unknown }) {
  if (!detail?.stop) return <p className="text-sm text-muted-foreground">{error ? (error as Error).message : "Carregando…"}</p>;
  const { stop, checklist = [], occurrences = [], media = [] } = detail;
  const hour = (d?: string) => d && new Date(d).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="space-y-4 text-sm">
      <div>
        <div className="font-medium">#{stop.sequence} · {stop.pdv_name}</div>
        <div className="text-xs text-muted-foreground">{stop.pdv_address} · {stop.pdv_city}</div>
        <div className="text-xs text-muted-foreground mt-1">
          {[stop.driver_name, stop.route_code, stop.checkin_at && `chegou ${hour(stop.checkin_at)}`, stop.checkout_at && `saiu ${hour(stop.checkout_at)}`, stop.receiver_name && `recebido por ${stop.receiver_name}`].filter(Boolean).join(" · ")}
          <Badge className={`ml-2 ${stopStatus(stop).color}`}>{stopStatus(stop).label}</Badge>
        </div>
        {stop.notes && <div className="text-xs mt-1">{stop.notes}</div>}
      </div>

      {stop.partial && (
        <div>
          <Title>Entrega parcial</Title>
          <div className="text-xs mb-1">{stop.partial_reason}</div>
          <ul className="text-xs divide-y border rounded">
            {(stop.delivered_items || []).map((l: any, i: number) => (
              <li key={i} className="flex justify-between gap-3 p-2">
                <span>{l.description}</span>
                <span className={`shrink-0 ${l.delivered < l.qty ? "text-red-700 font-medium" : ""}`}>{l.delivered} de {l.qty} {l.unit || ""}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {checklist.length > 0 && (
        <div>
          <Title>Checklist ({checklist.length})</Title>
          <div className="space-y-1">
            {checklist.map((c: any) => (
              <div key={c.id} className="flex items-start gap-2 text-xs border rounded p-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                <div className="flex-1"><div className="font-medium">{c.label}</div><Answer c={c} /></div>
              </div>
            ))}
          </div>
        </div>
      )}

      {occurrences.length > 0 && (
        <div>
          <Title>Ocorrências</Title>
          {occurrences.map((o: any) => (
            <div key={o.id} className="text-xs border-l-2 border-red-500 pl-2 mb-1"><b>{String(o.type).replace(/_/g, " ")}</b>{o.description && ` — ${o.description}`}</div>
          ))}
        </div>
      )}

      {media.length > 0 && (
        <div>
          <Title>Fotos ({media.length})</Title>
          <div className="grid grid-cols-4 gap-2">
            {media.map((m: any) => (
              <a key={m.id} href={m.url} target="_blank" rel="noreferrer" className="block">
                <img src={m.url} alt={MEDIA_LABEL[m.kind] || m.kind} className="w-full h-20 object-cover rounded border bg-white" />
                <div className="text-[10px] text-center text-muted-foreground">{MEDIA_LABEL[m.kind] || m.kind}</div>
              </a>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}
