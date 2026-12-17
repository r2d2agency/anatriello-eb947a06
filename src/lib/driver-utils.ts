export type Pos = { lat?: number; lng?: number; accuracy?: number };

/** Localização do celular. `fresh` ignora a última posição guardada (use no check-in). */
export const getPos = (fresh = false) =>
  new Promise<Pos>((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
      () => resolve({}),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: fresh ? 0 : 60000 }
    );
  });

// Foto de celular tem 5 MB ou mais: reduz antes de enviar, para funcionar com internet fraca
async function shrink(file: File, max: number): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.75);
  } finally { URL.revokeObjectURL(url); }
}

/** Abre a câmera. Chame direto no toque do botão: depois de uma espera o celular bloqueia. `max` maior quando é preciso ler letra miúda. */
export const pickPhoto = (max = 1280): Promise<string | null> =>
  new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.setAttribute("capture", "environment");
    input.style.display = "none";
    const end = (v: string | null) => { input.remove(); resolve(v); };
    input.addEventListener("cancel", () => end(null));
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return end(null);
      shrink(f, max).then(end, () => { input.remove(); reject(new Error("Não consegui ler essa foto. Tire outra.")); });
    };
    document.body.appendChild(input);
    input.click();
  });

/** "2026-12-31" → "31/12/2026" */
export const brDate = (iso?: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "");

/** Aviso de validade, ou null quando está longe de vencer. */
export function expiryWarning(iso?: string | null): string | null {
  if (!iso) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const days = Math.round((Date.parse(iso) - Date.parse(today)) / 864e5);
  if (days < 0) return "Produto vencido";
  if (days === 0) return "Vence hoje";
  return days <= 30 ? `Vence em ${days} ${days === 1 ? "dia" : "dias"}` : null;
}

export const ROUTE_STATUS: Record<string, string> = {
  planejada: "A iniciar", em_andamento: "Em andamento", concluida: "Concluída", cancelada: "Cancelada",
};

export const STOP_STATUS: Record<string, { label: string; color: string }> = {
  pendente: { label: "Pendente", color: "bg-slate-200 text-slate-800 hover:bg-slate-200" },
  em_atendimento: { label: "No cliente", color: "bg-amber-200 text-amber-900 hover:bg-amber-200" },
  concluida: { label: "Entregue", color: "bg-emerald-200 text-emerald-900 hover:bg-emerald-200" },
  nao_entregue: { label: "Não entregue", color: "bg-red-200 text-red-900 hover:bg-red-200" },
};

export const stopStatus = (s: { status: string; partial?: boolean }) =>
  s.status === "concluida" && s.partial ? { label: "Entrega parcial", color: STOP_STATUS.em_atendimento.color } : STOP_STATUS[s.status] || { label: s.status, color: "" };

export const isStopDone = (status?: string) => status === "concluida" || status === "nao_entregue";

/** Regra de horário do cliente em uma linha, ou null se aceita a qualquer hora. */
export function windowText(s: { delivery_window?: string; delivery_window_start?: string; delivery_window_end?: string }): string | null {
  const a = s.delivery_window_start?.slice(0, 5), b = s.delivery_window_end?.slice(0, 5);
  if (a && b) return `Recebe das ${a} às ${b}`;
  if (a) return `Recebe a partir das ${a}`;
  if (b) return `Recebe até ${b}`;
  const w = ({ manha: "de manhã", tarde: "à tarde", noite: "à noite" } as Record<string, string>)[s.delivery_window || ""];
  return w ? `Prefere receber ${w}` : null;
}
