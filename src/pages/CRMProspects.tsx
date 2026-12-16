import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MainLayout } from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  ArrowRight, BarChart3, Building2, CalendarClock, Repeat, StopCircle, FileSpreadsheet, MessageCircle, MoreHorizontal, Phone, PhoneCall, Plus,
  Search, Send, Shuffle, Trash2, Upload, Users, X, Layers, Settings2, Copy,
} from "lucide-react";
import { useProspects } from "@/hooks/use-prospects";
import { useCRMFunnels } from "@/hooks/use-crm";
import { useAuth } from "@/contexts/AuthContext";
import {
  BUCKET_INFO, BUCKET_ORDER, Bucket, CarteiraProspect, STATUS_INFO, STATUS_ORDER, useCarteira, useCarteiraMutations, useOrgUsers,
  useCarteiras,
} from "@/hooks/use-carteira";
import { CarteiraChip, OtherCarteirasBadge } from "@/components/crm/carteira/CarteiraBadges";
import { CarteirasDialog } from "@/components/crm/carteira/CarteirasDialog";
import { MoveCarteiraDialog } from "@/components/crm/carteira/MoveCarteiraDialog";
import ProspectImportDialog from "@/components/crm/ProspectImportDialog";
import { ProspectCallsDialog } from "@/components/crm/ProspectCallsDialog";
import { RegisterContactDialog } from "@/components/crm/carteira/RegisterContactDialog";
import { ProspectDetailSheet } from "@/components/crm/carteira/ProspectDetailSheet";
import { DistributeDialog } from "@/components/crm/carteira/DistributeDialog";
import { CadenceDialog } from "@/components/crm/carteira/CadenceDialog";
import { CarteiraPainel } from "@/components/crm/carteira/CarteiraPainel";
import { HelpInfo } from "@/components/HelpInfo";
import { formatAgo, formatCnpj, formatNextAction, formatPhone, TEMPERATURES, UFS } from "@/components/crm/carteira/carteira-utils";
import { useCRMSegments } from "@/hooks/use-crm-config";
import { SlidersHorizontal } from "lucide-react";

type ConvertTarget = Pick<CarteiraProspect, "id" | "name" | "phone" | "is_company" | "carteira_funnel_id">;
const CARTEIRA_KEY = "carteira:selected";

const BUCKET_STYLE: Record<Bucket, string> = {
  aguardando: "text-amber-600",
  atrasados: "text-rose-600",
  hoje: "text-blue-600",
  sem_proximo: "text-violet-600",
  novos: "text-slate-600",
};

function StatusBadge({ status }: { status: CarteiraProspect["status"] }) {
  const info = STATUS_INFO[status];
  return <Badge variant="outline" className={cn("whitespace-nowrap", info.className)}>{info.label}</Badge>;
}

function TempDot({ value }: { value?: string | null }) {
  const t = TEMPERATURES.find((x) => x.value === value);
  if (!t) return null;
  return <span title={t.label} className={cn("inline-block h-2 w-2 rounded-full", t.dot)} />;
}

const CAN_ENTER_CADENCE = ["novo", "em_contato", "sem_resposta"];

const TAB_HELP: Record<"dia" | "carteira" | "painel", { title: string; steps: string[]; tip: string }> = {
  dia: {
    title: "Meu dia: o que fazer hoje",
    steps: [
      "Os quadros de cima separam seus contatos por prioridade. Comece por \"Responderam\": são pessoas esperando seu retorno.",
      "Depois veja \"Atrasados\" e \"Para hoje\", que têm um próximo passo marcado.",
      "Clique no contato para ver o histórico. Use \"Registrar contato\" depois de cada ligação ou mensagem e marque o próximo passo.",
      "Quem não tem próximo passo aparece em \"Sem próximo passo\". Agende algo ou coloque em cadência.",
    ],
    tip: "Meta do dia: zerar \"Responderam\", \"Atrasados\" e \"Para hoje\".",
  },
  carteira: {
    title: "Carteira: todos os contatos",
    steps: [
      "Use a busca e os filtros para achar contatos. Os filtros coloridos têm leads; os apagados estão vazios.",
      "Marque vários contatos na caixinha para agir em lote: colocar em cadência, virar negociação, distribuir ou criar campanha.",
      "No menu \"...\" de cada linha você registra contato, abre a conversa, coloca em cadência ou transforma em negociação.",
      "Quando o contato tiver interesse real, use \"Virar negociação\": ele vira um card no funil com todo o histórico.",
    ],
    tip: "Cadência: envia mensagens automáticas em sequência e para sozinha quando o contato responde.",
  },
  painel: {
    title: "Painel: acompanhamento do time",
    steps: [
      "Mostra quantos contatos cada pessoa tem e como estão andando.",
      "Clique numa pessoa para abrir o \"Meu dia\" dela e ver o que está pendente.",
      "Use \"Distribuir\" no topo para dividir os contatos sem responsável entre o time.",
    ],
    tip: "Só gestores veem esta aba.",
  },
};

function CadenceBadge({ p }: { p: CarteiraProspect }) {
  if (!p.cadence_name) return null;
  const done = Math.min(p.cadence_step || 0, p.cadence_total || 0);
  const next = p.cadence_next_at ? formatNextAction(p.cadence_next_at) : "";
  const label = done >= (p.cadence_total || 0) ? "esperando resposta" : `próxima: ${next}`;
  return (
    <Badge variant="outline" className="whitespace-nowrap border-violet-300 text-violet-700 bg-violet-50" title={`Cadência "${p.cadence_name}" · ${label}`}>
      <Repeat className="h-3 w-3 mr-1" />Cadência {done}/{p.cadence_total}
    </Badge>
  );
}

function NextAction({ p }: { p: CarteiraProspect }) {
  if (!STATUS_INFO[p.status].active) return <span className="text-muted-foreground">-</span>;
  if (!p.next_action_at && p.cadence_name) {
    return <span className="text-violet-700">{(p.cadence_step || 0) >= (p.cadence_total || 0) ? "Cadência: esperando resposta" : `Cadência: ${formatNextAction(p.cadence_next_at)}`}</span>;
  }
  if (!p.next_action_at) {
    return <span className="text-muted-foreground">{p.status === "novo" ? "Fazer o 1º contato" : "Sem próximo passo"}</span>;
  }
  return (
    <div className="min-w-0">
      <span className={cn("whitespace-nowrap", p.is_overdue && "text-rose-600 font-medium")}>{formatNextAction(p.next_action_at)}</span>
      {p.next_action_note && <p className="text-xs text-muted-foreground truncate max-w-[220px]">{p.next_action_note}</p>}
    </div>
  );
}

export default function CRMProspects() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const [tab, setTab] = useState<"dia" | "carteira" | "painel">(params.get("source") ? "carteira" : "dia");
  const carteiras = useCarteiras();
  const carteiraList = carteiras.data?.carteiras || [];
  const [carteira, setCarteiraState] = useState<string>(() => params.get("carteira") ?? localStorage.getItem(CARTEIRA_KEY) ?? "");
  const setCarteira = (id: string) => {
    setCarteiraState(id);
    localStorage.setItem(CARTEIRA_KEY, id);
    if (id) params.set("carteira", id); else params.delete("carteira");
    setParams(params, { replace: true });
  };
  // Carteira salva que não existe mais (ou que a pessoa não vê): volta para todas
  useEffect(() => {
    if (carteira && carteiras.data && !carteiraList.some((c) => c.id === carteira)) setCarteira("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carteiras.data]);
  const currentCarteira = carteiraList.find((c) => c.id === carteira);
  const multi = carteiraList.length > 1;
  const [showCarteiras, setShowCarteiras] = useState(false);
  const [moveIds, setMoveIds] = useState<string[]>([]);
  const [moveMode, setMoveMode] = useState<"move" | "copy">("move");
  const openMove = (ids: string[], mode: "move" | "copy") => { setMoveMode(mode); setMoveIds(ids); };

  // Meu dia
  const [dayOwner, setDayOwner] = useState("me");
  const [bucket, setBucket] = useState<Bucket>("aguardando");
  const bucketPicked = useRef(false);

  // Carteira
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ativos");
  const [owner, setOwner] = useState("all");
  const [cadenceFilter, setCadenceFilter] = useState<"" | "ativa" | "fora">("");
  // Filtros detalhados: nome, empresa, CNPJ, segmento e região
  const [showMore, setShowMore] = useState(false);
  const [fInput, setFInput] = useState({ name: "", company: "", cnpj: "", city: "" });
  const [f, setF] = useState({ name: "", company: "", cnpj: "", city: "" });
  const [segment, setSegment] = useState("");
  const [uf, setUf] = useState("");
  const { data: segments = [] } = useCRMSegments();
  useEffect(() => {
    const t = setTimeout(() => setF(fInput), 400);
    return () => clearTimeout(t);
  }, [fInput]);
  const extraCount = [f.name, f.company, f.cnpj, f.city, segment, uf].filter(Boolean).length;
  const clearExtra = () => { setFInput({ name: "", company: "", cnpj: "", city: "" }); setSegment(""); setUf(""); };
  const [limit, setLimit] = useState(100);
  const source = params.get("source") || "";
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 350);
    return () => clearTimeout(t);
  }, [searchInput]);
  useEffect(() => {
    setLimit(100);
    setSelectedIds([]);
  }, [search, status, owner, source, cadenceFilter, carteira, f, segment, uf]);

  const day = useCarteira({ carteira, owner: dayOwner, bucket, limit: 200 });
  const list = useCarteira({ carteira, owner, status, search, source, cadence: cadenceFilter, ...f, segment, state: uf, limit });
  const { stopCadence } = useCarteiraMutations();
  const unassigned = useCarteira({ carteira, owner: "none", status: "ativos", limit: 1 });
  const { data: users = [] } = useOrgUsers();
  const canManage = !!(day.data?.can_manage ?? list.data?.can_manage);

  // Abre no primeiro grupo que tem alguém
  useEffect(() => {
    if (bucketPicked.current || !day.data) return;
    bucketPicked.current = true;
    if (day.data.buckets[bucket] > 0) return;
    const first = BUCKET_ORDER.find((b) => day.data!.buckets[b] > 0);
    if (first) setBucket(first);
  }, [day.data, bucket]);

  // Dialogs
  const [showImport, setShowImport] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [contactFor, setContactFor] = useState<CarteiraProspect | null>(null);
  const [callProspect, setCallProspect] = useState<CarteiraProspect | null>(null);
  const [showDistribute, setShowDistribute] = useState(false);
  const [distributeIds, setDistributeIds] = useState<string[]>([]);
  const [convertingProspect, setConvertingProspect] = useState<ConvertTarget | null>(null);
  const [showBulkConvertDialog, setShowBulkConvertDialog] = useState(false);
  const [cadenceIds, setCadenceIds] = useState<string[]>([]);

  const { createProspect, deleteProspect, convertToDeal, bulkDelete, bulkConvert } = useProspects();
  const { data: funnels } = useCRMFunnels();

  const emptyProspect = { name: "", phone: "", source: "", city: "", state: "", address: "", zip_code: "", is_company: false, carteira_id: "" };
  const [newProspect, setNewProspect] = useState(emptyProspect);
  const [convertForm, setConvertForm] = useState({ funnel_id: "", title: "", create_company: false, company_name: "", owner_id: "" });
  const [bulkConvertFunnelId, setBulkConvertFunnelId] = useState("");
  const [bulkCreateCompanies, setBulkCreateCompanies] = useState(false);

  const items = list.data?.items || [];
  const dayItems = day.data?.items || [];

  const handleAddProspect = async () => {
    if (!newProspect.name || !newProspect.phone) {
      toast.error("Nome e telefone são obrigatórios");
      return;
    }
    await createProspect.mutateAsync({ ...newProspect, carteira_id: newProspect.carteira_id || carteira || undefined });
    setNewProspect(emptyProspect);
    setShowAddDialog(false);
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Excluir este contato da carteira?")) return;
    await deleteProspect.mutateAsync(id);
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(`Excluir ${selectedIds.length} contatos?`)) return;
    await bulkDelete.mutateAsync(selectedIds);
    setSelectedIds([]);
  };

  const openConvertDialog = (p: ConvertTarget) => {
    setConvertingProspect(p);
    setConvertForm({
      funnel_id: p.carteira_funnel_id || currentCarteira?.default_funnel_id || funnels?.[0]?.id || "",
      title: p.name,
      create_company: p.is_company || false,
      company_name: p.is_company ? p.name : "",
      owner_id: user?.id || "",
    });
  };

  const handleConvert = async () => {
    if (!convertingProspect || !convertForm.funnel_id) {
      toast.error("Selecione um funil");
      return;
    }
    if (convertForm.create_company && !convertForm.company_name.trim()) {
      toast.error("Informe o nome da empresa");
      return;
    }
    const r = await convertToDeal.mutateAsync({
      prospect_id: convertingProspect.id,
      funnel_id: convertForm.funnel_id,
      title: convertForm.title || convertingProspect.name,
      create_company: convertForm.create_company,
      company_name: convertForm.company_name.trim() || undefined,
      owner_id: convertForm.owner_id || undefined,
    });
    setConvertingProspect(null);
    setDetailId(null);
    toast.success("Negociação criada com o histórico da prospecção", {
      action: { label: "Abrir", onClick: () => navigate(`/crm/negociacoes?deal=${r.deal_id}`) },
    });
  };

  const handleExportToCampaign = () => {
    if (selectedIds.length === 0) return;
    const p = new URLSearchParams();
    p.set("prospect_ids", selectedIds.join(","));
    window.location.href = `/campanhas?${p.toString()}`;
  };

  const handleBulkConvert = async () => {
    if (!bulkConvertFunnelId) {
      toast.error("Selecione um funil");
      return;
    }
    const ids = selectedIds.filter((id) => items.find((p) => p.id === id && p.status !== "convertido"));
    if (ids.length === 0) {
      toast.error("Nenhum contato selecionado está pendente");
      return;
    }
    await bulkConvert.mutateAsync({ prospect_ids: ids, funnel_id: bulkConvertFunnelId, create_companies: bulkCreateCompanies });
    setShowBulkConvertDialog(false);
    setSelectedIds([]);
  };

  const openChat = (p: CarteiraProspect) => navigate(`/chat?phone=${p.phone}`);

  const ownerOptions = useMemo(
    () => [
      { value: "all", label: "Todos os responsáveis" },
      { value: "me", label: "Meus contatos" },
      { value: "none", label: "Sem responsável" },
      ...users.filter((u) => u.id !== user?.id).map((u) => ({ value: u.id, label: u.name })),
    ],
    [users, user?.id]
  );

  const rowMenu = (p: CarteiraProspect) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" onClick={(e) => e.stopPropagation()}>
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        {p.status !== "convertido" && (
          <DropdownMenuItem onClick={() => setContactFor(p)}>
            <Phone className="h-4 w-4 mr-2" />Registrar contato
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => openChat(p)}>
          <MessageCircle className="h-4 w-4 mr-2" />Abrir conversa
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setCallProspect(p)}>
          <PhoneCall className="h-4 w-4 mr-2" />Ligações gravadas
        </DropdownMenuItem>
        {CAN_ENTER_CADENCE.includes(p.status) && !p.cadence_name && (
          <DropdownMenuItem onClick={() => setCadenceIds([p.id])}>
            <Repeat className="h-4 w-4 mr-2" />Colocar em cadência
          </DropdownMenuItem>
        )}
        {p.cadence_name && (
          <DropdownMenuItem onClick={() => stopCadence.mutate(p.id)}>
            <StopCircle className="h-4 w-4 mr-2" />Parar cadência
          </DropdownMenuItem>
        )}
        {p.status !== "convertido" && (
          <DropdownMenuItem onClick={() => openConvertDialog(p)}>
            <ArrowRight className="h-4 w-4 mr-2" />Virar negociação
          </DropdownMenuItem>
        )}
        {multi && (
          <>
            <DropdownMenuItem onClick={() => openMove([p.id], "move")}>
              <Layers className="h-4 w-4 mr-2" />Mover para outra carteira
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openMove([p.id], "copy")}>
              <Copy className="h-4 w-4 mr-2" />Copiar para outra carteira
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem className="text-destructive" onClick={() => handleDelete(p.id)}>
          <Trash2 className="h-4 w-4 mr-2" />Excluir
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <MainLayout>
      <div className="space-y-4">
        {/* Cabeçalho */}
        <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
          <div className="space-y-1.5">
            <h1 className="text-lg lg:text-2xl font-bold">Carteira</h1>
            <div className="flex items-center gap-2 flex-wrap">
              {multi ? (
                <Select value={carteira || "all"} onValueChange={(v) => setCarteira(v === "all" ? "" : v)}>
                  <SelectTrigger className="w-64 h-9">
                    <Layers className="h-4 w-4 mr-2 shrink-0" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas as carteiras</SelectItem>
                    {carteiraList.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        <span className="flex items-center gap-2">
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: c.color }} />
                          {c.name}
                          <span className="text-xs text-muted-foreground">{c.meus > 0 ? `· ${c.meus} meus` : `· ${c.ativos}`}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <p className="text-sm text-muted-foreground">Contatos em prospecção, antes de virar negociação</p>
              )}
              {canManage && (
                <Button variant="ghost" size="sm" onClick={() => setShowCarteiras(true)}>
                  <Settings2 className="h-4 w-4 mr-1" />{multi ? "Carteiras" : "Criar carteiras"}
                </Button>
              )}
            </div>
          </div>
          <div className="flex gap-2 flex-wrap">
            {canManage && (unassigned.data?.total || 0) > 0 && (
              <Button variant="outline" onClick={() => { setDistributeIds([]); setShowDistribute(true); }}>
                <Shuffle className="h-4 w-4 mr-2" />
                Distribuir {unassigned.data?.total} sem responsável
              </Button>
            )}
            <Button variant="outline" onClick={() => setShowImport(true)}>
              <Upload className="h-4 w-4 mr-2" />Importar
            </Button>
            <Button onClick={() => { setNewProspect({ ...emptyProspect, carteira_id: carteira }); setShowAddDialog(true); }}>
              <Plus className="h-4 w-4 mr-2" />Novo contato
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Tabs value={tab} onValueChange={(v) => setTab(v as "dia" | "carteira" | "painel")}>
            <TabsList>
              <TabsTrigger value="dia"><CalendarClock className="h-4 w-4 mr-2" />Meu dia</TabsTrigger>
              <TabsTrigger value="carteira"><Users className="h-4 w-4 mr-2" />Carteira</TabsTrigger>
              {canManage && <TabsTrigger value="painel"><BarChart3 className="h-4 w-4 mr-2" />Painel</TabsTrigger>}
            </TabsList>
          </Tabs>
          <HelpInfo {...TAB_HELP[tab === "painel" && !canManage ? "dia" : tab]} />
        </div>

        {tab === "painel" && canManage ? (
          <CarteiraPainel carteira={carteira} onOpenPerson={(id) => { setDayOwner(id || "none"); setTab("dia"); }} />
        ) : tab === "dia" ? (
          <div className="space-y-4">
            {canManage && (
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Ver o dia de</span>
                <Select value={dayOwner} onValueChange={setDayOwner}>
                  <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="me">Mim</SelectItem>
                    <SelectItem value="all">Todo o time</SelectItem>
                    <SelectItem value="none">Sem responsável</SelectItem>
                    {users.filter((u) => u.id !== user?.id).map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {BUCKET_ORDER.map((b) => (
                <button
                  key={b}
                  type="button"
                  title={BUCKET_INFO[b].hint}
                  onClick={() => setBucket(b)}
                  className={cn(
                    "text-left rounded-lg border p-3 transition-colors bg-card hover:bg-muted/50",
                    bucket === b && "ring-2 ring-primary border-primary"
                  )}
                >
                  <p className="text-sm text-muted-foreground">{BUCKET_INFO[b].label}</p>
                  <p className={cn("text-2xl font-bold", (day.data?.buckets[b] || 0) > 0 && BUCKET_STYLE[b])}>
                    {day.data?.buckets[b] ?? "–"}
                  </p>
                </button>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">{BUCKET_INFO[bucket].hint}.</p>

            <Card>
              <CardContent className="p-0 divide-y">
                {day.isLoading ? (
                  <p className="p-8 text-center text-muted-foreground">Carregando...</p>
                ) : dayItems.length === 0 ? (
                  <div className="p-10 text-center space-y-1">
                    <p className="font-medium">Nada por aqui</p>
                    <p className="text-sm text-muted-foreground">
                      {(day.data?.total ?? 0) === 0 && BUCKET_ORDER.every((b) => !day.data?.buckets[b])
                        ? "Nenhum contato na sua carteira. Importe uma lista ou peça ao gestor para distribuir."
                        : "Escolha outro grupo acima."}
                    </p>
                  </div>
                ) : (
                  dayItems.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-col md:flex-row md:items-center gap-3 p-3 hover:bg-muted/40 cursor-pointer"
                      onClick={() => setDetailId(p.id)}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <TempDot value={p.temperature} />
                          <span className="font-medium">{p.name}</span>
                          {!(p.awaiting_reply && p.status === "respondeu") && <StatusBadge status={p.status} />}
                          {p.awaiting_reply && <Badge className="bg-amber-500 hover:bg-amber-500">Respondeu {formatAgo(p.last_reply_at)}</Badge>}
                          <CadenceBadge p={p} />
                          {multi && !carteira && <CarteiraChip name={p.carteira_name} color={p.carteira_color} />}
                          <OtherCarteirasBadge p={p} />
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {formatPhone(p.phone)}
                          {p.company_name ? ` · ${p.company_name}` : ""}
                          {p.source ? ` · ${p.source}` : ""}
                          {` · ${p.attempts} ${p.attempts === 1 ? "tentativa" : "tentativas"}`}
                          {p.last_contact_at ? ` · último contato ${formatAgo(p.last_contact_at)}` : ""}
                          {dayOwner !== "me" && p.responsible_name ? ` · ${p.responsible_name}` : ""}
                        </p>
                      </div>
                      <div className="text-sm md:w-56"><NextAction p={p} /></div>
                      <div className="flex gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="outline" onClick={() => openChat(p)} title="Abrir conversa">
                          <MessageCircle className="h-4 w-4" />
                        </Button>
                        <Button size="sm" onClick={() => setContactFor(p)}>Registrar contato</Button>
                        {rowMenu(p)}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-col lg:flex-row gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar por nome, telefone, empresa, CNPJ ou origem..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  className="pl-10"
                />
              </div>
              <Select value={owner} onValueChange={setOwner}>
                <SelectTrigger className="w-full lg:w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ownerOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={cadenceFilter || "todas"} onValueChange={(v) => setCadenceFilter(v === "todas" ? "" : (v as "ativa" | "fora"))}>
                <SelectTrigger className="w-full lg:w-48"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="todas">Com e sem cadência</SelectItem>
                  <SelectItem value="ativa">Em cadência</SelectItem>
                  <SelectItem value="fora">Fora de cadência</SelectItem>
                </SelectContent>
              </Select>
              <Button variant={extraCount ? "secondary" : "outline"} className="w-full lg:w-auto" onClick={() => setShowMore((v) => !v)}>
                <SlidersHorizontal className="mr-2 h-4 w-4" />Filtros{extraCount ? ` (${extraCount})` : ""}
              </Button>
              {source && (
                <Badge variant="secondary" className="self-center gap-1">
                  Origem: {source}
                  <button type="button" onClick={() => { params.delete("source"); setParams(params); }}><X className="h-3 w-3" /></button>
                </Badge>
              )}
            </div>

            {showMore && (
              <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4">
                <Input placeholder="Nome do contato" value={fInput.name} onChange={(e) => setFInput((x) => ({ ...x, name: e.target.value }))} />
                <Input placeholder="Empresa" value={fInput.company} onChange={(e) => setFInput((x) => ({ ...x, company: e.target.value }))} />
                <Input placeholder="CNPJ" inputMode="numeric" value={fInput.cnpj} onChange={(e) => setFInput((x) => ({ ...x, cnpj: e.target.value }))} />
                <Select value={segment || "all"} onValueChange={(v) => setSegment(v === "all" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Segmento" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos os segmentos</SelectItem>
                    <SelectItem value="none">Sem segmento</SelectItem>
                    {segments.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={uf || "all"} onValueChange={(v) => setUf(v === "all" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Estado" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos os estados</SelectItem>
                    {UFS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input placeholder="Cidade" value={fInput.city} onChange={(e) => setFInput((x) => ({ ...x, city: e.target.value }))} />
                <p className="self-center text-xs text-muted-foreground lg:col-span-1">O segmento vem da empresa cadastrada com o mesmo CNPJ.</p>
                {extraCount > 0 && <Button variant="ghost" onClick={clearExtra}><X className="mr-1 h-4 w-4" />Limpar filtros</Button>}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {[{ value: "ativos", label: "Em andamento" }, { value: "", label: "Todos" }, ...STATUS_ORDER.map((s) => ({ value: s, label: STATUS_INFO[s].label }))].map((s) => {
                const counts = list.data?.counts;
                const n = !counts ? null
                  : s.value === "" ? Object.values(counts).reduce((a, b) => a + b, 0)
                    : s.value === "ativos" ? STATUS_ORDER.filter((x) => STATUS_INFO[x].active).reduce((a, x) => a + counts[x], 0)
                      : counts[s.value as keyof typeof counts];
                return (
                  <button
                    key={s.value || "todos"}
                    type="button"
                    onClick={() => setStatus(s.value)}
                    className={cn(
                      "px-3 py-1.5 rounded-full border text-sm transition-colors",
                      status === s.value
                        ? "bg-primary text-primary-foreground border-primary"
                        : n
                          ? cn(STATUS_INFO[s.value as keyof typeof STATUS_INFO]?.className || "bg-primary/10 text-primary border-primary/30", "font-medium hover:opacity-80")
                          : "bg-background text-muted-foreground hover:bg-muted"
                    )}
                  >
                    {s.label}{n !== null ? ` (${n})` : ""}
                  </button>
                );
              })}
            </div>

            {selectedIds.length > 0 && (
              <div className="flex gap-2 p-3 bg-muted rounded-lg flex-wrap items-center">
                <span className="text-sm text-muted-foreground">{selectedIds.length} selecionados</span>
                <div className="flex-1" />
                {canManage && (
                  <Button variant="outline" size="sm" onClick={() => { setDistributeIds(selectedIds); setShowDistribute(true); }}>
                    <Shuffle className="h-4 w-4 mr-2" />Distribuir
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => setCadenceIds(selectedIds)}>
                  <Repeat className="h-4 w-4 mr-2" />Colocar em cadência
                </Button>
                <Button variant="outline" size="sm" onClick={() => { setBulkConvertFunnelId(currentCarteira?.default_funnel_id || funnels?.[0]?.id || ""); setShowBulkConvertDialog(true); }}>
                  <ArrowRight className="h-4 w-4 mr-2" />Virar negociação
                </Button>
                {multi && (
                  <Button variant="outline" size="sm" onClick={() => openMove(selectedIds, "move")}>
                    <Layers className="h-4 w-4 mr-2" />Outra carteira
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={handleExportToCampaign}>
                  <Send className="h-4 w-4 mr-2" />Criar campanha
                </Button>
                <Button variant="destructive" size="sm" onClick={handleBulkDelete}>
                  <Trash2 className="h-4 w-4 mr-2" />Excluir
                </Button>
              </div>
            )}

            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          checked={items.length > 0 && items.every((p) => selectedIds.includes(p.id))}
                          onCheckedChange={(c) => setSelectedIds(c ? items.map((p) => p.id) : [])}
                        />
                      </TableHead>
                      <TableHead>Contato</TableHead>
                      <TableHead>Situação</TableHead>
                      <TableHead>Responsável</TableHead>
                      <TableHead className="text-center">Tentativas</TableHead>
                      <TableHead>Último contato</TableHead>
                      <TableHead>Próximo passo</TableHead>
                      <TableHead className="w-10" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {list.isLoading ? (
                      <TableRow><TableCell colSpan={8} className="text-center py-8">Carregando...</TableCell></TableRow>
                    ) : items.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="text-center py-8">
                          <div className="flex flex-col items-center gap-2">
                            <Users className="h-8 w-8 text-muted-foreground" />
                            <p className="text-muted-foreground">Nenhum contato encontrado</p>
                            <Button variant="outline" size="sm" onClick={() => setShowImport(true)}>
                              <FileSpreadsheet className="h-4 w-4 mr-2" />Importar lista
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : (
                      items.map((p) => (
                        <TableRow key={p.id} className="cursor-pointer" onClick={() => setDetailId(p.id)}>
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              checked={selectedIds.includes(p.id)}
                              onCheckedChange={(c) => setSelectedIds((s) => (c ? [...s, p.id] : s.filter((x) => x !== p.id)))}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <TempDot value={p.temperature} />
                              <span className="font-medium">{p.name}</span>
                              {p.is_company && <Building2 className="h-3.5 w-3.5 text-blue-600" />}
                            </div>
                            {((multi && !carteira) || (p.other_carteiras?.length || 0) > 0) && (
                              <div className="flex flex-wrap gap-1 my-1">
                                {multi && !carteira && <CarteiraChip name={p.carteira_name} color={p.carteira_color} />}
                                <OtherCarteirasBadge p={p} />
                              </div>
                            )}
                            <p className="text-xs text-muted-foreground">
                              {formatPhone(p.phone)}{p.source ? ` · ${p.source}` : ""}
                            </p>
                            {(p.cnpj || p.company_name || p.linked_company_name || p.segment_name || p.city) && (
                              <p className="text-xs text-muted-foreground">
                                {[p.linked_company_name || p.company_name, p.cnpj ? `CNPJ ${formatCnpj(p.cnpj)}` : null, [p.city, p.state].filter(Boolean).join("/") || null].filter(Boolean).join(" · ")}
                                {p.segment_name && <span className="ml-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-white" style={{ background: p.segment_color || "#6366f1" }}>{p.segment_name}</span>}
                              </p>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col items-start gap-1">
                              <StatusBadge status={p.status} />
                              {p.awaiting_reply && <span className="text-xs text-amber-600">Esperando retorno</span>}
                              <CadenceBadge p={p} />
                            </div>
                          </TableCell>
                          <TableCell className="text-sm">{p.responsible_name || <span className="text-muted-foreground">Sem responsável</span>}</TableCell>
                          <TableCell className="text-center">{p.attempts}</TableCell>
                          <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                            {p.last_contact_at ? formatAgo(p.last_contact_at) : "Nunca"}
                          </TableCell>
                          <TableCell className="text-sm"><NextAction p={p} /></TableCell>
                          <TableCell onClick={(e) => e.stopPropagation()}>{rowMenu(p)}</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            {list.data && list.data.total > items.length && (
              <div className="flex justify-center">
                <Button variant="outline" onClick={() => setLimit((l) => l + 100)} disabled={list.isFetching}>
                  Mostrar mais ({items.length} de {list.data.total})
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Novo contato */}
      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Novo contato na carteira</DialogTitle></DialogHeader>
          <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2 col-span-2">
                <Label htmlFor="name">Nome *</Label>
                <Input id="name" value={newProspect.name} onChange={(e) => setNewProspect((p) => ({ ...p, name: e.target.value }))} placeholder="Nome do contato" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Telefone *</Label>
                <Input id="phone" value={newProspect.phone} onChange={(e) => setNewProspect((p) => ({ ...p, phone: e.target.value }))} placeholder="(11) 99999-9999" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="source">Origem</Label>
                <Input id="source" value={newProspect.source} onChange={(e) => setNewProspect((p) => ({ ...p, source: e.target.value }))} placeholder="Ex: Indicação" />
              </div>
            </div>
            <div className="border-t pt-4">
              <p className="text-sm text-muted-foreground mb-3">Endereço (opcional)</p>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2 col-span-2">
                  <Label htmlFor="address">Endereço</Label>
                  <Input id="address" value={newProspect.address} onChange={(e) => setNewProspect((p) => ({ ...p, address: e.target.value }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="city">Cidade</Label>
                  <Input id="city" value={newProspect.city} onChange={(e) => setNewProspect((p) => ({ ...p, city: e.target.value }))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="state">Estado</Label>
                  <Input id="state" value={newProspect.state} onChange={(e) => setNewProspect((p) => ({ ...p, state: e.target.value }))} placeholder="SP" />
                </div>
              </div>
            </div>
            <div className="flex items-center space-x-2 border-t pt-4">
              <Checkbox id="is_company" checked={newProspect.is_company} onCheckedChange={(c) => setNewProspect((p) => ({ ...p, is_company: c as boolean }))} />
              <Label htmlFor="is_company" className="text-sm cursor-pointer">É uma empresa (será criada ao virar negociação)</Label>
            </div>
            {multi && (
              <div className="space-y-2 border-t pt-4">
                <Label>Carteira</Label>
                <Select
                  value={newProspect.carteira_id || carteiraList.find((c) => c.is_default)?.id || ""}
                  onValueChange={(v) => setNewProspect((p) => ({ ...p, carteira_id: v }))}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{carteiraList.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <p className="text-xs text-muted-foreground">O contato fica com você como responsável. Se o telefone já estiver em outra carteira, ele entra mesmo assim e aparece o aviso.</p>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setShowAddDialog(false)}>Cancelar</Button>
              <Button onClick={handleAddProspect} disabled={createProspect.isPending}>{createProspect.isPending ? "Salvando..." : "Salvar"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Virar negociação */}
      <Dialog open={!!convertingProspect} onOpenChange={(o) => !o && setConvertingProspect(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Virar negociação</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="p-3 bg-muted rounded-lg">
              <strong className="text-sm">{convertingProspect?.name}</strong>
              <p className="text-sm text-muted-foreground">{convertingProspect && formatPhone(convertingProspect.phone)}</p>
              <p className="text-xs text-muted-foreground mt-1">O histórico de contatos vai junto para o card, como nota.</p>
            </div>
            <div className="space-y-2">
              <Label>Funil *</Label>
              <Select value={convertForm.funnel_id} onValueChange={(v) => setConvertForm((f) => ({ ...f, funnel_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Selecione um funil" /></SelectTrigger>
                <SelectContent>{funnels?.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Vendedor responsável pelo card</Label>
              <Select value={convertForm.owner_id} onValueChange={(v) => setConvertForm((f) => ({ ...f, owner_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Eu" /></SelectTrigger>
                <SelectContent>{users.map((u) => <SelectItem key={u.id} value={u.id}>{u.id === user?.id ? `${u.name} (eu)` : u.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="deal-title">Título da negociação</Label>
              <Input id="deal-title" value={convertForm.title} onChange={(e) => setConvertForm((f) => ({ ...f, title: e.target.value }))} />
            </div>
            <div className="border-t pt-4 space-y-3">
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="create_company"
                  checked={convertForm.create_company}
                  onCheckedChange={(c) => setConvertForm((f) => ({ ...f, create_company: c as boolean, company_name: c ? f.company_name || convertingProspect?.name || "" : "" }))}
                />
                <Label htmlFor="create_company" className="text-sm cursor-pointer">Criar empresa no CRM</Label>
              </div>
              {convertForm.create_company && (
                <Input className="ml-6 w-[calc(100%-1.5rem)]" value={convertForm.company_name} onChange={(e) => setConvertForm((f) => ({ ...f, company_name: e.target.value }))} placeholder="Nome da empresa" />
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setConvertingProspect(null)}>Cancelar</Button>
              <Button onClick={handleConvert} disabled={convertToDeal.isPending}>{convertToDeal.isPending ? "Criando..." : "Criar negociação"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Virar negociação em lote */}
      <Dialog open={showBulkConvertDialog} onOpenChange={setShowBulkConvertDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>Virar negociação ({selectedIds.length})</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Contatos que já viraram negociação serão ignorados. O histórico de cada um vai junto para o card.</p>
            <div className="space-y-2">
              <Label>Funil de destino *</Label>
              <Select value={bulkConvertFunnelId} onValueChange={setBulkConvertFunnelId}>
                <SelectTrigger><SelectValue placeholder="Selecione um funil" /></SelectTrigger>
                <SelectContent>{funnels?.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex items-center space-x-2 border-t pt-4">
              <Checkbox id="bulk_create_companies" checked={bulkCreateCompanies} onCheckedChange={(c) => setBulkCreateCompanies(c as boolean)} />
              <Label htmlFor="bulk_create_companies" className="text-sm cursor-pointer">Criar empresas para todos</Label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setShowBulkConvertDialog(false)}>Cancelar</Button>
              <Button onClick={handleBulkConvert} disabled={bulkConvert.isPending}>{bulkConvert.isPending ? "Criando..." : `Criar ${selectedIds.length}`}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ProspectImportDialog open={showImport} onOpenChange={setShowImport} carteiraId={carteira} />

      <RegisterContactDialog prospect={contactFor} onOpenChange={(o) => !o && setContactFor(null)} />

      <ProspectDetailSheet
        prospectId={detailId}
        onOpenChange={(o) => !o && setDetailId(null)}
        onRegisterContact={(p) => setContactFor(p)}
        onConvert={(p) => openConvertDialog(p)}
        onCadence={(p) => setCadenceIds([p.id])}
        onOpenProspect={(id) => setDetailId(id)}
      />

      <CadenceDialog
        open={cadenceIds.length > 0}
        onOpenChange={(o) => !o && setCadenceIds([])}
        prospectIds={cadenceIds}
        onDone={() => setSelectedIds([])}
      />

      <DistributeDialog
        open={showDistribute}
        onOpenChange={setShowDistribute}
        prospectIds={distributeIds}
        unassignedCount={unassigned.data?.total || 0}
        carteiraId={carteira}
        onDone={() => setSelectedIds([])}
      />

      <CarteirasDialog open={showCarteiras} onOpenChange={setShowCarteiras} />

      <MoveCarteiraDialog
        open={moveIds.length > 0}
        onOpenChange={(o) => !o && setMoveIds([])}
        prospectIds={moveIds}
        fromCarteiraId={moveIds.length === 1 ? [...items, ...dayItems].find((x) => x.id === moveIds[0])?.carteira_id || carteira : carteira}
        initialMode={moveMode}
        onDone={() => setSelectedIds([])}
      />

      {callProspect && (
        <ProspectCallsDialog
          open={!!callProspect}
          onOpenChange={(open) => !open && setCallProspect(null)}
          prospectId={callProspect.id}
          prospectName={callProspect.name}
          prospectPhone={callProspect.phone}
        />
      )}
    </MainLayout>
  );
}
