// SmartRoute — Runner de checklist do entregador (Onda 2)
import { useState } from "react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CheckCircle2, Camera, Loader2, MapPin, Refrigerator } from "lucide-react";
import { useStopChecklist, useSaveChecklistItem, useStopOcr, useAnswerFreezer } from "@/hooks/use-smartroute-journey";
import { brDate, expiryWarning, getPos, pickPhoto } from "@/lib/driver-utils";
import { getSyncState } from "@/lib/driver-offline";

const TYPE_LABEL: Record<string, string> = {
  photo: "Foto", video: "Vídeo", text: "Texto", number: "Número",
  temperature: "Temperatura °C", stock_count: "Contagem", ocr: "Foto do produto",
  qr: "QR Code", barcode: "Código de barras", signature: "Assinatura",
  geo: "GPS", face: "Selfie", yes_no: "Sim / Não", multi_choice: "Escolha",
};

export function ChecklistRunner({ stopId }: { stopId: string }) {
  const { data, isLoading } = useStopChecklist(stopId);
  const save = useSaveChecklistItem(stopId);
  const ocr = useStopOcr(stopId);
  const freezer = useAnswerFreezer(stopId);
  const [busy, setBusy] = useState<string | null>(null);

  if (isLoading) return <div className="text-center text-sm text-muted-foreground py-6">Carregando checklist…</div>;
  if (!data) return null;
  if (data.ask_freezer) {
    const answerFreezer = (v: boolean) => freezer.mutate(v, { onError: (e: any) => { toast.error(e.message); } });
    return (
      <Card><CardContent className="p-4 space-y-3">
        <div className="font-medium flex items-center gap-2"><Refrigerator className="w-5 h-5 text-blue-600" /> Este cliente tem freezer nosso?</div>
        <p className="text-sm text-muted-foreground">O sistema guarda a resposta e não pergunta de novo.</p>
        <div className="grid grid-cols-2 gap-2">
          <Button className="h-12" disabled={freezer.isPending} onClick={() => answerFreezer(true)}>Sim, tem</Button>
          <Button className="h-12" variant="outline" disabled={freezer.isPending} onClick={() => answerFreezer(false)}>Não tem</Button>
        </div>
      </CardContent></Card>
    );
  }
  if (!data.items.length) return null;

  const total = data.items.length;
  const done = data.items.filter((i: any) => i.response).length;

  const answer = async (item: any, value: any, extra: any = {}) => {
    setBusy(item.id);
    try {
      const pos = await getPos();
      await save.mutateAsync({ itemId: item.id, value, ...pos, ...extra });
      toast.success("Registrado");
      return true;
    } catch (e: any) { toast.error(e?.message || "Falha ao salvar"); return false; }
    finally { setBusy(null); }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-xs">
        <Badge variant="secondary">{done}/{total} respondidos</Badge>
        {data.templates?.map((t: any) => (
          <Badge key={t.id} variant="outline" className="text-xs">{t.name}</Badge>
        ))}
      </div>

      {data.items.map((item: any) => (
        <Card key={item.id} className={item.response ? "border-emerald-200 bg-emerald-50/40" : ""}>
          <CardContent className="p-4 space-y-2">
            <div className="flex items-start gap-2">
              {item.response
                ? <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-1" />
                : <span className="w-4 h-4 rounded-full border mt-1" />}
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">
                  {item.label}
                  {item.required && <span className="text-red-500 ml-1">*</span>}
                </div>
                <div className="text-xs text-muted-foreground">{TYPE_LABEL[item.field_type] || item.field_type}</div>
              </div>
            </div>

            <FieldEditor
              item={item}
              busy={busy === item.id || save.isPending}
              onAnswer={answer}
              onRead={async (image) => (await ocr.mutateAsync({ image })).parsed}
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// A foto é guardada primeiro. A leitura da IA só preenche os campos: se falhar, o motorista digita e segue.
function ProductPhoto({ item, busy, onAnswer, onRead }: any) {
  const saved = item.response?.value;
  const [form, setForm] = useState({ product: saved?.product || "", batch: saved?.batch || "", expires_at: saved?.expires_at || "" });
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState("");
  const dirty = (["product", "batch", "expires_at"] as const).some((k) => form[k] !== (saved?.[k] || ""));
  const warning = expiryWarning(form.expires_at);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const shoot = async () => {
    try {
      const url = await pickPhoto(1920);
      if (!url) return;
      setNote("");
      if (!(await onAnswer(item, { url }))) return;
      setForm({ product: "", batch: "", expires_at: "" });
      setReading(true);
      try {
        const p = await onRead(url);
        if (!p.batch && !p.expires_at) setNote("Não achei lote nem validade na foto. Tire outra mais de perto ou digite abaixo.");
        else if (!p.batch || !p.expires_at) setNote(`Não achei ${p.batch ? "a validade" : "o lote"} na foto. Digite abaixo se conseguir ver.`);
        if (await onAnswer(item, { ...p, url }, { ocr_json: p })) setForm({ product: p.product || "", batch: p.batch || "", expires_at: p.expires_at || "" });
      } catch { setNote(getSyncState().online ? "Foto guardada. A leitura automática não funcionou agora: digite o lote e a validade." : "Foto guardada. Sem internet não leio a embalagem agora: digite o lote e a validade, ou deixe que eu leio quando o sinal voltar."); }
      finally { setReading(false); }
    } catch (e: any) { toast.error(e.message); }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        {saved?.url && <img src={saved.url} alt={item.label} className="w-16 h-16 object-cover rounded border" />}
        <Button className="h-11 flex-1" variant={saved ? "outline" : "default"} disabled={busy || reading} onClick={shoot}>
          {reading ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Lendo a embalagem…</>
            : <><Camera className="w-4 h-4 mr-2" /> {saved ? "Tirar outra" : "Fotografar lote e validade"}</>}
        </Button>
      </div>
      {note && <p className="text-xs font-medium text-amber-800" role="status">{note}</p>}
      {saved && !reading && (
        <div className="space-y-2">
          <Input className="h-11" aria-label="Produto" placeholder="Produto" value={form.product} onChange={set("product")} />
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-muted-foreground min-w-0">Lote
              <Input className="h-11 mt-1 text-foreground" value={form.batch} onChange={set("batch")} /></label>
            <label className="text-xs text-muted-foreground min-w-0">Validade
              <Input className="h-11 mt-1 px-2 text-foreground" type="date" value={form.expires_at} onChange={set("expires_at")} /></label>
          </div>
          {warning && <div className="text-sm font-medium text-red-700">{warning}{form.expires_at && ` (${brDate(form.expires_at)})`}. O supervisor será avisado.</div>}
          {dirty ? (
            <Button className="h-11 w-full" disabled={busy}
              onClick={() => onAnswer(item, { ...saved, ...form }, { ocr_json: item.response?.ocr_json })}>Salvar correção</Button>
          ) : (form.batch || form.expires_at) && <p className="text-xs text-muted-foreground">Confira com a embalagem e corrija se precisar.</p>}
        </div>
      )}
    </div>
  );
}

function FieldEditor({ item, busy, onAnswer, onRead }: any) {
  const cfg = item.config || {};
  const existing = item.response?.value;
  const [text, setText] = useState<string>(existing?.text ?? existing?.code ?? "");
  const [num, setNum] = useState<string>(existing?.value != null ? String(existing.value) : "");
  const [choice, setChoice] = useState<string>(existing?.choice || "");

  const t = item.field_type;

  if (t === "yes_no") {
    return (
      <div className="flex gap-2">
        <Button className="h-11 flex-1" variant={existing === true ? "default" : "outline"} disabled={busy}
          onClick={() => onAnswer(item, true)}>Sim</Button>
        <Button className="h-11 flex-1" variant={existing === false ? "destructive" : "outline"} disabled={busy}
          onClick={() => onAnswer(item, false)}>Não</Button>
      </div>
    );
  }

  if (t === "multi_choice") {
    const opts: string[] = cfg.options || [];
    return (
      <div className="flex flex-wrap gap-2">
        {opts.map((o) => (
          <Button key={o} size="sm" variant={choice === o ? "default" : "outline"} disabled={busy}
            onClick={() => { setChoice(o); onAnswer(item, { choice: o }); }}>{o}</Button>
        ))}
      </div>
    );
  }

  if (t === "text") {
    return (
      <div className="space-y-2">
        <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Digite…" />
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => onAnswer(item, { text })}>Salvar</Button>
      </div>
    );
  }

  if (t === "number" || t === "temperature" || t === "stock_count") {
    // type=text: o teclado numérico do iPhone não tem o sinal de menos, e freezer é quase sempre negativo
    const parsed = num.trim() === "" ? NaN : Number(num.replace(",", "."));
    const saved = existing?.value;
    const out = saved != null && ((cfg.min != null && saved < cfg.min) || (cfg.max != null && saved > cfg.max));
    return (
      <div className="space-y-2">
        <div className="flex gap-2">
          {t === "temperature" && (
            <Button type="button" variant="outline" className="h-11 px-3" aria-label="Trocar o sinal"
              onClick={() => setNum(num.startsWith("-") ? num.slice(1) : `-${num}`)}>+/−</Button>
          )}
          <Input className="h-11" inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value.replace(/[^\d,.-]/g, ""))}
            aria-label={item.label} placeholder={t === "temperature" ? "-18" : "Valor"} />
          <Button className="h-11" disabled={busy || Number.isNaN(parsed)} onClick={() => onAnswer(item, { value: parsed })}>Salvar</Button>
        </div>
        {out && <div className="text-xs font-medium text-red-700">Fora do normal ({[cfg.min != null && `mínimo ${cfg.min}`, cfg.max != null && `máximo ${cfg.max}`].filter(Boolean).join(", ")}). Registre uma ocorrência.</div>}
      </div>
    );
  }

  if (t === "geo") {
    return (
      <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
        const pos = await getPos();
        if (pos.lat == null) return toast.error("Não foi possível obter a localização");
        onAnswer(item, pos);
      }}>
        <MapPin className="w-3 h-3 mr-1" /> Registrar coordenada
      </Button>
    );
  }

  if (t === "qr" || t === "barcode") {
    return (
      <div className="flex gap-2">
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t === "qr" ? "Cole o QR" : "Cole ou digite o código"} />
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => onAnswer(item, { code: text })}>Salvar</Button>
      </div>
    );
  }

  if (t === "ocr") return <ProductPhoto item={item} busy={busy} onAnswer={onAnswer} onRead={onRead} />;

  // photo, video, face, signature — captura simples
  return (
    <div className="flex items-center gap-3">
      {existing?.url && <img src={existing.url} alt={item.label} className="w-16 h-16 object-cover rounded border" />}
      <Button className="h-11 flex-1" variant={item.response ? "outline" : "default"} disabled={busy}
        onClick={async () => {
          try {
            const url = await pickPhoto();
            if (url) onAnswer(item, { url });
          } catch (e: any) { toast.error(e.message); }
        }}>
        <Camera className="w-4 h-4 mr-2" /> {item.response ? "Tirar outra" : "Tirar foto"}
      </Button>
    </div>
  );
}
