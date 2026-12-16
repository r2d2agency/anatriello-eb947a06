import { Fragment, useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Checkbox } from "@/components/ui/checkbox";
import {
  FileSpreadsheet,
  Upload,
  Loader2,
  Trash2,
  Edit,
  Building2,
  Check,
  X,
  Pause,
  Play,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useCRMSegments } from "@/hooks/use-crm-config";
import { segmentKey } from "@/lib/segment-match";
import { CompanyImportSegments, SegmentRow, buildSegmentRows, isSegmentRowPending } from "./CompanyImportSegments";

interface ImportedCompany {
  name: string;
  cnpj?: string;
  email?: string;
  phone?: string;
  city?: string;
  state?: string;
  address?: string;
  website?: string;
  notes?: string;
  razao_social?: string;
  nome_fantasia?: string;
  zip_code?: string;
  /** Nome ou e-mail do usuário responsável */
  owner?: string;
  /** Colunas sem campo próprio, guardadas como informação extra */
  custom_fields?: Record<string, string>;
  /** Texto da coluna de segmento na planilha */
  segment?: string;
  selected: boolean;
}

interface ColumnMapping {
  name: string;
  cnpj?: string;
  email?: string;
  phone?: string;
  city?: string;
  state?: string;
  address?: string;
  website?: string;
  notes?: string;
  segment?: string;
  razao_social?: string;
  nome_fantasia?: string;
  zip_code?: string;
  owner?: string;
  street?: string;
  number?: string;
  complement?: string;
  district?: string;
}

interface CompanyToImport extends Partial<Omit<ImportedCompany, "segment">> {
  segment_id?: string;
  /** Segmento a cadastrar na importação */
  segment_name?: string;
}

interface CompanyImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Empresas por envio: pequeno o bastante para não pesar no banco, grande o bastante para ser rápido */
const BATCH = 1000;
/** Linhas mostradas na revisão (todas são importadas) */
const PREVIEW = 200;
type Duplicates = "skip" | "update";
type Totals = { done: number; imported: number; updated: number; skipped: number; failed: number };
type ImportState = {
  total: number; totals: Totals; startedAt: number; status: "running" | "paused" | "error" | "done" | "cancelled"; error?: string;
};
const ZERO: Totals = { done: 0, imported: 0, updated: 0, skipped: 0, failed: 0 };
const fmt = (n: number) => n.toLocaleString("pt-BR");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lê a planilha num worker (não trava a tela) */
function readSpreadsheet(file: File): Promise<{ headers: string[]; rows: string[][] }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../../workers/spreadsheet.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      worker.terminate();
      if (e.data?.ok) resolve({ headers: e.data.headers, rows: e.data.rows });
      else reject(new Error(e.data?.error || "Erro ao ler a planilha"));
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || "Erro ao ler a planilha")); };
    file.arrayBuffer().then((buf) => worker.postMessage(buf, [buf]), reject);
  });
}

// Nomes de coluna que cada campo reconhece (o primeiro é o preferido)
const FIELD_ALIASES: Record<keyof ColumnMapping, string[]> = {
  name: ["nome fantasia", "nome", "fantasia", "nome da empresa", "empresa", "company", "name", "organizacao", "razao social"],
  razao_social: ["razao social", "nome empresarial"],
  nome_fantasia: ["nome fantasia", "fantasia"],
  cnpj: ["cnpj", "cpf/cnpj", "cnpj/cpf", "documento", "tax id", "ein"],
  email: ["e-mail", "email", "correio eletronico"],
  phone: ["telefone", "fone", "phone", "telefone principal", "tel"],
  city: ["cidade", "municipio", "city"],
  state: ["estado", "uf", "state"],
  zip_code: ["cep", "codigo postal", "zip"],
  address: ["endereco", "endereco completo", "address"],
  street: ["rua", "logradouro", "avenida"],
  number: ["numero", "nº", "n"],
  complement: ["complemento"],
  district: ["bairro"],
  website: ["website", "site", "url", "pagina"],
  notes: ["observacao", "observacoes", "obs", "notas", "notes", "descricao"],
  segment: ["segmento", "categoria", "setor", "ramo", "nicho", "segmentacao", "area de atuacao", "segment"],
  owner: ["usuario responsavel", "responsavel", "vendedor", "consultor", "owner", "atendente"],
};

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/**
 * Liga cada campo à coluna mais parecida: nome igual vale mais que "começa com",
 * que vale mais que "contém". Cada coluna vai para um campo só.
 */
function detectColumnMapping(headers: string[]): ColumnMapping {
  const options: { field: keyof ColumnMapping; header: string; score: number }[] = [];
  for (const header of headers) {
    const h = normalizeText(header);
    if (!h || /^(codigo|cod\.?|id)\b/.test(h)) continue;
    for (const [field, aliases] of Object.entries(FIELD_ALIASES) as [keyof ColumnMapping, string[]][]) {
      aliases.forEach((alias, i) => {
        let score = 0;
        if (h === alias) score = 300;
        else if (h.startsWith(alias + " ")) score = 200;
        else if (alias.length >= 4 && h.includes(alias)) score = 100;
        if (score) options.push({ field, header, score: score - i });
      });
    }
  }
  options.sort((a, b) => b.score - a.score);
  const mapping: ColumnMapping = { name: "" };
  const used = new Set<string>();
  for (const o of options) {
    if (o.field === "name" || mapping[o.field] || used.has(o.header)) continue;
    mapping[o.field] = o.header;
    used.add(o.header);
  }
  // O nome que aparece no sistema pode repetir a coluna do nome fantasia ou da razão social
  const ownName = options.find((o) => o.field === "name" && !used.has(o.header));
  mapping.name = mapping.nome_fantasia || ownName?.header || mapping.razao_social || "";
  return mapping;
}

function normalizeValue(value: string, field: string): string {
  if (!value) return "";
  
  // For numeric values like CNPJ, just keep digits
  if (field === "cnpj") {
    return value.replace(/\D/g, "");
  }
  
  // For phone, normalize but keep some formatting
  if (field === "phone") {
    return value.replace(/[^+\-() \d]/g, "").trim();
  }
  
  return value.trim();
}

export function CompanyImportDialog({
  open,
  onOpenChange,
}: CompanyImportDialogProps) {
  const qc = useQueryClient();
  const UNMAPPED_VALUE = "__unmapped__";
  const [step, setStep] = useState<"upload" | "mapping" | "segments" | "preview" | "importing">("upload");
  const [segmentRows, setSegmentRows] = useState<SegmentRow[]>([]);
  const [duplicates, setDuplicates] = useState<Duplicates>("skip");
  /** Colunas sem campo que serão guardadas como informação extra */
  const [extraCols, setExtraCols] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<string[][]>([]);
  const [progress, setProgress] = useState<ImportState | null>(null);
  const run = useRef<{ stop: boolean; next: number; payload: CompanyToImport[]; totals: Totals } | null>(null);
  const { user } = useAuth();
  const canCreateSegments = user?.is_superadmin || ["owner", "admin", "manager"].includes(user?.role || "");
  const { data: segments = [], isLoading: loadingSegments } = useCRMSegments();
  const [isDragging, setIsDragging] = useState(false);
  const [columns, setColumns] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>({ name: "" });
  const [companies, setCompanies] = useState<ImportedCompany[]>([]);
  const [editingCompany, setEditingCompany] = useState<number | null>(null);

  const resetState = () => {
    setStep("upload");
    setColumns([]);
    setMapping({ name: "" });
    setCompanies([]);
    setSegmentRows([]);
    setDuplicates("skip");
    setEditingCompany(null);
    setHeaders([]);
    setRawRows([]);
    setProgress(null);
    setReading(null);
    run.current = null;
  };

  const running = progress?.status === "running";
  const handleClose = () => {
    if (running && !confirm("A importação está em andamento. Parar e fechar? O que já foi importado fica salvo.")) return;
    if (run.current) run.current.stop = true;
    if (progress && progress.totals.done > 0) {
      qc.invalidateQueries({ queryKey: ["crm-companies"] });
      qc.invalidateQueries({ queryKey: ["crm-segments"] });
    }
    resetState();
    onOpenChange(false);
  };

  const parseExcelFile = useCallback(async (file: File) => {
    setReading(file.name);
    try {
      const { headers: hs, rows } = await readSpreadsheet(file);
      if (!rows.length) {
        alert("Arquivo vazio ou sem dados válidos");
        return;
      }
      setHeaders(hs);
      setColumns(hs.filter(Boolean));
      const auto = detectColumnMapping(hs);
      setMapping(auto);
      const mapped = new Set(Object.values(auto).filter(Boolean));
      setExtraCols(new Set(hs.filter((h) => h && !mapped.has(h))));
      setRawRows(rows);
      setCompanies([]);
      setSegmentRows([]);
      setStep("mapping");
    } catch (error) {
      console.error("Error parsing Excel:", error);
      alert("Erro ao processar arquivo. Verifique o formato.");
    } finally {
      setReading(null);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file && /\.(xlsx|xls|csv)$/i.test(file.name)) {
        parseExcelFile(file);
      } else {
        alert("Por favor, envie um arquivo Excel (.xlsx, .xls) ou .csv");
      }
    },
    [parseExcelFile]
  );

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      parseExcelFile(file);
    }
  };

  const segmentByKey = new Map(segmentRows.map((r) => [r.key, r]));

  const applyMapping = () => {
    if (!mapping.name) {
      alert("Selecione a coluna obrigatória (Nome da Empresa)");
      return;
    }

    const col = (h?: string) => (h ? headers.indexOf(h) : -1);
    const idx = {
      name: col(mapping.name), cnpj: col(mapping.cnpj), email: col(mapping.email), phone: col(mapping.phone), city: col(mapping.city),
      state: col(mapping.state), address: col(mapping.address), website: col(mapping.website), notes: col(mapping.notes), segment: col(mapping.segment),
      razao_social: col(mapping.razao_social), nome_fantasia: col(mapping.nome_fantasia), zip_code: col(mapping.zip_code), owner: col(mapping.owner),
      street: col(mapping.street), number: col(mapping.number), complement: col(mapping.complement), district: col(mapping.district),
    };
    const mappedCols = new Set(Object.values(mapping).filter(Boolean));
    const extras = headers.map((h, i) => [h, i] as const).filter(([h]) => h && extraCols.has(h) && !mappedCols.has(h));
    /** Rua, número - complemento - bairro (quando não há coluna de endereço completo) */
    const address = (r: string[]) => {
      const full = get(r, idx.address);
      if (full) return full;
      const street = [get(r, idx.street), get(r, idx.number)].filter(Boolean).join(", ");
      return [street, get(r, idx.complement), get(r, idx.district)].filter(Boolean).join(" - ") || undefined;
    };
    const extraOf = (r: string[]) => {
      const out: Record<string, string> = {};
      for (const [h, i] of extras) if (r[i]) out[h] = r[i];
      return Object.keys(out).length ? out : undefined;
    };
    const get = (r: string[], i: number) => (i >= 0 ? r[i] || undefined : undefined);
    const mappedCompanies: ImportedCompany[] = rawRows.map((r) => ({
      name: get(r, idx.name) || get(r, idx.nome_fantasia) || get(r, idx.razao_social) || "Sem nome",
      cnpj: idx.cnpj >= 0 ? normalizeValue(r[idx.cnpj], "cnpj") || undefined : undefined,
      email: get(r, idx.email),
      phone: idx.phone >= 0 ? normalizeValue(r[idx.phone], "phone") || undefined : undefined,
      city: get(r, idx.city),
      state: get(r, idx.state),
      address: address(r),
      razao_social: get(r, idx.razao_social),
      nome_fantasia: get(r, idx.nome_fantasia),
      zip_code: get(r, idx.zip_code),
      owner: get(r, idx.owner),
      custom_fields: extraOf(r),
      website: get(r, idx.website),
      notes: get(r, idx.notes),
      segment: get(r, idx.segment),
      selected: true,
    }));

    const validCompanies = mappedCompanies.filter((c) => c.name && c.name !== "Sem nome");
    // Voltar ao mapeamento não pode apagar as escolhas já feitas
    const rows = buildSegmentRows(validCompanies.map((c) => c.segment || ""), segments)
      .map((row) => {
        const previous = segmentByKey.get(row.key);
        return previous ? { ...row, choice: previous.choice, segmentId: previous.segmentId, newName: previous.newName } : row;
      });
    setCompanies(validCompanies);
    setSegmentRows(rows);
    setStep(rows.length > 0 ? "segments" : "preview");
  };

  /** Nome do segmento com que a empresa será gravada */
  const getSegmentLabel = (company: ImportedCompany) => {
    const row = segmentByKey.get(segmentKey(company.segment || ""));
    if (row?.choice === "create") return `${row.newName.trim()} (novo)`;
    return row?.choice === "link" ? segments.find((s) => s.id === row.segmentId)?.name || "-" : "-";
  };

  const toggleCompanySelection = (index: number) => {
    setCompanies((prev) => prev.map((c, i) => (i === index ? { ...c, selected: !c.selected } : c)));
  };

  const toggleSelectAll = () => {
    const allSelected = companies.every((c) => c.selected);
    setCompanies((prev) => prev.map((c) => ({ ...c, selected: !allSelected })));
  };

  const deleteCompany = (index: number) => {
    setCompanies((prev) => prev.filter((_, i) => i !== index));
  };

  const updateCompany = (index: number, updates: Partial<ImportedCompany>) => {
    setCompanies((prev) => prev.map((c, i) => (i === index ? { ...c, ...updates } : c)));
  };

  /** Manda os lotes um atrás do outro; tenta de novo 3 vezes antes de pausar */
  const runBatches = async () => {
    const r = run.current;
    if (!r) return;
    setProgress((p) => p && { ...p, status: "running", error: undefined });
    while (r.next < r.payload.length) {
      if (r.stop) {
        setProgress((p) => p && { ...p, status: "cancelled" });
        return;
      }
      const batch = r.payload.slice(r.next, r.next + BATCH);
      let res: { imported: number; updated?: number; skipped?: number; failed?: number } | null = null;
      let lastError = "";
      for (let attempt = 0; attempt < 3 && !res; attempt++) {
        try {
          res = await api("/api/crm/companies/import", { method: "POST", body: { companies: batch, duplicates } });
        } catch (e) {
          lastError = e instanceof Error ? e.message : "Erro ao enviar";
          // Erro de permissão não adianta repetir
          if (/segmento|permiss|403/i.test(lastError)) break;
          await wait(1500 * (attempt + 1));
        }
      }
      if (!res) {
        setProgress((p) => p && { ...p, status: "error", error: lastError });
        return;
      }
      r.next += batch.length;
      r.totals = {
        done: r.totals.done + batch.length,
        imported: r.totals.imported + (res.imported || 0),
        updated: r.totals.updated + (res.updated || 0),
        skipped: r.totals.skipped + (res.skipped || 0),
        failed: r.totals.failed + (res.failed || 0),
      };
      setProgress((p) => p && { ...p, totals: r.totals });
    }
    setProgress((p) => p && { ...p, status: "done" });
    qc.invalidateQueries({ queryKey: ["crm-companies"] });
    qc.invalidateQueries({ queryKey: ["crm-segments"] });
  };

  const handleImport = () => {
    const payload: CompanyToImport[] = [];
    for (const c of companies) {
      if (!c.selected || !c.name) continue;
      const row = segmentByKey.get(segmentKey(c.segment || ""));
      payload.push({
        name: c.name, cnpj: c.cnpj, email: c.email, phone: c.phone, city: c.city, state: c.state,
        address: c.address, website: c.website, notes: c.notes,
        razao_social: c.razao_social, nome_fantasia: c.nome_fantasia, zip_code: c.zip_code, owner: c.owner, custom_fields: c.custom_fields,
        segment_id: row?.choice === "link" ? row.segmentId || undefined : undefined,
        segment_name: row?.choice === "create" ? row.newName.trim() : undefined,
      });
    }
    if (payload.length === 0) {
      alert("Nenhuma empresa válida para importar");
      return;
    }
    run.current = { stop: false, next: 0, payload, totals: { ...ZERO } };
    setProgress({ total: payload.length, totals: { ...ZERO }, startedAt: Date.now(), status: "running" });
    setStep("importing");
    runBatches();
  };

  const selectedCount = companies.filter((c) => c.selected).length;

  const OPTIONAL_FIELDS: { key: keyof ColumnMapping; label: string }[] = [
    { key: "razao_social", label: "Razão Social" },
    { key: "nome_fantasia", label: "Nome Fantasia" },
    { key: "cnpj", label: "CNPJ" },
    { key: "email", label: "E-mail" },
    { key: "phone", label: "Telefone" },
    { key: "city", label: "Cidade" },
    { key: "state", label: "Estado" },
    { key: "zip_code", label: "CEP" },
    { key: "address", label: "Endereço completo" },
    { key: "street", label: "Rua" },
    { key: "number", label: "Número" },
    { key: "complement", label: "Complemento" },
    { key: "district", label: "Bairro" },
    { key: "website", label: "Website" },
    { key: "notes", label: "Observações" },
    { key: "segment", label: "Segmento" },
    { key: "owner", label: "Usuário responsável" },
  ];
  const mappedNow = new Set(Object.values(mapping).filter(Boolean));
  const unmapped = columns.filter((c) => !mappedNow.has(c));

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-4xl w-[95vw] h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader className="flex-shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            Importar Empresas do Excel
          </DialogTitle>
          <DialogDescription>
            {step === "upload" && "Arraste um arquivo Excel ou clique para selecionar"}
            {step === "mapping" && "Mapeie as colunas da planilha para os campos"}
            {step === "segments" && "Ligue os segmentos da planilha aos do sistema"}
            {step === "preview" && "Revise as empresas antes de importar"}
            {step === "importing" && "Importando em lotes. Pode acompanhar por aqui."}
          </DialogDescription>
        </DialogHeader>

        {/* Step Indicator */}
        <div className="flex items-center gap-2 py-2 flex-shrink-0">
          {[
            ["upload", "Upload"],
            ["mapping", "Mapeamento"],
            ...(segmentRows.length > 0 ? [["segments", "Segmentos"]] : []),
            ["preview", "Preview"],
            ["importing", "Importação"],
          ].map(([key, label], i) => (
            <Fragment key={key}>
              {i > 0 && <div className="flex-1 h-px bg-border" />}
              <div className={cn("flex items-center gap-1", step === key ? "text-primary" : "text-muted-foreground")}>
                <div className={cn("w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium", step === key ? "bg-primary text-primary-foreground" : "bg-muted")}>{i + 1}</div>
                <span className={cn("text-sm", step !== key && "hidden sm:inline")}>{label}</span>
              </div>
            </Fragment>
          ))}
        </div>

        <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* Upload Step */}
          {step === "upload" && (
            <div
              className={cn(
                "border-2 border-dashed rounded-lg p-12 text-center transition-colors",
                isDragging ? "border-primary bg-primary/5" : "border-border"
              )}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
            >
              {reading ? (
                <div className="space-y-3">
                  <Loader2 className="h-10 w-10 mx-auto animate-spin text-primary" />
                  <p className="font-medium">Lendo a planilha...</p>
                  <p className="text-sm text-muted-foreground">{reading}<br />Planilhas grandes podem levar até 1 minuto. A tela continua funcionando.</p>
                </div>
              ) : <>
              <Upload className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
              <p className="text-lg font-medium mb-2">Arraste seu arquivo Excel aqui</p>
              <p className="text-muted-foreground mb-4">ou</p>
              <Label htmlFor="company-file-upload" className="cursor-pointer">
                <Button variant="outline" asChild>
                  <span>Selecionar Arquivo</span>
                </Button>
                <Input
                  id="company-file-upload"
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={handleFileSelect}
                />
              </Label>
              <p className="text-xs text-muted-foreground mt-4">
                Formatos suportados: .xlsx, .xls, .csv · planilhas grandes são importadas em lotes
              </p>
              </>}
            </div>
          )}

          {/* Mapping Step */}
          {step === "mapping" && (
            <div className="space-y-4 overflow-auto">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {/* Required field */}
                <div className="space-y-2">
                  <Label>Nome da Empresa *</Label>
                  <Select value={mapping.name} onValueChange={(v) => setMapping((m) => ({ ...m, name: v }))}>
                    <SelectTrigger>
                      <SelectValue placeholder="Selecione a coluna" />
                    </SelectTrigger>
                    <SelectContent>
                      {columns.map((col) => (
                        <SelectItem key={col} value={col}>{col}</SelectItem>
                      ))}</SelectContent>
                  </Select>
                </div>

                {/* Optional fields */}
                {OPTIONAL_FIELDS.map((field) => (
                  <div key={field.key} className="space-y-2">
                    <Label>{field.label}</Label>
                    <Select
                      value={mapping[field.key] ?? UNMAPPED_VALUE}
                      onValueChange={(v) =>
                        setMapping((m) => ({
                          ...m,
                          [field.key]: v === UNMAPPED_VALUE ? undefined : v,
                        }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione a coluna" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={UNMAPPED_VALUE}>Não mapear</SelectItem>
                        {columns.map((col) => (
                          <SelectItem key={col} value={col}>{col}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>

              <div className="rounded-lg bg-muted/50 p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">Outras colunas: guardar como informação extra da empresa</p>
                  {unmapped.length > 0 && (
                    <div className="flex gap-2 text-xs">
                      <button type="button" className="underline" onClick={() => setExtraCols(new Set(unmapped))}>Marcar todas</button>
                      <button type="button" className="underline" onClick={() => setExtraCols(new Set())}>Nenhuma</button>
                    </div>
                  )}
                </div>
                {unmapped.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Todas as colunas já estão ligadas a um campo.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {unmapped.map((col) => {
                      const on = extraCols.has(col);
                      return (
                        <button key={col} type="button"
                          onClick={() => setExtraCols((s) => { const n = new Set(s); if (on) n.delete(col); else n.add(col); return n; })}
                          className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs transition",
                            on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground line-through")}>
                          {on ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}{col}
                        </button>
                      );
                    })}
                  </div>
                )}
                <p className="mt-2 text-xs text-muted-foreground">As marcadas aparecem na ficha da empresa, em "Outras informações". As riscadas não são importadas.</p>
              </div>

              <div className="rounded-lg bg-accent/50 p-4">
                <p className="text-sm text-muted-foreground">
                  <strong>Dica:</strong> O sistema detecta automaticamente colunas como "Empresa", "CNPJ", "Telefone", etc. Você pode ajustar manualmente se necessário.
                </p>
              </div>

              <div className="flex justify-between pt-4">
                <Button variant="outline" onClick={() => setStep("upload")}>Voltar</Button>
                <Button onClick={applyMapping} disabled={!!mapping.segment && loadingSegments}>Continuar</Button>
              </div>
            </div>
          )}

          {/* Segments Step */}
          {step === "segments" && (
            <div className="flex min-h-0 flex-1 flex-col gap-4">
              <CompanyImportSegments rows={segmentRows} segments={segments} canCreate={!!canCreateSegments} onChange={setSegmentRows} />
              <div className="flex flex-shrink-0 justify-between pt-2">
                <Button variant="outline" onClick={() => setStep("mapping")}>Voltar</Button>
                <Button onClick={() => setStep("preview")} disabled={segmentRows.some(isSegmentRowPending)}>Continuar</Button>
              </div>
            </div>
          )}

          {/* Preview Step */}
          {step === "preview" && (
            <div className="flex flex-col gap-4 min-h-0 flex-1">
              {/* Stats */}
              <div className="flex items-center gap-3 flex-wrap">
                <Badge variant="secondary">{fmt(selectedCount)} selecionadas</Badge>
                <Badge variant="outline">{fmt(companies.length)} na planilha</Badge>
                {companies.length > PREVIEW && (
                  <span className="text-xs text-muted-foreground">Mostrando as {PREVIEW} primeiras. Todas as selecionadas serão importadas.</span>
                )}
              </div>
              <div className="rounded-lg border p-3">
                <p className="mb-2 text-sm font-medium">Se a empresa já existir (mesmo CNPJ ou mesmo nome e cidade)</p>
                <RadioGroup value={duplicates} onValueChange={(v) => setDuplicates(v as Duplicates)} className="gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <RadioGroupItem value="skip" />Ignorar a duplicada (recomendado)
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <RadioGroupItem value="update" />Completar os campos vazios da que já existe
                  </label>
                </RadioGroup>
              </div>

              {/* Table */}
              <ScrollArea className="flex-1 border rounded-lg">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[40px]">
                        <Checkbox
                          checked={companies.length > 0 && selectedCount === companies.length}
                          onCheckedChange={toggleSelectAll}
                        />
                      </TableHead>
                      <TableHead>Empresa</TableHead>
                      <TableHead>CNPJ</TableHead>
                      <TableHead>Telefone</TableHead>
                      <TableHead>E-mail</TableHead>
                      <TableHead>Cidade/UF</TableHead>
                      {segmentRows.length > 0 && <TableHead>Segmento</TableHead>}
                      <TableHead className="w-[80px]">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {companies.slice(0, PREVIEW).map((company, index) => (
                      <TableRow key={index} className={cn(!company.selected && "opacity-50")}>
                        <TableCell>
                          <Checkbox
                            checked={company.selected}
                            onCheckedChange={() => toggleCompanySelection(index)}
                          />
                        </TableCell>
                        <TableCell>
                          {editingCompany === index ? (
                            <Input
                              value={company.name}
                              onChange={(e) => updateCompany(index, { name: e.target.value })}
                              className="h-8"
                              autoFocus
                              onBlur={() => setEditingCompany(null)}
                              onKeyDown={(e) => e.key === "Enter" && setEditingCompany(null)}
                            />
                          ) : (
                            <div className="flex items-center gap-2">
                              <Building2 className="h-4 w-4 text-muted-foreground" />
                              <span className="font-medium">{company.name}</span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-sm">{company.cnpj || "-"}</TableCell>
                        <TableCell>{company.phone || "-"}</TableCell>
                        <TableCell>{company.email || "-"}</TableCell>
                        <TableCell>
                          {company.city || company.state
                            ? `${company.city || ""}${company.city && company.state ? "/" : ""}${company.state || ""}`
                            : "-"}</TableCell>
                        {segmentRows.length > 0 && <TableCell>{getSegmentLabel(company)}</TableCell>}
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => setEditingCompany(index)}
                            >
                              <Edit className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-destructive hover:text-destructive"
                              onClick={() => deleteCompany(index)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>

              {/* Actions */}
              <div className="flex justify-between pt-2 flex-shrink-0">
                <Button variant="outline" onClick={() => setStep(segmentRows.length > 0 ? "segments" : "mapping")}>
                  Voltar
                </Button>
                <Button onClick={handleImport} disabled={selectedCount === 0}>
                  <Check className="h-4 w-4 mr-2" />
                  Importar {fmt(selectedCount)} empresas
                </Button>
              </div>
            </div>
          )}

          {step === "importing" && progress && <ImportProgress state={progress}
            onPause={() => { if (run.current) run.current.stop = true; }}
            onResume={() => { if (run.current) { run.current.stop = false; runBatches(); } }}
            onClose={handleClose} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}


function ImportProgress({ state, onPause, onResume, onClose }: {
  state: ImportState; onPause: () => void; onResume: () => void; onClose: () => void;
}) {
  const { total, totals, status } = state;
  const pct = total ? Math.round((totals.done / total) * 100) : 0;
  const elapsed = (Date.now() - state.startedAt) / 1000;
  const rate = totals.done && elapsed ? totals.done / elapsed : 0;
  const left = rate ? Math.max(0, (total - totals.done) / rate) : 0;
  const eta = left > 90 ? `cerca de ${Math.ceil(left / 60)} min` : `cerca de ${Math.ceil(left)} s`;
  const Stat = ({ label, value, className }: { label: string; value: number; className?: string }) => (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("text-2xl font-semibold tabular-nums", className)}>{fmt(value)}</p>
    </div>
  );
  return (
    <div className="flex flex-col gap-5 overflow-auto py-2">
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="font-medium">
            {status === "done" ? "Importação concluída" : status === "cancelled" ? "Importação pausada" : status === "error" ? "Parou num erro" : "Importando..."}
          </span>
          <span className="tabular-nums text-muted-foreground">{fmt(totals.done)} de {fmt(total)} ({pct}%)</span>
        </div>
        <Progress value={pct} className="h-3" />
        {status === "running" && totals.done > 0 && <p className="text-xs text-muted-foreground">Faltam {eta} · lotes de {fmt(BATCH)}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Importadas" value={totals.imported} className="text-emerald-600" />
        <Stat label="Duplicadas ignoradas" value={totals.skipped} className="text-amber-600" />
        <Stat label="Já existiam e foram completadas" value={totals.updated} className="text-sky-600" />
        <Stat label="Com erro" value={totals.failed} className={totals.failed ? "text-destructive" : undefined} />
      </div>
      {status === "error" && (
        <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          {state.error || "Erro ao enviar"}. O que já foi importado está salvo. Tente continuar de onde parou.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {status === "running" && <Button variant="outline" onClick={onPause}><Pause className="mr-2 h-4 w-4" />Pausar</Button>}
        {(status === "cancelled" || status === "error") && (
          <Button onClick={onResume}><Play className="mr-2 h-4 w-4" />Continuar de onde parou</Button>
        )}
        {status !== "running" && <Button variant={status === "done" ? "default" : "outline"} onClick={onClose}>{status === "done" ? "Concluir" : "Fechar"}</Button>}
      </div>
    </div>
  );
}
