import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { API_URL, getAuthToken } from "@/lib/api";
import { toast } from "sonner";

export interface Prospect {
  id: string;
  name: string;
  phone: string;
  source?: string;
  city?: string;
  state?: string;
  address?: string;
  zip_code?: string;
  is_company?: boolean;
  converted_at?: string;
  converted_deal_id?: string;
  created_at: string;
}

async function fetchProspects(): Promise<Prospect[]> {
  const res = await fetch(`${API_URL}/api/crm/prospects`, {
    headers: { Authorization: `Bearer ${getAuthToken()}` },
  });
  if (!res.ok) throw new Error("Failed to fetch prospects");
  return res.json();
}

interface CreateProspectData {
  name: string;
  phone: string;
  source?: string;
  city?: string;
  state?: string;
  address?: string;
  zip_code?: string;
  is_company?: boolean;
  carteira_id?: string;
}

async function createProspect(data: CreateProspectData): Promise<Prospect & { other_carteiras?: string[] }> {
  const res = await fetch(`${API_URL}/api/crm/prospects`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAuthToken()}`,
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || "Failed to create prospect");
  }
  return res.json();
}

interface BulkCreateData {
  prospects: Array<Record<string, string>>;
  createFields?: Array<{ field_key: string; field_label: string; field_type?: string }>;
  carteira_id?: string;
}

async function bulkCreateProspects(data: BulkCreateData): Promise<{ created: number; duplicates: number; in_other_carteiras?: number }> {
  const res = await fetch(`${API_URL}/api/crm/prospects/bulk`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAuthToken()}`,
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || "Failed to import prospects");
  }
  return res.json();
}

export interface ProspectField {
  id: string;
  field_key: string;
  field_label: string;
  field_type: string;
}

async function fetchProspectFields(): Promise<ProspectField[]> {
  const res = await fetch(`${API_URL}/api/crm/prospect-fields`, {
    headers: { Authorization: `Bearer ${getAuthToken()}` },
  });
  if (!res.ok) return [];
  return res.json();
}

async function deleteProspect(id: string): Promise<void> {
  const res = await fetch(`${API_URL}/api/crm/prospects/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${getAuthToken()}` },
  });
  if (!res.ok) throw new Error("Failed to delete prospect");
}

async function bulkDelete(ids: string[]): Promise<void> {
  const res = await fetch(`${API_URL}/api/crm/prospects/bulk-delete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAuthToken()}`,
    },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error("Failed to delete prospects");
}

async function convertToDeal(data: { 
  prospect_id: string; 
  funnel_id: string; 
  title?: string;
  create_company?: boolean;
  company_name?: string;
  owner_id?: string;
}): Promise<{ deal_id: string; company_id?: string }> {
  const res = await fetch(`${API_URL}/api/crm/prospects/${data.prospect_id}/convert`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAuthToken()}`,
    },
    body: JSON.stringify({ 
      funnel_id: data.funnel_id, 
      title: data.title,
      create_company: data.create_company,
      company_name: data.company_name,
      owner_id: data.owner_id,
    }),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || "Failed to convert prospect");
  }
  return res.json();
}

async function bulkConvert(data: { 
  prospect_ids: string[]; 
  funnel_id: string;
  create_companies?: boolean;
}): Promise<{ converted: number; skipped: number; companies_created?: number }> {
  const res = await fetch(`${API_URL}/api/crm/prospects/bulk-convert`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getAuthToken()}`,
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || "Failed to bulk convert prospects");
  }
  return res.json();
}

export function useProspects() {
  const queryClient = useQueryClient();

  const { data: prospects = [], isLoading, error } = useQuery({
    queryKey: ["crm-prospects"],
    queryFn: fetchProspects,
  });

  const { data: customFields = [] } = useQuery({
    queryKey: ["crm-prospect-fields"],
    queryFn: fetchProspectFields,
  });

  const createMutation = useMutation({
    mutationFn: createProspect,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["crm-prospects"] });
      queryClient.invalidateQueries({ queryKey: ["carteira"] });
      if (data.other_carteiras?.length) {
        toast.info(`Contato criado. Ele também está na carteira ${data.other_carteiras.join(", ")}`);
      } else {
        toast.success("Contato criado");
      }
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const bulkCreateMutation = useMutation({
    mutationFn: bulkCreateProspects,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["crm-prospects"] });
      queryClient.invalidateQueries({ queryKey: ["carteira"] });
      queryClient.invalidateQueries({ queryKey: ["crm-prospect-fields"] });
      toast.success(
        `${data.created} contatos importados. ${data.duplicates} já estavam nesta carteira e foram ignorados.`
        + (data.in_other_carteiras ? ` ${data.in_other_carteiras} também estão em outra carteira.` : "")
      );
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteProspect,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["crm-prospects"] });
      queryClient.invalidateQueries({ queryKey: ["carteira"] });
      toast.success("Prospect excluído");
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: bulkDelete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["crm-prospects"] });
      queryClient.invalidateQueries({ queryKey: ["carteira"] });
      toast.success("Prospects excluídos");
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const convertMutation = useMutation({
    mutationFn: convertToDeal,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["crm-prospects"] });
      queryClient.invalidateQueries({ queryKey: ["carteira"] });
      queryClient.invalidateQueries({ queryKey: ["crm-deals"] });
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const bulkConvertMutation = useMutation({
    mutationFn: bulkConvert,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["crm-prospects"] });
      queryClient.invalidateQueries({ queryKey: ["carteira"] });
      queryClient.invalidateQueries({ queryKey: ["crm-deals"] });
      toast.success(`${data.converted} prospects convertidos. ${data.skipped} ignorados.`);
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  return {
    prospects,
    isLoading,
    error,
    customFields,
    createProspect: createMutation,
    bulkCreate: bulkCreateMutation,
    deleteProspect: deleteMutation,
    bulkDelete: bulkDeleteMutation,
    convertToDeal: convertMutation,
    bulkConvert: bulkConvertMutation,
  };
}
