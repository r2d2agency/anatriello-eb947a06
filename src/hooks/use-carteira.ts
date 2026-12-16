import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api";

export type ProspectStatus =
  | "novo"
  | "em_contato"
  | "respondeu"
  | "qualificado"
  | "sem_interesse"
  | "sem_resposta"
  | "convertido";

export type Bucket = "aguardando" | "atrasados" | "hoje" | "sem_proximo" | "novos";

export const STATUS_INFO: Record<ProspectStatus, { label: string; className: string; active: boolean }> = {
  novo: { label: "Novo", className: "bg-slate-100 text-slate-700 border-slate-200", active: true },
  em_contato: { label: "Em contato", className: "bg-blue-50 text-blue-700 border-blue-200", active: true },
  respondeu: { label: "Respondeu", className: "bg-amber-50 text-amber-700 border-amber-200", active: true },
  qualificado: { label: "Qualificado", className: "bg-emerald-50 text-emerald-700 border-emerald-200", active: true },
  sem_interesse: { label: "Sem interesse", className: "bg-rose-50 text-rose-700 border-rose-200", active: false },
  sem_resposta: { label: "Sem resposta", className: "bg-zinc-100 text-zinc-600 border-zinc-200", active: false },
  convertido: { label: "Virou negociação", className: "bg-green-600 text-white border-green-600", active: false },
};

export const STATUS_ORDER: ProspectStatus[] = [
  "novo", "em_contato", "respondeu", "qualificado", "sem_interesse", "sem_resposta", "convertido",
];

export const BUCKET_INFO: Record<Bucket, { label: string; hint: string }> = {
  aguardando: { label: "Responderam", hint: "Responderam e estão esperando o seu retorno" },
  atrasados: { label: "Atrasados", hint: "O próximo passo era para um dia que já passou" },
  hoje: { label: "Para hoje", hint: "Próximo passo marcado para hoje" },
  sem_proximo: { label: "Sem próximo passo", hint: "Já foram contatados, mas não têm próximo passo marcado" },
  novos: { label: "Novos", hint: "Ainda não foram contatados" },
};

export const BUCKET_ORDER: Bucket[] = ["aguardando", "atrasados", "hoje", "sem_proximo", "novos"];

export const CHANNELS = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "call", label: "Ligação" },
  { value: "email", label: "E-mail" },
  { value: "meeting", label: "Reunião" },
  { value: "other", label: "Outro" },
] as const;

export const OUTCOMES = [
  { value: "sem_resposta", label: "Não respondeu" },
  { value: "respondeu", label: "Respondeu" },
  { value: "interessado", label: "Interessado" },
  { value: "sem_interesse", label: "Sem interesse" },
  { value: "outro", label: "Outro" },
] as const;

export type Temperature = "frio" | "morno" | "quente";

/** O mesmo contato (mesmo telefone) em outra carteira */
export interface OtherCarteira {
  prospect_id: string;
  carteira_id: string;
  name: string;
  color?: string | null;
  status: ProspectStatus;
  responsible_name?: string | null;
}

export interface Carteira {
  id: string;
  name: string;
  description?: string | null;
  color: string;
  is_default: boolean;
  default_funnel_id?: string | null;
  default_funnel_name?: string | null;
  members: Array<{ user_id: string; name: string }>;
  total: number;
  ativos: number;
  meus: number;
}

export interface CarteiraPayload {
  name: string;
  description?: string | null;
  color?: string;
  default_funnel_id?: string | null;
  member_ids?: string[];
}

export interface CarteiraProspect {
  id: string;
  name: string;
  phone: string;
  email?: string | null;
  company_name?: string | null;
  source?: string | null;
  city?: string | null;
  state?: string | null;
  is_company?: boolean;
  cnpj?: string | null;
  company_id?: string | null;
  linked_company_name?: string | null;
  segment_id?: string | null;
  segment_name?: string | null;
  segment_color?: string | null;
  status: ProspectStatus;
  temperature?: Temperature | null;
  next_action_at?: string | null;
  next_action_note?: string | null;
  attempts: number;
  last_contact_at?: string | null;
  last_reply_at?: string | null;
  lost_reason?: string | null;
  converted_at?: string | null;
  converted_deal_id?: string | null;
  created_at: string;
  responsible_user_id?: string | null;
  responsible_name?: string | null;
  awaiting_reply: boolean;
  is_overdue: boolean | null;
  cadence_enrollment_id?: string | null;
  cadence_name?: string | null;
  cadence_step?: number | null;
  cadence_total?: number | null;
  cadence_next_at?: string | null;
  carteira_id?: string | null;
  carteira_name?: string | null;
  carteira_color?: string | null;
  carteira_funnel_id?: string | null;
  other_carteiras?: OtherCarteira[];
}

export interface CarteiraList {
  items: CarteiraProspect[];
  total: number;
  counts: Record<ProspectStatus, number>;
  buckets: Record<Bucket, number>;
  can_manage: boolean;
}

export interface ProspectActivity {
  id: string;
  type: "contact" | "reply" | "note" | "status_change" | "assigned" | "converted" | "cadence" | "reactivated" | "carteira";
  channel?: string | null;
  outcome?: string | null;
  from_value?: string | null;
  to_value?: string | null;
  notes?: string | null;
  created_at: string;
  user_name?: string | null;
}

export interface ProspectDetail {
  prospect: CarteiraProspect;
  activities: ProspectActivity[];
  conversation_id: string | null;
  can_edit: boolean;
  can_manage: boolean;
}

export interface CarteiraFilters {
  carteira?: string;
  owner?: string;
  status?: string;
  bucket?: Bucket | "";
  search?: string;
  source?: string;
  cadence?: "ativa" | "fora" | "";
  name?: string;
  company?: string;
  cnpj?: string;
  segment?: string;
  state?: string;
  city?: string;
  limit?: number;
}

function toQuery(f: CarteiraFilters) {
  const p = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  });
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function useCarteira(filters: CarteiraFilters) {
  return useQuery({
    queryKey: ["carteira", filters],
    queryFn: () => api<CarteiraList>(`/api/crm/carteira${toQuery(filters)}`),
    refetchInterval: 60000,
    placeholderData: (prev) => prev,
  });
}

export function useProspectDetail(id: string | null) {
  return useQuery({
    queryKey: ["carteira", "detail", id],
    queryFn: () => api<ProspectDetail>(`/api/crm/carteira/${id}`),
    enabled: !!id,
  });
}

export function useOrgUsers() {
  return useQuery({
    queryKey: ["crm-owner-options"],
    queryFn: () => api<Array<{ id: string; name: string }>>("/api/crm/map-users"),
    staleTime: 60000,
  });
}

export interface CadenceOptions {
  sequences: Array<{
    id: string;
    name: string;
    description?: string | null;
    steps: number;
    whatsapp_steps: number;
    active_prospects: number;
    step_list: Array<{ step_order: number; delay_value: number; delay_unit: string; channel: string; preview?: string | null; template_name?: string | null }>;
  }>;
  connections: Array<{ id: string; name: string; provider?: string | null; status?: string | null }>;
}

export function useCadenceOptions(enabled: boolean) {
  return useQuery({
    queryKey: ["carteira", "cadence-options"],
    queryFn: () => api<CadenceOptions>("/api/crm/carteira/opcoes-cadencia"),
    enabled,
    staleTime: 30000,
  });
}

export interface PainelRow {
  key: string | null;
  label: string;
  ativos: number;
  em_cadencia: number;
  aguardando: number;
  atrasados: number;
  sem_proximo: number;
  contatos: number;
  contatados: number;
  responderam: number;
  convertidos: number;
  sem_interesse: number;
  sem_resposta: number;
}

export interface Painel {
  days: number;
  total: Omit<PainelRow, "key" | "label">;
  by_user: PainelRow[];
  by_source: PainelRow[];
}

export function useCarteiras() {
  return useQuery({
    queryKey: ["carteira", "carteiras"],
    queryFn: () => api<{ carteiras: Carteira[]; can_manage: boolean }>("/api/crm/carteira/carteiras"),
    staleTime: 30000,
  });
}

export function usePainel(days: number, enabled: boolean, carteira = "") {
  return useQuery({
    queryKey: ["carteira", "painel", days, carteira],
    queryFn: () => api<Painel>(`/api/crm/carteira/painel?days=${days}${carteira ? `&carteira=${carteira}` : ""}`),
    enabled,
    refetchInterval: 120000,
  });
}

export interface ContactPayload {
  channel: string;
  outcome?: string;
  notes?: string;
  next_action_at?: string | null;
  next_action_note?: string;
  lost_reason?: string;
  temperature?: Temperature;
}

export function useCarteiraMutations() {
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["carteira"] });
    qc.invalidateQueries({ queryKey: ["crm-prospects"] });
  };
  const onError = (e: Error) => toast.error(e.message || "Não foi possível salvar");

  const registerContact = useMutation({
    mutationFn: ({ id, ...body }: ContactPayload & { id: string }) =>
      api<{ prospect: CarteiraProspect }>(`/api/crm/carteira/${id}/contato`, { method: "POST", body }),
    onSuccess: () => {
      refresh();
      toast.success("Contato registrado");
    },
    onError,
  });

  const update = useMutation({
    mutationFn: ({ id, ...body }: Record<string, unknown> & { id: string }) =>
      api<{ prospect: CarteiraProspect }>(`/api/crm/carteira/${id}`, { method: "PATCH", body }),
    onSuccess: refresh,
    onError,
  });

  const distribute = useMutation({
    mutationFn: (body: { user_ids: string[]; prospect_ids?: string[]; only_unassigned?: boolean; carteira_id?: string }) =>
      api<{ assigned: number; per_user: Array<{ name: string; count: number }> }>(
        "/api/crm/carteira/distribuir",
        { method: "POST", body }
      ),
    onSuccess: (r) => {
      refresh();
      toast.success(
        r.assigned === 0
          ? "Nenhum contato para distribuir"
          : `${r.assigned} contatos distribuídos: ${r.per_user.map((u) => `${u.name} (${u.count})`).join(", ")}`
      );
    },
    onError,
  });

  const enrollCadence = useMutation({
    mutationFn: (body: { sequence_id: string; connection_id?: string | null; prospect_ids: string[] }) =>
      api<{ enrolled: number; skipped: Array<{ name: string; reason: string }>; not_allowed: number; first_send_at: string }>(
        "/api/crm/carteira/cadencia",
        { method: "POST", body }
      ),
    onSuccess: (r) => {
      refresh();
      const extra = [
        r.skipped.length ? `${r.skipped.length} fora (já respondeu, virou negociação ou foi encerrado)` : "",
        r.not_allowed ? `${r.not_allowed} de outro responsável` : "",
      ].filter(Boolean).join(" · ");
      toast.success(`${r.enrolled} contatos na cadência${extra ? ` · ${extra}` : ""}`);
    },
    onError,
  });

  const stopCadence = useMutation({
    mutationFn: (id: string) => api<{ stopped: number }>(`/api/crm/carteira/${id}/cadencia/parar`, { method: "POST" }),
    onSuccess: () => {
      refresh();
      toast.success("Cadência parada");
    },
    onError,
  });

  const saveCarteira = useMutation({
    mutationFn: ({ id, ...body }: CarteiraPayload & { id?: string }): Promise<{ ok?: boolean; id?: string }> =>
      id
        ? api<{ ok: boolean }>(`/api/crm/carteira/carteiras/${id}`, { method: "PUT", body })
        : api<{ id: string }>("/api/crm/carteira/carteiras", { method: "POST", body }),
    onSuccess: (_r, v) => {
      refresh();
      toast.success(v.id ? "Carteira atualizada" : "Carteira criada");
    },
    onError,
  });

  const deleteCarteira = useMutation({
    mutationFn: (id: string) => api<{ ok: boolean }>(`/api/crm/carteira/carteiras/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      toast.success("Carteira excluída");
    },
    onError,
  });

  const moveProspects = useMutation({
    mutationFn: (body: { prospect_ids: string[]; carteira_id: string; mode: "move" | "copy" }) =>
      api<{ mode: "move" | "copy"; done: number; already_there: number; not_allowed: number }>(
        "/api/crm/carteira/mover",
        { method: "POST", body }
      ),
    onSuccess: (r) => {
      refresh();
      const extra = [
        r.already_there ? `${r.already_there} já estavam nela` : "",
        r.not_allowed ? `${r.not_allowed} de outro responsável` : "",
      ].filter(Boolean).join(" · ");
      toast.success(`${r.done} ${r.done === 1 ? "contato" : "contatos"} ${r.mode === "copy" ? "copiados" : "movidos"}${extra ? ` · ${extra}` : ""}`);
    },
    onError,
  });

  return { registerContact, update, distribute, enrollCadence, stopCadence, saveCarteira, deleteCarteira, moveProspects };
}
