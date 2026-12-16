import { Fragment, useCallback, useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Search, Send, Square } from 'lucide-react';

type MonitorStatus = 'scheduled' | 'waiting_reply' | 'waiting_input' | 'running' | 'stuck' | 'finished';

interface MonitorSession {
  id: string;
  flow_id: string;
  flow_name: string;
  conversation_id: string;
  contact_name: string;
  contact_phone: string;
  campaign_id: string | null;
  campaign_name: string | null;
  current_node_id: string;
  node_type: string | null;
  node_name: string | null;
  is_active: boolean;
  started_at: string;
  ended_at: string | null;
  updated_at: string;
  wait_reply_expires_at: string | null;
  resume_at: string | null;
  status: MonitorStatus;
  last_event: string | null;
}

interface MonitorEvent {
  id: number;
  type: string;
  node_name: string | null;
  message: string | null;
  created_at: string;
}

interface MonitorResponse {
  sessions: MonitorSession[];
  counts: Record<MonitorStatus, number>;
  campaigns: { id: string; name: string }[];
}

const STATUS_INFO: Record<MonitorStatus, { label: string; className: string }> = {
  scheduled: { label: 'Envio agendado', className: 'bg-blue-500/10 text-blue-700 border-blue-500/30 dark:text-blue-300' },
  waiting_reply: { label: 'Aguardando resposta', className: 'bg-amber-500/10 text-amber-700 border-amber-500/30 dark:text-amber-300' },
  waiting_input: { label: 'Aguardando opção', className: 'bg-purple-500/10 text-purple-700 border-purple-500/30 dark:text-purple-300' },
  running: { label: 'Em andamento', className: 'bg-sky-500/10 text-sky-700 border-sky-500/30 dark:text-sky-300' },
  stuck: { label: 'Parado', className: 'bg-red-500/10 text-red-700 border-red-500/30 dark:text-red-300' },
  finished: { label: 'Finalizado', className: 'bg-muted text-muted-foreground' },
};

const FILTERS: { value: 'pending' | MonitorStatus | 'all'; label: string }[] = [
  { value: 'pending', label: 'Pendentes' },
  { value: 'scheduled', label: 'Envio agendado' },
  { value: 'waiting_reply', label: 'Aguardando resposta' },
  { value: 'waiting_input', label: 'Aguardando opção' },
  { value: 'stuck', label: 'Parados' },
  { value: 'finished', label: 'Finalizados' },
  { value: 'all', label: 'Todos' },
];

// Dia local (AAAA-MM-DD) deslocado em N dias a partir de hoje
const dayOffset = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const DAY_PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: 'today', label: 'Hoje', range: () => [dayOffset(0), dayOffset(0)] },
  { key: 'yesterday', label: 'Ontem', range: () => [dayOffset(-1), dayOffset(-1)] },
  { key: '7d', label: 'Últimos 7 dias', range: () => [dayOffset(-6), dayOffset(0)] },
  { key: 'older7', label: 'Mais antigos que 7 dias', range: () => ['', dayOffset(-7)] },
  { key: 'older30', label: 'Mais antigos que 30 dias', range: () => ['', dayOffset(-30)] },
];

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

function nextStepText(s: MonitorSession) {
  if (s.status === 'scheduled') return `Envia "${s.node_name}" em ${fmt(s.resume_at)}`;
  if (s.status === 'waiting_reply') return `Se não responder até ${fmt(s.wait_reply_expires_at)}, segue o caminho "não respondeu"`;
  if (s.status === 'waiting_input') return `Esperando o contato escolher em "${s.node_name}"`;
  if (s.status === 'stuck') return `Sem atividade desde ${fmt(s.updated_at)}`;
  if (s.status === 'running') return 'Executando agora';
  return s.ended_at ? `Finalizado em ${fmt(s.ended_at)}` : 'Finalizado';
}

interface FlowMonitorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  flow?: { id: string; name: string } | null;
  canManage: boolean;
}

export function FlowMonitorDialog({ open, onOpenChange, flow, canManage }: FlowMonitorDialogProps) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['value']>('pending');
  const [campaignId, setCampaignId] = useState('all');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [confirmEndFiltered, setConfirmEndFiltered] = useState(false);
  const [data, setData] = useState<MonitorResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [events, setEvents] = useState<Record<string, MonitorEvent[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmStuck, setConfirmStuck] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (flow?.id) params.set('flow_id', flow.id);
      if (filter !== 'all') params.set('status', filter);
      if (campaignId !== 'all') params.set('campaign_id', campaignId);
      if (search.trim()) params.set('search', search.trim());
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      setData(await api<MonitorResponse>(`/api/flows/monitor/sessions?${params.toString()}`));
    } catch (e: any) {
      toast.error(e?.message || 'Erro ao carregar o acompanhamento');
    } finally {
      setLoading(false);
    }
  }, [flow?.id, filter, campaignId, search, dateFrom, dateTo]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(load, search ? 400 : 0);
    const every = setInterval(load, 30000);
    return () => { clearTimeout(t); clearInterval(every); };
  }, [open, load, search]);

  useEffect(() => {
    if (!open) { setExpanded(null); setEvents({}); }
  }, [open]);

  const toggleHistory = async (s: MonitorSession) => {
    if (expanded === s.id) { setExpanded(null); return; }
    setExpanded(s.id);
    try {
      const r = await api<{ events: MonitorEvent[] }>(`/api/flows/monitor/sessions/${s.id}/events`);
      setEvents((prev) => ({ ...prev, [s.id]: r.events }));
    } catch (e: any) {
      toast.error(e?.message || 'Erro ao carregar o histórico');
    }
  };

  const act = async (s: MonitorSession, action: 'run-now' | 'end') => {
    setBusy(s.id + action);
    try {
      await api(`/api/flows/monitor/sessions/${s.id}/${action}`, { method: 'POST' });
      toast.success(action === 'end' ? 'Execução encerrada' : 'Próximo passo será enviado em até 1 minuto');
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Não foi possível concluir');
    } finally {
      setBusy(null);
    }
  };

  const endStuck = async () => {
    setConfirmStuck(false);
    try {
      const r = await api<{ ended: number }>(`/api/flows/monitor/end-stuck`, { method: 'POST', body: { flow_id: flow?.id || null } });
      toast.success(`${r.ended} execução(ões) parada(s) encerrada(s)`);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Não foi possível encerrar');
    }
  };

  const endFiltered = async () => {
    setConfirmEndFiltered(false);
    try {
      const r = await api<{ ended: number }>(`/api/flows/monitor/end-filtered`, {
        method: 'POST',
        body: {
          flow_id: flow?.id || null,
          status: filter === 'all' ? 'pending' : filter,
          campaign_id: campaignId !== 'all' ? campaignId : null,
          search: search.trim() || null,
          date_from: dateFrom || null,
          date_to: dateTo || null,
        },
      });
      toast.success(`${r.ended} execução(ões) encerrada(s)`);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Não foi possível encerrar');
    }
  };

  const applyPreset = (p: (typeof DAY_PRESETS)[number]) => {
    const [from, to] = p.range();
    setDateFrom(from);
    setDateTo(to);
  };
  const activePreset = DAY_PRESETS.find((p) => { const [a, b] = p.range(); return a === dateFrom && b === dateTo; })?.key;
  const hasDayFilter = !!(dateFrom || dateTo);

  const counts = data?.counts;
  const pendingTotal = counts ? counts.scheduled + counts.waiting_reply + counts.waiting_input + counts.running + counts.stuck : 0;
  const countFor = (v: string) => {
    if (!counts) return null;
    if (v === 'pending') return pendingTotal;
    if (v === 'all') return pendingTotal + counts.finished;
    return counts[v as MonitorStatus];
  };
  // Ativos que o botão "Encerrar" em lote atingiria com os filtros atuais
  const activeInFilter = !counts ? 0 : filter === 'finished' ? 0 : filter === 'pending' || filter === 'all' ? pendingTotal : counts[filter];
  const dayLabel = dateFrom && dateTo && dateFrom === dateTo ? `do dia ${dateFrom.split('-').reverse().join('/')}`
    : dateFrom && dateTo ? `de ${dateFrom.split('-').reverse().join('/')} a ${dateTo.split('-').reverse().join('/')}`
    : dateTo ? `iniciadas até ${dateTo.split('-').reverse().join('/')}`
    : dateFrom ? `iniciadas desde ${dateFrom.split('-').reverse().join('/')}` : '';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Acompanhamento {flow ? `— ${flow.name}` : 'dos fluxos'}</DialogTitle>
          <DialogDescription>
            Quem está em cada etapa, o que vai sair e quando. As esperas ficam guardadas e continuam mesmo depois de reiniciar o servidor.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <Badge
              key={f.value}
              variant={filter === f.value ? 'default' : 'outline'}
              className="cursor-pointer"
              onClick={() => setFilter(f.value)}
            >
              {f.label}
              {countFor(f.value) !== null && <span className="ml-1.5 opacity-80">{countFor(f.value)}</span>}
            </Badge>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">Início:</span>
          {DAY_PRESETS.map((p) => (
            <Badge key={p.key} variant={activePreset === p.key ? 'default' : 'outline'} className="cursor-pointer" onClick={() => applyPreset(p)}>
              {p.label}
            </Badge>
          ))}
          <div className="flex items-center gap-1">
            <Input type="date" className="h-8 w-[150px]" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="De" />
            <span className="text-sm text-muted-foreground">até</span>
            <Input type="date" className="h-8 w-[150px]" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="Até" />
          </div>
          {hasDayFilter && (
            <Button variant="ghost" size="sm" onClick={() => { setDateFrom(''); setDateTo(''); }}>Limpar datas</Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Buscar contato ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {(data?.campaigns?.length ?? 0) > 0 && (
            <Select value={campaignId} onValueChange={setCampaignId}>
              <SelectTrigger className="w-[220px]"><SelectValue placeholder="Disparo" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os disparos</SelectItem>
                {data!.campaigns.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}Atualizar
          </Button>
          {canManage && activeInFilter > 0 && (hasDayFilter || campaignId !== 'all' || search.trim() || filter !== 'pending') && (
            <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirmEndFiltered(true)}>
              <Square className="h-4 w-4 mr-2" />Encerrar {activeInFilter} deste filtro
            </Button>
          )}
          {canManage && (counts?.stuck ?? 0) > 0 && (
            <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirmStuck(true)}>
              <Square className="h-4 w-4 mr-2" />Encerrar parados ({counts!.stuck})
            </Button>
          )}
        </div>

        <div className="flex-1 overflow-auto border rounded-md">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>Contato</TableHead>
                {!flow && <TableHead>Fluxo</TableHead>}
                <TableHead>Situação</TableHead>
                <TableHead>Próximo passo</TableHead>
                <TableHead>Último registro</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data && loading && (
                <TableRow><TableCell colSpan={7} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin inline" /></TableCell></TableRow>
              )}
              {data && data.sessions.length === 0 && (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Nenhuma execução neste filtro</TableCell></TableRow>
              )}
              {data?.sessions.map((s) => (
                <Fragment key={s.id}>
                  <TableRow>
                    <TableCell>
                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => toggleHistory(s)} title="Histórico">
                        {expanded === s.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </Button>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{s.contact_name}</div>
                      <div className="text-xs text-muted-foreground">{s.contact_phone}</div>
                      {s.campaign_name && <div className="text-xs text-muted-foreground">Disparo: {s.campaign_name}</div>}
                    </TableCell>
                    {!flow && <TableCell className="text-sm">{s.flow_name}</TableCell>}
                    <TableCell>
                      <Badge variant="outline" className={cn('whitespace-nowrap', STATUS_INFO[s.status]?.className)}>{STATUS_INFO[s.status]?.label || s.status}</Badge>
                      <div className="text-xs text-muted-foreground mt-1">Início {fmt(s.started_at)}</div>
                    </TableCell>
                    <TableCell className="text-sm max-w-[280px]">{nextStepText(s)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-[220px]">{s.last_event || '—'}</TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {canManage && (s.status === 'scheduled' || s.status === 'waiting_reply') && (
                        <Button variant="outline" size="sm" className="mr-1" disabled={busy !== null} onClick={() => act(s, 'run-now')}
                          title={s.status === 'waiting_reply' ? 'Segue agora pelo caminho "não respondeu"' : 'Envia o próximo passo agora'}>
                          {busy === s.id + 'run-now' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5 mr-1" />}Enviar agora
                        </Button>
                      )}
                      {canManage && s.is_active && (
                        <Button variant="outline" size="sm" className="text-destructive" disabled={busy !== null} onClick={() => act(s, 'end')}>
                          {busy === s.id + 'end' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Encerrar'}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                  {expanded === s.id && (
                    <TableRow className="bg-muted/30 hover:bg-muted/30">
                      <TableCell />
                      <TableCell colSpan={flow ? 5 : 6}>
                        {!events[s.id] ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : events[s.id].length === 0 ? (
                          <p className="text-sm text-muted-foreground">Sem histórico registrado para esta execução.</p>
                        ) : (
                          <ol className="space-y-1">
                            {events[s.id].map((e) => (
                              <li key={e.id} className="text-sm flex gap-3">
                                <span className="text-xs text-muted-foreground w-24 shrink-0">{fmt(e.created_at)}</span>
                                <span className={cn(e.type === 'error' && 'text-destructive')}>{e.message}</span>
                              </li>
                            ))}
                          </ol>
                        )}
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>

        <AlertDialog open={confirmEndFiltered} onOpenChange={setConfirmEndFiltered}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Encerrar {activeInFilter} execução(ões)?</AlertDialogTitle>
              <AlertDialogDescription>
                Vale para as execuções ainda ativas que aparecem neste filtro{dayLabel ? ` (${dayLabel})` : ''}{filter !== 'pending' && filter !== 'all' ? `, situação "${STATUS_INFO[filter as MonitorStatus]?.label}"` : ''}{campaignId !== 'all' ? ', no disparo escolhido' : ''}{search.trim() ? `, busca "${search.trim()}"` : ''}.
                Os envios agendados e os lembretes de "não respondeu" delas não serão mais feitos. As mensagens que já saíram não mudam.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction onClick={endFiltered} className="bg-destructive hover:bg-destructive/90">Encerrar</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={confirmStuck} onOpenChange={setConfirmStuck}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Encerrar execuções paradas?</AlertDialogTitle>
              <AlertDialogDescription>
                São execuções sem nada agendado e sem atividade há mais de 10 minutos. Elas não enviam mais nada; encerrar só tira o contato do fluxo.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction onClick={endStuck}>Encerrar</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
