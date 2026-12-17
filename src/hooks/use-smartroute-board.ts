import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

const BASE = '/api/smartroute';

export interface BoardStop {
  id: string; sequence: number; status: string; eta_min: number | null; locked: boolean;
  pdv_id: string | null; name: string | null; address: string | null; city: string | null;
  lat: number | null; geocode_precision: string | null;
  delivery_window: string | null; delivery_window_start: string | null; delivery_window_end: string | null;
  order_number: string | null; value_cents: number | null; priority: number | null;
  partial: boolean; redelivery_status: "aguardando" | "reagendada" | "devolvida" | null; is_redelivery: boolean; is_exchange: boolean;
}
export interface RouteReview {
  at: string; order_key: string; nota: number | null; resumo: string | null; pontos: string[];
  atual: { km: number; minutos: number; atraso: number }; aproximado: boolean; ia_erro: string | null;
  sugestao: { origem: 'ia' | 'calculo'; stop_ids: string[]; motivo: string | null; km: number; minutos: number; atraso: number } | null;
}
export interface BoardRoute {
  id: string; code: string; planned_date: string; status: string; driver_id: string | null; driver_name: string | null;
  vehicle_id: string | null; vehicle_plate: string | null; romaneio_number: string | null; romaneio_driver: string | null;
  total_stops: number; completed_stops: number; total_distance_km: string | null; estimated_duration_min: number | null;
  optimized_at: string | null; released_at: string | null; created_at: string;
  plan_alerts: { stop_id?: string; type: string; text: string }[] | null; ai_review: RouteReview | null; stops: BoardStop[];
}
export interface DayBoard { date: string; today: string; past_rule: boolean; returns_open: number; routes: BoardRoute[]; redeliveries_waiting: { id: string; name: string | null; driver_name: string | null }[] }

// Acabou de importar: o servidor ainda está localizando os clientes no mapa
export const isPreparing = (r: BoardRoute) => !r.optimized_at && Date.now() - new Date(r.created_at).getTime() < 5 * 60000;

export function useDayBoard(date: string) {
  return useQuery<DayBoard>({
    queryKey: ['sr-day-board', date],
    queryFn: () => api<DayBoard>(`${BASE}/day-board?date=${date}`),
    refetchInterval: (q) => (q.state.data?.routes.some(isPreparing) ? 5000 : 60000),
  });
}

function useBoardMutation<V>(fn: (v: V) => Promise<any>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      for (const key of ['sr-day-board', 'sr-routes', 'sr-route', 'sr-route-geometry', 'sr-route-history', 'sr-orders', 'sr-redeliveries']) {
        qc.invalidateQueries({ queryKey: [key] });
      }
    },
  });
}

export const useOrganizeRoute = () => useBoardMutation((v: { id: string; release?: boolean }) =>
  api(`${BASE}/routes/${v.id}/optimize`, { method: 'POST', body: { release: !!v.release } }));
export const useUpdateRoutePlan = () => useBoardMutation((v: {
  id: string; driver_id?: string | null; vehicle_id?: string | null; planned_date?: string; released?: boolean;
}) => { const { id, ...body } = v; return api(`${BASE}/routes/${id}/plan`, { method: 'PUT', body }); });
export const useMoveStop = () => useBoardMutation((v: { id: string; stop_ids: string[]; moved_id?: string; from_ai?: boolean }) => {
  const { id, ...body } = v; return api(`${BASE}/routes/${id}/stops/reorder`, { method: 'PUT', body });
});
export const useStopRule = () => useBoardMutation((v: { id: string; stopId: string; locked?: boolean; urgent?: boolean }) =>
  api(`${BASE}/routes/${v.id}/stops/${v.stopId}/rule`, { method: 'PUT', body: { locked: v.locked, urgent: v.urgent } }));
export const useReviewRoute = () => useBoardMutation((id: string) =>
  api<RouteReview>(`${BASE}/ai/routes/${id}/review`, { method: 'POST', body: {} }));

export function useRouteHistory(id: string | null) {
  return useQuery<{ id: string; created_at: string; acao: string; quem: string; detalhe: string | null }[]>({
    queryKey: ['sr-route-history', id], queryFn: () => api(`${BASE}/routes/${id}/history`), enabled: !!id,
  });
}
