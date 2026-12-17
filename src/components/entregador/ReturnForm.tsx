// Devolução ou troca: o mesmo formulário dentro da entrega e no menu Devolução
import { useState } from "react";
import { toast } from "sonner";
import { Minus, Plus, Repeat2, RotateCcw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { itemName, type OrderItem } from "@/components/entregador/PartialDelivery";
import { PhotoField } from "@/components/entregador/StopProblemDialogs";
import { useCreateReturn, useProductNames } from "@/hooks/use-smartroute-journey";
import { getPos } from "@/lib/driver-utils";

const REASONS = ["Vencido", "Estufado", "Avariado ou vazando", "Produto errado", "Cliente não quis", "Outro motivo"];
const NEEDS_PHOTO = REASONS.slice(0, 3);
const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function Choice({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) {
  return <Button type="button" variant={on ? "default" : "outline"} aria-pressed={on} className="h-12 px-2 whitespace-normal leading-tight" onClick={onClick}>{children}</Button>;
}

export function ReturnForm({ stopId, items, onDone }: { stopId: string; items: OrderItem[]; onDone: () => void }) {
  const create = useCreateReturn();
  const { data: names = [] } = useProductNames();
  const [kind, setKind] = useState<"devolucao" | "troca" | "">("");
  const [reason, setReason] = useState("");
  const [chosen, setChosen] = useState<Array<{ description: string; unit?: string; qty: number }>>([]);
  const [search, setSearch] = useState("");
  const [replaced, setReplaced] = useState<boolean | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const has = (d: string) => chosen.some((c) => c.description === d);
  const add = (description: string, unit?: string) => { if (!has(description)) setChosen((c) => [...c, { description, unit, qty: 1 }]); setSearch(""); };
  const change = (i: number, by: number) => setChosen((c) => c.map((x, j) => (j === i ? { ...x, qty: x.qty + by } : x)).filter((x) => x.qty > 0));
  const words = plain(search.trim()).split(/\s+/).filter(Boolean);
  const found = words.length ? names.filter((n) => !has(n) && words.every((w) => plain(n).includes(w))).slice(0, 6) : [];
  const today = items.filter((i) => !has(itemName(i)));

  const submit = async () => {
    if (!kind) return toast.error("Escolha devolução ou troca");
    if (!reason) return toast.error("Escolha o motivo");
    if (!chosen.length) return toast.error("Escolha o produto");
    if (kind === "troca" && replaced === null) return toast.error("Diga se já deixou o produto novo");
    if (NEEDS_PHOTO.includes(reason) && !photo) return toast.error("Tire uma foto do produto");
    if (reason === "Outro motivo" && !note.trim()) return toast.error("Escreva o que aconteceu");
    setBusy(true);
    try {
      await create.mutateAsync({
        stop_id: stopId, kind, reason: reason === "Outro motivo" ? note.trim() : reason, note: reason === "Outro motivo" ? undefined : note.trim() || undefined,
        items: chosen, photos: photo ? [photo] : [], replaced_now: kind === "troca" && !!replaced, ...(await getPos()),
      });
      toast.success(kind === "troca" ? "Troca registrada" : "Devolução registrada");
      onDone();
    } catch (e: any) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <Choice on={kind === "devolucao"} onClick={() => setKind("devolucao")}><RotateCcw className="w-4 h-4 mr-2 shrink-0" />Devolução</Choice>
        <Choice on={kind === "troca"} onClick={() => setKind("troca")}><Repeat2 className="w-4 h-4 mr-2 shrink-0" />Troca</Choice>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Motivo</p>
        <div className="grid grid-cols-2 gap-2">{REASONS.map((r) => <Choice key={r} on={reason === r} onClick={() => setReason(r)}>{r}</Choice>)}</div>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">O que está voltando?</p>
        {chosen.map((c, i) => (
          <div key={c.description} className="border rounded-lg p-2 space-y-1">
            <div className="text-sm font-medium break-words">{c.description}</div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="icon" className="h-11 w-11" aria-label={`Tirar um de ${c.description}`} onClick={() => change(i, -1)}><Minus className="w-4 h-4" /></Button>
              <Input className="h-11 w-16 text-center" inputMode="numeric" aria-label={`Quantidade de ${c.description}`} value={c.qty}
                onChange={(e) => { const v = Number(e.target.value.replace(/\D/g, "").slice(0, 5)); if (v > 0) setChosen((l) => l.map((x, j) => (j === i ? { ...x, qty: v } : x))); }} />
              <Button type="button" variant="outline" size="icon" className="h-11 w-11" aria-label={`Somar um de ${c.description}`} onClick={() => change(i, 1)}><Plus className="w-4 h-4" /></Button>
              <span className="text-sm text-muted-foreground">{c.unit || ""}</span>
            </div>
          </div>
        ))}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-3.5 text-muted-foreground" />
          <Input className="h-11 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar produto de qualquer entrega" aria-label="Buscar produto" autoComplete="off" />
        </div>
        {search.trim() ? (
          <div className="border rounded-lg divide-y">
            {found.map((n) => <button key={n} type="button" className="block w-full text-left text-sm p-3 break-words" onClick={() => add(n)}>{n}</button>)}
            <button type="button" className="block w-full text-left text-sm p-3 text-blue-700 break-words" onClick={() => add(search.trim())}>Usar “{search.trim()}”</button>
          </div>
        ) : today.length > 0 && (
          <div>
            <p className="text-xs text-muted-foreground mb-1">Ou toque em um produto do pedido de hoje:</p>
            <div className="border rounded-lg divide-y max-h-52 overflow-y-auto">
              {today.map((i, k) => <button key={k} type="button" className="block w-full text-left text-sm p-3 break-words" onClick={() => add(itemName(i), i.unit)}>{itemName(i)}</button>)}
            </div>
          </div>
        )}
      </div>

      {kind === "troca" && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Já deixou o produto novo com o cliente?</p>
          <div className="grid grid-cols-2 gap-2">
            <Choice on={replaced === true} onClick={() => setReplaced(true)}>Sim, já deixei</Choice>
            <Choice on={replaced === false} onClick={() => setReplaced(false)}>Não, levar depois</Choice>
          </div>
        </div>
      )}

      <PhotoField photo={photo} onChange={setPhoto} required={NEEDS_PHOTO.includes(reason)} />
      <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === "Outro motivo" ? "O que aconteceu?*" : "Observação (opcional)"} />
      <Button type="button" className="w-full h-12" onClick={submit} disabled={busy}>{busy ? "Registrando…" : kind === "troca" ? "Registrar troca" : "Registrar devolução"}</Button>
    </div>
  );
}

export function ReturnDialog({ open, onOpenChange, ...form }: { open: boolean; onOpenChange: (o: boolean) => void; stopId: string; items: OrderItem[] }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Devolução ou troca</DialogTitle></DialogHeader>
        <ReturnForm {...form} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
