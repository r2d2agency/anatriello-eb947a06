import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Bell, Check, Loader2, Pencil, Plus, Smartphone, Tag, Trash2, X } from "lucide-react";
import {
  SocialCategory, SocialRule, SocialRuleInput, useSocialCategories, useSocialRules, useSocialSettingsMutations,
} from "@/hooks/use-social-posts";
import { STAGE_LABEL, STAGES, SocialStage } from "./InstagramPreview";

type Member = { user_id: string; name: string };
type Client = { id: string; name: string; client_name?: string | null };

export const CATEGORY_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#10b981", "#06b6d4", "#3b82f6", "#6366f1", "#a855f7", "#ec4899", "#64748b"];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Erro ao salvar");

/** Etiqueta da categoria, como aparece nos cards */
export function CategoryTag({ category, className }: { category?: { name: string; color: string } | null; className?: string }) {
  if (!category) return null;
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-[10px] font-semibold text-white", className)}
      style={{ backgroundColor: category.color }}>
      {category.name}
    </span>
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {CATEGORY_COLORS.map((c) => (
        <button key={c} type="button" aria-label={`Cor ${c}`} onClick={() => onChange(c)}
          className={cn("h-6 w-6 rounded-full border-2", value === c ? "border-foreground" : "border-transparent")} style={{ backgroundColor: c }} />
      ))}
    </div>
  );
}

function Categories() {
  const { data: cats = [], isLoading } = useSocialCategories();
  const { createCategory, updateCategory, deleteCategory } = useSocialSettingsMutations();
  const [name, setName] = useState("");
  const [color, setColor] = useState(CATEGORY_COLORS[7]);
  const [edit, setEdit] = useState<SocialCategory | null>(null);

  const add = () => {
    if (!name.trim()) return;
    createCategory.mutate({ name: name.trim(), color }, {
      onSuccess: () => { setName(""); toast.success("Categoria criada"); },
      onError: (e) => toast.error(errMsg(e)),
    });
  };
  const save = () => {
    if (!edit) return;
    updateCategory.mutate({ id: edit.id, name: edit.name.trim(), color: edit.color }, {
      onSuccess: () => setEdit(null),
      onError: (e) => toast.error(errMsg(e)),
    });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Etiquetas para organizar os posts, como Promoção, Institucional ou Data comemorativa. Dá para filtrar o fluxo por elas. O cliente não vê.</p>
      <div className="space-y-2 rounded-lg border p-3">
        <div className="flex gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Nova categoria"
            onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          <Button onClick={add} disabled={!name.trim() || createCategory.isPending}><Plus className="mr-1.5 h-4 w-4" />Criar</Button>
        </div>
        <ColorPicker value={color} onChange={setColor} />
      </div>
      {isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : !cats.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma categoria ainda.</p>
      ) : (
        <ul className="space-y-1.5">
          {cats.map((c) => edit?.id === c.id ? (
            <li key={c.id} className="space-y-2 rounded-md border p-2">
              <div className="flex gap-2">
                <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={60} autoFocus />
                <Button size="icon" aria-label="Salvar" onClick={save} disabled={!edit.name.trim()}><Check className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label="Cancelar" onClick={() => setEdit(null)}><X className="h-4 w-4" /></Button>
              </div>
              <ColorPicker value={edit.color} onChange={(col) => setEdit({ ...edit, color: col })} />
            </li>
          ) : (
            <li key={c.id} className="flex items-center gap-2 rounded-md border p-2">
              <CategoryTag category={c} className="text-xs" />
              <span className="flex-1 text-xs text-muted-foreground">{c.posts} post(s)</span>
              <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Editar" onClick={() => setEdit(c)}><Pencil className="h-3.5 w-3.5" /></Button>
              <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" aria-label="Apagar"
                onClick={() => { if (confirm(`Apagar a categoria "${c.name}"? ${c.posts ? `Os ${c.posts} post(s) ficam sem categoria.` : ""}`)) deleteCategory.mutate(c.id); }}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const NOTIFY_LABEL = { assignee: "O responsável pelo post", board_owner: "O dono do quadro do cliente", user: "Uma pessoa" } as const;
const EMPTY: SocialRuleInput = { trigger: "stage", stage: "to_schedule", days_before: 2, notify: "assignee", user_id: null, board_id: null, push: true, whatsapp: false, active: true };

export function describeRule(r: SocialRule | SocialRuleInput, people: Member[], clients: Client[]) {
  const when = r.trigger === "due"
    ? `${r.days_before === 0 ? "No dia" : `${r.days_before} dia(s) antes`} da data prevista, se o post ainda não foi aprovado`
    : `Quando o post entrar em "${STAGE_LABEL[(r.stage || "to_schedule") as SocialStage]}"`;
  const who = r.notify === "user" ? (people.find((m) => m.user_id === r.user_id)?.name || "uma pessoa") : NOTIFY_LABEL[r.notify || "assignee"].toLowerCase();
  const how = [r.push && "no celular", r.whatsapp && "no WhatsApp"].filter(Boolean).join(" e ");
  const client = r.board_id ? ` · só ${clients.find((c) => c.id === r.board_id)?.client_name || clients.find((c) => c.id === r.board_id)?.name || "um cliente"}` : "";
  return `${when}, avisar ${who} ${how}${client}`;
}

function RuleForm({ initial, members, clients, onDone }: { initial: SocialRuleInput & { id?: string }; members: Member[]; clients: Client[]; onDone: () => void }) {
  const [r, setR] = useState<SocialRuleInput & { id?: string }>(initial);
  const { createRule, updateRule } = useSocialSettingsMutations();
  const set = (p: Partial<SocialRuleInput>) => setR((x) => ({ ...x, ...p }));
  const saving = createRule.isPending || updateRule.isPending;
  const save = () => {
    const done = { onSuccess: () => { toast.success("Aviso salvo"); onDone(); }, onError: (e: unknown) => toast.error(errMsg(e)) };
    if (r.id) updateRule.mutate({ ...r, id: r.id }, done);
    else createRule.mutate(r, done);
  };
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>Quando</Label>
          <Select value={r.trigger} onValueChange={(v) => set({ trigger: v as "stage" | "due" })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="stage">O post entrar numa etapa</SelectItem>
              <SelectItem value="due">A data prevista estiver chegando</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {r.trigger === "stage" ? (
          <div className="space-y-1">
            <Label>Etapa</Label>
            <Select value={r.stage || "to_schedule"} onValueChange={(v) => set({ stage: v as SocialStage })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{STAGES.map((s) => <SelectItem key={s} value={s}>{STAGE_LABEL[s]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ) : (
          <div className="space-y-1">
            <Label>Quantos dias antes</Label>
            <Select value={String(r.days_before ?? 2)} onValueChange={(v) => set({ days_before: Number(v) })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{[0, 1, 2, 3, 5, 7, 10, 15].map((d) => <SelectItem key={d} value={String(d)}>{d === 0 ? "No dia" : `${d} dia(s) antes`}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-1">
          <Label>Quem recebe</Label>
          <Select value={r.notify} onValueChange={(v) => set({ notify: v as SocialRule["notify"] })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(NOTIFY_LABEL).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {r.notify === "user" && (
          <div className="space-y-1">
            <Label>Pessoa</Label>
            <Select value={r.user_id || ""} onValueChange={(v) => set({ user_id: v })}>
              <SelectTrigger><SelectValue placeholder="Escolha" /></SelectTrigger>
              <SelectContent>{members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-1">
          <Label>Clientes</Label>
          <Select value={r.board_id || "all"} onValueChange={(v) => set({ board_id: v === "all" ? null : v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os clientes</SelectItem>
              {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.client_name || c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><Switch checked={!!r.push} onCheckedChange={(v) => set({ push: v })} />No celular (notificação)</label>
        <label className="flex items-center gap-2"><Switch checked={!!r.whatsapp} onCheckedChange={(v) => set({ whatsapp: v })} />No WhatsApp</label>
      </div>
      {r.whatsapp && <p className="text-xs text-muted-foreground">Vai pelo WhatsApp conectado da empresa para o número cadastrado de cada pessoa. Quem não tem número cadastrado recebe só no celular.</p>}
      <p className="rounded-md bg-muted p-2 text-xs">{describeRule(r, members, clients)}.</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={saving || (!r.push && !r.whatsapp) || (r.notify === "user" && !r.user_id)}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salvar aviso
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancelar</Button>
      </div>
    </div>
  );
}

function Rules({ members, clients }: { members: Member[]; clients: Client[] }) {
  const { data: rules = [], isLoading } = useSocialRules();
  const { updateRule, deleteRule } = useSocialSettingsMutations();
  const [form, setForm] = useState<(SocialRuleInput & { id?: string }) | null>(null);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Avisos que saem sozinhos para a equipe. Quem moveu o post não recebe o aviso da própria mudança. Os avisos de prazo são conferidos a cada 15 minutos e saem uma vez por post.
      </p>
      {form ? <RuleForm initial={form} members={members} clients={clients} onDone={() => setForm(null)} /> : (
        <Button size="sm" onClick={() => setForm(EMPTY)}><Plus className="mr-1.5 h-4 w-4" />Novo aviso</Button>
      )}
      {isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : !rules.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Nenhum aviso automático ainda.</p>
      ) : (
        <ul className="space-y-1.5">
          {rules.map((r) => (
            <li key={r.id} className={cn("flex items-start gap-2 rounded-md border p-2 text-sm", !r.active && "opacity-60")}>
              <Switch checked={r.active} aria-label="Ligado" onCheckedChange={(v) => updateRule.mutate({ id: r.id, active: v }, { onError: (e) => toast.error(errMsg(e)) })} />
              <span className="flex-1">
                {describeRule(r, members, clients)}
                {r.whatsapp && <Smartphone className="ml-1 inline h-3.5 w-3.5 text-emerald-600" />}
              </span>
              <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Editar" onClick={() => setForm(r)}><Pencil className="h-3.5 w-3.5" /></Button>
              <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" aria-label="Apagar"
                onClick={() => { if (confirm("Apagar este aviso?")) deleteRule.mutate(r.id); }}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Categorias dos posts e avisos automáticos do fluxo (só gestores) */
export function SocialSettingsDialog({ open, onOpenChange, members, clients, tab = "categories" }: {
  open: boolean; onOpenChange: (v: boolean) => void; members: Member[]; clients: Client[]; tab?: "categories" | "rules";
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Categorias e avisos</DialogTitle>
          <DialogDescription className="sr-only">Categorias dos posts e avisos automáticos para a equipe</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue={tab} className="min-w-0">
          <TabsList>
            <TabsTrigger value="categories"><Tag className="mr-1.5 h-4 w-4" />Categorias</TabsTrigger>
            <TabsTrigger value="rules"><Bell className="mr-1.5 h-4 w-4" />Avisos automáticos</TabsTrigger>
          </TabsList>
          <TabsContent value="categories"><Categories /></TabsContent>
          <TabsContent value="rules"><Rules members={members} clients={clients} /></TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
