import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, API_URL, getAuthToken } from "@/lib/api";
import type { SocialFormat, SocialMedia, SocialPost, SocialStage, SocialStatus } from "@/components/social/InstagramPreview";

export type SocialCounts = Record<SocialStatus, number> & { total: number; to_schedule: number; stages: Record<SocialStage, number> };
export type SocialPostInput = {
  format: SocialFormat; caption: string; scheduled_for: string | null; media: SocialMedia[];
  title?: string; brief?: string; assigned_to?: string | null; stage?: SocialStage; send_now?: boolean; category_id?: string | null;
};
export type SocialStorage = {
  used_bytes: number; limit_bytes: number; limit_mb: number; percent: number; over: boolean; auto_cleanup_days: number | null;
};
export type MyPost = SocialPost & { board_name: string; client_name: string | null; social_handle: string | null; client_logo_url: string | null };
export type PlanItem = { title: string; scheduled_for: string | null; format: SocialFormat; assigned_to: string | null; brief?: string };

export const formatBytes = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace(".", ",")} GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1).replace(".", ",")} MB` : `${Math.round(b / 1024)} KB`;

export function useSocialStorage(enabled = true) {
  return useQuery({
    queryKey: ["social-storage"],
    queryFn: () => api<SocialStorage>("/api/social-posts/storage", { auth: true }),
    enabled,
  });
}

export function useMyPosts(enabled = true) {
  return useQuery({
    queryKey: ["social-mine"],
    enabled,
    queryFn: () => api<MyPost[]>("/api/social-posts/mine", { auth: true }),
    refetchInterval: 60000,
  });
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Baixa o arquivo original de um post (imagem ou vídeo) com o nome organizado */
export async function downloadSocialMedia(mediaId: string) {
  const res = await fetch(`${API_URL}/api/social-posts/media/${mediaId}/download`, {
    headers: { Authorization: `Bearer ${getAuthToken() || ""}` },
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || "Não foi possível baixar o arquivo");
  }
  if ((res.headers.get("content-type") || "").includes("application/json")) {
    // Arquivo guardado fora deste servidor
    const { url, filename } = await res.json();
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error();
      saveBlob(await r.blob(), filename);
    } catch {
      window.open(url, "_blank", "noopener");
    }
    return;
  }
  const cd = res.headers.get("content-disposition") || "";
  const m = cd.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
  const name = m ? decodeURIComponent(m[1] || m[2]) : "arquivo";
  saveBlob(await res.blob(), name);
}

export function useSocialPosts(boardId: string | null) {
  return useQuery({
    queryKey: ["social-posts", boardId],
    queryFn: () => api<{ posts: SocialPost[]; counts: SocialCounts; storage: SocialStorage }>(`/api/social-posts/boards/${boardId}/posts`, { auth: true }),
    enabled: !!boardId,
    refetchInterval: 30000,
  });
}

export function useSocialPostMutations(boardId: string | null) {
  const qc = useQueryClient();
  const done = () => {
    qc.invalidateQueries({ queryKey: ["social-posts", boardId] });
    qc.invalidateQueries({ queryKey: ["social-mine"] });
    qc.invalidateQueries({ queryKey: ["social-overview"] });
    qc.invalidateQueries({ queryKey: ["social-storage"] });
  };
  return {
    move: useMutation({
      mutationFn: ({ id, ...body }: { id: string; stage: SocialStage; note?: string; assigned_to?: string; published_url?: string }) =>
        api<SocialPost>(`/api/social-posts/posts/${id}/move`, { method: "POST", body, auth: true }),
      onSuccess: done,
    }),
    sendToClient: useMutation({
      mutationFn: (post_ids: string[]) =>
        api<{ sent: number; notified: boolean }>(`/api/social-posts/boards/${boardId}/send-to-client`, { method: "POST", body: { post_ids }, auth: true }),
      onSuccess: done,
    }),
    plan: useMutation({
      mutationFn: (body: { items: PlanItem[]; request_post_id?: string }) =>
        api<{ created: number }>(`/api/social-posts/boards/${boardId}/plan`, { method: "POST", body, auth: true }),
      onSuccess: done,
    }),
    publish: useMutation({
      mutationFn: ({ id, ...body }: { id: string; targets: PublishTarget[]; at?: string | null }) =>
        api<SocialPost>(`/api/social-posts/posts/${id}/publish`, { method: "POST", body, auth: true }),
      onSuccess: done,
    }),
    cancelPublish: useMutation({
      mutationFn: (id: string) => api<SocialPost>(`/api/social-posts/posts/${id}/publish/cancel`, { method: "POST", auth: true }),
      onSuccess: done,
    }),
    purge: useMutation({
      mutationFn: (id: string) => api<{ freed_bytes: number }>(`/api/social-posts/posts/${id}/purge-media`, { method: "POST", auth: true }),
      onSuccess: () => { done(); qc.invalidateQueries({ queryKey: ["social-storage-candidates"] }); },
    }),
    create: useMutation({
      mutationFn: (body: SocialPostInput) => api<SocialPost>(`/api/social-posts/boards/${boardId}/posts`, { method: "POST", body, auth: true }),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: ({ id, ...body }: Partial<SocialPostInput> & { id: string; new_version?: boolean }) =>
        api<SocialPost>(`/api/social-posts/posts/${id}`, { method: "PUT", body, auth: true }),
      onSuccess: done,
    }),
    markScheduled: useMutation({
      mutationFn: ({ id, done }: { id: string; done: boolean }) =>
        api<SocialPost>(`/api/social-posts/posts/${id}/scheduled`, { method: "POST", body: { done }, auth: true }),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api(`/api/social-posts/posts/${id}`, { method: "DELETE", auth: true }),
      onSuccess: done,
    }),
  };
}

export type StorageCandidate = {
  id: string; title: string | null; caption: string | null; stage: SocialStage; format: SocialFormat;
  published_at: string | null; created_at: string; scheduled_for: string | null; board_name: string; client_name: string | null;
  thumb: string | null; thumb_type: string | null; size_bytes: number;
};

export function useStorageCandidates(enabled: boolean) {
  return useQuery({
    queryKey: ["social-storage-candidates"],
    queryFn: () => api<StorageCandidate[]>("/api/social-posts/storage/candidates", { auth: true }),
    enabled,
  });
}

export function useStorageSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (auto_cleanup_days: number | null) =>
      api<SocialStorage>("/api/social-posts/storage/settings", { method: "PUT", body: { auto_cleanup_days }, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["social-storage"] }),
  });
}

/** Superadmin: espaço de uma empresa */
export function useOrgStorage(orgId: string | null) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["social-storage-org", orgId],
    queryFn: () => api<SocialStorage & { enabled: boolean }>(`/api/social-posts/storage/organizations/${orgId}`, { auth: true }),
    enabled: !!orgId,
  });
  const set = useMutation({
    mutationFn: (body: { limit_mb?: number | null; enabled?: boolean }) =>
      api<SocialStorage & { enabled: boolean }>(`/api/social-posts/storage/organizations/${orgId}`, { method: "PUT", body, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["social-storage-org", orgId] }),
  });
  return { ...q, set };
}

export type PublishTarget = "instagram" | "facebook";
export type PublishAccount = { id: string; kind: "instagram_account" | "facebook_page"; external_name: string | null; external_id: string };

/** Contas ligadas a um cliente (o que o botão Publicar pode usar) */
export function useBoardPublishAccounts(boardId: string | null | undefined) {
  return useQuery({
    queryKey: ["social-publish-accounts", boardId],
    queryFn: () => api<{ instagram: { id: string; name: string } | null; facebook: { id: string; name: string } | null }>(`/api/social-posts/boards/${boardId}/publish-accounts`, { auth: true }),
    enabled: !!boardId,
    staleTime: 60000,
  });
}

/** Instagram e Páginas conectados na empresa */
export function useOrgPublishAccounts(enabled: boolean) {
  return useQuery({
    queryKey: ["social-org-publish-accounts"],
    queryFn: () => api<{ accounts: PublishAccount[] }>(`/api/social-posts/publish-accounts`, { auth: true }),
    enabled,
  });
}

export type SocialClient = {
  id: string; name: string; client_name: string | null; social_enabled: boolean; social_handle: string | null;
  social_ig_page_pk?: string | null; social_fb_page_pk?: string | null; social_ig_name?: string | null; social_fb_name?: string | null;
  client_logo_url: string | null; client_portal_enabled: boolean; post_count: number;
};
export type SocialOverview = {
  clients: SocialClient[]; others: { id: string; name: string; client_name: string | null }[];
  posts: SocialPost[]; storage: SocialStorage; can_manage: boolean;
};

/** Página do módulo: todos os clientes ou um, e "só os meus" */
export function useSocialOverview(boardId: string | null, mine: boolean) {
  const params = new URLSearchParams();
  if (boardId) params.set("board_id", boardId);
  if (mine) params.set("mine", "1");
  return useQuery({
    queryKey: ["social-overview", boardId, mine],
    queryFn: () => api<SocialOverview>(`/api/social-posts/overview?${params}`, { auth: true }),
    refetchInterval: 30000,
  });
}

export function useSocialClientToggle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, ...body }: { boardId: string; enabled?: boolean; handle?: string; client_name?: string; instagram_asset_id?: string | null; facebook_asset_id?: string | null }) =>
      api(`/api/social-posts/boards/${boardId}/social`, { method: "PUT", body, auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["social-overview"] });
      qc.invalidateQueries({ queryKey: ["social-publish-accounts"] });
      qc.invalidateQueries({ queryKey: ["task-boards"] });
    },
  });
}

// ---------------- Categorias e avisos automáticos ----------------

export type SocialCategory = { id: string; name: string; color: string; position: number; posts: number };
export type SocialRule = {
  id: string; board_id: string | null; trigger: "stage" | "due"; stage: SocialStage | null; days_before: number | null;
  notify: "assignee" | "board_owner" | "user"; user_id: string | null; push: boolean; whatsapp: boolean; active: boolean;
  user_name?: string | null; board_name?: string | null;
};
export type SocialRuleInput = Partial<Omit<SocialRule, "id" | "user_name" | "board_name">>;

export function useSocialCategories() {
  return useQuery({
    queryKey: ["social-categories"],
    queryFn: () => api<SocialCategory[]>("/api/social-posts/categories", { auth: true }),
    staleTime: 60_000,
  });
}

export function useSocialSettingsMutations() {
  const qc = useQueryClient();
  const cats = () => {
    qc.invalidateQueries({ queryKey: ["social-categories"] });
    qc.invalidateQueries({ queryKey: ["social-overview"] });
    qc.invalidateQueries({ queryKey: ["social-posts"] });
  };
  const rules = () => qc.invalidateQueries({ queryKey: ["social-rules"] });
  return {
    createCategory: useMutation({
      mutationFn: (body: { name: string; color: string }) => api<SocialCategory>("/api/social-posts/categories", { method: "POST", body, auth: true }),
      onSuccess: cats,
    }),
    updateCategory: useMutation({
      mutationFn: ({ id, ...body }: { id: string; name?: string; color?: string }) =>
        api<SocialCategory>(`/api/social-posts/categories/${id}`, { method: "PUT", body, auth: true }),
      onSuccess: cats,
    }),
    deleteCategory: useMutation({
      mutationFn: (id: string) => api(`/api/social-posts/categories/${id}`, { method: "DELETE", auth: true }),
      onSuccess: cats,
    }),
    createRule: useMutation({
      mutationFn: (body: SocialRuleInput) => api<SocialRule>("/api/social-posts/rules", { method: "POST", body, auth: true }),
      onSuccess: rules,
    }),
    updateRule: useMutation({
      mutationFn: ({ id, ...body }: SocialRuleInput & { id: string }) => api<SocialRule>(`/api/social-posts/rules/${id}`, { method: "PUT", body, auth: true }),
      onSuccess: rules,
    }),
    deleteRule: useMutation({
      mutationFn: (id: string) => api(`/api/social-posts/rules/${id}`, { method: "DELETE", auth: true }),
      onSuccess: rules,
    }),
  };
}

export function useSocialRules(enabled = true) {
  return useQuery({
    queryKey: ["social-rules"],
    queryFn: () => api<SocialRule[]>("/api/social-posts/rules", { auth: true }),
    enabled,
  });
}
