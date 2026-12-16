import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

// ========== TYPES ==========

export interface TaskBoard {
  id: string;
  organization_id: string;
  name: string;
  is_global: boolean;
  created_by: string;
  creator_name?: string;
  card_count?: number;
  client_portal_token?: string | null;
  client_portal_enabled?: boolean;
  client_name?: string | null;
  client_logo_url?: string | null;
  client_welcome?: string | null;
  client_whatsapp?: string | null;
  client_notify_enabled?: boolean;
  client_notify_connection_id?: string | null;
  social_enabled?: boolean;
  social_handle?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskBoardColumn {
  id: string;
  board_id: string;
  name: string;
  color: string;
  position: number;
  is_done_column: boolean;
  client_visible?: boolean;
  client_label?: string | null;
  created_at: string;
}

export interface TaskType {
  id: string;
  name: string;
  color: string;
  position: number;
  client_visible: boolean;
}

export interface TaskCard {
  id: string;
  type_id?: string | null;
  type_name?: string | null;
  type_color?: string | null;
  organization_id: string;
  board_id: string;
  column_id: string;
  title: string;
  description?: string;
  position: number;
  assigned_to?: string;
  assigned_name?: string;
  created_by: string;
  creator_name?: string;
  due_date?: string;
  start_date?: string;
  priority: string;
  cover_image_url?: string;
  deal_id?: string;
  deal_title?: string;
  company_id?: string;
  company_name?: string;
  contact_phone?: string;
  contact_name?: string;
  crm_task_id?: string;
  project_id?: string;
  project_title?: string;
  project_stage?: string;
  source_module?: string;
  status: string;
  completed_at?: string;
  checklist_count?: number;
  checklist_total?: number;
  checklist_done?: number;
  attachment_count?: number;
  comment_count?: number;
  client_visible?: boolean;
  client_requested?: boolean;
  requester_name?: string | null;
  requester_department?: string | null;
  board_client_portal?: boolean;
  approval_status?: "pending" | "approved" | "changes_requested" | null;
  approval_note?: string | null;
  approval_requested_at?: string | null;
  approval_answered_at?: string | null;
  client_event_at?: string | null;
  client_event?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskCardDetail extends TaskCard {
  checklists: TaskChecklist[];
  attachments: TaskAttachment[];
  comments: TaskComment[];
}

export interface TaskChecklist {
  id: string;
  card_id: string;
  title: string;
  position: number;
  template_id?: string;
  items: TaskChecklistItem[] | null;
  created_at: string;
}

export interface TaskChecklistItem {
  id: string;
  title: string;
  is_completed: boolean;
  position: number;
  due_date?: string;
  assigned_to?: string;
  completed_at?: string;
}

export interface TaskAttachment {
  id: string;
  card_id: string;
  file_url: string;
  file_name: string;
  file_type?: string;
  file_size?: number;
  uploaded_by?: string;
  uploaded_by_name?: string;
  client_visible?: boolean;
  from_client?: boolean;
  created_at: string;
}

export interface TaskComment {
  id: string;
  card_id: string;
  user_id: string;
  user_name?: string;
  content: string;
  visibility?: "internal" | "client";
  from_client?: boolean;
  created_at: string;
}

export interface ChecklistTemplate {
  id: string;
  organization_id: string;
  name: string;
  creator_name?: string;
  items: { id: string; title: string; position: number }[] | null;
  created_at: string;
}

// ========== HOOKS ==========

export function useTaskBoards() {
  return useQuery<TaskBoard[]>({
    queryKey: ["task-boards"],
    queryFn: () => api("/api/task-boards/boards", { auth: true }),
  });
}

export function useTaskBoardColumns(boardId: string | null) {
  return useQuery<TaskBoardColumn[]>({
    queryKey: ["task-board-columns", boardId],
    queryFn: () => api(`/api/task-boards/boards/${boardId}/columns`, { auth: true }),
    enabled: !!boardId,
  });
}

export function useTaskBoardCards(boardId: string | null, filters?: { filter_user?: string; due_from?: string; due_to?: string; filter_type?: string }) {
  const filterParams = new URLSearchParams();
  if (filters?.filter_user && filters.filter_user !== 'all') filterParams.set('filter_user', filters.filter_user);
  if (filters?.due_from) filterParams.set('due_from', filters.due_from);
  if (filters?.due_to) filterParams.set('due_to', filters.due_to);
  if (filters?.filter_type && filters.filter_type !== 'all') filterParams.set('filter_type', filters.filter_type);
  const qs = filterParams.toString();

  return useQuery<TaskCard[]>({
    queryKey: ["task-board-cards", boardId, filters?.filter_user || 'all', filters?.due_from || '', filters?.due_to || '', filters?.filter_type || 'all'],
    queryFn: () => api(`/api/task-boards/boards/${boardId}/cards${qs ? `?${qs}` : ''}`, { auth: true }),
    enabled: !!boardId,
  });
}

export function useTaskCardDetail(cardId: string | null) {
  return useQuery<TaskCardDetail>({
    queryKey: ["task-card-detail", cardId],
    queryFn: () => api(`/api/task-boards/cards/${cardId}`, { auth: true }),
    enabled: !!cardId,
  });
}

export function useChecklistTemplates() {
  return useQuery<ChecklistTemplate[]>({
    queryKey: ["checklist-templates"],
    queryFn: () => api("/api/task-boards/checklist-templates", { auth: true }),
  });
}

// ========== MUTATIONS ==========

export function useTaskBoardMutations() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const createBoard = useMutation({
    mutationFn: (data: { name: string; is_global?: boolean; columns?: any[] }) =>
      api("/api/task-boards/boards", { method: "POST", body: data, auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-boards"] });
      toast({ title: "Quadro criado!" });
    },
  });

  const updateBoard = useMutation({
    mutationFn: ({ id, ...data }: { id: string; name: string }) =>
      api(`/api/task-boards/boards/${id}`, { method: "PUT", body: data, auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-boards"] });
    },
  });

  const deleteBoard = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/boards/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-boards"] });
      toast({ title: "Quadro excluído" });
    },
  });

  return { createBoard, updateBoard, deleteBoard };
}

export function useTaskColumnMutations(boardId: string | null) {
  const qc = useQueryClient();

  const createColumn = useMutation({
    mutationFn: (data: { name: string; color?: string; is_done_column?: boolean }) =>
      api(`/api/task-boards/boards/${boardId}/columns`, { method: "POST", body: data, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-board-columns", boardId] }),
  });

  const updateColumn = useMutation({
    mutationFn: ({ id, ...data }: { id: string; name?: string; color?: string; is_done_column?: boolean; client_visible?: boolean; client_label?: string | null }) =>
      api(`/api/task-boards/columns/${id}`, { method: "PUT", body: data, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-board-columns", boardId] }),
  });

  const deleteColumn = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/columns/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-board-columns", boardId] });
      qc.invalidateQueries({ queryKey: ["task-board-cards", boardId] });
    },
  });

  const reorderColumns = useMutation({
    mutationFn: (column_ids: string[]) =>
      api(`/api/task-boards/boards/${boardId}/columns/reorder`, { method: "PUT", body: { column_ids }, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-board-columns", boardId] }),
  });

  return { createColumn, updateColumn, deleteColumn, reorderColumns };
}

export function useTaskCardMutations(boardId?: string | null) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const invalidate = () => {
    if (boardId) qc.invalidateQueries({ queryKey: ["task-board-cards", boardId] });
    qc.invalidateQueries({ queryKey: ["task-boards"] });
  };

  const createCard = useMutation({
    mutationFn: (data: Partial<TaskCard>) =>
      api("/api/task-boards/cards", { method: "POST", body: data, auth: true }),
    onSuccess: () => {
      invalidate();
      toast({ title: "Card criado!" });
    },
  });

  const updateCard = useMutation({
    mutationFn: ({ id, ...data }: { id: string } & Partial<TaskCard>) =>
      api(`/api/task-boards/cards/${id}`, { method: "PUT", body: data, auth: true }),
    onSuccess: (_, vars) => {
      invalidate();
      qc.invalidateQueries({ queryKey: ["task-card-detail", vars.id] });
    },
  });

  const moveCard = useMutation({
    mutationFn: ({ id, ...data }: { id: string; column_id?: string; position?: number; board_id?: string }) =>
      api(`/api/task-boards/cards/${id}/move`, { method: "POST", body: data, auth: true }),
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ["task-board-cards"] });
    },
  });

  const duplicateCard = useMutation({
    mutationFn: ({ id, target_board_id }: { id: string; target_board_id?: string }) =>
      api(`/api/task-boards/cards/${id}/duplicate`, { method: "POST", body: { target_board_id }, auth: true }),
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ["task-board-cards"] });
      qc.invalidateQueries({ queryKey: ["task-boards"] });
      toast({ title: "Card duplicado!" });
    },
  });

  const deleteCard = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/cards/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => {
      invalidate();
      toast({ title: "Card excluído" });
    },
  });

  return { createCard, updateCard, moveCard, duplicateCard, deleteCard };
}

export function useChecklistMutations(cardId: string | null) {
  const qc = useQueryClient();

  const invalidate = () => qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] });

  const addChecklist = useMutation({
    mutationFn: (data: { title: string; template_id?: string }) =>
      api(`/api/task-boards/cards/${cardId}/checklists`, { method: "POST", body: data, auth: true }),
    onSuccess: invalidate,
  });

  const deleteChecklist = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/checklists/${id}`, { method: "DELETE", auth: true }),
    onSuccess: invalidate,
  });

  const addChecklistItem = useMutation({
    mutationFn: ({ checklistId, title }: { checklistId: string; title: string }) =>
      api(`/api/task-boards/checklists/${checklistId}/items`, { method: "POST", body: { title }, auth: true }),
    onSuccess: invalidate,
  });

  const toggleChecklistItem = useMutation({
    mutationFn: ({ id, is_completed }: { id: string; is_completed: boolean }) =>
      api(`/api/task-boards/checklist-items/${id}`, { method: "PUT", body: { is_completed }, auth: true }),
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ["task-board-cards"] });
    },
  });

  const updateChecklistItem = useMutation({
    mutationFn: ({ id, ...data }: { id: string; due_date?: string | null; title?: string }) =>
      api(`/api/task-boards/checklist-items/${id}`, { method: "PUT", body: data, auth: true }),
    onSuccess: invalidate,
  });

  const deleteChecklistItem = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/checklist-items/${id}`, { method: "DELETE", auth: true }),
    onSuccess: invalidate,
  });

  return { addChecklist, deleteChecklist, addChecklistItem, toggleChecklistItem, updateChecklistItem, deleteChecklistItem };
}

export function useTaskAttachmentMutations(cardId: string | null) {
  const qc = useQueryClient();

  const addAttachment = useMutation({
    mutationFn: (data: { file_url: string; file_name: string; file_type?: string; file_size?: number; client_visible?: boolean }) =>
      api(`/api/task-boards/cards/${cardId}/attachments`, { method: "POST", body: data, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] }),
  });

  const setAttachmentClientVisible = useMutation({
    mutationFn: ({ id, client_visible }: { id: string; client_visible: boolean }) =>
      api(`/api/task-boards/attachments/${id}`, { method: "PATCH", body: { client_visible }, auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] }),
  });

  const deleteAttachment = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/attachments/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] }),
  });

  return { addAttachment, deleteAttachment, setAttachmentClientVisible };
}

export function useTaskCommentMutations(cardId: string | null) {
  const qc = useQueryClient();

  const addComment = useMutation({
    mutationFn: (data: string | { content: string; visibility?: "internal" | "client" }) =>
      api(`/api/task-boards/cards/${cardId}/comments`, {
        method: "POST",
        body: typeof data === "string" ? { content: data } : data,
        auth: true,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] }),
  });

  const deleteComment = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/comments/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] }),
  });

  return { addComment, deleteComment };
}

export function useChecklistTemplateMutations() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const createTemplate = useMutation({
    mutationFn: (data: { name: string; items: { title: string; days_offset?: number }[] }) =>
      api("/api/task-boards/checklist-templates", { method: "POST", body: data, auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["checklist-templates"] });
      toast({ title: "Template criado!" });
    },
  });

  const updateTemplate = useMutation({
    mutationFn: ({ id, ...data }: { id: string; name: string; items: { title: string; days_offset?: number }[] }) =>
      api(`/api/task-boards/checklist-templates/${id}`, { method: "PUT", body: data, auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["checklist-templates"] });
    },
  });

  const deleteTemplate = useMutation({
    mutationFn: (id: string) =>
      api(`/api/task-boards/checklist-templates/${id}`, { method: "DELETE", auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["checklist-templates"] });
      toast({ title: "Template excluído" });
    },
  });

  return { createTemplate, updateTemplate, deleteTemplate };
}

/** Link do cliente do quadro: ligar/desligar, nome do cliente e gerar outro link */
export function useClientPortal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, ...body }: {
      boardId: string; enabled?: boolean; client_name?: string; regenerate?: boolean; client_logo_url?: string | null;
      client_welcome?: string | null; client_whatsapp?: string | null; client_notify_enabled?: boolean; client_notify_connection_id?: string | null;
      social_enabled?: boolean; social_handle?: string | null;
    }) =>
      api<{ id: string; client_portal_token: string; client_portal_enabled: boolean; client_name: string | null }>(
        `/api/task-boards/boards/${boardId}/client-portal`, { method: "POST", body, auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-boards"] });
      qc.invalidateQueries({ queryKey: ["task-card-detail"] });
    },
  });
}

/** Tipos de tarefa da empresa (Solicitação, Correção, Bug...) */
export function useTaskTypes() {
  return useQuery({
    queryKey: ["task-types"],
    queryFn: () => api<TaskType[]>("/api/task-boards/task-types", { auth: true }),
    staleTime: 60000,
  });
}

export function useTaskTypeMutations() {
  const qc = useQueryClient();
  const done = () => {
    qc.invalidateQueries({ queryKey: ["task-types"] });
    qc.invalidateQueries({ queryKey: ["task-board-cards"] });
    qc.invalidateQueries({ queryKey: ["task-card-detail"] });
  };
  return {
    create: useMutation({
      mutationFn: (body: { name: string; color: string; client_visible?: boolean }) =>
        api<TaskType>("/api/task-boards/task-types", { method: "POST", body, auth: true }),
      onSuccess: done,
    }),
    update: useMutation({
      mutationFn: ({ id, ...body }: { id: string; name?: string; color?: string; client_visible?: boolean }) =>
        api<TaskType>(`/api/task-boards/task-types/${id}`, { method: "PUT", body, auth: true }),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api(`/api/task-boards/task-types/${id}`, { method: "DELETE", auth: true }),
      onSuccess: done,
    }),
    reorder: useMutation({
      mutationFn: (ids: string[]) => api("/api/task-boards/task-types/reorder", { method: "PUT", body: { ids }, auth: true }),
      onSuccess: done,
    }),
  };
}

/** Pedir (ou cancelar) a aprovação do cliente num card */
export function useCardApproval(cardId: string | null, boardId?: string | null) {
  const qc = useQueryClient();
  const done = () => {
    qc.invalidateQueries({ queryKey: ["task-card-detail", cardId] });
    if (boardId) qc.invalidateQueries({ queryKey: ["task-board-cards", boardId] });
  };
  const request = useMutation({
    mutationFn: (note: string) => api(`/api/task-boards/cards/${cardId}/request-approval`, { method: "POST", body: { note }, auth: true }),
    onSuccess: done,
  });
  const cancel = useMutation({
    mutationFn: () => api(`/api/task-boards/cards/${cardId}/request-approval`, { method: "DELETE", auth: true }),
    onSuccess: done,
  });
  return { request, cancel };
}

export function useMigrateCRMTasks() {
  const qc = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: () =>
      api<{ migrated: number }>("/api/task-boards/migrate-crm-tasks", { method: "POST", auth: true }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["task-board-cards"] });
      qc.invalidateQueries({ queryKey: ["task-boards"] });
      toast({ title: `${data.migrated} tarefas migradas com sucesso!` });
    },
  });
}

export function useEnsureDefaultBoard() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: () =>
      api("/api/task-boards/ensure-default-board", { method: "POST", auth: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["task-boards"] });
    },
  });
}
