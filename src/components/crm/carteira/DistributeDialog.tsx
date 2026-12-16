import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useCarteiraMutations, useOrgUsers } from "@/hooks/use-carteira";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Contatos selecionados; vazio = todos os ativos sem responsável */
  prospectIds: string[];
  unassignedCount: number;
  carteiraId?: string;
  onDone?: () => void;
}

/** Distribuir contatos da carteira entre os SDRs, em rodízio. */
export function DistributeDialog({ open, onOpenChange, prospectIds, unassignedCount, carteiraId, onDone }: Props) {
  const { data: users = [] } = useOrgUsers();
  const { distribute } = useCarteiraMutations();
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    if (open) setSelected([]);
  }, [open]);

  const total = prospectIds.length > 0 ? prospectIds.length : unassignedCount;
  const perUser = selected.length ? Math.ceil(total / selected.length) : 0;

  const submit = async () => {
    await distribute.mutateAsync(
      prospectIds.length > 0
        ? { user_ids: selected, prospect_ids: prospectIds }
        : { user_ids: selected, only_unassigned: true, carteira_id: carteiraId || undefined }
    );
    onOpenChange(false);
    onDone?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Distribuir carteira</DialogTitle>
          <DialogDescription>
            {prospectIds.length > 0
              ? `${prospectIds.length} contatos selecionados serão divididos em rodízio.`
              : `${unassignedCount} contatos sem responsável serão divididos em rodízio.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 max-h-[50vh] overflow-y-auto">
          {users.map((u) => (
            <label key={u.id} className="flex items-center gap-3 rounded-md border p-2.5 cursor-pointer hover:bg-muted/50">
              <Checkbox
                checked={selected.includes(u.id)}
                onCheckedChange={(c) => setSelected((s) => (c ? [...s, u.id] : s.filter((x) => x !== u.id)))}
              />
              <Label className="cursor-pointer flex-1">{u.name}</Label>
              {selected.includes(u.id) && <span className="text-xs text-muted-foreground">~{perUser}</span>}
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={submit} disabled={selected.length === 0 || total === 0 || distribute.isPending}>
            {distribute.isPending ? "Distribuindo..." : "Distribuir"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
