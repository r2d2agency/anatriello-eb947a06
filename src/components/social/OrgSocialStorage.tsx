import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { formatBytes, useOrgStorage } from "@/hooks/use-social-posts";

/** Superadmin: liga o módulo Social Mídia da empresa e define o limite de espaço */
export function OrgSocialStorage({ orgId }: { orgId: string | null }) {
  const { data, set } = useOrgStorage(orgId);
  const [gb, setGb] = useState("");
  useEffect(() => { if (data) setGb(String(Math.round((data.limit_mb / 1024) * 10) / 10)); }, [data]);
  if (!orgId) return null;
  const err = (e: unknown) => toast.error(e instanceof Error ? e.message : "Erro");
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <Label>Módulo Social Mídia</Label>
          <p className="text-xs text-muted-foreground">Aparece no menu da empresa. O usuário precisa sair e entrar de novo para ver.</p>
        </div>
        <Switch checked={!!data?.enabled} disabled={!data || set.isPending} aria-label="Ligar módulo Social Mídia"
          onCheckedChange={(v) => set.mutate({ enabled: v }, { onSuccess: () => toast.success(v ? "Social Mídia ativado" : "Social Mídia desativado"), onError: err })} />
      </div>
      {data?.enabled && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            Espaço: {formatBytes(data.used_bytes)} de {formatBytes(data.limit_bytes)} ({data.percent}%)
          </p>
          <div className="flex items-center gap-2">
            <Input type="number" min={0.1} step={0.5} value={gb} onChange={(e) => setGb(e.target.value)} className="w-28" aria-label="Limite em GB" />
            <span className="text-sm text-muted-foreground">GB</span>
            <Button type="button" size="sm" variant="outline" disabled={set.isPending || !Number(gb)}
              onClick={() => set.mutate({ limit_mb: Math.round(Number(gb) * 1024) }, { onSuccess: () => toast.success("Limite de espaço salvo"), onError: err })}>
              Salvar limite
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
