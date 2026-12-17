import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

const BASE = '/api/smartroute/returns';

export interface ReturnCase {
  id: string; kind: 'devolucao' | 'troca'; reason: string; note: string | null;
  items: Array<{ description?: string; descricao?: string; qty?: number; quantidade?: number; unit?: string | null }>;
  photos: number; replaced_now: boolean; needs_receipt: boolean; received_at: string | null; received_by: string | null; destination: 'descarte' | 'estoque' | null;
  finance: 'nao' | 'pendente' | 'feito' | null; closed_at: string | null; created_at: string; days_open: number; name: string | null; city: string | null; driver_name: string | null;
  replaced: boolean; replacement_date: string | null; replacement_status: string | null; replacement_route_date: string | null;
  history: Array<{ at: string; quem: string; acao: string; detalhe: string | null }>;
}
export type ReturnAction = 'receber' | 'nao_chegou' | 'produto_novo' | 'sem_troca' | 'financeiro' | 'financeiro_feito' | 'anotar' | 'reabrir';

export function useReturns(closed: boolean, search: string) {
  return useQuery<{ next_day: string; items: ReturnCase[] }>({
    queryKey: ['sr-returns', closed, search], queryFn: () => api(`${BASE}?closed=${closed ? 1 : 0}&q=${encodeURIComponent(search)}`), refetchInterval: 60000,
  });
}
export function useReturnPhotos(id?: string) {
  return useQuery<string[]>({ queryKey: ['sr-return-photos', id], queryFn: () => api(`${BASE}/${id}/photos`), enabled: !!id });
}
export function useReturnStep() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; action: ReturnAction; date?: string; destination?: string; needed?: boolean; note?: string }) =>
      api(`${BASE}/${id}`, { method: 'POST', body }),
    onSettled: () => { for (const k of ['sr-returns', 'sr-day-board']) qc.invalidateQueries({ queryKey: [k] }); },
  });
}
