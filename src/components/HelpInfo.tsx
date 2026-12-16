import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

interface Props {
  title: string;
  /** Cada item vira um passo da explicação. */
  steps: ReactNode[];
  /** Dica final, em destaque. */
  tip?: ReactNode;
  className?: string;
  align?: "start" | "center" | "end";
}

/** Ícone "i" que abre uma explicação curta de como usar a tela. */
export function HelpInfo({ title, steps, tip, className, align = "start" }: Props) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Como usar: ${title}`}
          title="Como usar esta tela"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors",
            className
          )}
        >
          <Info className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80 text-sm space-y-2" onClick={(e) => e.stopPropagation()}>
        <p className="font-semibold">{title}</p>
        <ol className="list-decimal pl-4 space-y-1.5 text-muted-foreground">
          {steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
        {tip && <p className="rounded-md bg-primary/10 text-foreground p-2 text-xs">{tip}</p>}
      </PopoverContent>
    </Popover>
  );
}
