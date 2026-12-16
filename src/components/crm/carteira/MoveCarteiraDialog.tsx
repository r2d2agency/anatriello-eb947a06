import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCarteiraMutations, useCarteiras } from "@/hooks/use-carteira";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prospectIds: string[];
  /** Carteira de onde os contatos vêm, para não aparecer como destino */
  fromCarteiraId?: string;
  initialMode?: "move" | "copy";
  onDone?: () => void;
}

/** Mover contatos para outra carteira, ou copiar (o contato fica nas duas). */
export function MoveCarteiraDialog({ open, onOpenChange, prospectIds, fromCarteiraId, initialMode = "move", onDone }: Props) {
  const { data } = useCarteiras();
  const { moveProspects } = useCarteiraMutations();
  const [target, setTarget] = useState("");
  const [mode, setMode] = useState<"move" | "copy">(initialMode);
  const options = (data?.carteiras || []).filter((c) => c.id !== fromCarteiraId);

  useEffect(() => {
    if (open) {
      setTarget("");
      setMode(initialMode);
    }
  }, [open, initialMode]);

  const n = prospectIds.length;
  const submit = async () => {
    await moveProspects.mutateAsync({ prospect_ids: prospectIds, carteira_id: target, mode });
    onOpenChange(false);
    onDone?.();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Outra carteira</DialogTitle>
          <DialogDescription>{n === 1 ? "1 contato selecionado" : `${n} contatos selecionados`}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Carteira de destino</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger><SelectValue placeholder="Escolha a carteira" /></SelectTrigger>
              <SelectContent>
                {options.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: c.color }} />{c.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <RadioGroup value={mode} onValueChange={(v) => setMode(v as "move" | "copy")} className="space-y-2">
            <label className="flex items-start gap-2 cursor-pointer">
              <RadioGroupItem value="move" className="mt-0.5" />
              <span className="text-sm"><strong>Mover</strong>: sai desta carteira e vai para a outra, com todo o histórico.</span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <RadioGroupItem value="copy" className="mt-0.5" />
              <span className="text-sm"><strong>Copiar</strong>: o contato fica nas duas carteiras. Na nova, começa como Novo.</span>
            </label>
          </RadioGroup>
          <p className="text-xs text-muted-foreground">Quem já está na carteira de destino é ignorado.</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button onClick={submit} disabled={!target || moveProspects.isPending}>
              {moveProspects.isPending ? "Salvando..." : mode === "copy" ? "Copiar" : "Mover"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
