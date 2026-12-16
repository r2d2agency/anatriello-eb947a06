// Ocorrência (a entrega continua) e Não entregue (encerra a parada)
import { useState } from "react";
import { toast } from "sonner";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useOccurrenceCatalog, useStopFail, useStopMedia, useStopOccurrence } from "@/hooks/use-smartroute-journey";
import { getPos, pickPhoto } from "@/lib/driver-utils";

const FAIL_REASONS = [
  { code: "cliente_fechado", label: "Cliente fechado" },
  { code: "cliente_ausente", label: "Ninguém para receber" },
  { code: "recusado", label: "Cliente recusou" },
  { code: "divergencia_nota", label: "Nota ou pedido errado" },
  { code: "outro", label: "Endereço não encontrado" },
  { code: "outro", label: "Outro motivo" },
];

function PhotoField({ photo, onChange, required }: { photo: string | null; onChange: (p: string | null) => void; required?: boolean }) {
  const take = async () => {
    try { const p = await pickPhoto(); if (p) onChange(p); } catch (e: any) { toast.error(e.message); }
  };
  return (
    <div className="flex items-center gap-3">
      {photo && <img src={photo} alt="Foto tirada" className="w-16 h-16 object-cover rounded border" />}
      <Button type="button" variant="outline" className="h-11 flex-1" onClick={take}>
        <Camera className="w-4 h-4 mr-2" />{photo ? "Trocar foto" : `Tirar foto${required ? "*" : " (opcional)"}`}
      </Button>
    </div>
  );
}

export function OccurrenceDialog({ stopId, open, onOpenChange }: { stopId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data: types = [] } = useOccurrenceCatalog(open);
  const media = useStopMedia(stopId);
  const save = useStopOccurrence(stopId);
  const [type, setType] = useState("");
  const [description, setDescription] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cat = types.find((t) => t.code === type);

  const submit = async () => {
    if (!type) return toast.error("Escolha o que aconteceu");
    if (cat?.require_description && !description.trim()) return toast.error("Descreva o que aconteceu");
    if (cat?.require_photo && !photo) return toast.error("Tire uma foto");
    setBusy(true);
    try {
      const pos = await getPos();
      const m = photo ? await media.mutateAsync({ kind: "photo", url: photo, ...pos }) : null;
      await save.mutateAsync({ type, description: description.trim() || undefined, media_ids: m ? [m.id] : [], ...pos });
      toast.success("Ocorrência enviada ao supervisor");
      setType(""); setDescription(""); setPhoto(null); onOpenChange(false);
    } catch (e: any) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Registrar ocorrência</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Avisa o supervisor. A entrega continua aberta.</p>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger className="h-11"><SelectValue placeholder="O que aconteceu?" /></SelectTrigger>
            <SelectContent>{types.map((t) => <SelectItem key={t.code} value={t.code}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={`Descreva${cat?.require_description ? "*" : " (opcional)"}`} />
          <PhotoField photo={photo} onChange={setPhoto} required={cat?.require_photo} />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button className="h-11" onClick={submit} disabled={busy}>{busy ? "Enviando…" : "Enviar"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function NotDeliveredDialog({ stopId, open, onOpenChange, onDone }: { stopId: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const fail = useStopFail(stopId);
  const [idx, setIdx] = useState("");
  const [details, setDetails] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const r = FAIL_REASONS[Number(idx)];
    if (!idx || !r) return toast.error("Escolha o motivo");
    if (r.label === "Outro motivo" && !details.trim()) return toast.error("Conte o que aconteceu");
    setBusy(true);
    try {
      await fail.mutateAsync({ type: r.code, reason: [r.label, details.trim()].filter(Boolean).join(": "), photo: photo || undefined, ...(await getPos()) });
      toast.success("Registrado como não entregue");
      onOpenChange(false);
      onDone();
    } catch (e: any) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Não foi entregue</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Encerra esta parada e avisa o supervisor. Não dá para desfazer pelo celular.</p>
          <Select value={idx} onValueChange={setIdx}>
            <SelectTrigger className="h-11"><SelectValue placeholder="Por quê?" /></SelectTrigger>
            <SelectContent>{FAIL_REASONS.map((r, i) => <SelectItem key={r.label} value={String(i)}>{r.label}</SelectItem>)}</SelectContent>
          </Select>
          <Textarea rows={3} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Detalhes" />
          <PhotoField photo={photo} onChange={setPhoto} />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>Voltar</Button>
          <Button variant="destructive" className="h-11" onClick={submit} disabled={busy}>{busy ? "Enviando…" : "Confirmar não entregue"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
