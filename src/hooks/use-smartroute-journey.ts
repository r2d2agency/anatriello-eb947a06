// Hook da jornada do entregador (Onda 1)
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { driverApi } from '@/contexts/DriverAuthContext';

// Sem internet, estas consultas e gravações usam o celular (driver-offline.ts): não podem ficar em pausa
const ANY_NET = { networkMode: 'always', retry: false } as const;

const BASE = '/api/smartroute/driver';

export interface OperationSettings {
  max_checkin_distance_m: number;
  require_facade_photo: boolean;
  require_vehicle_checklist: boolean;
  preferred_nav_app: 'google' | 'waze' | 'ask';
  allow_checkout_with_occurrence: boolean;
  require_signature: boolean;
  require_invoice_photo: boolean;
  require_receiver_document?: boolean;
  receiver_document_type?: 'cpf' | 'rg' | 'other';
}

export function useJourneyToday() {
  return useQuery<{ date: string; routes: any[]; operation: OperationSettings }>({
    ...ANY_NET,
    queryKey: ['sr-journey-today'],
    queryFn: () => driverApi(`${BASE}/journey/today`),
    refetchInterval: 60_000,
  });
}

export function useStartJourney() {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: { route_id?: string; vehicle_checklist?: any }) =>
      driverApi(`${BASE}/journey/start`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-journey-today'] }),
  });
}

export function useStopDetail(stopId?: string) {
  return useQuery<any>({
    ...ANY_NET,
    queryKey: ['sr-stop', stopId],
    queryFn: () => driverApi(`${BASE}/stops/${stopId}`),
    enabled: !!stopId,
  });
}

export function useStopNavigate(stopId: string) {
  return useMutation({
    ...ANY_NET,
    mutationFn: (pos: { lat?: number; lng?: number }) =>
      driverApi(`${BASE}/stops/${stopId}/navigate`, { method: 'POST', body: pos }),
  });
}

export function useStopCheckin(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: { lat?: number; lng?: number; accuracy?: number; photo?: string }) =>
      driverApi(`${BASE}/stops/${stopId}/checkin`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useStopMedia(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: { kind: string; url: string; lat?: number; lng?: number; metadata?: any }) =>
      driverApi(`${BASE}/stops/${stopId}/media`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useStopOccurrence(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: {
      type: string; description?: string; severity?: string;
      lat?: number; lng?: number; photo?: string;
    }) => driverApi(`${BASE}/stops/${stopId}/occurrence`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useOccurrenceCatalog(enabled = true) {
  return useQuery<Array<{ code: string; label: string; require_photo: boolean; require_description: boolean }>>({
    ...ANY_NET,
    queryKey: ['sr-driver-occurrence-types'],
    queryFn: () => driverApi(`${BASE}/occurrence-types`),
    enabled,
  });
}

export interface MyReturn {
  id: string; stop_id: string | null; kind: 'devolucao' | 'troca'; reason: string; items: Array<{ description: string; qty: number }>; pdv_name?: string | null;
  needs_receipt?: boolean; received_at?: string | null; closed_at?: string | null; created_at: string;
}
export const useMyReturns = () => useQuery<MyReturn[]>({ ...ANY_NET, queryKey: ['sr-stop-returns'], queryFn: () => driverApi(`${BASE}/returns/mine`) });
export const useProductNames = () => useQuery<string[]>({ ...ANY_NET, queryKey: ['sr-driver-products'], queryFn: () => driverApi(`${BASE}/products`), staleTime: 3600000 });

/** Devolução ou troca. Vale com a entrega aberta ou já finalizada. */
export function useCreateReturn() {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: {
      stop_id: string; kind: string; reason: string; note?: string; items: Array<{ description: string; unit?: string; qty: number }>;
      photos: string[]; replaced_now: boolean; lat?: number; lng?: number;
    }) => driverApi(`${BASE}/returns`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop-returns'] }),
  });
}

export function useStopFail(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: { type: string; reason: string; photo?: string; lat?: number; lng?: number }) =>
      driverApi(`${BASE}/stops/${stopId}/fail`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useAnswerFreezer(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (has_freezer: boolean) => driverApi(`${BASE}/stops/${stopId}/freezer`, { method: 'POST', body: { has_freezer } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop-checklist', stopId] }),
  });
}

export function useStopSignature(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: { signature_url: string; receiver_name?: string; lat?: number; lng?: number }) =>
      driverApi(`${BASE}/stops/${stopId}/signature`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useStopCheckout(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: {
      lat?: number; lng?: number; signature_url?: string;
      receiver_name?: string; notes?: string;
      receiver_document?: string; receiver_document_type?: string;
      delivered_items?: number[]; partial_reason?: string;
    }) => driverApi(`${BASE}/stops/${stopId}/checkout`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

/** Próxima entrega em aberto: a seguinte na ordem ou, no fim, a que ficou para trás. */
export function useNextStop(stopId?: string, routeId?: string) {
  return useQuery<{ done: boolean; stop?: any }>({
    ...ANY_NET,
    queryKey: ['sr-stop-next', stopId],
    queryFn: async () => {
      const { stops } = await driverApi<{ stops: any[] }>(`${BASE}/routes/${routeId}`);
      const here = stops.find((s) => s.id === stopId)?.sequence ?? 0;
      const open = stops.filter((s) => s.id !== stopId && !['concluida', 'nao_entregue'].includes(s.status));
      const stop = open.find((s) => s.sequence > here) || open[0];
      return { done: !stop, stop };
    },
    enabled: !!stopId && !!routeId,
  });
}

// ============ CHECKLIST (Onda 2) ============
export function useStopChecklist(stopId?: string) {
  return useQuery<{ templates: any[]; items: any[]; ask_freezer: boolean }>({
    ...ANY_NET,
    queryKey: ['sr-stop-checklist', stopId],
    queryFn: () => driverApi(`${BASE}/stops/${stopId}/checklist`),
    enabled: !!stopId,
  });
}

export function useSaveChecklistItem(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    ...ANY_NET,
    mutationFn: ({ itemId, ...body }: {
      itemId: string; value?: any; media_ids?: string[]; ocr_json?: any; lat?: number; lng?: number;
    }) => driverApi(`${BASE}/stops/${stopId}/checklist/items/${itemId}`, { method: 'POST', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sr-stop-checklist', stopId] });
      qc.invalidateQueries({ queryKey: ['sr-stop', stopId] });
    },
  });
}

export function useStopOcr(stopId: string) {
  return useMutation({
    ...ANY_NET,
    mutationFn: (body: { image: string }) =>
      driverApi<{ parsed: any }>(`${BASE}/stops/${stopId}/ocr`, { method: 'POST', body }),
  });
}
