import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export interface AnatrielloAIConfig {
  provider: 'openai' | 'gemini' | 'openrouter';
  model: string;
  enabled: boolean;
  has_key: boolean;
  updated_at?: string;
}

export function useAnatrielloAIConfig() {
  return useQuery<AnatrielloAIConfig>({
    queryKey: ['anatriello-ai-config'],
    queryFn: () => api('/api/anatriello-ai/config'),
  });
}

export function useSaveAnatrielloAIConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { provider: string; model: string; api_key?: string; enabled?: boolean }) =>
      api('/api/anatriello-ai/config', { method: 'PUT', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['anatriello-ai-config'] }),
  });
}

export function useTestAnatrielloAI() {
  return useMutation({
    mutationFn: () => api<{ success: boolean; error?: string }>('/api/anatriello-ai/test', { method: 'POST' }),
  });
}
