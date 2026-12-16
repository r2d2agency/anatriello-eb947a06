import { useState, useRef, useEffect, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
 import { CRMDeal, CRMTask, CRMStage, useCRMDeal, useCRMDealMutations, useCRMTaskMutations, useCRMFunnel, useCRMCompanies } from "@/hooks/use-crm";
 import { LossReasonDialog } from "./LossReasonDialog";
import { useCRMCustomFields, CRMCustomField, useCRMCatalogItems, useDealItems, useDealItemMutations, useDealProposals, useProposalMutations, type CRMDealItem, type CRMProposal, type CRMCatalogItem } from "@/hooks/use-crm-config";
import { generateProposalPdf } from "./ProposalPdf";
import { ProposalEditorDialog } from "./ProposalEditorDialog";
import { DealCallsSection } from "./DealCallsSection";
import { DealConversationLinker } from "./DealConversationLinker";
import { api, API_URL } from "@/lib/api";
import { Building2, User, Phone, Calendar as CalendarIcon, Clock, CheckCircle, Plus, Trash2, Paperclip, MessageSquare, ChevronRight, Edit2, Save, X, FileText, Image, Loader2, Upload, Search, UserPlus, Building, Mail, Video, Send, ClipboardList, RefreshCw, Flame, FileSignature, ThumbsUp, ThumbsDown, Pause, Play, Sparkles } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import { cn } from "@/lib/utils";
import { useUpload } from "@/hooks/use-upload";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { CompanyDialog } from "./CompanyDialog";
import { SendEmailDialog } from "@/components/email/SendEmailDialog";
import { EnrollSequenceDialog } from "@/components/nurturing/EnrollSequenceDialog";
import { RequestSignatureDialog } from "@/components/chat/RequestSignatureDialog";
import { useDocSignatures, DocSignatureDocument } from "@/hooks/use-doc-signatures";
import { useAuth } from "@/contexts/AuthContext";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDealScore, useRecalculateDealScore } from "@/hooks/use-lead-scoring";
import { LeadScoreDetail, LeadScoreBadge } from "./LeadScoreBadge";
import { PredictiveAnalyticsCard } from "./PredictiveAnalytics";
import { useProjectsByDeal, useProjectMutations, useProjectTemplates, Project } from "@/hooks/use-projects";
import { FolderKanban, ShoppingBag } from "lucide-react";
import { localInputToBrISO } from "@/lib/timezone";
import { DealProjectCard } from "./DealProjectCard";
import { useConvertDealToContract } from "@/hooks/use-brand-contracts";
import { useBrands } from "@/hooks/use-merchandising";

interface ChatContact {
  id: string;
  name: string | null;
  phone: string | null;
  jid: string | null;
  connection_id: string;
  connection_name: string | null;
}

interface DealDetailDialogProps {
  deal: CRMDeal | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface DealAttachment {
  id: string;
  name: string;
  url: string;
  mimetype: string;
  size: number;
  created_at: string;
}

export function DealDetailDialog({ deal, open, onOpenChange }: DealDetailDialogProps) {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState("details");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskType, setNewTaskType] = useState<string>("task");
  const [newTaskDueDate, setNewTaskDueDate] = useState("");
  const [newTaskAssignedTo, setNewTaskAssignedTo] = useState<string>("");
  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [description, setDescription] = useState("");

  // Inline editing states
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [isEditingValue, setIsEditingValue] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [isEditingDetails, setIsEditingDetails] = useState(false);
  const [editProbability, setEditProbability] = useState("");
  const [editExpectedClose, setEditExpectedClose] = useState("");
  const [editOwnerId, setEditOwnerId] = useState("");
  const { addAttachment, removeAttachment } = useCRMDealMutations();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Task scheduling states (replacing "Agendar Retorno")
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleDate, setScheduleDate] = useState<Date | undefined>(undefined);
  const [scheduleTime, setScheduleTime] = useState("09:00");
  const [scheduleEndTime, setScheduleEndTime] = useState("10:00");
  const [scheduleTaskTitle, setScheduleTaskTitle] = useState("");
  const [scheduleTaskType, setScheduleTaskType] = useState<string>("follow_up");
  const [addMeetToSchedule, setAddMeetToSchedule] = useState(false);
  const [sendWhatsAppAfter, setSendWhatsAppAfter] = useState(false);
  const [isScheduling, setIsScheduling] = useState(false);
  
  // WhatsApp scheduled message states
  const [showScheduleWhatsApp, setShowScheduleWhatsApp] = useState(false);
  const [whatsAppDate, setWhatsAppDate] = useState<Date | undefined>(undefined);
  const [whatsAppTime, setWhatsAppTime] = useState("09:00");
  const [whatsAppContent, setWhatsAppContent] = useState("");
  const [whatsAppCalendarOpen, setWhatsAppCalendarOpen] = useState(false);
  const [isSchedulingWhatsApp, setIsSchedulingWhatsApp] = useState(false);
  const [scheduledWhatsAppMessages, setScheduledWhatsAppMessages] = useState<any[]>([]);

  // Company edit states
  const [isEditingCompany, setIsEditingCompany] = useState(false);
  const [companySearchOpen, setCompanySearchOpen] = useState(false);
  const [companySearch, setCompanySearch] = useState("");
  const [newCompanyDialogOpen, setNewCompanyDialogOpen] = useState(false);

  // Contact states
  const [agendaContacts, setAgendaContacts] = useState<ChatContact[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactSearchOpen, setContactSearchOpen] = useState(false);
  const [contactSearch, setContactSearch] = useState("");
  const [showEmailDialog, setShowEmailDialog] = useState(false);
  const [showNewContactForm, setShowNewContactForm] = useState(false);
  const [newContactName, setNewContactName] = useState("");
  const [newContactPhone, setNewContactPhone] = useState("");
   const [creatingContact, setCreatingContact] = useState(false);
   const [lossDialogOpen, setLossDialogOpen] = useState(false);
  const [showSequenceDialog, setShowSequenceDialog] = useState(false);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newProjectDescription, setNewProjectDescription] = useState("");
  const [newProjectTemplateId, setNewProjectTemplateId] = useState<string>("");
  const [showSignatureDialog, setShowSignatureDialog] = useState(false);
  const [dealDocuments, setDealDocuments] = useState<DocSignatureDocument[]>([]);
  const [loadingDocuments, setLoadingDocuments] = useState(false);
  const [showConvertBrand, setShowConvertBrand] = useState(false);
  const [convertMode, setConvertMode] = useState<'new' | 'existing'>('new');
  const [convertBrandId, setConvertBrandId] = useState('');
  const [convertBrandName, setConvertBrandName] = useState('');
  const [historyNotes, setHistoryNotes] = useState("");
  const [isAddingNote, setIsAddingNote] = useState(false);
  const queryClient = useQueryClient();

  const { data: fullDeal, isLoading } = useCRMDeal(deal?.id || null);
  const { data: funnelData } = useCRMFunnel(deal?.funnel_id || null);
  const { data: companies } = useCRMCompanies(companySearch);
  const { updateDeal, moveDeal, addContact, removeContact } = useCRMDealMutations();
  const { createTask, completeTask, deleteTask } = useCRMTaskMutations();
  const { uploadFile, isUploading } = useUpload();
  const { data: dealCustomFields = [] } = useCRMCustomFields('deal');
  const { data: catalogItems = [] } = useCRMCatalogItems();
  const { data: dealItems = [] } = useDealItems(open ? (deal?.id || null) : null);
  const { data: dealProposals = [] } = useDealProposals(open ? (deal?.id || null) : null);
  const { addItem, updateItem, removeItem } = useDealItemMutations(open ? (deal?.id || null) : null);
  const { createProposal, sendProposal } = useProposalMutations(open ? (deal?.id || null) : null);
  const [selectedCatalogItemId, setSelectedCatalogItemId] = useState("");
  const [newItemQuantity, setNewItemQuantity] = useState("1");
  const [newItemPrice, setNewItemPrice] = useState("");
  const [newItemDiscount, setNewItemDiscount] = useState("0");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemQuantity, setEditItemQuantity] = useState("");
  const [editItemPrice, setEditItemPrice] = useState("");
  const [editItemDiscount, setEditItemDiscount] = useState("");
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalDiscount, setProposalDiscount] = useState("0");
  const [proposalValidity, setProposalValidity] = useState("15");
  const [proposalCustomerName, setProposalCustomerName] = useState("");
  const [proposalCompanySearchOpen, setProposalCompanySearchOpen] = useState(false);
  const [proposalCompanySearch, setProposalCompanySearch] = useState("");
  const [proposalCustomerDocument, setProposalCustomerDocument] = useState("");
  const [proposalCustomerEmail, setProposalCustomerEmail] = useState("");
  const [proposalCustomerPhone, setProposalCustomerPhone] = useState("");
  const [proposalContactName, setProposalContactName] = useState("");
  const [proposalSignatureRequired, setProposalSignatureRequired] = useState<Record<string, boolean>>({});
  const [editingProposal, setEditingProposal] = useState<CRMProposal | null>(null);
  const { data: proposalCompanies = [] } = useCRMCompanies(proposalCompanySearch);
  const [generatingPdfId, setGeneratingPdfId] = useState<string | null>(null);
  const [editCustomFields, setEditCustomFields] = useState<Record<string, any>>({});
  const [isEditingCustomFields, setIsEditingCustomFields] = useState(false);
  
  // Org members for owner select (map-users no backend; fallback para members da org)
  const { data: orgMembers, refetch: refetchOrgMembers } = useQuery({
    queryKey: ["org-members-for-deal-detail", open],
    queryFn: async () => {
      // 1) Tentar via /api/crm/map-users (com deal_id para respeitar multi-tenant)
      try {
        const q = deal?.id ? `?deal_id=${encodeURIComponent(deal.id)}` : '';
        const viaMap = await api<any[]>(`/api/crm/map-users${q}`);
        if (Array.isArray(viaMap) && viaMap.length) {
          return viaMap
            .map((m: any) => ({ id: m.id || m.user_id, name: m.name || m.email || m.full_name }))
            .filter((m: any) => m.id);
        }
      } catch (e) {
        console.error('[DealDetailDialog] map-users failed:', e);
      }
      // 2) Tentar via /api/organizations (pegar primeira org)
      try {
        const orgs = await api<any[]>('/api/organizations');
        const orgId = orgs?.[0]?.id || sessionStorage.getItem('user_org_id') || localStorage.getItem('user_org_id');
        if (orgId) {
          const members = await api<any[]>(`/api/organizations/${orgId}/members`);
          if (Array.isArray(members) && members.length) {
            return members
              .map((m: any) => ({ id: m.user_id || m.id, name: m.name || m.email || m.full_name }))
              .filter((m: any) => m.id);
          }
        }
      } catch (e) {
        console.error('[DealDetailDialog] org-members failed:', e);
      }
      // 3) Último recurso: fetch direto com token
      try {
        const token = localStorage.getItem('auth_token');
        if (token) {
          const res = await fetch(`${API_URL}/api/crm/map-users`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data) && data.length) {
              return data
                .map((m: any) => ({ id: m.id || m.user_id, name: m.name || m.email || m.full_name }))
                .filter((m: any) => m.id);
            }
          }
        }
      } catch (e) {
        console.error('[DealDetailDialog] direct map-users failed:', e);
      }
      return [];
    },
    enabled: open,
    retry: 1,
    staleTime: 0,
  });

  // Lead Scoring
  const { data: dealScore, isLoading: loadingScore } = useDealScore(deal?.id);
  const recalculateScore = useRecalculateDealScore();

  // Projects
  const { modulesEnabled } = useAuth();
  const projectsEnabled = modulesEnabled.projects;
  const { data: dealProjects } = useProjectsByDeal(projectsEnabled ? (deal?.id || null) : null);
  const { create: createProject } = useProjectMutations();
  const { data: projectTemplates } = useProjectTemplates();
  const docSignaturesEnabled = modulesEnabled.doc_signatures;
  const { listDocumentsByDeal, sendSigningLinkWhatsApp } = useDocSignatures();
  const convertDealToContract = useConvertDealToContract();
  const { data: existingBrands = [] } = useBrands();

  const currentDeal = fullDeal || deal;
  const stages = funnelData?.stages || [];

  // Garante que o responsável atual apareça no select, mesmo se a lista vier incompleta
  const ownerOptions = useMemo(() => {
    const list = (orgMembers || []).filter((m: any) => m?.id);
    const currentId = currentDeal?.owner_id;
    if (currentId && !list.some((m: any) => m.id === currentId)) {
      return [...list, { id: currentId, name: currentDeal?.owner_name || "Responsável atual" }];
    }
    return list;
  }, [orgMembers, currentDeal?.owner_id, currentDeal?.owner_name]);

  // Default new-task assignment to deal owner whenever the loaded deal changes.
  useEffect(() => {
    setNewTaskAssignedTo(currentDeal?.owner_id || "");
  }, [currentDeal?.id, currentDeal?.owner_id]);

  // Load scheduled messages for deal's primary contact
  const loadScheduledMessages = async () => {
    const primaryContact = currentDeal?.contacts?.find(c => c.is_primary) || currentDeal?.contacts?.[0];
    if (!primaryContact?.phone) {
      setScheduledWhatsAppMessages([]);
      return;
    }
    try {
      const messages = await api<any[]>(`/api/chat/scheduled-messages-by-phone?phone=${encodeURIComponent(primaryContact.phone)}`);
      setScheduledWhatsAppMessages(messages.filter(m => m.status === 'pending'));
    } catch (error) {
      console.error("Error loading scheduled messages:", error);
      setScheduledWhatsAppMessages([]);
    }
  };

  // Load agenda contacts
  useEffect(() => {
    if (open) {
      setLoadingContacts(true);
      api<ChatContact[]>('/api/chat/contacts')
        .then(setAgendaContacts)
        .catch(console.error)
        .finally(() => setLoadingContacts(false));
      
      // Load scheduled WhatsApp messages for this deal's contacts
      loadScheduledMessages();

      // Load deal documents
      if (docSignaturesEnabled && deal?.id) {
        setLoadingDocuments(true);
        listDocumentsByDeal(deal.id).then(setDealDocuments).finally(() => setLoadingDocuments(false));
      }
    }
  }, [open, currentDeal?.contacts]);

  // Sync description with deal
  useEffect(() => {
    setDescription(currentDeal?.description || "");
  }, [currentDeal?.id, currentDeal?.description]);

  // Pre-fill the price when a catalog item is selected
  useEffect(() => {
    const selected = catalogItems.find((item) => item.id === selectedCatalogItemId);
    if (selected) {
      setNewItemPrice(String(selected.unit_price ?? ""));
    }
  }, [selectedCatalogItemId, catalogItems]);

  // Create new contact and link to deal
  const handleCreateAndLinkContact = async () => {
    if (!newContactName.trim() || !newContactPhone.trim()) return;
    
    let phone = newContactPhone.replace(/\D/g, '');
    if (phone.length <= 11) phone = '55' + phone;

    setCreatingContact(true);
    try {
      // Get first available connection
      const connections = await api<{ id: string }[]>('/api/connections');
      if (!connections.length) {
        toast.error("Nenhuma conexão disponível");
        return;
      }
      
      // Create contact in agenda
      const contact = await api<{ id: string }>('/api/chat/contacts/by-phone', {
        method: 'POST',
        body: { phone, connection_id: connections[0].id, name: newContactName.trim() },
      });
      
      // Link to deal
      addContact.mutate({
        dealId: deal!.id,
        contactId: contact.id,
        isPrimary: !fullDeal?.contacts?.length,
      });
      
      // Refresh agenda contacts
      const updated = await api<ChatContact[]>('/api/chat/contacts');
      setAgendaContacts(updated);
      
      setNewContactName("");
      setNewContactPhone("");
      setShowNewContactForm(false);
      toast.success("Contato criado e vinculado!");
    } catch (err) {
      toast.error("Erro ao criar contato");
    } finally {
      setCreatingContact(false);
    }
  };

  if (!deal) return null;

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL",
    }).format(value);
  };

  const calculateDealItemTotal = (item: CRMDealItem) => {
    const gross = Number(item.quantity || 0) * Number(item.unit_price || 0);
    const discount = gross * (Number(item.discount_percent || 0) / 100);
    return Math.round((gross - discount) * 100) / 100;
  };

  const dealItemsTotal = dealItems.reduce((sum, item) => sum + calculateDealItemTotal(item), 0);
  const activeCatalogItems = catalogItems.filter((item) => item.is_active);
  const selectedCatalogItem: CRMCatalogItem | undefined = activeCatalogItems.find(
    (item) => item.id === selectedCatalogItemId
  );

  const resetNewItemForm = () => {
    setSelectedCatalogItemId("");
    setNewItemQuantity("1");
    setNewItemPrice("");
    setNewItemDiscount("0");
  };

  const handleAddDealItem = () => {
    if (!selectedCatalogItemId) {
      toast.error("Selecione um item do catálogo");
      return;
    }
    const quantity = Number(newItemQuantity);
    const unitPrice = Number(String(newItemPrice).replace(",", "."));
    const discountPercent = Number(String(newItemDiscount).replace(",", ".") || 0);
    if (!quantity || quantity <= 0 || Number.isNaN(unitPrice)) {
      toast.error("Informe quantidade e preço válidos");
      return;
    }
    addItem.mutate(
      {
        catalog_item_id: selectedCatalogItemId,
        quantity,
        unit_price: unitPrice,
        discount_percent: discountPercent,
      },
      { onSuccess: resetNewItemForm }
    );
  };

  const handleStartEditItem = (item: CRMDealItem) => {
    setEditingItemId(item.id);
    setEditItemQuantity(String(item.quantity));
    setEditItemPrice(String(item.unit_price));
    setEditItemDiscount(String(item.discount_percent ?? 0));
  };

  const handleSaveEditItem = (itemId: string) => {
    const quantity = Number(editItemQuantity);
    const unitPrice = Number(String(editItemPrice).replace(",", "."));
    const discountPercent = Number(String(editItemDiscount).replace(",", ".") || 0);
    if (!quantity || quantity <= 0 || Number.isNaN(unitPrice)) {
      toast.error("Informe quantidade e preço válidos");
      return;
    }
    updateItem.mutate(
      { id: itemId, quantity, unit_price: unitPrice, discount_percent: discountPercent },
      {
        onSuccess: () => setEditingItemId(null),
        onError: (error: any) => toast.error(error?.message || "Erro ao atualizar item"),
      }
    );
  };

  const proposalStatusLabels: Record<CRMProposal["status"], string> = {
    draft: "Rascunho",
    sent: "Enviada",
    approved: "Aprovada",
    rejected: "Recusada",
  };

  const getPublicProposalUrl = (proposal: CRMProposal) =>
    `${window.location.origin}/proposta/${proposal.public_token}`;

  const handleCopyProposalLink = async (proposal: CRMProposal) => {
    try {
      await navigator.clipboard.writeText(getPublicProposalUrl(proposal));
      toast.success("Link público copiado!");
    } catch (error) {
      toast.error("Não foi possível copiar o link");
    }
  };

  const handleCreateProposal = () => {
    if (!dealItems.length) {
      toast.error("Adicione pelo menos um item à negociação");
      return;
    }
    const discountPercent = Number(String(proposalDiscount).replace(",", ".") || 0);
    const validityDays = Number(proposalValidity) || 15;
    createProposal.mutate(
      {
        title: proposalTitle.trim() || `Proposta - ${currentDeal?.title || "Negociação"}`,
        customer_name:
          proposalCustomerName.trim() ||
          currentDeal?.company_name ||
          currentDeal?.contacts?.[0]?.name ||
          "",
        customer_document: proposalCustomerDocument.trim() || null,
        customer_email: proposalCustomerEmail.trim() || null,
        customer_phone: proposalCustomerPhone.trim() || null,
        notes: proposalContactName.trim() ? `Contato: ${proposalContactName.trim()}` : null,
        discount_percent: discountPercent,
        validity_days: validityDays,
      },
      {
        onSuccess: (created) => {
          setEditingProposal(created);
          toast.success("Proposta criada. Configure os itens e os dados antes de enviar.");
        },
        onError: (error: any) => toast.error(error?.message || "Erro ao criar proposta"),
      }
    );
  };

  const handleDownloadProposalPdf = async (proposal: CRMProposal) => {
    setGeneratingPdfId(proposal.id);
    try {
      let detailedProposal = proposal;
      if (!proposal.items?.length) {
        try {
          detailedProposal = await api<CRMProposal>(`/api/crm/deals/${deal.id}/proposals/${proposal.id}`);
        } catch (error) {
          detailedProposal = proposal;
        }
      }
      await generateProposalPdf(detailedProposal, {
        dealTitle: currentDeal?.title,
        companyName: currentDeal?.company_name,
      });
      toast.success("PDF da proposta gerado!");
    } catch (error: any) {
      toast.error(error?.message || "Erro ao gerar PDF");
    } finally {
      setGeneratingPdfId(null);
    }
  };

  const handleStartEditTitle = () => {
    setEditTitle(currentDeal?.title || "");
    setIsEditingTitle(true);
  };

  const handleSaveTitle = () => {
    if (editTitle.trim() && editTitle !== currentDeal?.title) {
      updateDeal.mutate({ id: deal.id, title: editTitle.trim() });
      toast.success("Título atualizado!");
    }
    setIsEditingTitle(false);
  };

  const handleStartEditValue = () => {
    setEditValue(String(currentDeal?.value || 0));
    setIsEditingValue(true);
  };

  const handleSaveValue = () => {
    const numValue = parseFloat(editValue.replace(/[^\d.,]/g, '').replace(',', '.'));
    if (!isNaN(numValue) && numValue !== currentDeal?.value) {
      updateDeal.mutate({ id: deal.id, value: numValue });
      toast.success("Valor atualizado!");
    }
    setIsEditingValue(false);
  };

  const handleStartEditDetails = () => {
    setEditProbability(String(currentDeal?.probability || 0));
    setEditExpectedClose(currentDeal?.expected_close_date ? currentDeal.expected_close_date.split('T')[0] : '');
    setEditOwnerId(currentDeal?.owner_id || '');
    refetchOrgMembers();
    setIsEditingDetails(true);
  };

  const handleSaveDetails = () => {
    const updates: any = { id: deal.id };
    const prob = parseInt(editProbability);
    if (!isNaN(prob)) updates.probability = prob;
    if (editExpectedClose) updates.expected_close_date = editExpectedClose;
    if (editOwnerId) updates.owner_id = editOwnerId;
    updateDeal.mutate(updates);
    setIsEditingDetails(false);
    toast.success("Detalhes atualizados!");
  };

   const handleStatusChange = (status: string) => {
     if (status === 'lost') {
       setLossDialogOpen(true);
       return;
     }
     
     updateDeal.mutate({ 
       id: deal.id, 
       status: status as 'open' | 'won' | 'lost'
     });
   };

   const handleConfirmLoss = (reasonId: string, description: string, reactivateInDays: number | null) => {
     updateDeal.mutate({ 
       id: deal.id, 
       status: 'lost',
       loss_reason_id: reasonId,
       lost_reason: description,
       reactivate_in_days: reactivateInDays ?? 0
     } as any);
     setLossDialogOpen(false);
   };

  const handleStageChange = (stageId: string) => {
    if (stageId !== currentDeal?.stage_id) {
      moveDeal.mutate({ id: deal.id, stage_id: stageId });
      toast.success("Etapa alterada com sucesso!");
    }
  };

  const handleSaveDescription = () => {
    updateDeal.mutate({ id: deal.id, description });
    setIsEditingDescription(false);
    toast.success("Descrição salva!");
  };

  const handleChangeCompany = (companyId: string, companyName: string) => {
    updateDeal.mutate({ id: deal.id, company_id: companyId } as any);
    setCompanySearchOpen(false);
    setIsEditingCompany(false);
    setCompanySearch("");
    toast.success(`Empresa alterada para ${companyName}`);
  };

  const handleAddTask = () => {
    if (!newTaskTitle.trim()) return;
    
    createTask.mutate({
      deal_id: deal.id,
      title: newTaskTitle,
      type: newTaskType as CRMTask['type'],
      due_date: localInputToBrISO(newTaskDueDate),
      assigned_to: newTaskAssignedTo || currentDeal?.owner_id || undefined,
    });
    
    setNewTaskTitle("");
    setNewTaskType("task");
    setNewTaskDueDate("");
    setNewTaskAssignedTo(currentDeal?.owner_id || "");
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !deal) return;

    try {
      const url = await uploadFile(file);
      if (url) {
        await addAttachment.mutateAsync({
          dealId: deal.id,
          name: file.name,
          url,
          mimetype: file.type,
          size: file.size,
        });
        toast.success("Arquivo anexado!");
      }
    } catch (error) {
      toast.error("Erro ao anexar arquivo");
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleRemoveAttachment = async (attachmentId: string) => {
    if (!deal) return;
    try {
      await removeAttachment.mutateAsync({
        dealId: deal.id,
        attachmentId,
      });
      toast.success("Anexo removido");
    } catch (error) {
      toast.error("Erro ao remover anexo");
    }
  };


  const handleScheduleReturn = async () => {
    if (!scheduleDate || !deal) {
      toast.error("Selecione uma data");
      return;
    }

    setIsScheduling(true);
    
    try {
      const [hours, minutes] = scheduleTime.split(":").map(Number);
      const scheduledDate = new Date(scheduleDate);
      scheduledDate.setHours(hours, minutes, 0, 0);

      // If adding to Google Meet
      if (addMeetToSchedule) {
        const [endHours, endMinutes] = scheduleEndTime.split(":").map(Number);
        const endDate = new Date(scheduleDate);
        endDate.setHours(endHours, endMinutes, 0, 0);

        // Create meeting with Google Meet
        await api<{ success: boolean; meetLink?: string }>(
          "/api/google-calendar/events-with-meet",
          {
            method: "POST",
            body: {
              title: scheduleTaskTitle || `Reunião - ${currentDeal?.title}`,
              description: `Reunião agendada para a negociação: ${currentDeal?.title}`,
              startDateTime: scheduledDate.toISOString(),
              endDateTime: endDate.toISOString(),
              addMeet: true,
              attendees: [],
              dealId: deal.id,
            },
          }
        );
        
        toast.success("Reunião agendada no Google Calendar!");
      } else {
        // Create a task
        createTask.mutate({
          deal_id: deal.id,
          title: scheduleTaskTitle || "Tarefa agendada",
          type: scheduleTaskType as CRMTask['type'],
          due_date: localInputToBrISO(`${format(scheduleDate, "yyyy-MM-dd")}T${scheduleTime}`),
        });
        
        toast.success("Tarefa agendada!");
      }

      // Reset form
      setScheduleOpen(false);
      setScheduleDate(undefined);
      setScheduleTime("09:00");
      setScheduleEndTime("10:00");
      setScheduleTaskTitle("");
      setScheduleTaskType("follow_up");
      setAddMeetToSchedule(false);
      
      // If user wants to send WhatsApp, navigate to chat
      if (sendWhatsAppAfter) {
        const primaryContact = currentDeal?.contacts?.find(c => c.is_primary) || currentDeal?.contacts?.[0];
        if (primaryContact?.phone) {
          onOpenChange(false);
          navigate(`/chat?phone=${primaryContact.phone}`);
        } else {
          toast.info("Nenhum contato vinculado para enviar WhatsApp");
        }
        setSendWhatsAppAfter(false);
      }
    } catch (error: any) {
      toast.error(error.message || "Erro ao agendar retorno");
    } finally {
      setIsScheduling(false);
    }
  };

  const handleAddHistoryNote = async () => {
    if (!historyNotes.trim() || !deal?.id) return;
    
    setIsAddingNote(true);
    try {
      await api(`/api/crm/deals/${deal.id}/history`, {
        method: "POST",
        body: {
          action: "note",
          notes: historyNotes.trim()
        }
      });
      
      setHistoryNotes("");
      queryClient.invalidateQueries({ queryKey: ["crm-deal", deal.id] });
      toast.success("Histórico adicionado!");
    } catch (error) {
      toast.error("Erro ao adicionar histórico");
      console.error(error);
    } finally {
      setIsAddingNote(false);
    }
  };

  const handleOpenChat = () => {
    const primaryContact = currentDeal?.contacts?.find(c => c.is_primary) || currentDeal?.contacts?.[0];
    if (primaryContact?.phone) {
      // Navigate to chat with the contact
      onOpenChange(false);
      navigate(`/chat?phone=${primaryContact.phone}`);
    } else {
      toast.error("Nenhum contato vinculado");
    }
  };

  const taskTypeLabels: Record<string, string> = {
    task: "Tarefa",
    call: "Ligação",
    email: "Email",
    meeting: "Reunião",
    follow_up: "Follow-up",
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const getFileIcon = (mimetype: string) => {
    if (mimetype.startsWith("image/")) return <Image className="h-4 w-4" />;
    return <FileText className="h-4 w-4" />;
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl h-[95vh] max-h-[95vh] flex flex-col" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="sr-only">Detalhes da Negociação</DialogTitle>
          <div className="flex items-start justify-between">
            <div className="flex-1 min-w-0">
              {isEditingTitle ? (
                <div className="flex items-center gap-2">
                  <Input
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="text-xl font-semibold h-9"
                    autoFocus
                    onKeyDown={(e) => { if (e.key === 'Enter') handleSaveTitle(); if (e.key === 'Escape') setIsEditingTitle(false); }}
                  />
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={handleSaveTitle}><Save className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setIsEditingTitle(false)}><X className="h-4 w-4" /></Button>
                </div>
              ) : (
                <DialogTitle className="text-xl cursor-pointer hover:text-primary transition-colors flex items-center gap-2" onClick={handleStartEditTitle}>
                  {currentDeal?.title}
                  <Edit2 className="h-4 w-4 opacity-40" />
                </DialogTitle>
              )}
              <div className="flex items-center gap-2 mt-1 text-sm text-muted-foreground">
                <Building2 className="h-4 w-4" />
                {isEditingCompany ? (
                  <Popover open={companySearchOpen} onOpenChange={setCompanySearchOpen}>
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="sm" className="h-7 gap-2">
                        <Search className="h-3 w-3" />
                        {currentDeal?.company_name || "Selecionar empresa"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[300px] p-0" align="start">
                      <Command>
                        <div className="p-2 border-b">
                          <Button
                            variant="outline"
                            size="sm"
                            className="w-full justify-start"
                            onClick={() => {
                              setNewCompanyDialogOpen(true);
                              setCompanySearchOpen(false);
                            }}
                          >
                            <Building className="h-4 w-4 mr-2" />
                            Criar nova empresa
                          </Button>
                        </div>
                        <CommandInput
                          placeholder="Buscar empresa..."
                          value={companySearch}
                          onValueChange={setCompanySearch}
                        />
                        <CommandList>
                          <CommandEmpty>Nenhuma empresa encontrada.</CommandEmpty>
                          <CommandGroup>
                            {companies?.slice(0, 10).map((company) => (
                              <CommandItem
                                key={company.id}
                                value={company.name}
                                onSelect={() => handleChangeCompany(company.id, company.name)}
                              >
                                <Building2 className="h-4 w-4 mr-2" />
                                <div>
                                  <p className="font-medium">{company.name}</p>
                                  {company.cnpj && (
                                    <p className="text-xs text-muted-foreground">{company.cnpj}</p>
                                  )}
                                </div>
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                ) : (
                  <button 
                    onClick={() => setIsEditingCompany(true)}
                    className="hover:underline flex items-center gap-1"
                  >
                    {currentDeal?.company_name}
                    <Edit2 className="h-3 w-3 opacity-50" />
                  </button>
                )}
                <span>•</span>
                {isEditingValue ? (
                  <div className="flex items-center gap-1">
                    <span className="text-foreground font-semibold">R$</span>
                    <Input
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      className="h-7 w-28 text-sm font-semibold"
                      autoFocus
                      onKeyDown={(e) => { if (e.key === 'Enter') handleSaveValue(); if (e.key === 'Escape') setIsEditingValue(false); }}
                    />
                    <Button variant="ghost" size="icon" className="h-6 w-6 p-0" onClick={handleSaveValue}><Save className="h-3 w-3" /></Button>
                    <Button variant="ghost" size="icon" className="h-6 w-6 p-0" onClick={() => setIsEditingValue(false)}><X className="h-3 w-3" /></Button>
                  </div>
                ) : (
                  <button onClick={handleStartEditValue} className="font-semibold text-foreground hover:text-primary transition-colors flex items-center gap-1">
                    {formatCurrency(currentDeal?.value || 0)}
                    <Edit2 className="h-3 w-3 opacity-40" />
                  </button>
                )}
                {isEditingCompany && (
                  <Button 
                    variant="ghost" 
                    size="sm" 
                    className="h-6 w-6 p-0"
                    onClick={() => setIsEditingCompany(false)}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {projectsEnabled && (
                <Button variant="outline" size="sm" onClick={() => { setShowNewProject(true); setActiveTab("projects"); }} title="Solicitar Projeto">
                  <FolderKanban className="h-4 w-4 mr-2" />
                  Projeto
                </Button>
              )}
              {docSignaturesEnabled && (
                <Button variant="outline" size="sm" onClick={() => { setShowSignatureDialog(true); }} title="Solicitar Assinatura">
                  <FileSignature className="h-4 w-4 mr-2" />
                  Assinar
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => setShowSequenceDialog(true)} title="Inscrever em Sequência de Nurturing">
                <RefreshCw className="h-4 w-4 mr-2" />
                Sequência
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowEmailDialog(true)}>
                <Mail className="h-4 w-4 mr-2" />
                Email
              </Button>
              <Button variant="outline" size="sm" onClick={handleOpenChat}>
                <MessageSquare className="h-4 w-4 mr-2" />
                Chat
              </Button>
              <Button variant="outline" size="sm" onClick={() => { setConvertBrandName(currentDeal?.company_name || currentDeal?.title || ''); setShowConvertBrand(true); }} title="Converter em Marca com Contrato">
                <ShoppingBag className="h-4 w-4 mr-2" />
                Marca
              </Button>
              <div className="flex items-center gap-1 border rounded-lg p-1 bg-muted/30">
                {currentDeal?.status !== 'won' && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-md hover:bg-green-100 dark:hover:bg-green-900/30 text-green-500 hover:text-green-600 transition-all hover:scale-110"
                        onClick={() => handleStatusChange('won')}
                      >
                        <ThumbsUp className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent><p>Marcar como Ganho</p></TooltipContent>
                  </Tooltip>
                )}
                {currentDeal?.status !== 'lost' && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-md hover:bg-red-100 dark:hover:bg-red-900/30 text-red-500 hover:text-red-600 transition-all hover:scale-110"
                        onClick={() => handleStatusChange('lost')}
                      >
                        <ThumbsDown className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent><p>Marcar como Perdido</p></TooltipContent>
                  </Tooltip>
                )}
                {currentDeal?.status === 'open' && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 hover:text-gray-600 transition-all hover:scale-110"
                        onClick={() => handleStatusChange('paused')}
                      >
                        <Pause className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent><p>Pausar</p></TooltipContent>
                  </Tooltip>
                )}
                {(currentDeal?.status === 'paused' || currentDeal?.status === 'won' || currentDeal?.status === 'lost') && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-md hover:bg-blue-100 dark:hover:bg-blue-900/30 text-blue-500 hover:text-blue-600 transition-all hover:scale-110"
                        onClick={() => handleStatusChange('open')}
                      >
                        <Play className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent><p>Reabrir</p></TooltipContent>
                  </Tooltip>
                )}
                {/* Current status label */}
                <Badge variant="outline" className={cn(
                  "text-xs ml-1",
                  currentDeal?.status === 'won' && "border-green-500 text-green-600 bg-green-50 dark:bg-green-950/30",
                  currentDeal?.status === 'lost' && "border-red-500 text-red-600 bg-red-50 dark:bg-red-950/30",
                  currentDeal?.status === 'paused' && "border-gray-400 text-gray-500 bg-gray-50 dark:bg-gray-800/50",
                  currentDeal?.status === 'open' && "border-primary/30"
                )}>
                  {currentDeal?.status === 'won' ? 'Ganho' : 
                   currentDeal?.status === 'lost' ? 'Perdido' : 
                   currentDeal?.status === 'paused' ? 'Pausado' : 'Em aberto'}
                </Badge>
              </div>
            </div>
          </div>
        </DialogHeader>

        {/* Stage Pipeline */}
        <div className="py-4 border-b">
          <Label className="text-xs text-muted-foreground mb-2 block">Etapa do Funil</Label>
          <div className="flex items-center gap-1 overflow-x-auto pb-2">
            {stages.map((stage, index) => {
              const isActive = stage.id === currentDeal?.stage_id;
              const isPast = stages.findIndex(s => s.id === currentDeal?.stage_id) > index;
              
              return (
                <div key={stage.id} className="flex items-center">
                  <button
                    onClick={() => handleStageChange(stage.id!)}
                    className={cn(
                      "px-4 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap",
                      isActive && "ring-2 ring-offset-2",
                      isPast && "opacity-60"
                    )}
                    style={{
                      backgroundColor: isActive ? stage.color : `${stage.color}20`,
                      color: isActive ? "#fff" : stage.color,
                      borderColor: stage.color,
                    }}
                  >
                    {stage.name}
                  </button>
                  {index < stages.length - 1 && (
                    <ChevronRight className="h-4 w-4 mx-1 text-muted-foreground flex-shrink-0" />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <TabsList className="flex-shrink-0">
            <TabsTrigger value="details">Detalhes</TabsTrigger>
            <TabsTrigger value="tasks">
              Tarefas
              {fullDeal?.tasks && fullDeal.tasks.filter(t => t.status === 'pending').length > 0 && (
                <Badge variant="secondary" className="ml-1 text-xs">
                  {fullDeal.tasks.filter(t => t.status === 'pending').length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="contacts">Contatos</TabsTrigger>
            <TabsTrigger value="calls">Ligações</TabsTrigger>
            <TabsTrigger value="conversations">Conversas</TabsTrigger>
            <TabsTrigger value="items">
              Itens
              {dealItems.length > 0 && (
                <Badge variant="secondary" className="ml-1 text-xs">
                  {dealItems.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="proposals">
              Propostas
              {dealProposals.length > 0 && (
                <Badge variant="secondary" className="ml-1 text-xs">
                  {dealProposals.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="attachments">
              Arquivos
              {fullDeal?.attachments && fullDeal.attachments.length > 0 && (
                <Badge variant="secondary" className="ml-1 text-xs">
                  {fullDeal.attachments.length}
                </Badge>
              )}
            </TabsTrigger>

            {projectsEnabled && (
              <TabsTrigger value="projects">
                Projetos
                {dealProjects && dealProjects.length > 0 && (
                  <Badge variant="secondary" className="ml-1 text-xs">
                    {dealProjects.length}
                  </Badge>
                )}
              </TabsTrigger>
            )}
            {docSignaturesEnabled && (
              <TabsTrigger value="documents">
                Documentos
                {dealDocuments.length > 0 && (
                  <Badge variant="secondary" className="ml-1 text-xs">
                    {dealDocuments.length}
                  </Badge>
                )}
              </TabsTrigger>
            )}
            <TabsTrigger value="history">Auditoria</TabsTrigger>
          </TabsList>

          <ScrollArea className="flex-1 mt-4 h-[calc(95vh-260px)]">
            <TabsContent value="details" className="m-0">
              <div className="grid grid-cols-2 gap-4">
                <Card className="p-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-medium">Informações</h4>
                    {!isEditingDetails ? (
                      <Button variant="ghost" size="sm" onClick={handleStartEditDetails}>
                        <Edit2 className="h-4 w-4" />
                      </Button>
                    ) : (
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setIsEditingDetails(false)}>
                          <X className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="sm" onClick={handleSaveDetails}>
                          <Save className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="space-y-3 text-sm">
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Probabilidade</span>
                      {isEditingDetails ? (
                        <div className="flex items-center gap-1">
                          <Input
                            type="number"
                            min={0}
                            max={100}
                            value={editProbability}
                            onChange={(e) => setEditProbability(e.target.value)}
                            className="h-7 w-20 text-right text-sm"
                          />
                          <span>%</span>
                        </div>
                      ) : (
                        <Badge variant="outline">{currentDeal?.probability}%</Badge>
                      )}
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Etapa</span>
                      <span>{currentDeal?.stage_name}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Responsável</span>
                      {isEditingDetails ? (
                        <Select value={editOwnerId || "none"} onValueChange={(v) => setEditOwnerId(v === "none" ? "" : v)}>
                          <SelectTrigger className="h-7 w-40 text-sm">
                            <SelectValue placeholder="Selecione" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Nenhum</SelectItem>
                            {ownerOptions.length > 0 ? (
                              ownerOptions.map((m) => (
                                <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                              ))
                            ) : currentDeal?.owner_id ? (
                              <SelectItem key={currentDeal.owner_id} value={currentDeal.owner_id}>
                                {currentDeal.owner_name || "Responsável atual"}
                              </SelectItem>
                            ) : null}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span>{currentDeal?.owner_name || "Não definido"}</span>
                      )}
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Fechamento previsto</span>
                      {isEditingDetails ? (
                        <Input
                          type="date"
                          value={editExpectedClose}
                          onChange={(e) => setEditExpectedClose(e.target.value)}
                          className="h-7 w-40 text-sm"
                        />
                      ) : (
                        <span>
                          {currentDeal?.expected_close_date
                            ? format(parseISO(currentDeal.expected_close_date), "dd/MM/yyyy")
                            : "Não definido"}
                        </span>
                      )}
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Criado em</span>
                      <span>{format(parseISO(currentDeal?.created_at || new Date().toISOString()), "dd/MM/yyyy", { locale: ptBR })}</span>
                    </div>
                  </div>
                </Card>

                <Card className="p-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-medium">Descrição</h4>
                    {!isEditingDescription ? (
                      <Button variant="ghost" size="sm" onClick={() => setIsEditingDescription(true)}>
                        <Edit2 className="h-4 w-4" />
                      </Button>
                    ) : (
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setIsEditingDescription(false)}>
                          <X className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="sm" onClick={handleSaveDescription}>
                          <Save className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                  {isEditingDescription ? (
                    <Textarea
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Adicione uma descrição..."
                      rows={4}
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                      {currentDeal?.description || "Clique para adicionar uma descrição"}
                    </p>
                  )}
                  {currentDeal?.tags && currentDeal.tags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1">
                      {currentDeal.tags.map((tag, i) => (
                        <Badge key={i} variant="secondary" className="text-xs">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}
                </Card>

                {/* Custom Fields Card */}
                {dealCustomFields.length > 0 && (
                  <Card className="p-4 col-span-2">
                    <div className="flex items-center justify-between mb-3">
                      <h4 className="font-medium">Campos Personalizados</h4>
                      {!isEditingCustomFields ? (
                        <Button variant="ghost" size="sm" onClick={() => {
                          setEditCustomFields(currentDeal?.custom_fields || {});
                          setIsEditingCustomFields(true);
                        }}>
                          <Edit2 className="h-4 w-4" />
                        </Button>
                      ) : (
                        <div className="flex gap-1">
                          <Button variant="ghost" size="sm" onClick={() => setIsEditingCustomFields(false)}>
                            <X className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => {
                            if (currentDeal) {
                              updateDeal.mutate({ id: currentDeal.id, custom_fields: editCustomFields } as any);
                              setIsEditingCustomFields(false);
                            }
                          }}>
                            <Save className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {dealCustomFields.filter(f => f.is_active).map(field => {
                        const fieldValue = isEditingCustomFields 
                          ? (editCustomFields[field.field_name] ?? '') 
                          : (currentDeal?.custom_fields?.[field.field_name] ?? '');

                        if (!isEditingCustomFields) {
                          return (
                            <div key={field.id} className="space-y-0.5">
                              <span className="text-xs text-muted-foreground">{field.field_label}</span>
                              <p className="text-sm">
                                {field.field_type === 'boolean' 
                                  ? (fieldValue ? 'Sim' : 'Não')
                                  : field.field_type === 'date' && fieldValue
                                    ? format(parseISO(fieldValue), "dd/MM/yyyy")
                                    : (Array.isArray(fieldValue) ? fieldValue.join(', ') : fieldValue || '—')}
                              </p>
                            </div>
                          );
                        }

                        return (
                          <div key={field.id} className="space-y-1">
                            <Label className="text-xs">{field.field_label}</Label>
                            {field.field_type === 'text' && (
                              <Input
                                value={fieldValue}
                                onChange={e => setEditCustomFields(prev => ({ ...prev, [field.field_name]: e.target.value }))}
                                className="h-8 text-sm"
                              />
                            )}
                            {field.field_type === 'number' && (
                              <Input
                                type="number"
                                value={fieldValue}
                                onChange={e => setEditCustomFields(prev => ({ ...prev, [field.field_name]: e.target.value }))}
                                className="h-8 text-sm"
                              />
                            )}
                            {field.field_type === 'date' && (
                              <Input
                                type="date"
                                value={fieldValue}
                                onChange={e => setEditCustomFields(prev => ({ ...prev, [field.field_name]: e.target.value }))}
                                className="h-8 text-sm"
                              />
                            )}
                            {field.field_type === 'boolean' && (
                              <div className="flex items-center gap-2 pt-1">
                                <Checkbox
                                  checked={!!fieldValue}
                                  onCheckedChange={v => setEditCustomFields(prev => ({ ...prev, [field.field_name]: v }))}
                                />
                                <span className="text-sm">{fieldValue ? 'Sim' : 'Não'}</span>
                              </div>
                            )}
                            {(field.field_type === 'select' || field.field_type === 'multiselect') && (
                              <Select
                                value={Array.isArray(fieldValue) ? fieldValue[0] || '' : fieldValue}
                                onValueChange={v => setEditCustomFields(prev => ({ ...prev, [field.field_name]: v }))}
                              >
                                <SelectTrigger className="h-8 text-sm">
                                  <SelectValue placeholder="Selecione" />
                                </SelectTrigger>
                                <SelectContent>
                                  {field.options?.map(opt => (
                                    <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                )}


                {dealScore && dealScore.score > 0 && (
                  <Card className="p-4 col-span-2">
                    <div className="flex items-center justify-between mb-3">
                      <h4 className="font-medium flex items-center gap-2">
                        <Flame className="h-4 w-4" />
                        Lead Score
                      </h4>
                      <Button 
                        variant="ghost" 
                        size="sm" 
                        onClick={() => recalculateScore.mutate({ dealId: deal!.id })}
                        disabled={recalculateScore.isPending}
                      >
                        {recalculateScore.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <RefreshCw className="h-4 w-4" />
                        )}
                      </Button>
                    </div>
                    <LeadScoreDetail scoreData={dealScore} />
                  </Card>
                )}

                {/* Annotations Section - Seller's daily notes */}
                <Card className="p-4 col-span-2">
                  <div className="flex items-center justify-between mb-4">
                    <h4 className="font-medium flex items-center gap-2">
                      <ClipboardList className="h-4 w-4" />
                      Anotações
                    </h4>
                  </div>
                  
                  <div className="flex gap-2 mb-4">
                    <Input 
                      placeholder="Adicionar anotação..." 
                      value={historyNotes}
                      onChange={(e) => setHistoryNotes(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleAddHistoryNote();
                        }
                      }}
                      disabled={isAddingNote}
                      className="h-9 text-sm"
                    />
                    <Button 
                      size="sm" 
                      className="h-9"
                      onClick={handleAddHistoryNote}
                      disabled={isAddingNote || !historyNotes.trim()}
                    >
                      {isAddingNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />}
                      Mais
                    </Button>
                  </div>

                  <div className="space-y-3 max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
                    {fullDeal?.history?.filter((item: any) => item.action === 'note').slice(0, 10).map((item: any) => (
                      <div key={item.id} className="flex gap-3 text-sm border-b border-muted/30 pb-3 last:border-0">
                        <div className={cn(
                          "w-1.5 h-1.5 rounded-full mt-2 shrink-0",
                          item.notes?.includes("📝 Resumo IA") ? "bg-purple-500" : 
                          item.notes?.includes("💭 Anotação do Chat") ? "bg-blue-500" : "bg-primary"
                        )} />
                        <div className="flex-1">
                          <div className="flex justify-between items-start">
                            <div className="flex items-center gap-1.5">
                              <p className="font-medium text-[10px] text-muted-foreground uppercase tracking-wider">
                                {item.user_name || (item.notes?.includes("📝 Resumo IA") ? "Inteligência Artificial" : "Vendedor")}
                              </p>
                              {item.notes?.includes("📝 Resumo IA") && (
                                <Sparkles className="h-2.5 w-2.5 text-purple-500" />
                              )}
                              {item.notes?.includes("💭 Anotação do Chat") && (
                                <MessageSquare className="h-2.5 w-2.5 text-blue-500" />
                              )}
                            </div>
                            <p className="text-[10px] text-muted-foreground">
                              {format(parseISO(item.created_at), "dd/MM HH:mm", { locale: ptBR })}
                            </p>
                          </div>
                          {item.notes && (
                            <div className={cn(
                              "p-2 rounded mt-1 text-sm whitespace-pre-wrap border-l-2",
                              item.notes?.includes("📝 Resumo IA") ? "bg-purple-500/5 border-purple-500/30" : 
                              item.notes?.includes("💭 Anotação do Chat") ? "bg-blue-500/5 border-blue-500/30" : 
                              "bg-muted/50 border-primary/30"
                            )}>
                              {item.notes}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                    {(!fullDeal?.history || fullDeal.history.filter((item: any) => item.action === 'note').length === 0) && (
                      <p className="text-center text-xs text-muted-foreground py-4">
                        Nenhuma anotação adicionada
                      </p>
                    )}
                  </div>
                </Card>

                {/* Predictive Analytics */}
                {currentDeal && (
                  <div className="col-span-2">
                    <PredictiveAnalyticsCard
                      deal={{
                        id: currentDeal.id,
                        title: currentDeal.title,
                        value: currentDeal.value,
                        status: currentDeal.status,
                        stage_name: currentDeal.stage_name,
                        stage_position: stages.findIndex(s => s.id === currentDeal.stage_id) + 1,
                        total_stages: stages?.length || 1,
                        created_at: currentDeal.created_at,
                        updated_at: currentDeal.last_activity_at || currentDeal.created_at,
                        last_activity_at: currentDeal.last_activity_at,
                        contact_phone: currentDeal.contacts?.[0]?.phone || undefined,
                        tasks_pending: currentDeal.pending_tasks || 0,
                        meetings_scheduled: currentDeal.upcoming_meetings || 0,
                      }}
                    />
                  </div>
                )}

                {/* Ações Rápidas Card */}
                <Card className="p-4 col-span-2">
                  <h4 className="font-medium mb-4 flex items-center gap-2">
                    <ClipboardList className="h-4 w-4" />
                    Ações Rápidas
                  </h4>
                  
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Agendar Tarefa Section */}
                    <div className="space-y-3 p-3 bg-muted/30 rounded-lg">
                      <h5 className="text-sm font-medium flex items-center gap-2">
                        <CalendarIcon className="h-4 w-4" />
                        Agendar Tarefa
                      </h5>
                      
                      <div className="space-y-2">
                        <Input
                          placeholder="Título da tarefa..."
                          value={scheduleTaskTitle}
                          onChange={(e) => setScheduleTaskTitle(e.target.value)}
                          className="text-sm"
                        />
                        
                        <div className="flex gap-2">
                          <Select value={scheduleTaskType} onValueChange={(val) => {
                            setScheduleTaskType(val);
                            // Auto enable Meet for meetings
                            if (val === "meeting") {
                              setAddMeetToSchedule(true);
                            } else {
                              setAddMeetToSchedule(false);
                            }
                          }}>
                            <SelectTrigger className="flex-1">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="follow_up">Follow-up</SelectItem>
                              <SelectItem value="call">Ligação</SelectItem>
                              <SelectItem value="meeting">Reunião</SelectItem>
                              <SelectItem value="email">Email</SelectItem>
                              <SelectItem value="task">Tarefa</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        
                        <div className="flex gap-2 flex-wrap">
                          <Popover open={scheduleOpen} onOpenChange={setScheduleOpen}>
                            <PopoverTrigger asChild>
                              <Button variant="outline" size="sm" className={cn("flex-1", !scheduleDate && "text-muted-foreground")}>
                                <CalendarIcon className="h-4 w-4 mr-2" />
                                {scheduleDate ? format(scheduleDate, "dd/MM", { locale: ptBR }) : "Data"}
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent className="w-auto p-0 z-[100]" align="start">
                              <Calendar
                                mode="single"
                                selected={scheduleDate}
                                onSelect={(d) => {
                                  setScheduleDate(d);
                                  setScheduleOpen(false);
                                }}
                                disabled={(date) => date < new Date(new Date().setHours(0, 0, 0, 0))}
                                locale={ptBR}
                                initialFocus
                                className="p-3 pointer-events-auto"
                              />
                            </PopoverContent>
                          </Popover>
                          
                          <Input
                            type="time"
                            value={scheduleTime}
                            onChange={(e) => setScheduleTime(e.target.value)}
                            className="w-24"
                          />
                          
                          {scheduleTaskType === "meeting" && (
                            <>
                              <span className="text-muted-foreground text-sm self-center">até</span>
                              <Input
                                type="time"
                                value={scheduleEndTime}
                                onChange={(e) => setScheduleEndTime(e.target.value)}
                                className="w-24"
                              />
                            </>
                          )}
                        </div>
                        
                        {/* Meeting options - only show for meeting type */}
                        {scheduleTaskType === "meeting" && (
                          <div className="flex items-center gap-2 pt-1">
                            <Checkbox
                              id="add-meet"
                              checked={addMeetToSchedule}
                              onCheckedChange={(checked) => setAddMeetToSchedule(checked as boolean)}
                            />
                            <label htmlFor="add-meet" className="flex items-center gap-1.5 text-sm cursor-pointer">
                              <Video className="h-4 w-4 text-green-600" />
                              Google Meet
                            </label>
                          </div>
                        )}
                        
                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="send-whats-after"
                            checked={sendWhatsAppAfter}
                            onCheckedChange={(checked) => setSendWhatsAppAfter(checked as boolean)}
                          />
                          <label htmlFor="send-whats-after" className="flex items-center gap-1.5 text-xs cursor-pointer text-muted-foreground">
                            Ir para chat após agendar
                          </label>
                        </div>
                        
                        <Button 
                          onClick={handleScheduleReturn} 
                          disabled={!scheduleDate || !scheduleTaskTitle.trim() || isScheduling}
                          className="w-full"
                          size="sm"
                        >
                          {isScheduling ? (
                            <Loader2 className="h-4 w-4 animate-spin mr-2" />
                          ) : scheduleTaskType === "meeting" && addMeetToSchedule ? (
                            <Video className="h-4 w-4 mr-2" />
                          ) : (
                            <CalendarIcon className="h-4 w-4 mr-2" />
                          )}
                          {scheduleTaskType === "meeting" && addMeetToSchedule ? "Agendar Reunião" : "Agendar Tarefa"}
                        </Button>
                      </div>
                    </div>
                    
                    {/* Agendar Mensagem WhatsApp Section */}
                    <div className="space-y-3 p-3 bg-muted/30 rounded-lg">
                      <h5 className="text-sm font-medium flex items-center gap-2">
                        <Send className="h-4 w-4 text-green-600" />
                        Agendar Mensagem WhatsApp
                      </h5>
                      
                      <div className="space-y-2">
                        <Textarea
                          placeholder="Digite a mensagem..."
                          value={whatsAppContent}
                          onChange={(e) => setWhatsAppContent(e.target.value)}
                          rows={2}
                          className="text-sm resize-none"
                        />
                        
                        <div className="flex gap-2 flex-wrap">
                          <Popover open={whatsAppCalendarOpen} onOpenChange={setWhatsAppCalendarOpen}>
                            <PopoverTrigger asChild>
                              <Button variant="outline" size="sm" className={cn("flex-1", !whatsAppDate && "text-muted-foreground")}>
                                <CalendarIcon className="h-4 w-4 mr-2" />
                                {whatsAppDate ? format(whatsAppDate, "dd/MM", { locale: ptBR }) : "Data"}
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent className="w-auto p-0 z-[100]" align="start">
                              <Calendar
                                mode="single"
                                selected={whatsAppDate}
                                onSelect={(d) => {
                                  setWhatsAppDate(d);
                                  setWhatsAppCalendarOpen(false);
                                }}
                                disabled={(date) => date < new Date(new Date().setHours(0, 0, 0, 0))}
                                locale={ptBR}
                                initialFocus
                                className="p-3 pointer-events-auto"
                              />
                            </PopoverContent>
                          </Popover>
                          
                          <Input
                            type="time"
                            value={whatsAppTime}
                            onChange={(e) => setWhatsAppTime(e.target.value)}
                            className="w-24"
                          />
                        </div>
                        
                        <Button 
                          onClick={async () => {
                            if (!whatsAppDate || !whatsAppContent.trim()) {
                              toast.error("Preencha a mensagem e selecione uma data");
                              return;
                            }
                            
                            const primaryContact = currentDeal?.contacts?.find(c => c.is_primary) || currentDeal?.contacts?.[0];
                            if (!primaryContact?.phone) {
                              toast.error("Nenhum contato vinculado à negociação");
                              return;
                            }
                            
                            setIsSchedulingWhatsApp(true);
                            try {
                              const [hours, minutes] = whatsAppTime.split(":").map(Number);
                              const scheduledDate = new Date(whatsAppDate);
                              scheduledDate.setHours(hours, minutes, 0, 0);
                              
                              await api("/api/chat/schedule-message-by-phone", {
                                method: "POST",
                                body: {
                                  phone: primaryContact.phone,
                                  content: whatsAppContent,
                                  scheduled_at: scheduledDate.toISOString(),
                                },
                              });
                              
                              // Log history
                              await api(`/api/crm/deals/${deal.id}/history`, {
                                method: "POST",
                                body: {
                                  action: 'whatsapp_scheduled',
                                  to_value: whatsAppContent.length > 30 ? whatsAppContent.substring(0, 30) + "..." : whatsAppContent
                                }
                              }).catch(console.error);
                              
                              toast.success("Mensagem agendada!");
                              setWhatsAppContent("");
                              setWhatsAppDate(undefined);
                              setWhatsAppTime("09:00");
                              
                              // Reload scheduled messages
                              loadScheduledMessages();
                            } catch (error: any) {
                              toast.error(error.message || "Erro ao agendar mensagem");
                            } finally {
                              setIsSchedulingWhatsApp(false);
                            }
                          }}
                          disabled={!whatsAppDate || !whatsAppContent.trim() || isSchedulingWhatsApp || !currentDeal?.contacts?.length}
                          className="w-full"
                          size="sm"
                        >
                          {isSchedulingWhatsApp ? (
                            <Loader2 className="h-4 w-4 animate-spin mr-2" />
                          ) : (
                            <Send className="h-4 w-4 mr-2" />
                          )}
                          Agendar Mensagem
                        </Button>
                        
                        {!currentDeal?.contacts?.length && (
                          <p className="text-xs text-muted-foreground text-center">
                            Vincule um contato para agendar mensagens
                          </p>
                        )}
                      </div>
                      
                      {/* Scheduled WhatsApp messages list */}
                      {scheduledWhatsAppMessages.length > 0 && (
                        <div className="mt-3 pt-3 border-t space-y-2">
                          <p className="text-xs text-muted-foreground">Mensagens agendadas:</p>
                          {scheduledWhatsAppMessages.slice(0, 3).map((msg) => (
                            <div key={msg.id} className="flex items-center gap-2 text-xs p-2 bg-background rounded">
                              <Send className="h-3 w-3 text-green-600" />
                              <span className="font-medium">
                                {format(parseISO(msg.scheduled_at), "dd/MM HH:mm", { locale: ptBR })}
                              </span>
                              <span className="text-muted-foreground truncate flex-1">
                                {msg.content?.slice(0, 30)}...
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="tasks" className="m-0">
              {/* New task form */}
              <Card className="p-4 mb-4">
                <h4 className="font-medium mb-3 flex items-center gap-2">
                  <Plus className="h-4 w-4" />
                  Nova Tarefa
                </h4>
                <div className="flex gap-2 flex-wrap">
                  <Input
                    placeholder="Título da tarefa"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    className="flex-1 min-w-[200px]"
                  />
                  <Select value={newTaskType} onValueChange={setNewTaskType}>
                    <SelectTrigger className="w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="task">Tarefa</SelectItem>
                      <SelectItem value="call">Ligação</SelectItem>
                      <SelectItem value="email">Email</SelectItem>
                      <SelectItem value="meeting">Reunião</SelectItem>
                      <SelectItem value="follow_up">Follow-up</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    type="datetime-local"
                    value={newTaskDueDate}
                    onChange={(e) => setNewTaskDueDate(e.target.value)}
                    className="w-48"
                  />
                  <Select
                    value={newTaskAssignedTo || currentDeal?.owner_id || "__self"}
                    onValueChange={(v) => setNewTaskAssignedTo(v === "__self" ? "" : v)}
                  >
                    <SelectTrigger className="w-48">
                      <SelectValue placeholder="Responsável" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__self">Eu (criador)</SelectItem>
                      {orgMembers?.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.name}{m.id === currentDeal?.owner_id ? " (dono)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button onClick={handleAddTask} disabled={!newTaskTitle.trim()}>
                    Adicionar
                  </Button>
                </div>
              </Card>

              {/* Task list */}
              <div className="space-y-2">
                {fullDeal?.tasks?.map((task: CRMTask) => (
                  <Card key={task.id} className="p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => {
                            if (task.status === 'pending') {
                              completeTask.mutate(task.id);
                            }
                          }}
                          className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                            task.status === 'completed' 
                              ? 'bg-green-500 border-green-500 text-white' 
                              : 'border-muted-foreground hover:border-primary'
                          }`}
                        >
                          {task.status === 'completed' && <CheckCircle className="h-3 w-3" />}
                        </button>
                        <div>
                          <p className={`text-sm font-medium ${task.status === 'completed' ? 'line-through text-muted-foreground' : ''}`}>
                            {task.title}
                          </p>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <Badge variant="outline" className="text-[10px]">
                              {taskTypeLabels[task.type]}
                            </Badge>
                            {task.due_date && (
                              <span className="flex items-center gap-1">
                                <CalendarIcon className="h-3 w-3" />
                                {format(parseISO(task.due_date), "dd/MM HH:mm")}
                              </span>
                            )}
                            {task.assigned_to_name && (
                              <span className="flex items-center gap-1">
                                <User className="h-3 w-3" />
                                {task.assigned_to_name}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={() => deleteTask.mutate(task.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </Card>
                ))}
                {(!fullDeal?.tasks || fullDeal.tasks.length === 0) && (
                  <p className="text-center text-muted-foreground py-8">
                    Nenhuma tarefa vinculada
                  </p>
                )}
              </div>
            </TabsContent>

            <TabsContent value="contacts" className="m-0">
              {/* Add contact section */}
              <Card className="p-4 mb-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="font-medium flex items-center gap-2">
                    <UserPlus className="h-4 w-4" />
                    Adicionar Contato
                  </h4>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowNewContactForm(!showNewContactForm)}
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    {showNewContactForm ? "Vincular existente" : "Criar novo"}
                  </Button>
                </div>
                
                {showNewContactForm ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        value={newContactName}
                        onChange={(e) => setNewContactName(e.target.value)}
                        placeholder="Nome do contato"
                      />
                      <Input
                        value={newContactPhone}
                        onChange={(e) => setNewContactPhone(e.target.value)}
                        placeholder="Telefone (ex: 11999999999)"
                      />
                    </div>
                    <Button
                      onClick={handleCreateAndLinkContact}
                      disabled={creatingContact || !newContactName.trim() || !newContactPhone.trim()}
                      className="w-full"
                      size="sm"
                    >
                      {creatingContact ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Plus className="h-4 w-4 mr-2" />}
                      Criar e Vincular
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {/* Search agenda contacts */}
                    <Popover open={contactSearchOpen} onOpenChange={setContactSearchOpen}>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full justify-start">
                          <Search className="h-4 w-4 mr-2" />
                          {loadingContacts ? "Carregando..." : "Buscar contato na agenda..."}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[350px] p-0 z-[200]" align="start">
                        <Command>
                          <CommandInput
                            placeholder="Buscar por nome ou telefone..."
                            value={contactSearch}
                            onValueChange={setContactSearch}
                          />
                          <CommandList>
                            <CommandEmpty>Nenhum contato encontrado.</CommandEmpty>
                            <CommandGroup>
                              {agendaContacts
                                .filter((c) => {
                                  const search = contactSearch.toLowerCase();
                                  const name = c.name || c.phone || "";
                                  const phone = c.phone || "";
                                  return (
                                    name.toLowerCase().includes(search) ||
                                    phone.includes(search)
                                  );
                                })
                                .filter((c) => !fullDeal?.contacts?.some((dc: any) => dc.phone === c.phone))
                                .slice(0, 15)
                                .map((contact) => (
                                  <CommandItem
                                    key={contact.id}
                                    value={`${contact.name || ""} ${contact.phone || ""}`}
                                    onSelect={() => {
                                      addContact.mutate({
                                        dealId: deal.id,
                                        contactId: contact.id,
                                        isPrimary: !fullDeal?.contacts?.length,
                                      });
                                      setContactSearchOpen(false);
                                      setContactSearch("");
                                      toast.success("Contato vinculado!");
                                    }}
                                  >
                                    <div className="flex items-center gap-2">
                                      <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center">
                                        <User className="h-4 w-4" />
                                      </div>
                                      <div>
                                        <p className="font-medium">{contact.name || contact.phone}</p>
                                        <p className="text-xs text-muted-foreground">
                                          {contact.phone} {contact.connection_name && `• ${contact.connection_name}`}
                                        </p>
                                      </div>
                                    </div>
                                  </CommandItem>
                                ))}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
                  </div>
                )}
              </Card>

              {/* Contact list */}
              <div className="space-y-2">
                {fullDeal?.contacts?.map((contact: any) => (
                  <Card key={contact.id} className="p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                          <User className="h-5 w-5 text-primary" />
                        </div>
                        <div>
                          <p className="font-medium text-sm">
                            {contact.name}
                            {contact.is_primary && (
                              <Badge variant="secondary" className="ml-2 text-[10px]">Principal</Badge>
                            )}
                          </p>
                          <p className="text-xs text-muted-foreground flex items-center gap-1">
                            <Phone className="h-3 w-3" />
                            {contact.phone}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            onOpenChange(false);
                            navigate(`/chat?phone=${contact.phone}`);
                          }}
                        >
                          <MessageSquare className="h-4 w-4 mr-1" />
                          Chat
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          onClick={() => {
                            removeContact.mutate({ dealId: deal.id, contactId: contact.id });
                            toast.success("Contato removido!");
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
                {(!fullDeal?.contacts || fullDeal.contacts.length === 0) && (
                  <p className="text-center text-muted-foreground py-8">
                    Nenhum contato vinculado. Selecione uma lista e busque contatos acima.
                  </p>
                )}
              </div>
            </TabsContent>

            <TabsContent value="calls" className="m-0">
              <DealCallsSection
                dealId={deal.id}
                contactName={currentDeal?.contacts?.find(c => c.is_primary)?.name || currentDeal?.contacts?.[0]?.name}
                contactPhone={currentDeal?.contacts?.find(c => c.is_primary)?.phone || currentDeal?.contacts?.[0]?.phone}
              />
            </TabsContent>

            <TabsContent value="conversations" className="m-0">
              <DealConversationLinker
                dealId={deal.id}
                contactPhone={currentDeal?.contacts?.find(c => c.is_primary)?.phone || currentDeal?.contacts?.[0]?.phone}
                onLinked={() => queryClient.invalidateQueries({ queryKey: ['crm-deal', deal.id] })}
              />
            </TabsContent>

            <TabsContent value="items" className="m-0">
              <div className="space-y-4">
                <Card className="p-4">
                  <h4 className="font-medium mb-3">Adicionar item do catálogo</h4>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2 md:col-span-2">
                      <Label>Item do catálogo</Label>
                      <Select value={selectedCatalogItemId} onValueChange={setSelectedCatalogItemId}>
                        <SelectTrigger>
                          <SelectValue placeholder="Selecione um item" />
                        </SelectTrigger>
                        <SelectContent>
                          {activeCatalogItems.map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                              {item.name} • {formatCurrency(Number(item.unit_price || 0))}/{item.unit}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>Quantidade</Label>
                      <Input
                        type="number"
                        min="1"
                        value={newItemQuantity}
                        onChange={(e) => setNewItemQuantity(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Preço unitário (R$)</Label>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={newItemPrice}
                        onChange={(e) => setNewItemPrice(e.target.value)}
                        placeholder={selectedCatalogItem ? String(selectedCatalogItem.unit_price) : "0,00"}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Desconto %</Label>
                      <Input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        value={newItemDiscount}
                        onChange={(e) => setNewItemDiscount(e.target.value)}
                      />
                    </div>
                    <div className="flex items-end">
                      <Button onClick={handleAddDealItem} disabled={addItem.isPending} className="w-full">
                        {addItem.isPending ? (
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4 mr-2" />
                        )}
                        Adicionar item
                      </Button>
                    </div>
                  </div>
                </Card>

                <Card className="p-4">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-medium">Itens da negociação</h4>
                    <Badge variant="secondary">Total: {formatCurrency(dealItemsTotal)}</Badge>
                  </div>
                  <div className="space-y-3">
                    {dealItems.map((item) => (
                      <div key={item.id} className="rounded-lg border p-3">
                        {editingItemId === item.id ? (
                          <div className="grid gap-2 md:grid-cols-4">
                            <div className="space-y-1">
                              <Label className="text-xs">Quantidade</Label>
                              <Input
                                type="number"
                                min="1"
                                value={editItemQuantity}
                                onChange={(e) => setEditItemQuantity(e.target.value)}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Preço unitário</Label>
                              <Input
                                type="number"
                                min="0"
                                step="0.01"
                                value={editItemPrice}
                                onChange={(e) => setEditItemPrice(e.target.value)}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Desconto %</Label>
                              <Input
                                type="number"
                                min="0"
                                max="100"
                                step="0.01"
                                value={editItemDiscount}
                                onChange={(e) => setEditItemDiscount(e.target.value)}
                              />
                            </div>
                            <div className="flex items-end gap-2">
                              <Button size="sm" onClick={() => handleSaveEditItem(item.id)} disabled={updateItem.isPending}>
                                <Save className="h-4 w-4" />
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => setEditingItemId(null)}>
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="font-medium text-sm">{item.name}</p>
                              <p className="text-xs text-muted-foreground">
                                {item.quantity} {item.unit} × {formatCurrency(Number(item.unit_price || 0))}
                                {Number(item.discount_percent || 0) > 0 && ` • desconto ${item.discount_percent}%`}
                              </p>
                              <p className="text-sm font-medium mt-1">{formatCurrency(calculateDealItemTotal(item))}</p>
                            </div>
                            <div className="flex gap-1">
                              <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => handleStartEditItem(item)}>
                                <Edit2 className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                onClick={() => removeItem.mutate(item.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                    {dealItems.length === 0 && (
                      <p className="text-center text-muted-foreground py-8">
                        Nenhum item adicionado a esta negociação
                      </p>
                    )}
                  </div>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="proposals" className="m-0">
              <ProposalEditorDialog
                dealId={deal.id}
                proposal={editingProposal}
                open={!!editingProposal}
                onOpenChange={(value) => !value && setEditingProposal(null)}
                dealTitle={currentDeal?.title}
                companyName={currentDeal?.company_name}
              />
              <div className="space-y-4">
                <Card className="p-4">
                  <h4 className="font-medium mb-3 flex items-center gap-2">
                    <FileText className="h-4 w-4" />
                    Criar proposta a partir dos itens
                  </h4>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2 md:col-span-2">
                      <Label>Título</Label>
                      <Input
                        value={proposalTitle}
                        onChange={(e) => setProposalTitle(e.target.value)}
                        placeholder={`Proposta - ${currentDeal?.title || "Negociação"}`}
                      />
                    </div>
                    <div className="space-y-2 md:col-span-2">
                      <Label>Empresa do cliente</Label>
                      <Popover open={proposalCompanySearchOpen} onOpenChange={setProposalCompanySearchOpen}>
                        <PopoverTrigger asChild>
                          <Button variant="outline" className="w-full justify-start">
                            <Search className="h-3 w-3 mr-2" />
                            {proposalCustomerName || currentDeal?.company_name || "Buscar empresa cadastrada"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[300px] p-0" align="start">
                          <Command>
                            <CommandInput
                              placeholder="Buscar empresa pelo nome ou CNPJ..."
                              value={proposalCompanySearch}
                              onValueChange={setProposalCompanySearch}
                            />
                            <CommandList>
                              <CommandEmpty>Nenhuma empresa encontrada.</CommandEmpty>
                              <CommandGroup>
                                {proposalCompanies?.slice(0, 10).map((company) => (
                                  <CommandItem
                                    key={company.id}
                                    value={company.name}
                                    onSelect={() => {
                                      setProposalCustomerName(company.name);
                                      if (currentDeal?.company_id !== company.id) {
                                        updateDeal.mutate({ id: deal.id, company_id: company.id } as any);
                                      }
                                      setProposalCompanySearchOpen(false);
                                      setProposalCompanySearch("");
                                      toast.success(`Empresa vinculada: ${company.name}`);
                                    }}
                                  >
                                    <Building2 className="h-4 w-4 mr-2" />
                                    <div>
                                      <p className="font-medium">{company.name}</p>
                                      {company.cnpj && (
                                        <p className="text-xs text-muted-foreground">{company.cnpj}</p>
                                      )}
                                    </div>
                                  </CommandItem>
                                ))}
                              </CommandGroup>
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>
                      <Input
                        value={proposalCustomerName}
                        onChange={(e) => setProposalCustomerName(e.target.value)}
                        placeholder={currentDeal?.contacts?.[0]?.name || currentDeal?.company_name || "Nome exibido na proposta"}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Nome do contato</Label>
                      <Input
                        value={proposalContactName}
                        onChange={(e) => setProposalContactName(e.target.value)}
                        placeholder="Nome de quem vai receber a proposta"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Documento / CNPJ</Label>
                      <Input
                        value={proposalCustomerDocument}
                        onChange={(e) => setProposalCustomerDocument(e.target.value)}
                        placeholder="CNPJ ou CPF"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>E-mail</Label>
                      <Input
                        type="email"
                        value={proposalCustomerEmail}
                        onChange={(e) => setProposalCustomerEmail(e.target.value)}
                        placeholder="email@empresa.com"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Telefone / WhatsApp</Label>
                      <Input
                        value={proposalCustomerPhone}
                        onChange={(e) => setProposalCustomerPhone(e.target.value)}
                        placeholder="(00) 00000-0000"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Desconto geral %</Label>
                      <Input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        value={proposalDiscount}
                        onChange={(e) => setProposalDiscount(e.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Validade (dias)</Label>
                      <Input
                        type="number"
                        min="1"
                        value={proposalValidity}
                        onChange={(e) => setProposalValidity(e.target.value)}
                      />
                    </div>
                  </div>
                  <Button onClick={handleCreateProposal} disabled={createProposal.isPending || dealItems.length === 0} className="mt-3 w-full">
                    {createProposal.isPending ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4 mr-2" />
                    )}
                    Criar proposta
                  </Button>
                  {dealItems.length === 0 && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Adicione itens na aba Itens antes de criar uma proposta.
                    </p>
                  )}
                </Card>

                <div className="space-y-3">
                  {dealProposals.map((proposal) => (
                    <Card key={proposal.id} className="p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <button className="font-medium hover:underline" onClick={() => setEditingProposal(proposal)}>{proposal.title}</button>
                          <p className="text-xs text-muted-foreground">
                            {proposal.number} • Total {formatCurrency(Number(proposal.total || 0))}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {proposal.opened_count ? `Aberta ${proposal.opened_count}x em ${new Date(proposal.opened_at!).toLocaleString('pt-BR')}` : 'Ainda não aberta'}
                            {proposal.status === 'approved' && ' • Aceita'}
                            {proposal.status === 'rejected' && ' • Recusada'}
                          </p>
                        </div>
                        <Badge variant={proposal.status === "approved" ? "default" : proposal.status === "rejected" ? "destructive" : "secondary"}>
                          {proposalStatusLabels[proposal.status]}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-2 mt-3">
                        <Button size="sm" variant="outline" onClick={() => handleDownloadProposalPdf(proposal)} disabled={generatingPdfId === proposal.id}>
                          {generatingPdfId === proposal.id ? (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          ) : (
                            <FileText className="h-4 w-4 mr-2" />
                          )}
                          PDF
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => handleCopyProposalLink(proposal)}>
                          Copiar link público
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setEditingProposal(proposal)}>
                          <FileSignature className="h-4 w-4 mr-2" /> Editar proposta
                        </Button>
                        {proposal.requires_signature && (
                          <Badge variant="outline">Assinatura digital {proposal.signed_at ? 'coletada' : 'obrigatória'}</Badge>
                        )}
                      </div>
                    </Card>
                  ))}
                  {dealProposals.length === 0 && (
                    <p className="text-center text-muted-foreground py-8">
                      Nenhuma proposta criada para esta negociação
                    </p>
                  )}
                </div>
              </div>
            </TabsContent>

            <TabsContent value="attachments" className="m-0">
              <Card className="p-4 mb-4">
                <h4 className="font-medium mb-3 flex items-center gap-2">
                  <Upload className="h-4 w-4" />
                  Anexar Arquivo
                </h4>
                <input
                  ref={fileInputRef}
                  type="file"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <Button
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading}
                  className="w-full"
                >
                  {isUploading ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Carregando...
                    </>
                  ) : (
                    <>
                      <Paperclip className="h-4 w-4 mr-2" />
                      Selecionar arquivo
                    </>
                  )}
                </Button>
              </Card>

              <div className="space-y-2">
                {(fullDeal?.attachments || []).map((attachment: any) => (
                  <Card key={attachment.id} className="p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center">
                          {getFileIcon(attachment.mimetype)}
                        </div>
                        <div>
                          <a
                            href={attachment.url.startsWith('http') ? attachment.url : `${import.meta.env.VITE_API_URL || ''}${attachment.url.startsWith('/api') ? '' : '/api'}${attachment.url.startsWith('/uploads') ? '/api' + attachment.url : attachment.url}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-sm hover:underline"
                          >
                            {attachment.name}
                          </a>
                          <p className="text-xs text-muted-foreground">
                            {formatFileSize(attachment.size)} • {format(parseISO(attachment.created_at), "dd/MM/yyyy HH:mm")}
                          </p>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={() => handleRemoveAttachment(attachment.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </Card>
                ))}
                {(!fullDeal?.attachments || fullDeal.attachments.length === 0) && (
                  <p className="text-center text-muted-foreground py-8">
                    Nenhum arquivo anexado
                  </p>
                )}
              </div>
            </TabsContent>

            {/* Projects Tab */}
            {projectsEnabled && (
              <TabsContent value="projects" className="m-0">
                <div className="space-y-4">
                  {/* New project form */}
                  {showNewProject && (
                    <Card className="p-4 space-y-3">
                      <h4 className="font-medium">Solicitar Projeto</h4>
                      <div>
                        <Label>Título</Label>
                        <Input
                          value={newProjectTitle}
                          onChange={(e) => setNewProjectTitle(e.target.value)}
                          placeholder="Ex: Projeto de reforma..."
                        />
                      </div>
                      <div>
                        <Label>Descrição da solicitação</Label>
                        <Textarea
                          value={newProjectDescription}
                          onChange={(e) => setNewProjectDescription(e.target.value)}
                          placeholder="Descreva o que precisa..."
                          rows={3}
                        />
                      </div>
                      {projectTemplates && projectTemplates.length > 0 && (
                        <div>
                          <Label>Template (opcional)</Label>
                          <Select value={newProjectTemplateId} onValueChange={setNewProjectTemplateId}>
                            <SelectTrigger>
                              <SelectValue placeholder="Sem template" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">Sem template</SelectItem>
                              {projectTemplates.map(t => (
                                <SelectItem key={t.id} value={t.id}>{t.name} ({t.task_count} tarefas)</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() => {
                            if (!newProjectTitle.trim()) { toast.error("Informe o título"); return; }
                            createProject.mutate({
                              title: newProjectTitle,
                              description: newProjectDescription,
                              deal_id: deal?.id,
                              template_id: newProjectTemplateId && newProjectTemplateId !== "none" ? newProjectTemplateId : undefined,
                            }, {
                              onSuccess: () => {
                                setShowNewProject(false);
                                setNewProjectTitle("");
                                setNewProjectDescription("");
                                setNewProjectTemplateId("");
                              }
                            });
                          }}
                          disabled={createProject.isPending}
                        >
                          {createProject.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Plus className="h-4 w-4 mr-2" />}
                          Criar Projeto
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setShowNewProject(false)}>Cancelar</Button>
                      </div>
                    </Card>
                  )}

                  {!showNewProject && (
                    <Button variant="outline" size="sm" onClick={() => setShowNewProject(true)}>
                      <Plus className="h-4 w-4 mr-2" />
                      Solicitar Projeto
                    </Button>
                  )}

                  {/* Project list */}
                  {dealProjects && dealProjects.length > 0 ? (
                    <div className="space-y-3">
                      {dealProjects.map((project: Project) => (
                        <DealProjectCard key={project.id} project={project} />
                      ))}
                    </div>
                  ) : !showNewProject && (
                    <p className="text-center text-muted-foreground py-8">Nenhum projeto vinculado</p>
                  )}
                </div>
              </TabsContent>
            )}

            {docSignaturesEnabled && (
              <TabsContent value="documents" className="m-0">
                <div className="space-y-4">
                  <div className="flex justify-end">
                    <Button size="sm" onClick={() => setShowSignatureDialog(true)} className="gap-2">
                      <FileSignature className="h-4 w-4" />
                      Solicitar Assinatura
                    </Button>
                  </div>
                  {loadingDocuments ? (
                    <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                  ) : dealDocuments.length > 0 ? (
                    <div className="space-y-3">
                      {dealDocuments.map((doc) => {
                        const statusMap: Record<string, { label: string; className: string }> = {
                          draft: { label: 'Rascunho', className: 'bg-muted text-muted-foreground' },
                          pending: { label: 'Aguardando', className: 'bg-primary/10 text-primary' },
                          completed: { label: 'Concluído', className: 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400' },
                          cancelled: { label: 'Cancelado', className: 'bg-destructive/10 text-destructive' },
                        };
                        const status = statusMap[doc.status] || statusMap.draft;
                        return (
                          <Card key={doc.id} className="p-4">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-3 min-w-0">
                                <FileSignature className="h-5 w-5 text-primary mt-0.5 flex-shrink-0" />
                                <div className="min-w-0">
                                  <p className="font-medium truncate">{doc.title}</p>
                                  <p className="text-xs text-muted-foreground">
                                    {format(parseISO(doc.created_at), "dd/MM/yyyy HH:mm", { locale: ptBR })}
                                    {doc.signers_count > 0 && ` • ${doc.signed_count}/${doc.signers_count} assinaturas`}
                                  </p>
                                </div>
                              </div>
                              <Badge variant="outline" className={cn("text-xs flex-shrink-0", status.className)}>
                                {status.label}
                              </Badge>
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-center text-muted-foreground py-8">Nenhum documento vinculado a esta negociação</p>
                  )}
                </div>
              </TabsContent>
            )}

            <TabsContent value="history" className="m-0">
              <div className="space-y-4">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-medium flex items-center gap-2">
                    <ClipboardList className="h-4 w-4" />
                    Auditoria de Movimentação
                  </h4>
                </div>
                <div className="flex gap-2 mb-4">
                  <Input 
                    placeholder="Adicionar nota de auditoria..." 
                    value={historyNotes}
                    onChange={(e) => setHistoryNotes(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleAddHistoryNote();
                      }
                    }}
                    disabled={isAddingNote}
                  />
                  <Button 
                    size="sm" 
                    onClick={handleAddHistoryNote}
                    disabled={isAddingNote || !historyNotes.trim()}
                  >
                    {isAddingNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 mr-2" />}
                    Mais
                  </Button>
                </div>

                <div className="space-y-3">
                  {fullDeal?.history?.map((item: any) => (
                    <div key={item.id} className="flex gap-3 text-sm border-b border-muted/30 pb-3 last:border-0">
                      <div className="w-2 h-2 rounded-full bg-primary mt-2 shrink-0" />
                      <div className="flex-1">
                        <div className="flex justify-between items-start">
                          <p className="font-medium text-xs text-muted-foreground uppercase tracking-wider">
                            {item.user_name || "Sistema"}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {format(parseISO(item.created_at), "dd/MM/yyyy HH:mm", { locale: ptBR })}
                          </p>
                        </div>
                        <p className="mt-1">
                          {item.action === 'created' && "criou a negociação"}
                          {item.action === 'stage_changed' && `moveu de "${item.from_value}" para "${item.to_value}"`}
                          {item.action === 'value_changed' && `alterou o valor de ${item.from_value} para ${item.to_value}`}
                          {item.action === 'status_changed' && `alterou o status de "${item.from_value}" para "${item.to_value}"`}
                          {item.action === 'owner_changed' && `alterou o responsável de "${item.from_value}" para "${item.to_value}"`}
                          {item.action === 'description_changed' && "atualizou a descrição"}
                          {item.action === 'title_changed' && `alterou o título para "${item.to_value}"`}
                          {item.action === 'company_changed' && `alterou a empresa para "${item.to_value}"`}
                          {item.action === 'task_created' && `agendou a tarefa: "${item.to_value}"`}
                          {item.action === 'task_completed' && `concluiu a tarefa: "${item.to_value}"`}
                          {item.action === 'task_deleted' && `removeu a tarefa: "${item.from_value}"`}
                          {item.action === 'contact_added' && `vinculou o contato: "${item.to_value}"`}
                          {item.action === 'contact_removed' && `desvinculou o contato: "${item.from_value}"`}
                          {item.action === 'appointment_scheduled' && `agendou compromisso: "${item.to_value}"`}
                          {item.action === 'whatsapp_scheduled' && `agendou WhatsApp: "${item.to_value}"`}
                          {item.action === 'note' && "adicionou uma nota"}
                          {item.action === 'automation_copied' && `copiou o card para "${item.to_value}" (automação)`}
                          {!['automation_copied', 'created', 'stage_changed', 'value_changed', 'status_changed', 'owner_changed', 'description_changed', 'title_changed', 'company_changed', 'task_created', 'task_completed', 'task_deleted', 'contact_added', 'contact_removed', 'appointment_scheduled', 'whatsapp_scheduled', 'note'].includes(item.action) && item.action}
                        </p>
                        {item.notes && (
                          <div className="bg-muted/50 p-2 rounded mt-2 text-sm whitespace-pre-wrap border-l-2 border-primary/30">
                            {item.notes}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                  {(!fullDeal?.history || fullDeal.history.length === 0) && (
                    <p className="text-center text-muted-foreground py-8">
                      Nenhum histórico disponível
                    </p>
                  )}
                </div>
              </div>
            </TabsContent>
          </ScrollArea>
        </Tabs>
      </DialogContent>
    </Dialog>

    <CompanyDialog
      company={null}
      open={newCompanyDialogOpen}
      onOpenChange={(open) => {
        setNewCompanyDialogOpen(open);
        if (!open) {
          setCompanySearch("");
        }
      }}
    />

    <SendEmailDialog
      open={showEmailDialog}
      onOpenChange={setShowEmailDialog}
      toName={currentDeal?.contacts?.[0]?.name || ""}
      contextType="deal"
      contextId={deal?.id}
      variables={{
        nome: currentDeal?.contacts?.[0]?.name || "",
        telefone: currentDeal?.contacts?.[0]?.phone || "",
        empresa: currentDeal?.company_name || "",
        deal_title: currentDeal?.title || "",
        valor: currentDeal?.value ? formatCurrency(currentDeal.value) : "",
        etapa: currentDeal?.stage_name || "",
      }}
    />

    {/* Enroll in Sequence Dialog */}
    <EnrollSequenceDialog
      open={showSequenceDialog}
      onOpenChange={setShowSequenceDialog}
      contactPhone={currentDeal?.contacts?.[0]?.phone}
      contactName={currentDeal?.contacts?.[0]?.name}
      dealId={deal?.id}
    />

    <RequestSignatureDialog
      open={showSignatureDialog}
      onOpenChange={(v) => {
        setShowSignatureDialog(v);
        if (!v && deal?.id) {
          listDocumentsByDeal(deal.id).then(setDealDocuments);
        }
      }}
      contactName={currentDeal?.contacts?.[0]?.name || undefined}
      contactPhone={currentDeal?.contacts?.[0]?.phone || undefined}
      dealId={deal?.id}
    />

    {/* Convert Deal to Brand/Contract */}
    <Dialog open={showConvertBrand} onOpenChange={setShowConvertBrand}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingBag className="h-5 w-5 text-primary" />
            Converter em Marca
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <Button variant={convertMode === 'new' ? 'default' : 'outline'} size="sm" onClick={() => setConvertMode('new')}>
              Criar Nova Marca
            </Button>
            <Button variant={convertMode === 'existing' ? 'default' : 'outline'} size="sm" onClick={() => setConvertMode('existing')}>
              Vincular Existente
            </Button>
          </div>

          {convertMode === 'new' ? (
            <div className="space-y-2">
              <Label>Nome da Marca</Label>
              <Input value={convertBrandName} onChange={e => setConvertBrandName(e.target.value)} />
            </div>
          ) : (
            <div className="space-y-2">
              <Label>Selecionar Marca</Label>
              <Select value={convertBrandId} onValueChange={setConvertBrandId}>
                <SelectTrigger><SelectValue placeholder="Selecione..." /></SelectTrigger>
                <SelectContent>
                  {existingBrands.map((b: any) => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setShowConvertBrand(false)}>Cancelar</Button>
          <Button
            disabled={convertDealToContract.isPending || (convertMode === 'new' ? !convertBrandName : !convertBrandId)}
            onClick={async () => {
              try {
                const payload: any = {
                  deal_id: deal?.id,
                  contract_data: {
                    title: `Contrato ${convertMode === 'new' ? convertBrandName : existingBrands.find((b: any) => b.id === convertBrandId)?.name || ''}`,
                    contract_value: currentDeal?.value,
                  },
                };
                if (convertMode === 'new') {
                  payload.create_brand = true;
                  payload.brand_data = {
                    name: convertBrandName,
                    razao_social: currentDeal?.company_name,
                    email: (currentDeal?.contacts?.[0] as any)?.email,
                    phone: currentDeal?.contacts?.[0]?.phone,
                    responsible: currentDeal?.contacts?.[0]?.name,
                  };
                } else {
                  payload.brand_id = convertBrandId;
                }
                await convertDealToContract.mutateAsync(payload);
                toast.success('Marca e contrato criados com sucesso!');
                setShowConvertBrand(false);
              } catch (e: any) { toast.error(e.message); }
            }}
          >
            {convertDealToContract.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            Converter
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <LossReasonDialog
      open={lossDialogOpen}
      onOpenChange={setLossDialogOpen}
      onConfirm={handleConfirmLoss}
      dealTitle={currentDeal?.title || "Negociação"}
    />
    </>
  );
}
