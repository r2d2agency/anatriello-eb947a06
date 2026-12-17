// Avisos automáticos: uma conexão, três chaves e um teste
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useSaveWhatsappSettings, useTestWhatsapp, useWhatsappSettings, type WhatsappSettings } from "@/hooks/use-smartroute-redelivery";

const KINDS = [
  { key: "driver_on", title: "Motorista", text: "Quando a rota é liberada ou muda." },
  { key: "customer_on", title: "Cliente", text: "Quando o motorista inicia a rota, com a previsão de chegada e o link para acompanhar. Vai para o celular do cadastro do cliente." },
  { key: "supervisor_on", title: "Supervisor", text: "Só quando há problema: não entregue, entrega parcial, ocorrência ou produto vencido." },
] as const;
const VARS = {
  motorista: "{motorista} {data} {entregas} {saida} {primeira} {link}",
  cliente: "{empresa} {cliente} {pedido} {horario} {link}",
};
const STATUS: Record<string, string> = { pendente: "Na fila", enviando: "Enviando", enviado: "Enviado", erro: "Não enviado" };
const WHO: Record<string, string> = { motorista: "Motorista", cliente: "Cliente", supervisor: "Supervisor" };

export function WhatsappTab() {
  const { data, error } = useWhatsappSettings();
  const save = useSaveWhatsappSettings();
  const test = useTestWhatsapp();
  const [draft, setDraft] = useState<Partial<WhatsappSettings>>({});
  const [phone, setPhone] = useState("");
  if (!data) return <p className="text-sm text-muted-foreground p-4">{error ? (error as Error).message : "Carregando…"}</p>;

  const s: WhatsappSettings = { ...data.settings, ...draft };
  const set = (p: Partial<WhatsappSettings>) => setDraft((d) => ({ ...d, ...p }));
  const conn = data.connections.find((c) => c.id === s.connection_id);
  const dirty = Object.keys(draft).length > 0;
  const submit = () => save.mutate(s, { onSuccess: () => { setDraft({}); toast.success("Avisos salvos"); }, onError: (e: any) => { toast.error(e.message); } });
  const sendTest = (kind: string) => test.mutate({ connection_id: s.connection_id!, phone, kind, texts: s.texts }, {
    onSuccess: () => toast.success("Teste enviado. Confira o celular."), onError: (e: any) => { toast.error(e.message); },
  });

  return (
    <div className="space-y-4 max-w-2xl">
      <Card>
        <CardHeader><CardTitle className="text-base">Avisos automáticos no WhatsApp</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="sr-conn">1. Qual conexão envia os avisos?</Label>
            <Select value={s.connection_id || "none"} onValueChange={(v) => set(v === "none"
              ? { connection_id: null, driver_on: false, customer_on: false, supervisor_on: false } : { connection_id: v })}>
              <SelectTrigger id="sr-conn" className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Nenhuma (não envia nada)</SelectItem>
                {data.connections.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.connected ? "" : " (desconectada)"}</SelectItem>)}
              </SelectContent>
            </Select>
            {!data.connections.length && <p className="text-sm text-amber-700 mt-1">Nenhuma conexão serve para isso ainda. Crie uma em <Link className="underline" to="/conexao">Conexões</Link>.</p>}
            {conn && !conn.connected && <p className="text-sm text-amber-700 mt-1">Esta conexão está desconectada: os avisos não vão sair até você conectar.</p>}
            {conn && data.test_mode && !conn.released && <p className="text-sm text-amber-700 mt-1">O sistema está em modo teste. Para esta conexão enviar de verdade, libere o envio dela em <Link className="underline" to="/conexao">Conexões</Link>.</p>}
          </div>

          <fieldset disabled={!s.connection_id} className="space-y-3">
            <legend className="text-sm font-medium">2. Quem recebe?</legend>
            {KINDS.map((k) => (
              <div key={k.key} className="flex items-start justify-between gap-3 border-t pt-3">
                <div><Label htmlFor={k.key}>{k.title}</Label><p className="text-xs text-muted-foreground">{k.text}</p></div>
                <Switch id={k.key} disabled={!s.connection_id} checked={s[k.key]} onCheckedChange={(v) => set({ [k.key]: v })} />
              </div>
            ))}
            {s.supervisor_on && (
              <div>
                <Label htmlFor="sr-phones">Celular de quem recebe os problemas</Label>
                <Input id="sr-phones" value={s.supervisor_phones} onChange={(e) => set({ supervisor_phones: e.target.value })} placeholder="17 99999-9999, 17 98888-8888" />
                <p className="text-xs text-muted-foreground mt-1">Para mais de uma pessoa, separe por vírgula.</p>
              </div>
            )}
          </fieldset>

          <details className="border-t pt-3">
            <summary className="cursor-pointer text-sm font-medium">Mudar os textos (opcional)</summary>
            <div className="space-y-3 mt-3">
              {(["motorista", "cliente"] as const).map((k) => (
                <div key={k}>
                  <Label htmlFor={`sr-text-${k}`}>Mensagem para {k === "cliente" ? "o cliente" : "o motorista"}</Label>
                  <Textarea id={`sr-text-${k}`} rows={4} value={s.texts[k]} onChange={(e) => set({ texts: { ...s.texts, [k]: e.target.value } })} />
                  <p className="text-xs text-muted-foreground mt-1">O sistema troca sozinho: {VARS[k]}. Em branco, volta ao texto padrão.</p>
                </div>
              ))}
            </div>
          </details>

          <Button onClick={submit} disabled={!dirty || save.isPending}>Salvar avisos</Button>
        </CardContent>
      </Card>

      {s.connection_id && (
        <Card>
          <CardHeader><CardTitle className="text-base">Testar antes</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm text-muted-foreground">Manda um exemplo só para o número que você digitar.</p>
            <div className="flex flex-wrap gap-2">
              <Input className="w-48" aria-label="Celular para o teste" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="17 99999-9999" inputMode="tel" />
              <Button variant="outline" disabled={!phone || test.isPending} onClick={() => sendTest("cliente")}>Como cliente</Button>
              <Button variant="outline" disabled={!phone || test.isPending} onClick={() => sendTest("motorista")}>Como motorista</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {data.messages.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Últimos avisos</CardTitle></CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {data.messages.map((m) => (
                <li key={m.id} className="py-2">
                  <details>
                    <summary className="cursor-pointer flex items-center justify-between gap-2">
                      <span className="min-w-0"><b>{WHO[m.kind] || m.kind}</b>{m.name && m.kind !== "supervisor" && ` · ${m.name}`}
                        <span className="block text-xs text-muted-foreground">{new Date(m.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}{m.error && ` · ${m.error}`}</span></span>
                      <Badge variant={m.status === "erro" ? "destructive" : "secondary"} className="shrink-0">{STATUS[m.status] || m.status}</Badge>
                    </summary>
                    <p className="whitespace-pre-wrap break-words bg-muted rounded p-2 mt-2">{m.message}</p>
                  </details>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
