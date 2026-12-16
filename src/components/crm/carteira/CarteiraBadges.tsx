import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Layers } from "lucide-react";
import { CarteiraProspect, STATUS_INFO } from "@/hooks/use-carteira";

/** Bolinha com o nome da carteira do contato */
export function CarteiraChip({ name, color }: { name?: string | null; color?: string | null }) {
  if (!name) return null;
  return (
    <Badge variant="outline" className="whitespace-nowrap gap-1 font-normal">
      <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: color || "#6366f1" }} />
      {name}
    </Badge>
  );
}

/** Aviso de que o mesmo contato também está em outra carteira */
export function OtherCarteirasBadge({ p }: { p: Pick<CarteiraProspect, "other_carteiras"> }) {
  const others = p.other_carteiras || [];
  if (others.length === 0) return null;
  const label = others.length === 1 ? `Também em ${others[0].name}` : `Em mais ${others.length} carteiras`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" className="whitespace-nowrap gap-1 border-sky-300 bg-sky-50 text-sky-700 font-normal">
          <Layers className="h-3 w-3" />
          {label}
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs">
        <p className="font-medium mb-1">Este contato também está em:</p>
        {others.map((o) => (
          <p key={o.prospect_id} className="text-xs">
            {o.name} · {STATUS_INFO[o.status]?.label || o.status}
            {o.responsible_name ? ` · ${o.responsible_name}` : " · sem responsável"}
          </p>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
