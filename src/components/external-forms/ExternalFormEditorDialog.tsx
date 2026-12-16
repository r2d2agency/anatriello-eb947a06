import { useState, useEffect } from "react";
import { FileUploadInput } from "@/components/ui/file-upload-input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { useCRMFunnel } from "@/hooks/use-crm";
import {
  GripVertical,
  Loader2,
  Plus,
  Save,
  Trash2,
  Palette,
  FileText,
  Settings,
  MessageSquare,
} from "lucide-react";
import { useExternalForms, ExternalForm, FormField } from "@/hooks/use-external-forms";
import { useFlows } from "@/hooks/use-flows";
import { useConnectionStatus } from "@/hooks/use-connection-status";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api";

interface ExternalFormEditorDialogProps {
  open: boolean;
  onClose: () => void;
  form?: ExternalForm | null;
}

interface OrgMemberOption {
  user_id: string;
  name: string;
  email: string;
  role: string;
}

interface FunnelOption {
  id: string;
  name: string;
  color?: string;
}

const FIELD_TYPES = [
  { value: "text", label: "Texto" },
  { value: "phone", label: "Telefone" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "E-mail" },
  { value: "cpf", label: "CPF" },
  { value: "cnpj", label: "CNPJ" },
  { value: "textarea", label: "Texto longo" },
  { value: "select", label: "Seleção" },
];

const DEFAULT_FIELDS: FormField[] = [
  { field_key: "name", field_label: "Qual é o seu nome?", field_type: "text", is_required: true },
  { field_key: "phone", field_label: "Seu telefone com DDD", field_type: "phone", is_required: true, placeholder: "(11) 99999-9999" },
  { field_key: "city", field_label: "Em qual cidade você está?", field_type: "text", is_required: false },
  { field_key: "state", field_label: "E o estado?", field_type: "text", is_required: false },
];

export function ExternalFormEditorDialog({
  open,
  onClose,
  form,
}: ExternalFormEditorDialogProps) {
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("fields");
  
  const [formData, setFormData] = useState({
    name: "",
    description: "",
    logo_url: "",
    logo_size: 48,
    primary_color: "#6366f1",
    background_color: "#ffffff",
    text_color: "#1f2937",
    button_text: "Enviar",
    button_text_color: "#ffffff",
    field_background_color: "#ffffff",
    field_border_color: "#d1d5db",
    field_text_color: "#111827",
    label_color: "#1f2937",
    welcome_message: "Olá! Vamos começar?",
    thank_you_message: "Obrigado pelo contato! Em breve entraremos em contato.",
    redirect_url: "",
    trigger_flow_id: "",
    connection_id: "",
    lead_target: "prospect" as "prospect" | "crm",
    crm_funnel_id: "",
    crm_stage_id: "",
    owner_user_id: "",
    use_round_robin: false,
    round_robin_user_ids: [] as string[],
    round_robin_user_flows: {} as Record<string, string>,
    display_mode: "typeform" as "chat" | "typeform" | "standard",
    transition_type: "slide-right" as "slide-right" | "slide-left",
    redirect_delay_seconds: 3,
    fb_pixel_id: "",
    google_ads_conversion_id: "",
    google_ads_conversion_label: "",
    deal_title_template: "",
  });

  const [fields, setFields] = useState<FormField[]>(DEFAULT_FIELDS);

  const { createForm, updateForm, getForm } = useExternalForms();
  const { getFlows } = useFlows();
  const { connections } = useConnectionStatus({ autoStart: true });
  const [flows, setFlows] = useState<Array<{ id: string; name: string }>>([]);
  const [funnels, setFunnels] = useState<FunnelOption[]>([]);
  const [members, setMembers] = useState<OrgMemberOption[]>([]);
  const { data: crmFunnel, isLoading: loadingStages } = useCRMFunnel(formData.crm_funnel_id || null);
  const funnelStages = (crmFunnel?.stages || []).filter((s) => s.id);
  const ownerMode = formData.use_round_robin ? "round_robin" : formData.owner_user_id ? "fixed" : "creator";

  useEffect(() => {
    if (open) {
      loadFlows();
      loadFunnels();
      loadMembers();
      if (form) {
        loadFormDetails();
      } else {
        resetForm();
      }
    }
  }, [open, form?.id, user?.organization_id]);

  const loadFlows = async () => {
    const result = await getFlows();
    setFlows(result.filter((f) => f.is_active));
  };

  const loadFunnels = async () => {
    if (!user?.organization_id) return;
    try {
      const result = await api<FunnelOption[]>("/api/crm/funnels");
      setFunnels(result || []);
    } catch (error) {
      console.error("Error loading funnels:", error);
      setFunnels([]);
    }
  };

  const loadMembers = async () => {
    if (!user?.organization_id) return;
    try {
      const result = await api<OrgMemberOption[]>(`/api/organizations/${user.organization_id}/members`);
      setMembers((result || []).filter((member) => ["owner", "admin", "manager", "agent"].includes(member.role)));
    } catch (error) {
      console.error("Error loading organization members:", error);
      setMembers([]);
    }
  };

  const loadFormDetails = async () => {
    if (!form?.id) return;
    
    const fullForm = await getForm(form.id);
    if (fullForm) {
      setFormData({
        name: fullForm.name || "",
        description: fullForm.description || "",
        logo_url: fullForm.logo_url || "",
        logo_size: fullForm.logo_size || 48,
        primary_color: fullForm.primary_color || "#6366f1",
        background_color: fullForm.background_color || "#ffffff",
        text_color: fullForm.text_color || "#1f2937",
        button_text: fullForm.button_text || "Enviar",
        button_text_color: fullForm.button_text_color || "#ffffff",
        field_background_color: fullForm.field_background_color || "#ffffff",
        field_border_color: fullForm.field_border_color || "#d1d5db",
        field_text_color: fullForm.field_text_color || "#111827",
        label_color: fullForm.label_color || fullForm.text_color || "#1f2937",
        welcome_message: fullForm.welcome_message || "Olá! Vamos começar?",
        thank_you_message: fullForm.thank_you_message || "Obrigado pelo contato!",
        redirect_url: fullForm.redirect_url || "",
        trigger_flow_id: fullForm.trigger_flow_id || "",
        connection_id: fullForm.connection_id || "",
        lead_target: fullForm.lead_target || "prospect",
        crm_funnel_id: fullForm.crm_funnel_id || "",
        crm_stage_id: fullForm.crm_stage_id || "",
        owner_user_id: fullForm.owner_user_id || "",
        use_round_robin: !!fullForm.use_round_robin,
        round_robin_user_ids: fullForm.round_robin_user_ids || [],
        round_robin_user_flows: fullForm.round_robin_user_flows || {},
        display_mode: (fullForm.display_mode as "chat" | "typeform" | "standard") || "typeform",
        transition_type: (fullForm.transition_type as "slide-right" | "slide-left") || "slide-right",
        redirect_delay_seconds: fullForm.redirect_delay_seconds ?? 3,
        fb_pixel_id: fullForm.fb_pixel_id || "",
        google_ads_conversion_id: fullForm.google_ads_conversion_id || "",
        google_ads_conversion_label: fullForm.google_ads_conversion_label || "",
        deal_title_template: fullForm.deal_title_template || "",
      });
      setFields(fullForm.fields || DEFAULT_FIELDS);
    }
  };

  const resetForm = () => {
    setFormData({
      name: "",
      description: "",
      logo_url: "",
      logo_size: 48,
      primary_color: "#6366f1",
      background_color: "#ffffff",
      text_color: "#1f2937",
      button_text: "Enviar",
      button_text_color: "#ffffff",
      field_background_color: "#ffffff",
      field_border_color: "#d1d5db",
      field_text_color: "#111827",
      label_color: "#1f2937",
      welcome_message: "Olá! Vamos começar?",
      thank_you_message: "Obrigado pelo contato! Em breve entraremos em contato.",
      redirect_url: "",
      trigger_flow_id: "",
      connection_id: "",
      lead_target: "prospect",
      crm_funnel_id: "",
      crm_stage_id: "",
      owner_user_id: "",
      use_round_robin: false,
      round_robin_user_ids: [],
      round_robin_user_flows: {},
      display_mode: "typeform",
      transition_type: "slide-right",
      redirect_delay_seconds: 3,
      fb_pixel_id: "",
      google_ads_conversion_id: "",
      google_ads_conversion_label: "",
      deal_title_template: "",
    });
    setFields(DEFAULT_FIELDS);
    setActiveTab("fields");
  };

  const handleSave = async () => {
    if (!formData.name.trim()) {
      toast.error("Nome é obrigatório");
      return;
    }

    if (fields.length === 0) {
      toast.error("Adicione pelo menos um campo");
      return;
    }

    if (formData.lead_target === "crm" && !formData.crm_funnel_id) {
      toast.error("Selecione um funil do CRM para enviar os leads");
      return;
    }

    if (formData.lead_target === "crm" && ownerMode === "fixed" && members.length > 0 && !members.some((m) => m.user_id === formData.owner_user_id)) {
      toast.error("O responsável escolhido não está mais na organização. Escolha outro.");
      return;
    }

    if (formData.lead_target === "crm" && formData.use_round_robin && formData.round_robin_user_ids.length === 0) {
      toast.error("Selecione ao menos um vendedor para o round robin");
      return;
    }

    setLoading(true);
    
    try {
      const payload = {
        ...formData,
        display_mode: formData.display_mode, // Explicitly ensure it's included
        trigger_flow_id: formData.trigger_flow_id || undefined,
        connection_id: formData.connection_id || undefined,
        crm_funnel_id: formData.crm_funnel_id || undefined,
        crm_stage_id: formData.lead_target === "crm" ? formData.crm_stage_id || null : null,
        owner_user_id: !formData.use_round_robin ? formData.owner_user_id || null : null,
        fields: fields.map((f, idx) => ({ ...f, position: idx })),
      };

      if (form?.id) {
        await updateForm.mutateAsync({ id: form.id, ...payload });
      } else {
        await createForm.mutateAsync(payload);
      }
      
      onClose();
    } catch (err) {
      // Error toast handled by hook
    }
    
    setLoading(false);
  };

  const addField = () => {
    const key = `field_${Date.now()}`;
    setFields([
      ...fields,
      {
        field_key: key,
        field_label: "Nova pergunta",
        field_type: "text",
        is_required: false,
      },
    ]);
  };

  const updateField = (index: number, updates: Partial<FormField>) => {
    setFields(fields.map((f, i) => (i === index ? { ...f, ...updates } : f)));
  };

  const removeField = (index: number) => {
    setFields(fields.filter((_, i) => i !== index));
  };

  const moveField = (from: number, to: number) => {
    const newFields = [...fields];
    const [removed] = newFields.splice(from, 1);
    newFields.splice(to, 0, removed);
    setFields(newFields);
  };

  const toggleRoundRobinUser = (userId: string) => {
    setFormData((prev) => {
      const isRemoving = prev.round_robin_user_ids.includes(userId);
      const nextFlows = { ...prev.round_robin_user_flows };
      if (isRemoving) delete nextFlows[userId];
      return {
        ...prev,
        round_robin_user_ids: isRemoving
          ? prev.round_robin_user_ids.filter((id) => id !== userId)
          : [...prev.round_robin_user_ids, userId],
        round_robin_user_flows: nextFlows,
      };
    });
  };

  const setRoundRobinUserFlow = (userId: string, flowId: string) => {
    setFormData((prev) => {
      const nextFlows = { ...prev.round_robin_user_flows };
      if (flowId) {
        nextFlows[userId] = flowId;
      } else {
        delete nextFlows[userId];
      }
      return { ...prev, round_robin_user_flows: nextFlows };
    });
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col">
        <DialogHeader className="flex-shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-primary" />
            {form ? "Editar Formulário" : "Novo Formulário"}
          </DialogTitle>
        </DialogHeader>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col min-h-0">
          <TabsList className="grid w-full grid-cols-4 flex-shrink-0">
            <TabsTrigger value="fields" className="gap-1 text-xs sm:text-sm px-2">
              <MessageSquare className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Campos</span>
            </TabsTrigger>
            <TabsTrigger value="style" className="gap-1 text-xs sm:text-sm px-2">
              <Palette className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Estilo</span>
            </TabsTrigger>
            <TabsTrigger value="messages" className="gap-1 text-xs sm:text-sm px-2">
              <FileText className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Mensagens</span>
            </TabsTrigger>
            <TabsTrigger value="actions" className="gap-1 text-xs sm:text-sm px-2">
              <Settings className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Ações</span>
            </TabsTrigger>
          </TabsList>

          {/* FIELDS TAB */}
          <TabsContent value="fields" className="mt-4 flex-1 min-h-0">
            <ScrollArea className="h-[calc(90vh-280px)] min-h-[250px]">
              <div className="pr-4 space-y-4">
                <div className="grid gap-4">
                  <div className="grid gap-2">
                    <Label>Nome do Formulário *</Label>
                    <Input
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      placeholder="Ex: Captura de Leads - Black Friday"
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>Descrição (opcional)</Label>
                    <Input
                      value={formData.description}
                      onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                      placeholder="Descrição interna do formulário"
                    />
                  </div>
                </div>

                <div className="border-t pt-4">
                  <div className="flex items-center justify-between mb-3">
                    <Label className="text-base">Perguntas do Formulário</Label>
                    <Button variant="outline" size="sm" onClick={addField}>
                      <Plus className="h-4 w-4 mr-1" />
                      Adicionar Campo
                    </Button>
                  </div>

                  <div className="space-y-3">
                    {fields.map((field, index) => (
                      <Card key={field.id || index} className="relative">
                        <CardContent className="p-4">
                          <div className="flex items-start gap-3">
                            <div className="flex flex-col gap-1 mt-2">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                disabled={index === 0}
                                onClick={() => moveField(index, index - 1)}
                              >
                                <span className="text-xs">↑</span>
                              </Button>
                              <GripVertical className="h-4 w-4 text-muted-foreground" />
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                disabled={index === fields.length - 1}
                                onClick={() => moveField(index, index + 1)}
                              >
                                <span className="text-xs">↓</span>
                              </Button>
                            </div>

                            <div className="flex-1 grid gap-3">
                              <div className="grid sm:grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <Label className="text-xs">Pergunta</Label>
                                  <Input
                                    value={field.field_label}
                                    onChange={(e) => updateField(index, { field_label: e.target.value })}
                                    placeholder="Digite a pergunta..."
                                  />
                                </div>
                                <div className="space-y-1">
                                  <Label className="text-xs">Tipo</Label>
                                  <Select
                                    value={field.field_type}
                                    onValueChange={(value) => updateField(index, { field_type: value as FormField["field_type"] })}
                                  >
                                    <SelectTrigger>
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {FIELD_TYPES.map((type) => (
                                        <SelectItem key={type.value} value={type.value}>
                                          {type.label}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                              </div>

                              <div className="grid sm:grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <Label className="text-xs">Placeholder (opcional)</Label>
                                  <Input
                                    value={field.placeholder || ""}
                                    onChange={(e) => updateField(index, { placeholder: e.target.value })}
                                    placeholder="Ex: Digite aqui..."
                                  />
                                </div>
                                <div className="flex items-center gap-4 pt-5">
                                  <div className="flex items-center gap-2">
                                    <Switch
                                      checked={field.is_required}
                                      onCheckedChange={(checked) => updateField(index, { is_required: checked })}
                                    />
                                    <Label className="text-xs">Obrigatório</Label>
                                  </div>
                                  <Badge variant="outline" className="text-xs">
                                    {field.field_key}
                                  </Badge>
                                </div>
                              </div>

                              {field.field_type === "select" && (
                                <div className="space-y-1">
                                  <Label className="text-xs">Opções (uma por linha)</Label>
                                  <Textarea
                                    value={(field.options || []).join("\n")}
                                    onChange={(e) =>
                                      updateField(index, {
                                        options: e.target.value.split("\n"),
                                      })
                                    }
                                    onBlur={(e) =>
                                      updateField(index, {
                                        options: e.target.value
                                          .split("\n")
                                          .map((s) => s.trim())
                                          .filter(Boolean),
                                      })
                                    }
                                    placeholder="Opção 1&#10;Opção 2&#10;Opção 3"
                                    className="min-h-[80px]"
                                  />
                                </div>
                              )}
                            </div>

                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-destructive hover:text-destructive"
                              onClick={() => removeField(index)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>
              </div>
            </ScrollArea>
          </TabsContent>

          {/* STYLE TAB */}
          <TabsContent value="style" className="mt-4 flex-1 min-h-0">
            <ScrollArea className="h-[calc(90vh-280px)] min-h-[250px]">
              <div className="pr-4 space-y-4">
                <div className="grid gap-2">
                  <Label>Layout do Formulário</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { value: "typeform", label: "Typeform", desc: "1 pergunta por vez" },
                      { value: "standard", label: "Padrão", desc: "Formulário clássico" },
                    ].map((opt) => {
                      const active = formData.display_mode === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setFormData({ ...formData, display_mode: opt.value as "chat" | "typeform" | "standard" })}
                          className={`text-left border rounded-lg p-2 transition-all ${
                            active
                              ? "border-primary ring-2 ring-primary/30 bg-primary/5"
                              : "border-border hover:border-primary/50"
                          }`}
                        >
                          <div className="font-medium text-[10px] sm:text-xs">{opt.label}</div>
                          <div className="text-xs text-muted-foreground mt-1">{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                  {formData.display_mode === "standard" && (
                    <p className="text-xs text-muted-foreground">
                      No modo padrão o formulário pode ser inserido em qualquer site via iframe:
                      <code className="ml-1 px-1 py-0.5 rounded bg-muted">
                        {`<iframe src="${window.location.origin}/f/SEU-SLUG" width="100%" height="600" frameborder="0"></iframe>`}
                      </code>
                    </p>
                  )}
                </div>

                {formData.display_mode === "typeform" && (
                  <div className="grid gap-2">
                    <Label>Tipo de Transição</Label>
                    <Select
                      value={formData.transition_type}
                      onValueChange={(value) => setFormData({ ...formData, transition_type: value as any })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione a transição..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="slide-right">Deslizar para Direita</SelectItem>
                        <SelectItem value="slide-left">Deslizar para Esquerda</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label>Logo (opcional)</Label>
                    <FileUploadInput
                      value={formData.logo_url}
                      onChange={(url) => setFormData({ ...formData, logo_url: url })}
                      accept="image/*"
                      placeholder="https://exemplo.com/logo.png"
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label>Tamanho da Logo (px)</Label>
                    <div className="flex items-center gap-4">
                      <Input
                        type="number"
                        value={formData.logo_size}
                        onChange={(e) => setFormData({ ...formData, logo_size: parseInt(e.target.value) || 48 })}
                        className="flex-1"
                        min={20}
                        max={300}
                      />
                      <span className="text-xs text-muted-foreground whitespace-nowrap">{formData.logo_size}px</span>
                    </div>
                  </div>
                </div>

                <div className="grid sm:grid-cols-3 gap-4">
                  <div className="grid gap-2">
                    <Label>Cor Principal</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.primary_color}
                        onChange={(e) => setFormData({ ...formData, primary_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.primary_color}
                        onChange={(e) => setFormData({ ...formData, primary_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Cor de Fundo</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.background_color}
                        onChange={(e) => setFormData({ ...formData, background_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.background_color}
                        onChange={(e) => setFormData({ ...formData, background_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Cor do Texto</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.text_color}
                        onChange={(e) => setFormData({ ...formData, text_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.text_color}
                        onChange={(e) => setFormData({ ...formData, text_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid gap-2">
                  <Label>Texto do Botão</Label>
                  <Input
                    value={formData.button_text}
                    onChange={(e) => setFormData({ ...formData, button_text: e.target.value })}
                    placeholder="Enviar"
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label>Cor do Texto do Botão</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.button_text_color}
                        onChange={(e) => setFormData({ ...formData, button_text_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.button_text_color}
                        onChange={(e) => setFormData({ ...formData, button_text_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Cor dos Rótulos</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.label_color}
                        onChange={(e) => setFormData({ ...formData, label_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.label_color}
                        onChange={(e) => setFormData({ ...formData, label_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid sm:grid-cols-3 gap-4">
                  <div className="grid gap-2">
                    <Label>Fundo dos Campos</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.field_background_color}
                        onChange={(e) => setFormData({ ...formData, field_background_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.field_background_color}
                        onChange={(e) => setFormData({ ...formData, field_background_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Borda dos Campos</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.field_border_color}
                        onChange={(e) => setFormData({ ...formData, field_border_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.field_border_color}
                        onChange={(e) => setFormData({ ...formData, field_border_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Texto dos Campos</Label>
                    <div className="flex gap-2">
                      <Input
                        type="color"
                        value={formData.field_text_color}
                        onChange={(e) => setFormData({ ...formData, field_text_color: e.target.value })}
                        className="w-12 h-10 p-1"
                      />
                      <Input
                        value={formData.field_text_color}
                        onChange={(e) => setFormData({ ...formData, field_text_color: e.target.value })}
                        className="flex-1"
                      />
                    </div>
                  </div>
                </div>

                {/* Preview */}
                <div className="border rounded-lg p-4 mt-4">
                  <Label className="text-xs text-muted-foreground mb-2 block">Preview</Label>
                  <div
                    className="rounded-lg p-6 min-h-[200px] flex flex-col items-center justify-center gap-4"
                    style={{ backgroundColor: formData.background_color }}
                  >
                    {formData.logo_url && (
                      <img
                        src={formData.logo_url}
                        alt="Logo"
                        style={{ height: `${formData.logo_size}px` }}
                        className="object-contain"
                        onError={(e) => (e.currentTarget.style.display = "none")}
                      />
                    )}
                    <p style={{ color: formData.text_color }} className="text-center">
                      {formData.welcome_message || "Olá! Vamos começar?"}
                    </p>
                    <button
                      className="px-6 py-2 rounded-full font-medium"
                      style={{ backgroundColor: formData.primary_color, color: formData.button_text_color }}
                    >
                      {formData.button_text || "Enviar"}
                    </button>
                    <div
                      className="w-full max-w-sm rounded-lg border p-3"
                      style={{
                        backgroundColor: formData.field_background_color,
                        borderColor: formData.field_border_color,
                        color: formData.field_text_color,
                      }}
                    >
                      <p className="text-sm mb-2" style={{ color: formData.label_color }}>
                        Exemplo de campo
                      </p>
                      <p className="text-sm opacity-80">Texto digitado no formulário</p>
                    </div>
                  </div>
                </div>
              </div>
            </ScrollArea>
          </TabsContent>

          {/* MESSAGES TAB */}
          <TabsContent value="messages" className="mt-4 flex-1 min-h-0">
            <ScrollArea className="h-[calc(90vh-280px)] min-h-[250px]">
              <div className="pr-4 space-y-4">
                <div className="grid gap-2">
                  <Label>Mensagem de Boas-vindas</Label>
                  <Textarea
                    value={formData.welcome_message}
                    onChange={(e) => setFormData({ ...formData, welcome_message: e.target.value })}
                    placeholder="Olá! Vamos começar?"
                    className="min-h-[80px]"
                  />
                  <p className="text-xs text-muted-foreground">
                    Primeira mensagem exibida ao visitante no chat
                  </p>
                </div>

                <div className="grid gap-2">
                  <Label>Mensagem de Agradecimento</Label>
                  <Textarea
                    value={formData.thank_you_message}
                    onChange={(e) => setFormData({ ...formData, thank_you_message: e.target.value })}
                    placeholder="Obrigado pelo contato! Em breve entraremos em contato."
                    className="min-h-[80px]"
                  />
                  <p className="text-xs text-muted-foreground">
                    Exibida após o envio do formulário
                  </p>
                </div>

                <div className="grid gap-2">
                  <Label>URL de Redirecionamento (opcional)</Label>
                  <Input
                    value={formData.redirect_url}
                    onChange={(e) => setFormData({ ...formData, redirect_url: e.target.value })}
                    placeholder="https://exemplo.com/obrigado"
                  />
                  <p className="text-xs text-muted-foreground">
                    Se preenchido, redireciona o visitante após a mensagem de agradecimento
                  </p>
                </div>

                {formData.redirect_url && (
                  <div className="grid gap-2 max-w-[200px]">
                    <Label>Redirecionar após (segundos)</Label>
                    <Input
                      type="number"
                      min={0}
                      max={60}
                      value={formData.redirect_delay_seconds}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          redirect_delay_seconds: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                  </div>
                )}

                <div className="grid gap-3 border rounded-lg p-4">
                  <div>
                    <Label className="text-sm font-medium">Rastreamento de conversão</Label>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Dispara ao concluir o formulário com sucesso. UTM (utm_source/medium/campaign) já é
                      capturado automaticamente em toda submissão, sem precisar configurar nada aqui.
                    </p>
                  </div>
                  <div className="grid gap-2">
                    <Label className="text-xs">Facebook Pixel ID</Label>
                    <Input
                      value={formData.fb_pixel_id}
                      onChange={(e) => setFormData({ ...formData, fb_pixel_id: e.target.value })}
                      placeholder="Ex: 123456789012345"
                    />
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="grid gap-2">
                      <Label className="text-xs">Google Ads Conversion ID</Label>
                      <Input
                        value={formData.google_ads_conversion_id}
                        onChange={(e) => setFormData({ ...formData, google_ads_conversion_id: e.target.value })}
                        placeholder="Ex: AW-123456789"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label className="text-xs">Conversion Label</Label>
                      <Input
                        value={formData.google_ads_conversion_label}
                        onChange={(e) => setFormData({ ...formData, google_ads_conversion_label: e.target.value })}
                        placeholder="Ex: AbC-D1efG2h3i4"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </ScrollArea>
          </TabsContent>

          {/* ACTIONS TAB */}
          <TabsContent value="actions" className="mt-4 flex-1 min-h-0">
            <ScrollArea className="h-[calc(90vh-280px)] min-h-[250px]">
              <div className="pr-4 space-y-4">
                <div className="grid gap-2">
                  <Label>Disparar Fluxo Automático (opcional)</Label>
                  <Select
                    value={formData.trigger_flow_id || "__none__"}
                    onValueChange={(value) =>
                      setFormData({
                        ...formData,
                        trigger_flow_id: value === "__none__" ? "" : value,
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Selecione um fluxo..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Nenhum</SelectItem>
                      {flows
                        .filter((flow) => flow.id && String(flow.id).trim() !== "")
                        .map((flow) => (
                        <SelectItem key={flow.id} value={flow.id}>
                          {flow.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Inicia automaticamente um fluxo de automação após o envio
                  </p>
                </div>

                {formData.trigger_flow_id && (
                  <div className="grid gap-2">
                    <Label>Conexão para Disparo</Label>
                    <Select
                      value={formData.connection_id || "__none__"}
                      onValueChange={(value) => setFormData({ ...formData, connection_id: value === "__none__" ? "" : value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione uma conexão..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">Nenhuma</SelectItem>
                        {connections
                          .filter((conn) => conn.id && String(conn.id).trim() !== "")
                          .map((conn) => (
                          <SelectItem key={conn.id} value={conn.id}>
                            {conn.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Conexão WhatsApp usada para enviar mensagens do fluxo
                    </p>
                  </div>
                )}

                <div className="border rounded-lg p-4 space-y-4">
                  <div className="space-y-2">
                    <Label>Destino do Lead</Label>
                    <Select
                      value={formData.lead_target}
                      onValueChange={(value) =>
                        setFormData({
                          ...formData,
                          lead_target: value as "prospect" | "crm",
                          crm_funnel_id: value === "crm" ? formData.crm_funnel_id : "",
                          crm_stage_id: value === "crm" ? formData.crm_stage_id : "",
                          use_round_robin: value === "crm" ? formData.use_round_robin : false,
                          round_robin_user_ids: value === "crm" ? formData.round_robin_user_ids : [],
                          round_robin_user_flows: value === "crm" ? formData.round_robin_user_flows : {},
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione o destino..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="prospect">Salvar como Prospect</SelectItem>
                        <SelectItem value="crm">Criar direto no CRM</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Escolha se o lead entra como prospect ou já cai no kanban do CRM.
                    </p>
                  </div>

                  {formData.lead_target === "crm" && (
                    <div className="space-y-4">
                      <div className="grid gap-2">
                        <Label>Funil do CRM</Label>
                        <Select
                          value={formData.crm_funnel_id || "__none__"}
                          onValueChange={(value) =>
                            setFormData({
                              ...formData,
                              crm_funnel_id: value === "__none__" ? "" : value,
                              crm_stage_id: value === formData.crm_funnel_id ? formData.crm_stage_id : "",
                            })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Selecione um funil..." />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">Selecione</SelectItem>
                            {funnels.map((funnel) => (
                              <SelectItem key={funnel.id} value={funnel.id}>
                                {funnel.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="grid gap-2">
                        <Label>Etapa onde o card entra</Label>
                        <Select
                          value={formData.crm_stage_id || "__first__"}
                          onValueChange={(value) =>
                            setFormData({ ...formData, crm_stage_id: value === "__first__" ? "" : value })
                          }
                          disabled={!formData.crm_funnel_id || loadingStages}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder={loadingStages ? "Carregando..." : "Primeira etapa do funil"} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__first__">Primeira etapa do funil</SelectItem>
                            {funnelStages.map((stage) => (
                              <SelectItem key={stage.id} value={stage.id!}>
                                {stage.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {!formData.crm_funnel_id && (
                          <p className="text-xs text-muted-foreground">Escolha o funil primeiro.</p>
                        )}
                      </div>

                      <div className="grid gap-2">
                        <Label>Nome do card no CRM (opcional)</Label>
                        <Input
                          value={formData.deal_title_template}
                          onChange={(e) => setFormData({ ...formData, deal_title_template: e.target.value })}
                          placeholder="Ex: {name} - {city}"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {fields.map((f) => (
                            <button
                              key={f.field_key}
                              type="button"
                              className="text-xs px-2 py-1 rounded-full border bg-muted hover:bg-accent transition-colors"
                              onClick={() =>
                                setFormData((prev) => ({
                                  ...prev,
                                  deal_title_template: `${prev.deal_title_template}${prev.deal_title_template ? " " : ""}{${f.field_key}}`,
                                }))
                              }
                            >
                              {f.field_label || f.field_key}
                            </button>
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Clique numa pergunta acima pra inserir a variável, ou digite {"{"}
                          <code>chave_do_campo</code>
                          {"}"}. Se deixar em branco, usa o nome (ou telefone) do lead.
                        </p>
                      </div>

                      <div className="grid gap-2">
                        <Label>Responsável pelo card</Label>
                        <Select
                          value={ownerMode}
                          onValueChange={(value) =>
                            setFormData({
                              ...formData,
                              use_round_robin: value === "round_robin",
                              owner_user_id: value === "fixed" ? formData.owner_user_id || members[0]?.user_id || "" : "",
                            })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="creator">Quem criou o formulário</SelectItem>
                            <SelectItem value="fixed">Uma pessoa fixa</SelectItem>
                            <SelectItem value="round_robin">Rodízio (round robin) entre vendedores</SelectItem>
                          </SelectContent>
                        </Select>
                        {ownerMode === "fixed" && (
                          <Select
                            value={formData.owner_user_id}
                            onValueChange={(value) => setFormData({ ...formData, owner_user_id: value })}
                          >
                            <SelectTrigger aria-label="Pessoa responsável">
                              <SelectValue placeholder="Escolha a pessoa" />
                            </SelectTrigger>
                            <SelectContent>
                              {members.map((member) => (
                                <SelectItem key={member.user_id} value={member.user_id}>
                                  {member.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {ownerMode === "round_robin"
                            ? "Cada lead novo vai para o próximo vendedor marcado abaixo, em sequência."
                            : ownerMode === "fixed"
                              ? "Todos os leads deste formulário ficam com essa pessoa."
                              : "Os leads ficam com quem criou o formulário."}
                        </p>
                      </div>

                      {formData.use_round_robin && (
                        <div className="space-y-2">
                          <Label>Vendedores que receberão os leads</Label>
                          <div className="border rounded-md max-h-48 overflow-y-auto divide-y">
                            {members.length === 0 ? (
                              <div className="p-3 text-sm text-muted-foreground">
                                Nenhum membro disponível para distribuição.
                              </div>
                            ) : (
                              members.map((member) => {
                                const isChecked = formData.round_robin_user_ids.includes(member.user_id);
                                return (
                                  <div key={member.user_id} className="p-3 hover:bg-muted/50">
                                    <label className="flex items-center gap-3 cursor-pointer">
                                      <Checkbox
                                        checked={isChecked}
                                        onCheckedChange={() => toggleRoundRobinUser(member.user_id)}
                                      />
                                      <div className="flex-1 min-w-0">
                                        <p className="text-sm font-medium truncate">{member.name}</p>
                                        <p className="text-xs text-muted-foreground truncate">
                                          {member.email} • {member.role}
                                        </p>
                                      </div>
                                    </label>
                                    {isChecked && (
                                      <div className="mt-2 pl-7" onClick={(e) => e.stopPropagation()}>
                                        <Label className="text-xs text-muted-foreground">
                                          Fluxo de boas-vindas (opcional)
                                        </Label>
                                        <Select
                                          value={formData.round_robin_user_flows[member.user_id] || "__none__"}
                                          onValueChange={(value) =>
                                            setRoundRobinUserFlow(member.user_id, value === "__none__" ? "" : value)
                                          }
                                        >
                                          <SelectTrigger className="h-8 text-xs">
                                            <SelectValue placeholder="Usar fluxo padrão do formulário" />
                                          </SelectTrigger>
                                          <SelectContent>
                                            <SelectItem value="__none__">Usar fluxo padrão do formulário</SelectItem>
                                            {flows.map((flow) => (
                                              <SelectItem key={flow.id} value={flow.id}>
                                                {flow.name}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                        <p className="text-[11px] text-muted-foreground mt-1">
                                          Disparado no WhatsApp desse vendedor quando ele receber o lead.
                                        </p>
                                      </div>
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Se o round robin estiver ligado, selecione pelo menos um vendedor.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="border rounded-lg p-4 bg-muted/50">
                  <h4 className="font-medium mb-2">Variáveis Disponíveis</h4>
                  <p className="text-sm text-muted-foreground mb-2">
                    Os dados capturados ficam disponíveis como variáveis no fluxo:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {fields.map((field) => (
                      <Badge key={field.field_key} variant="secondary">
                        {`{${field.field_key}}`}
                      </Badge>
                    ))}
                  </div>
                </div>
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>

        <div className="flex justify-end gap-2 pt-4 border-t">
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={handleSave} disabled={loading}>
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <Save className="h-4 w-4 mr-2" />
            )}
            {form ? "Salvar" : "Criar Formulário"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
