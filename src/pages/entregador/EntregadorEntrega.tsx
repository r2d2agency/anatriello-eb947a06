import { useEffect, useRef, useState } from "react";
import { ScreenInfo } from "@/components/smartroute/ScreenInfo";
import { useParams, useNavigate, Link, Navigate } from "react-router-dom";
import { toast } from "sonner";
import SignatureCanvas from "react-signature-canvas";
import {
  ArrowLeft, MapPin, Phone, Navigation, Camera, CheckCircle2, Circle, XCircle,
  AlertTriangle, FileText, PenLine, Eraser, Package, Clock, ShieldCheck, Download, IdCard, Loader2, Info, RotateCcw,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useDriverAuth } from "@/contexts/DriverAuthContext";
import {
  useStopDetail, useStopNavigate, useStopCheckin, useStopMedia,
  useStopSignature, useStopCheckout, useNextStop, useStopChecklist,
} from "@/hooks/use-smartroute-journey";
import { ChecklistRunner } from "@/components/entregador/ChecklistRunner";
import { OccurrenceDialog, NotDeliveredDialog } from "@/components/entregador/StopProblemDialogs";
import { ReturnDialog } from "@/components/entregador/ReturnForm";
import { useMyReturns } from "@/hooks/use-smartroute-journey";
import { PartialDelivery, itemName, itemQty, type OrderItem } from "@/components/entregador/PartialDelivery";
import { getPos, isStopDone, pickPhoto, stopStatus, windowText } from "@/lib/driver-utils";

// Troca a chave quando muda a entrega: nome, assinatura e documento não passam de um cliente para outro
export default function EntregadorEntrega() {
  const { id = "" } = useParams<{ id: string }>();
  return <Entrega key={id} id={id} />;
}

function Entrega({ id }: { id: string }) {
  const { driver, loading } = useDriverAuth();
  const nav = useNavigate();
  const { data: stop, error } = useStopDetail(id);
  const checklist = useStopChecklist(id);
  const nextStop = useNextStop(id, stop?.route_id);
  const doNavigate = useStopNavigate(id);
  const doCheckin = useStopCheckin(id);
  const doMedia = useStopMedia(id);
  const doSignature = useStopSignature(id);
  const doCheckout = useStopCheckout(id);

  const [tab, setTab] = useState("navigate");
  const [busy, setBusy] = useState(false);
  const [occOpen, setOccOpen] = useState(false);
  const [failOpen, setFailOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const { data: myReturns = [] } = useMyReturns();
  const [showItems, setShowItems] = useState(false);
  const [receiver, setReceiver] = useState("");
  const [receiverDoc, setReceiverDoc] = useState("");
  const [notes, setNotes] = useState("");
  const [short, setShort] = useState<number[] | null>(null); // quantidade entregue de cada produto; null = tudo
  const [shortReason, setShortReason] = useState("");
  const [nextDialogOpen, setNextDialogOpen] = useState(false);
  const sigRef = useRef<SignatureCanvas>(null);

  const media = (stop?.media || []) as Array<{ id: string; kind: string; url: string }>;
  const has = (k: string) => media.some((m) => m.kind === k);
  const settings = stop?.operation || {};
  const hasChecklist = !!checklist.data?.ask_freezer || !!checklist.data?.items?.length;
  const checklistPending = !!checklist.data?.ask_freezer || !!checklist.data?.items?.some((i: any) => i.required && !i.response);

  // Abre sozinho o próximo passo que falta. Do checklist só sai no toque: a pessoa ainda confere lote e validade
  const step = !stop || !checklist.data ? null
    : !stop.checkin_at ? "navigate"
    : checklistPending ? "checklist"
    : settings.require_invoice_photo && !has("invoice") ? "proof"
    : settings.require_signature && !has("signature") ? "sign"
    : "finish";
  useEffect(() => { if (step) setTab((now) => (now === "checklist" && hasChecklist && step !== "navigate" ? now : step)); }, [step]);

  if (loading) return null;
  if (!driver) return <Navigate to="/entregador/login" replace />;
  if (!stop) return (
    <div className="p-6 text-center text-sm text-muted-foreground space-y-3">
      <div>{error ? (error as Error).message : "Carregando…"}</div>
      {error && <Button variant="outline" asChild><Link to="/entregador/home">Voltar ao início</Link></Button>}
    </div>
  );

  const pod = (stop.pod || {}) as { required?: boolean; type?: string };
  const docType = pod.type || settings.receiver_document_type || "cpf";
  const docLabel = docType === "other" ? "Documento" : docType.toUpperCase();
  const existingDoc = stop.receiver_document as string | null;
  const done = isStopDone(stop.status);
  const status = stopStatus(stop);
  const items = (Array.isArray(stop.items) ? stop.items : []) as OrderItem[];
  const partial = !!short && short.some((q, i) => q < itemQty(items[i]));
  const win = windowText(stop);

  const formatDoc = (v: string) => {
    if (docType !== "cpf") return v.slice(0, 20);
    return v.replace(/\D/g, "").slice(0, 11)
      .replace(/^(\d{3})(\d)/, "$1.$2")
      .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
      .replace(/\.(\d{3})(\d)/, ".$1-$2");
  };

  const here = myReturns.filter((r) => r.stop_id === id);
  const returnButton = (
    <div className="space-y-1">
      <Button variant="outline" className="w-full h-11" onClick={() => setReturnOpen(true)}><RotateCcw className="w-4 h-4 mr-2 text-purple-600" /> Devolução ou troca</Button>
      {here.map((r) => <p key={r.id} className="text-xs text-emerald-700">{r.kind === "troca" ? "Troca registrada" : "Devolução registrada"}: {r.items.map((i) => `${i.qty} × ${i.description}`).join("; ")}</p>)}
    </div>
  );

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); } catch (e: any) { toast.error(e?.message || "Não deu certo. Tente de novo."); }
    finally { setBusy(false); }
  };

  const handleCheckin = () => run(async () => {
    // A câmera precisa abrir direto no toque; a localização vem depois
    let photo: string | null = null;
    if (settings.require_facade_photo) {
      photo = await pickPhoto();
      if (!photo) throw new Error("A foto da fachada é obrigatória");
    }
    const pos = await getPos(true);
    try {
      await doCheckin.mutateAsync({ ...pos, photo: photo || undefined });
      toast.success("Chegada registrada");
    } catch (e: any) {
      const d = e?.data;
      throw d?.distance_m ? new Error(`${d.error} São ${d.distance_m} m e o limite é ${d.max_distance_m} m.`) : e;
    }
  });

  const addPhoto = (kind: "invoice" | "photo") => run(async () => {
    const url = await pickPhoto();
    if (!url) return;
    await doMedia.mutateAsync({ kind, url, ...(await getPos()) });
    toast.success("Foto salva");
  });

  const handleSign = () => run(async () => {
    const sig = sigRef.current;
    if (!receiver.trim()) throw new Error("Escreva o nome de quem recebeu");
    if (!sig || sig.isEmpty()) throw new Error("Peça a assinatura do cliente");
    await doSignature.mutateAsync({ signature_url: sig.getCanvas().toDataURL("image/png"), receiver_name: receiver.trim(), ...(await getPos()) });
    toast.success("Assinatura salva");
  });

  const goOn = async () => {
    const nxt = await nextStop.refetch();
    if (nxt.data?.done) {
      toast.success("Última entrega feita! Agora conclua a rota.");
      nav(`/entregador/rota/${stop.route_id}`);
    } else setNextDialogOpen(true);
  };

  const handleCheckout = () => run(async () => {
    if (pod.required && !existingDoc && !receiverDoc.trim()) {
      setTab("sign");
      throw new Error(`Preencha o ${docLabel} de quem recebeu`);
    }
    if (partial && short!.every((q) => q === 0)) throw new Error("Nada foi entregue? Use o botão Não entregue.");
    if (partial && !shortReason) throw new Error("Escolha por que faltou");
    if (partial && shortReason === "Outro motivo" && !notes.trim()) throw new Error("Escreva na observação por que faltou");
    let sent: any;
    try {
      sent = await doCheckout.mutateAsync({
        ...(await getPos()),
        receiver_name: receiver.trim() || undefined,
        notes: notes.trim() || undefined,
        receiver_document: receiverDoc.trim() || undefined,
        receiver_document_type: receiverDoc.trim() ? docType : undefined,
        ...(partial ? { delivered_items: short!, partial_reason: shortReason === "Outro motivo" ? notes.trim() : shortReason } : {}),
      });
    } catch (e: any) {
      const blockers: string[] = e?.data?.blockers || [];
      throw blockers.length ? new Error(`Ainda falta: ${blockers.join(" · ")}`) : e;
    }
    toast.success(sent?.queued ? "Entrega guardada no celular" : partial ? "Entrega parcial registrada" : "Entrega concluída");
    await goOn();
  });

  const downloadReceipt = () => run(async () => {
    const token = localStorage.getItem("smartroute_driver_token");
    const r = await fetch(`/api/smartroute/driver/stops/${id}/receipt.pdf`, { headers: { Authorization: `Bearer ${token}` } })
      .catch(() => { throw new Error("O comprovante precisa de internet. Baixe quando o sinal voltar."); });
    if (!r.ok) throw new Error("Não consegui gerar o comprovante");
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `comprovante-${stop.order_number || stop.sequence}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  const photos = media.filter((m) => m.kind !== "signature" && m.url);
  const photoGrid = photos.length > 0 && (
    <div className="grid grid-cols-3 gap-2">
      {photos.map((m) => <img key={m.id} src={m.url} alt={m.kind === "invoice" ? "Nota fiscal" : m.kind === "facade" ? "Fachada" : "Foto"} className="w-full h-20 object-cover rounded border" />)}
    </div>
  );
  const navApps = [
    { key: "google", label: "Google Maps", href: stop.nav_link?.google },
    { key: "waze", label: "Waze", href: stop.nav_link?.waze },
  ].filter((a) => a.href && (stop.nav_link.preferred === "ask" || stop.nav_link.preferred === a.key));
  const tabClass = "px-1 text-xs";

  return (
    <div className="min-h-screen bg-slate-50 pb-10">
      <div className="bg-gradient-to-br from-blue-600 to-indigo-700 text-white p-4">
        <div className="flex items-center gap-3">
          <Link to={`/entregador/rota/${stop.route_id}`} aria-label="Voltar para a rota" className="p-2 -ml-2 rounded hover:bg-white/10">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div className="flex-1 min-w-0">
            <div className="text-xs opacity-80">Entrega {stop.sequence}{stop.order_number ? ` · Pedido ${stop.order_number}` : ""}</div>
            <div className="font-bold leading-tight">{stop.pdv_name}</div>
          </div>
          <ScreenInfo className="text-white hover:bg-white/10" />
          <Badge className={`shrink-0 ${status.color}`}>{status.label}</Badge>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <Card>
          <CardContent className="p-4 space-y-2 text-sm">
            <div className="flex gap-2"><MapPin className="w-4 h-4 mt-0.5 shrink-0 text-blue-600" />{[stop.pdv_address, stop.pdv_city].filter(Boolean).join(" · ") || "Sem endereço"}</div>
            {stop.contact_phone && (
              <a href={`tel:${stop.contact_phone}`} className="flex gap-2 text-blue-700 font-medium py-1">
                <Phone className="w-4 h-4 mt-0.5 shrink-0" />{stop.contact_name ? `${stop.contact_name}: ` : ""}{stop.contact_phone}
              </a>
            )}
            {win && <div className="flex gap-2 text-amber-700 font-medium"><Clock className="w-4 h-4 mt-0.5 shrink-0" />{win}</div>}
            {stop.pdv_notes && <div className="flex gap-2"><Info className="w-4 h-4 mt-0.5 shrink-0 text-blue-600" />{stop.pdv_notes}</div>}
            {stop.is_redelivery && <div className="text-blue-700 font-medium">Reentrega: confira o que faltou da outra vez.</div>}
            {stop.is_exchange && <div className="text-blue-700 font-medium">Troca: entregue o produto novo.</div>}
            {items.length > 0 && (
              <div className="border-t pt-2">
                <button type="button" className="flex items-center gap-2 font-medium py-1 w-full text-left" onClick={() => setShowItems(!showItems)} aria-expanded={showItems}>
                  <Package className="w-4 h-4 text-blue-600" />{items.length} {items.length === 1 ? "produto" : "produtos"} para entregar
                  <span className="ml-auto text-blue-700 text-xs">{showItems ? "Esconder" : "Ver lista"}</span>
                </button>
                {showItems && (
                  <ul className="divide-y">
                    {items.map((it, i) => (
                      <li key={i} className="flex gap-3 py-2 text-xs">
                        <b className="w-12 shrink-0 text-right">{itemQty(it)} {it.unit || ""}</b>
                        <span>{itemName(it)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {done ? (
          <Card>
            <CardContent className="p-4 space-y-3 text-sm">
              <div className="flex items-center gap-2 font-semibold">
                {stop.status === "concluida" ? <CheckCircle2 className="w-5 h-5 text-emerald-600" /> : <XCircle className="w-5 h-5 text-red-600" />}
                {status.label}{stop.checkout_at && ` às ${new Date(stop.checkout_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`}
              </div>
              {stop.partial && <div className="text-amber-800">Faltou parte do pedido: {stop.partial_reason}. O supervisor decide a reentrega.</div>}
              {stop.receiver_name && <div>Recebido por {stop.receiver_name}</div>}
              {stop.notes && <div className="text-muted-foreground">{stop.notes}</div>}
              {photoGrid}
              {stop.status === "concluida" && (
                <Button variant="outline" className="w-full h-11" onClick={downloadReceipt} disabled={busy}>
                  <Download className="w-4 h-4 mr-2" /> Baixar comprovante (PDF)
                </Button>
              )}
              <Button className="w-full h-11" onClick={goOn}>Continuar a rota</Button>
              {returnButton}
            </CardContent>
          </Card>
        ) : (
          <>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className={`grid w-full ${hasChecklist ? "grid-cols-5" : "grid-cols-4"}`}>
                <TabsTrigger className={tabClass} value="navigate">Chegar</TabsTrigger>
                {hasChecklist && <TabsTrigger className={tabClass} value="checklist" disabled={!stop.checkin_at}>Checklist</TabsTrigger>}
                <TabsTrigger className={tabClass} value="proof" disabled={!stop.checkin_at}>Fotos</TabsTrigger>
                <TabsTrigger className={tabClass} value="sign" disabled={!stop.checkin_at}>Assinar</TabsTrigger>
                <TabsTrigger className={tabClass} value="finish" disabled={!stop.checkin_at}>Finalizar</TabsTrigger>
              </TabsList>

              <TabsContent value="navigate">
                <Card>
                  <CardContent className="p-4 space-y-3">
                    {navApps.length > 0 && (
                      <div className="flex gap-2">
                        {navApps.map((a) => (
                          <Button key={a.key} size="lg" variant="outline" className="flex-1 h-12 px-2" asChild>
                            <a href={a.href} target="_blank" rel="noreferrer" onClick={() => doNavigate.mutate({})}>
                              <Navigation className="w-4 h-4 mr-2" />{a.label}
                            </a>
                          </Button>
                        ))}
                      </div>
                    )}
                    <Button size="lg" className="w-full h-12" onClick={handleCheckin} disabled={!!stop.checkin_at || busy}>
                      {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <ShieldCheck className="w-4 h-4 mr-2" />}
                      {stop.checkin_at ? "Chegada registrada" : settings.require_facade_photo ? "Cheguei: foto da fachada" : "Cheguei no cliente"}
                    </Button>
                  </CardContent>
                </Card>
              </TabsContent>

              {hasChecklist && <TabsContent value="checklist" className="space-y-3">
                <ChecklistRunner stopId={id} />
                {!checklistPending && <Button className="w-full h-12" onClick={() => step && setTab(step)}>Checklist pronto · Continuar</Button>}
              </TabsContent>}

              <TabsContent value="proof">
                <Card>
                  <CardContent className="p-4 space-y-3">
                    <Button className="w-full h-12" variant={has("invoice") ? "outline" : "default"} onClick={() => addPhoto("invoice")} disabled={busy}>
                      <FileText className="w-4 h-4 mr-2" /> {has("invoice") ? "Nota fiscal salva · tirar outra" : "Foto da nota fiscal assinada"}
                    </Button>
                    <Button className="w-full h-12" variant="outline" onClick={() => addPhoto("photo")} disabled={busy}>
                      <Camera className="w-4 h-4 mr-2" /> Outra foto
                    </Button>
                    {photoGrid}
                    {!settings.require_invoice_photo && <Button className="w-full h-11" variant="ghost" onClick={() => setTab("sign")}>Continuar</Button>}
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="sign">
                <Card>
                  <CardContent className="p-4 space-y-3">
                    {has("signature") ? (
                      <div className="text-sm flex items-center gap-2 text-emerald-700"><CheckCircle2 className="w-4 h-4" /> Assinatura salva{stop.receiver_name ? ` · ${stop.receiver_name}` : ""}</div>
                    ) : (
                      <>
                        <div>
                          <label className="text-sm" htmlFor="receiver">Nome de quem recebeu*</label>
                          <Input id="receiver" className="h-11" value={receiver} onChange={(e) => setReceiver(e.target.value)} autoComplete="off" />
                        </div>
                        <div>
                          <div className="flex items-center justify-between">
                            <span className="text-sm">Assinatura{settings.require_signature ? "*" : ""}</span>
                            <button type="button" className="text-sm text-blue-700 flex items-center gap-1 py-2" onClick={() => sigRef.current?.clear()}>
                              <Eraser className="w-4 h-4" /> Limpar
                            </button>
                          </div>
                          <div className="border rounded bg-white">
                            <SignatureCanvas ref={sigRef} penColor="black" clearOnResize={false} canvasProps={{ className: "w-full h-48", "aria-label": "Área da assinatura" } as any} />
                          </div>
                        </div>
                      </>
                    )}
                    {pod.required && (
                      <div>
                        <label className="text-sm flex items-center gap-1" htmlFor="doc"><IdCard className="w-4 h-4" />{docLabel} de quem recebeu*</label>
                        <Input id="doc" className="h-11" value={existingDoc || receiverDoc} disabled={!!existingDoc}
                          onChange={(e) => setReceiverDoc(formatDoc(e.target.value))} inputMode={docType === "cpf" ? "numeric" : "text"} />
                      </div>
                    )}
                    {!has("signature") && (
                      <Button className="w-full h-12" onClick={handleSign} disabled={busy}><PenLine className="w-4 h-4 mr-2" />Salvar assinatura</Button>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="finish">
                <Card>
                  <CardContent className="p-4 space-y-3">
                    <ul className="text-sm space-y-2">
                      <Requisito ok={!!stop.checkin_at} label="Chegada registrada" />
                      {settings.require_facade_photo && <Requisito ok={has("facade")} label="Foto da fachada" />}
                      {hasChecklist && <Requisito ok={!checklistPending} label="Checklist" />}
                      {settings.require_invoice_photo && <Requisito ok={has("invoice")} label="Foto da nota fiscal" />}
                      {settings.require_signature && <Requisito ok={has("signature")} label="Assinatura" />}
                      {pod.required && <Requisito ok={!!existingDoc || !!receiverDoc.trim()} label={`${docLabel} de quem recebeu`} />}
                    </ul>
                    {items.length > 0 && (short
                      ? <PartialDelivery items={items} qty={short} onQty={setShort} reason={shortReason} onReason={setShortReason} onCancel={() => { setShort(null); setShortReason(""); }} />
                      : <Button variant="outline" className="w-full h-11" onClick={() => setShort(items.map(itemQty))}><Package className="w-4 h-4 mr-2" /> Faltou produto</Button>)}
                    <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Observação (opcional)" />
                    <Button className="w-full h-12" size="lg" onClick={handleCheckout} disabled={busy || step !== "finish"}>
                      {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-2" />} {partial ? "Concluir entrega parcial" : "Concluir entrega"}
                    </Button>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>

            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" className="h-11 px-2" onClick={() => setOccOpen(true)}><AlertTriangle className="w-4 h-4 mr-1 text-amber-600" /> Ocorrência</Button>
              <Button variant="outline" className="h-11 px-2" onClick={() => setFailOpen(true)}><XCircle className="w-4 h-4 mr-1 text-red-600" /> Não entregue</Button>
            </div>
            {returnButton}
          </>
        )}
      </div>

      <ReturnDialog stopId={id} items={items} open={returnOpen} onOpenChange={setReturnOpen} />
      <OccurrenceDialog stopId={id} open={occOpen} onOpenChange={setOccOpen} />
      <NotDeliveredDialog stopId={id} open={failOpen} onOpenChange={setFailOpen} onDone={goOn} />

      <Dialog open={nextDialogOpen} onOpenChange={setNextDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Próxima entrega</DialogTitle></DialogHeader>
          {nextStop.data?.stop && (
            <div className="space-y-1">
              <div className="font-medium">{nextStop.data.stop.sequence}. {nextStop.data.stop.pdv_name}</div>
              <div className="text-sm text-muted-foreground">{[nextStop.data.stop.pdv_address, nextStop.data.stop.pdv_city].filter(Boolean).join(" · ")}</div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" className="h-11" onClick={() => nav(`/entregador/rota/${stop.route_id}`)}>Ver a rota</Button>
            <Button className="h-11" onClick={() => nextStop.data?.stop && nav(`/entregador/entrega/${nextStop.data.stop.id}`, { replace: true })}>Ir para ela</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Requisito({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={`flex items-center gap-2 ${ok ? "text-emerald-700" : "text-muted-foreground"}`}>
      {ok ? <CheckCircle2 className="w-4 h-4" /> : <Circle className="w-4 h-4" />}{label}
    </li>
  );
}
