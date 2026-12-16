import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { TaskType, useTaskTypeMutations, useTaskTypes } from "@/hooks/use-task-boards";

const PALETTE = ["#3b82f6", "#f97316", "#ef4444", "#eab308", "#10b981", "#8b5cf6", "#ec4899", "#14b8a6", "#64748b"];

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {PALETTE.map((c) => (
        <button
          key={c} type="button" aria-label={`Cor ${c}`} onClick={() => onChange(c)}
          className="h-5 w-5 rounded-full border-2 transition"
          style={{ backgroundColor: c, borderColor: value === c ? "hsl(var(--foreground))" : "transparent" }}
        />
      ))}
    </div>
  );
}

function TypeRow({ type, first, last, onMove }: { type: TaskType; first: boolean; last: boolean; onMove: (dir: -1 | 1) => void }) {
  const { update, remove } = useTaskTypeMutations();
  const [name, setName] = useState(type.name);
  const err = (e: unknown) => toast.error(e instanceof Error ? e.message : "Erro ao salvar");
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: type.color }} />
        <Input
          value={name} maxLength={60} className="h-8"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const v = name.trim();
            if (!v) return setName(type.name);
            if (v !== type.name) update.mutate({ id: type.id, name: v }, { onError: (e) => { err(e); setName(type.name); } });
          }}
          aria-label="Nome do tipo"
        />
        <Button variant="ghost" size="icon" className="h-8 w-8" disabled={first} onClick={() => onMove(-1)} aria-label="Subir"><ArrowUp className="h-4 w-4" /></Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" disabled={last} onClick={() => onMove(1)} aria-label="Descer"><ArrowDown className="h-4 w-4" /></Button>
        <Button
          variant="ghost" size="icon" className="h-8 w-8" aria-label={`Excluir ${type.name}`}
          onClick={() => { if (confirm(`Excluir o tipo "${type.name}"? Os cards que já usam continuam mostrando.`)) remove.mutate(type.id, { onError: err }); }}
        >
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ColorPicker value={type.color} onChange={(c) => update.mutate({ id: type.id, color: c }, { onError: err })} />
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Cliente pode escolher
          <Switch checked={type.client_visible} onCheckedChange={(v) => update.mutate({ id: type.id, client_visible: v }, { onError: err })} />
        </label>
      </div>
    </div>
  );
}

export function TaskTypeManager({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { data: types = [], isLoading } = useTaskTypes();
  const { create, reorder } = useTaskTypeMutations();
  const [name, setName] = useState("");
  const [color, setColor] = useState(PALETTE[5]);

  const add = () => {
    if (!name.trim()) return;
    create.mutate({ name: name.trim(), color }, {
      onSuccess: () => setName(""),
      onError: (e) => toast.error(e instanceof Error ? e.message : "Erro ao criar"),
    });
  };

  const move = (i: number, dir: -1 | 1) => {
    const ids = types.map((t) => t.id);
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    reorder.mutate(ids);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Tipos de tarefa</DialogTitle>
          <DialogDescription>
            Ex: Solicitação, Correção, Bug, Ajuste, Melhoria. Aparecem no card, no filtro e no link do cliente.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 min-w-0">
          {isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>
          ) : (
            types.map((t, i) => (
              <TypeRow key={t.id} type={t} first={i === 0} last={i === types.length - 1} onMove={(d) => move(i, d)} />
            ))
          )}
          <div className="space-y-2 rounded-lg border border-dashed p-3">
            <div className="flex gap-2">
              <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Novo tipo" maxLength={60} className="h-8" />
              <Button size="sm" onClick={add} disabled={!name.trim() || create.isPending}><Plus className="h-4 w-4 mr-1" />Adicionar</Button>
            </div>
            <ColorPicker value={color} onChange={setColor} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Etiqueta colorida do tipo */
export function TaskTypeBadge({ name, color, className = "" }: { name?: string | null; color?: string | null; className?: string }) {
  if (!name) return null;
  const c = color || "#64748b";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${className}`}
      style={{ backgroundColor: `${c}1f`, color: c }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: c }} />{name}
    </span>
  );
}
