// Faixa no alto do aplicativo: só aparece quando há algo a dizer (sem internet, fila de envio ou registro recusado)
import { AlertTriangle, CloudOff, Loader2, UploadCloud } from "lucide-react";
import { useDriverSync } from "@/contexts/DriverAuthContext";
import { dismissProblems, flush } from "@/lib/driver-offline";

export function SyncBar() {
  const { online, pending, sending, problems } = useDriverSync();
  const n = `${pending} ${pending === 1 ? "registro guardado" : "registros guardados"}`;
  return (
    <div role="status" aria-live="polite">
      {!online ? (
        <div className="bg-amber-100 text-amber-950 px-4 py-2 text-sm flex items-center gap-2">
          <CloudOff className="w-4 h-4 shrink-0" />
          <span><b>Sem internet.</b> {pending ? `${n} no celular. Envio sozinho quando o sinal voltar.` : "Pode continuar: guardo tudo no celular."}</span>
        </div>
      ) : pending > 1 || (pending > 0 && !sending) ? (
        <button type="button" onClick={() => void flush()} className="w-full bg-blue-100 text-blue-950 px-4 py-2 text-sm flex items-center gap-2 text-left">
          {sending ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" /> : <UploadCloud className="w-4 h-4 shrink-0" />}
          {sending ? `Enviando ${pending} ${pending === 1 ? "registro" : "registros"}…` : `${n}. Toque para enviar agora.`}
        </button>
      ) : null}
      {problems > 0 && (
        <div className="bg-red-100 text-red-950 px-4 py-2 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1">O sistema não aceitou um registro feito sem internet. O supervisor foi avisado: fale com ele.</span>
          <button type="button" className="font-medium underline px-2 py-1" onClick={dismissProblems}>Entendi</button>
        </div>
      )}
    </div>
  );
}
