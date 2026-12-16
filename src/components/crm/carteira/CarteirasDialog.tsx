import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { Carteira, useCarteiraMutations, useCarteiras, useOrgUsers } from "@/hooks/use-carteira";
import { useCRMFunnels } from "@/hooks/use-crm";

const COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#64748b"];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Form = { id?: string; name: string; description: string; color: string; default_funnel_id: string; member_ids: string[] };
const empty: Form = { name: "", description: "", color: COLORS[0], default_funnel_id: "", member_ids: [] };

/** Gestor cria e organiza as carteiras: nome, cor, quem trabalha nela e o funil de destino. */
export function CarteirasDialog({ open, onOpenChange }: Props) {
  const { data } = useCarteiras();
  const { data: users = [] } = useOrgUsers();
  const { data: funnels = [] } = useCRMFunnels();
  const { saveCarteira, deleteCarteira } = useCarteiraMutations();
  const [form, setForm] = useState<Form | null>(null);

  useEffect(() => {
    if (!open) setForm(null);
  }, [open]);

  const edit = (c: Carteira) =>
    setForm({
      id: c.id, name: c.name, description: c.description || "", color: c.color || COLORS[0],
      default_funnel_id: c.default_funnel_id || "", member_ids: c.members.map((m) => m.user_id),
    });

  const save = async () => {
    if (!form) return;
    await saveCarteira.mutateAsync({
      id: form.id, name: form.name, description: form.description || null, color: form.color,
      default_funnel_id: form.default_funnel_id || null, member_ids: form.member_ids,
    });
    setForm(null);
  };

  const remove = async (c: Carteira) => {
    if (!confirm(`Excluir a carteira "${c.name}"?`)) return;
    await deleteCarteira.mutateAsync(c.id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{form ? (form.id ? "Editar carteira" : "Nova carteira") : "Carteiras"}</DialogTitle>
          <DialogDescription>
            {form
              ? "Sem ninguém marcado, a carteira fica aberta para todo o time."
              : "Separe os contatos em listas de trabalho. O mesmo contato pode estar em mais de uma carteira."}
          </DialogDescription>
        </DialogHeader>

        {!form ? (
          <div className="space-y-3 min-w-0">
            <div className="rounded-lg border divide-y max-h-[50vh] overflow-y-auto">
              {(data?.carteiras || []).map((c) => (
                <div key={c.id} className="flex items-center gap-3 p-3">
                  <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">{c.name}{c.is_default ? " (padrão)" : ""}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {c.total} {c.total === 1 ? "contato" : "contatos"} · {c.ativos} em andamento
                      {" · "}{c.members.length ? c.members.map((m) => m.name).join(", ") : "todo o time"}
                      {c.default_funnel_name ? ` · vira negociação em ${c.default_funnel_name}` : ""}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => edit(c)} title="Editar"><Pencil className="h-4 w-4" /></Button>
                  {!c.is_default && (
                    <Button variant="ghost" size="icon" onClick={() => remove(c)} title="Excluir"><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  )}
                </div>
              ))}
            </div>
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Fechar</Button>
              <Button onClick={() => setForm({ ...empty })}><Plus className="h-4 w-4 mr-2" />Nova carteira</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 min-w-0">
            <div className="space-y-2">
              <Label htmlFor="carteira-name">Nome *</Label>
              <Input id="carteira-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ex: Clínicas SP" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="carteira-desc">Descrição</Label>
              <Input id="carteira-desc" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Opcional" />
            </div>
            <div className="space-y-2">
              <Label>Cor</Label>
              <div className="flex gap-2">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Cor ${c}`}
                    onClick={() => setForm({ ...form, color: c })}
                    className={cn("h-7 w-7 rounded-full border-2", form.color === c ? "border-foreground" : "border-transparent")}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label>Vira negociação no funil</Label>
              <Select value={form.default_funnel_id || "none"} onValueChange={(v) => setForm({ ...form, default_funnel_id: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Escolher na hora</SelectItem>
                  {funnels.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Quem trabalha nesta carteira</Label>
              <div className="rounded-lg border max-h-40 overflow-y-auto p-2 space-y-1">
                {users.map((u) => (
                  <label key={u.id} className="flex items-center gap-2 text-sm p-1 cursor-pointer">
                    <Checkbox
                      checked={form.member_ids.includes(u.id)}
                      onCheckedChange={(ch) => setForm({
                        ...form,
                        member_ids: ch ? [...form.member_ids, u.id] : form.member_ids.filter((x) => x !== u.id),
                      })}
                    />
                    {u.name}
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setForm(null)}><ArrowLeft className="h-4 w-4 mr-2" />Voltar</Button>
              <Button onClick={save} disabled={!form.name.trim() || saveCarteira.isPending}>
                {saveCarteira.isPending ? "Salvando..." : "Salvar"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
