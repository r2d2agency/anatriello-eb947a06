import { useQuery } from "@tanstack/react-query";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TemplateHeaderMediaField } from "@/components/campanhas/TemplateHeaderMediaField";
import { WelcomeMetaTemplate } from "@/hooks/use-crm-automation";
import { api } from "@/lib/api";

interface TemplateComponent {
  type?: string;
  format?: string;
  text?: string;
  buttons?: Array<{ type?: string; text?: string; url?: string }>;
}

interface MetaTemplate {
  id: string;
  name: string;
  language: string;
  connection_name?: string;
  components: TemplateComponent[] | null;
}

const findComponent = (components: TemplateComponent[], type: string) =>
  components.find((c) => (c.type || "").toUpperCase() === type);

/** Campos a preencher: variáveis do cabeçalho/corpo ({{1}} ou {{nome}}) e botões com link variável. */
function getParams(components: TemplateComponent[]) {
  const text = `${findComponent(components, "HEADER")?.text || ""} ${findComponent(components, "BODY")?.text || ""}`;
  const params = [...new Set(text.match(/\{\{\s*\w+\s*\}\}/g) || [])].map((key) => ({ key, label: key }));
  (findComponent(components, "BUTTONS")?.buttons || []).forEach((b, i) => {
    if (b.type === "URL" && b.url?.includes("{{")) {
      params.push({ key: `{{button_${i}}}`, label: `Link do botão "${b.text || i + 1}"` });
    }
  });
  return params;
}

function getMediaFormat(components: TemplateComponent[]) {
  const format = (findComponent(components, "HEADER")?.format || "").toUpperCase();
  return format === "IMAGE" || format === "VIDEO" || format === "DOCUMENT" ? format : null;
}

export function isWelcomeTemplateIncomplete(template?: WelcomeMetaTemplate | null) {
  if (!template?.name) return false;
  const components = (template.components || []) as TemplateComponent[];
  const keys = getParams(components).map((p) => p.key);
  if (getMediaFormat(components)) keys.push("{{header_media}}");
  return keys.some((key) => !template.params?.[key]?.trim());
}

interface Props {
  value?: WelcomeMetaTemplate | null;
  onChange: (template: WelcomeMetaTemplate | null) => void;
}

export function StageWelcomeTemplate({ value, onChange }: Props) {
  const { data: templates = [], isLoading, error } = useQuery({
    queryKey: ["meta-templates-approved"],
    queryFn: () => api<MetaTemplate[]>("/api/meta/_all/templates"),
  });

  const components = (value?.components || []) as TemplateComponent[];
  const params = getParams(components);
  const mediaFormat = getMediaFormat(components);
  const setParam = (key: string, v: string) =>
    value && onChange({ ...value, params: { ...value.params, [key]: v } });

  const selectedMissing = !!value?.id && !templates.some((t) => t.id === value.id);

  return (
    <div className="space-y-2">
      <Label className="text-[10px] text-muted-foreground">Conexão Meta API: template aprovado</Label>
      <Select
        value={value?.id || "none"}
        disabled={isLoading}
        onValueChange={(id) => {
          if (id === "none") return onChange(null);
          const t = templates.find((x) => x.id === id);
          if (t) onChange({ id: t.id, name: t.name, language: t.language, components: t.components || [], params: {} });
        }}
      >
        <SelectTrigger className="h-8 text-xs">
          <SelectValue placeholder="Selecione um template" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Nenhum template</SelectItem>
          {selectedMissing && <SelectItem value={value!.id}>{value!.name}</SelectItem>}
          {templates.map((t) => (
            <SelectItem key={t.id} value={t.id}>
              {t.name} ({t.language}){t.connection_name ? ` · ${t.connection_name}` : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? (
        <p className="text-[10px] text-destructive">Não foi possível carregar os templates.</p>
      ) : !isLoading && templates.length === 0 ? (
        <p className="text-[10px] text-muted-foreground">
          Nenhum template aprovado. Sincronize em Templates Meta.
        </p>
      ) : selectedMissing && !isLoading ? (
        <p className="text-[10px] text-destructive">Este template não está mais na lista de aprovados.</p>
      ) : null}

      {value?.name && (
        <p className="text-xs whitespace-pre-wrap rounded border bg-muted/50 p-2">
          {findComponent(components, "BODY")?.text || value.name}
        </p>
      )}

      {mediaFormat && (
        <TemplateHeaderMediaField
          format={mediaFormat}
          value={value?.params?.["{{header_media}}"] || ""}
          onChange={(url) => setParam("{{header_media}}", url)}
        />
      )}

      {params.map((p) => (
        <div key={p.key} className="space-y-1">
          <Label className="text-[10px] text-muted-foreground">{p.label}</Label>
          <Input
            className="h-7 text-xs"
            placeholder="Ex.: {primeiro_nome}"
            value={value?.params?.[p.key] || ""}
            onChange={(e) => setParam(p.key, e.target.value)}
          />
        </div>
      ))}
      {isWelcomeTemplateIncomplete(value) && (
        <p className="text-[10px] text-destructive">Preencha todos os campos do template para salvar.</p>
      )}
    </div>
  );
}
