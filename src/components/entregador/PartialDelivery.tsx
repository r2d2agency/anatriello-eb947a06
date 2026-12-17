// Entrega parcial: o motorista só mexe no que faltou. Tudo começa como entregue.
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export interface OrderItem { description?: string; name?: string; product?: string; unit?: string; qty?: number; quantity?: number }
export const itemQty = (it: OrderItem) => Number(it.qty ?? it.quantity ?? 1) || 0;
export const itemName = (it: OrderItem) => it.description || it.name || it.product || "Produto";

const REASONS = ["Faltou no caminhão", "Cliente recusou parte", "Produto avariado", "Produto vencido", "Pedido errado", "Outro motivo"];

export function PartialDelivery({ items, qty, onQty, reason, onReason, onCancel }: {
  items: OrderItem[]; qty: number[]; onQty: (q: number[]) => void; reason: string; onReason: (r: string) => void; onCancel: () => void;
}) {
  const set = (i: number, v: number) => onQty(qty.map((q, j) => (j === i ? Math.min(itemQty(items[i]), Math.max(0, v)) : q)));
  return (
    <div className="border rounded-lg p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Quanto ficou com o cliente?</p>
        <Button type="button" variant="ghost" className="h-11 px-2 text-blue-700" onClick={onCancel}>Entreguei tudo</Button>
      </div>
      <ul className="divide-y">
        {items.map((it, i) => {
          const total = itemQty(it); const short = qty[i] < total;
          return (
            <li key={i} className="py-2 space-y-1">
              <div className={`text-sm break-words ${short ? "font-medium text-red-700" : ""}`}>{itemName(it)}</div>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="icon" className="h-11 w-11" aria-label={`Tirar um de ${itemName(it)}`} disabled={qty[i] <= 0} onClick={() => set(i, qty[i] - 1)}><Minus className="w-4 h-4" /></Button>
                <Input className="h-11 w-16 text-center" inputMode="decimal" aria-label={`Quantidade entregue de ${itemName(it)}`} value={String(qty[i]).replace(".", ",")}
                  onChange={(e) => set(i, Number(e.target.value.replace(",", ".").replace(/[^\d.]/g, "")) || 0)} />
                <Button type="button" variant="outline" size="icon" className="h-11 w-11" aria-label={`Somar um de ${itemName(it)}`} disabled={qty[i] >= total} onClick={() => set(i, qty[i] + 1)}><Plus className="w-4 h-4" /></Button>
                <span className="text-sm text-muted-foreground">de {total} {it.unit || ""}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <Select value={reason} onValueChange={onReason}>
        <SelectTrigger className="h-11" aria-label="Por que faltou"><SelectValue placeholder="Por que faltou?*" /></SelectTrigger>
        <SelectContent>{REASONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
