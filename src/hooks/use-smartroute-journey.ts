// Hook da jornada do entregador (Onda 1)
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { driverApi } from '@/contexts/DriverAuthContext';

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
    queryKey: ['sr-journey-today'],
    queryFn: () => driverApi(`${BASE}/journey/today`),
    refetchInterval: 60_000,
  });
}

export function useStartJourney() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { route_id?: string; vehicle_checklist?: any }) =>
      driverApi(`${BASE}/journey/start`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-journey-today'] }),
  });
}

export function useStopDetail(stopId?: string) {
  return useQuery<any>({
    queryKey: ['sr-stop', stopId],
    queryFn: () => driverApi(`${BASE}/stops/${stopId}`),
    enabled: !!stopId,
  });
}

export function useStopNavigate(stopId: string) {
  return useMutation({
    mutationFn: (pos: { lat?: number; lng?: number }) =>
      driverApi(`${BASE}/stops/${stopId}/navigate`, { method: 'POST', body: pos }),
  });
}

export function useStopCheckin(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { lat?: number; lng?: number; accuracy?: number; photo?: string }) =>
      driverApi(`${BASE}/stops/${stopId}/checkin`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useStopMedia(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { kind: string; url: string; lat?: number; lng?: number; metadata?: any }) =>
      driverApi(`${BASE}/stops/${stopId}/media`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useStopOccurrence(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      type: string; description?: string; severity?: string;
      lat?: number; lng?: number; media_ids?: string[];
    }) => driverApi(`${BASE}/stops/${stopId}/occurrence`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useOccurrenceCatalog(enabled = true) {
  return useQuery<Array<{ code: string; label: string; require_photo: boolean; require_description: boolean }>>({
    queryKey: ['sr-driver-occurrence-types'],
    queryFn: () => driverApi(`${BASE}/occurrence-types`),
    enabled,
  });
}

export function useStopFail(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { type: string; reason: string; photo?: string; lat?: number; lng?: number }) =>
      driverApi(`${BASE}/stops/${stopId}/fail`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useAnswerFreezer(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (has_freezer: boolean) => driverApi(`${BASE}/stops/${stopId}/freezer`, { method: 'POST', body: { has_freezer } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop-checklist', stopId] }),
  });
}

export function useStopSignature(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { signature_url: string; receiver_name?: string; lat?: number; lng?: number }) =>
      driverApi(`${BASE}/stops/${stopId}/signature`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useStopCheckout(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      lat?: number; lng?: number; signature_url?: string;
      receiver_name?: string; notes?: string;
      receiver_document?: string; receiver_document_type?: string;
    }) => driverApi(`${BASE}/stops/${stopId}/checkout`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sr-stop', stopId] }),
  });
}

export function useNextStop(stopId?: string) {
  return useQuery<{ done: boolean; stop?: any; link?: { google: string; waze: string; preferred: string } }>({
    queryKey: ['sr-stop-next', stopId],
    queryFn: () => driverApi(`${BASE}/stops/${stopId}/next`),
    enabled: !!stopId,
  });
}

// ============ CHECKLIST (Onda 2) ============
export function useStopChecklist(stopId?: string) {
  return useQuery<{ templates: any[]; items: any[]; ask_freezer: boolean }>({
    queryKey: ['sr-stop-checklist', stopId],
    queryFn: () => driverApi(`${BASE}/stops/${stopId}/checklist`),
    enabled: !!stopId,
  });
}

export function useSaveChecklistItem(stopId: string) {
  const qc = useQueryClient();
  return useMutation({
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
    mutationFn: (body: { image: string }) =>
      driverApi<{ parsed: any }>(`${BASE}/stops/${stopId}/ocr`, { method: 'POST', body }),
  });
}
