import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

const BASE = '/api/smartroute';

export interface PendingDelivery {
  id: string; status: string; partial: boolean; reason: string | null; missing: string; checkout_at: string; planned_date: string;
  name: string | null; city: string | null; driver_name: string | null; order_number: string | null; attempt: number;
}

export function useRedeliveries() {
  return useQuery<{ next_day: string; items: PendingDelivery[] }>({
    queryKey: ['sr-redeliveries'], queryFn: () => api(`${BASE}/redeliveries`), refetchInterval: 60000,
  });
}
export function useDecideRedelivery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; action: 'reentregar' | 'devolver'; date?: string }) =>
      api<{ ok: boolean; waiting?: boolean }>(`${BASE}/redeliveries/${id}`, { method: 'POST', body }),
    onSettled: () => { for (const k of ['sr-redeliveries', 'sr-day-board', 'sr-returns']) qc.invalidateQueries({ queryKey: [k] }); },
  });
}

export interface WhatsappSettings {
  connection_id: string | null; driver_on: boolean; customer_on: boolean; supervisor_on: boolean; supervisor_phones: string;
  texts: { motorista: string; cliente: string };
}
export interface WhatsappData {
  settings: WhatsappSettings; test_mode: boolean; connections: { id: string; name: string; connected: boolean; released: boolean }[];
  messages: { id: string; kind: string; name: string | null; phone: string | null; message: string; status: string; error: string | null; created_at: string }[];
}
export function useWhatsappSettings() {
  return useQuery<WhatsappData>({ queryKey: ['sr-whatsapp'], queryFn: () => api(`${BASE}/whatsapp-settings`), refetchInterval: 30000 });
}
export function useSaveWhatsappSettings() {
  const qc = useQueryClient();
  return useMutation({
    // O endereço do site vai junto para montar os links das mensagens
    mutationFn: (s: WhatsappSettings) => api<WhatsappSettings>(`${BASE}/whatsapp-settings`, { method: 'PUT', body: { ...s, site_url: window.location.origin } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-whatsapp'] }),
  });
}
export const useTestWhatsapp = () => useMutation({
  mutationFn: (b: { connection_id: string; phone: string; kind: string; texts: WhatsappSettings['texts'] }) =>
    api(`${BASE}/whatsapp-settings/test`, { method: 'POST', body: { ...b, site_url: window.location.origin } }),
});
