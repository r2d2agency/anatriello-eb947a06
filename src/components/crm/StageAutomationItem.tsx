import { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ChevronDown, ChevronUp, LucideIcon, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface StageAutomationItemProps {
  icon: LucideIcon;
  title: string;
  summary: string;
  /** Motivo pelo qual o item ainda não pode ser salvo */
  error?: string | null;
  open: boolean;
  onToggle: () => void;
  onRemove?: () => void;
  children: ReactNode;
}

/** Uma automação da lista: resumo em uma linha, abre para editar. */
export function StageAutomationItem({
  icon: Icon, title, summary, error, open, onToggle, onRemove, children,
}: StageAutomationItemProps) {
  return (
    <div className={cn("bg-background rounded border", error && "border-destructive/60")}>
      <div className="flex items-center gap-1 pr-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex flex-1 min-w-0 items-center gap-2 p-2 text-left"
        >
          <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="flex-1 min-w-0">
            <span className="block text-xs font-medium">{title}</span>
            <span className={cn("block truncate text-[10px]", error ? "text-destructive" : "text-muted-foreground")}>
              {error || summary}
            </span>
          </span>
          {open ? <ChevronUp className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />}
        </button>
        {onRemove && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
            onClick={onRemove}
            aria-label={`Remover: ${title}`}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        )}
      </div>
      {open && <div className="space-y-2 border-t p-2">{children}</div>}
    </div>
  );
}
