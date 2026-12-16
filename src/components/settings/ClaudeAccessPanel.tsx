import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Bot, Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, API_URL } from "@/lib/api";

type ApiToken = { id: string; name: string; token_prefix: string; last_used_at: string | null; created_at: string };

const MCP_URL = `${API_URL}/api/mcp`;
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "nunca");

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success(`${label} copiado`);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="relative min-w-0">
      <pre className="rounded-md bg-muted p-3 pr-12 text-xs whitespace-pre-wrap break-all font-mono">{text}</pre>
      <Button type="button" size="icon" variant="ghost" className="absolute right-1 top-1 h-8 w-8" onClick={copy} aria-label={`Copiar ${label}`}>
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      </Button>
    </div>
  );
}

/** Tokens pessoais para o Claude (Claude Code ou Claude Desktop) usar o CRM em nome do usuário */
export function ClaudeAccessPanel() {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);

  const load = async () => {
    try {
      setTokens(await api<ApiToken[]>("/api/api-tokens"));
    } catch {
      /* sem acesso ainda: lista vazia */
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const create = async () => {
    setCreating(true);
    try {
      const r = await api<ApiToken & { token: string }>("/api/api-tokens", { method: "POST", body: { name: name.trim() || "Claude" } });
      setNewToken(r.token);
      setName("");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao criar o token");
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (t: ApiToken) => {
    if (!confirm(`Revogar o token "${t.name}"? O Claude que usa ele perde o acesso na hora.`)) return;
    try {
      await api(`/api/api-tokens/${t.id}`, { method: "DELETE" });
      toast.success("Token revogado");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao revogar");
    }
  };

  const tk = newToken || "SEU_TOKEN";
  const codeCmd = `claude mcp add --transport http anatriello-crm ${MCP_URL} --header "Authorization: Bearer ${tk}"`;
  const desktopJson = JSON.stringify(
    {
      mcpServers: {
        "anatriello-crm": {
          command: "npx",
          args: ["-y", "mcp-remote", MCP_URL, "--header", "Authorization:${AUTH}"],
          env: { AUTH: `Bearer ${tk}` },
        },
      },
    },
    null,
    2
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Bot className="h-5 w-5" />Acesso do Claude ao CRM</CardTitle>
        <CardDescription>
          Conecte o Claude ao CRM para perguntar "o que está parado?", criar tarefas, mover cards e trabalhar a Carteira conversando.
          Ele age em seu nome, só onde você já tem acesso, e tudo fica no histórico marcado "via Claude".
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 min-w-0">
        <div className="space-y-2">
          <Label htmlFor="token-name">Novo token</Label>
          <div className="flex gap-2">
            <Input id="token-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex: Claude do notebook" maxLength={120} />
            <Button onClick={create} disabled={creating}>
              {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4 sm:mr-2" />}
              <span className="hidden sm:inline">Gerar token</span>
            </Button>
          </div>
        </div>

        {newToken && (
          <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 space-y-2">
            <p className="text-sm font-medium">Copie agora: este token não aparece de novo.</p>
            <CopyBlock text={newToken} label="Token" />
            <p className="text-xs text-muted-foreground">Os comandos abaixo já estão com ele. Não compartilhe: quem tiver o token age como você no CRM.</p>
          </div>
        )}

        <div className="space-y-2">
          <Label>Seus tokens</Label>
          {loading ? (
            <p className="text-sm text-muted-foreground">Carregando...</p>
          ) : tokens.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum token ainda.</p>
          ) : (
            <div className="rounded-lg border divide-y">
              {tokens.map((t) => (
                <div key={t.id} className="flex items-center gap-3 p-3 min-w-0">
                  <KeyRound className="h-4 w-4 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{t.name}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {t.token_prefix}… · criado em {fmt(t.created_at)} · último uso {fmt(t.last_used_at)}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => revoke(t)} title="Revogar"><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2 min-w-0">
          <Label>Como conectar</Label>
          <Tabs defaultValue="code">
            <TabsList>
              <TabsTrigger value="code">Claude Code</TabsTrigger>
              <TabsTrigger value="desktop">Claude Desktop</TabsTrigger>
            </TabsList>
            <TabsContent value="code" className="space-y-2">
              <p className="text-sm text-muted-foreground">Rode no terminal (troque SEU_TOKEN pelo token, se ainda não gerou):</p>
              <CopyBlock text={codeCmd} label="Comando" />
            </TabsContent>
            <TabsContent value="desktop" className="space-y-2">
              <p className="text-sm text-muted-foreground">
                No Claude Desktop: Configurações → Desenvolvedor → Editar configuração. Cole dentro do arquivo
                claude_desktop_config.json (precisa do Node instalado) e reinicie o Claude.
              </p>
              <CopyBlock text={desktopJson} label="Configuração" />
            </TabsContent>
          </Tabs>
          <p className="text-xs text-muted-foreground">
            Experimente: "quais cards estão parados há mais de 7 dias?", "o que tenho na Carteira hoje?",
            "cria uma tarefa para ligar para a Padaria Sol amanhã às 10h".
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
