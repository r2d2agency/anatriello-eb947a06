// O "i" ao lado do título: explica a tela em poucas linhas. O texto vem do endereço aberto.
import { useLocation } from "react-router-dom";
import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const TEXTS: Record<string, string[]> = {
  "/smartroute": ["O resumo da operação: rotas, entregas, ocorrências e quem está em campo agora."],
  "/smartroute/importar-romaneio": ["Comece o dia por aqui. Envie o PDF do romaneio, confira o motorista e a data, e grave. O sistema cria os clientes, os pedidos e a rota.", "A data da rota é o dia seguinte ao do romaneio."],
  "/smartroute/rotas-do-dia": ["Veja quem faz cada rota, troque o motorista, mude a ordem, fixe uma parada ou dê prioridade.", "Às 20h o sistema organiza e libera as rotas de amanhã. Você pode mudar a ordem mesmo depois, e o motorista vê a mudança.", "O que não foi entregue aparece no alto da tela: escolha reentregar ou devolver. A reentrega entra sozinha na rota do mesmo motorista."],
  "/smartroute/rotas": ["Consulta das rotas de qualquer data, com romaneio em PDF, link de rastreio e o replay do caminho feito.", "Para trocar motorista e ordem, use Rotas do Dia."],
  "/smartroute/replay": ["O caminho que o motorista fez nesta rota. Toque em uma parada no mapa para ver fotos, assinatura e checklist."],
  "/smartroute/monitoramento": ["Acompanhamento ao vivo: onde está cada motorista, alertas e os últimos acontecimentos.", "A posição só aparece com o aplicativo aberto no celular do motorista."],
  "/smartroute/devolucoes": ["Tudo o que voltou do cliente. O caso fecha sozinho quando não falta nada.", "O depósito confere a chegada. Na troca, escolha o dia de levar o produto novo: ele entra sozinho na rota. Na devolução, diga se há desconto."],
  "/smartroute/ocorrencias": ["Problemas avisados pelos motoristas, com prazo para resolver.", "Em Registros do motorista ficam ponto e avarias. Em Catálogo você define os tipos e se exigem foto."],
  "/smartroute/pos-analise": ["Depois que a rota termina, a IA avalia como foi: o que atrasou, o que deu certo e o que melhorar.", "Precisa da IA configurada."],
  "/smartroute/pdvs": ["Cadastro dos clientes que recebem entrega e as regras de cada um: horário, dias, tempo de descarga e se tem freezer.", "Com freezer \"Sim\", o checklist do freezer aparece sozinho para o motorista."],
  "/smartroute/checklists": ["As perguntas e fotos que o motorista responde na entrega. As obrigatórias travam a conclusão enquanto não forem respondidas.", "Em Para quais clientes você define onde cada checklist aparece."],
  "/smartroute/frota": ["Os veículos usados nas entregas. O consumo e o preço do combustível entram no custo da rota."],
  "/smartroute/cds": ["De onde as rotas saem. O marcado como padrão é usado sozinho no cálculo do caminho."],
  "/smartroute/motoristas": ["Cadastro de quem faz entrega e o acesso ao aplicativo, com CPF ou e-mail e senha.", "O nome no romaneio faz o sistema reconhecer o motorista na importação."],
  "/smartroute/prompts": ["Escreva em português o que a IA deve considerar nas análises, por exemplo: evitar o centro depois das 17h.", "Em branco, ela usa o padrão."],
  "/smartroute/relatorios": ["Indicadores do período: entregas, quilômetros, desempenho por motorista, clientes com mais problemas e motivos de não entrega."],
  "/smartroute/configuracoes": ["As regras da operação: distância para registrar a chegada, fotos, assinatura e documento obrigatórios, e o horário de saída das rotas.", "Em Avisos no WhatsApp você escolhe a conexão que envia e liga os avisos para motorista, cliente e supervisor."],
  "/smartroute/documentacao": ["O manual do SmartRoute, do romaneio até a entrega."],
  "/smartroute/mapa": ["Mapa simples com os motoristas. A versão completa é a Torre de Controle."],
  "/smartroute/ia": ["Leitura de lote e validade por foto e alertas automáticos da operação."],
  "/smartroute/gestor-ia": ["Análise geral da operação feita pela IA. Para avaliar uma rota, use Analisar com IA em Rotas do Dia."],
  "/smartroute/planejador": ["Monta rotas a partir de pedidos soltos. Quando a rota nasce do romaneio, use Rotas do Dia."],
  "/smartroute/rotas-montadas": ["Modelos de rotas fixas, com clientes e escala da semana. Com o romaneio, não é preciso usar."],
  "/smartroute/integracoes": ["Para outro sistema enviar pedidos direto para cá. Não é necessário para quem importa romaneio."],
  // aplicativo do motorista
  "/entregador": ["Suas rotas. A de amanhã aparece depois que o supervisor libera, normalmente às 20h.", "Toque na rota para ver as entregas.", "Sem internet o aplicativo continua: guarda tudo no celular e envia quando o sinal voltar. Abra uma vez com internet antes de sair."],
  "/entregador/rota": ["As entregas na ordem certa. Toque em Iniciar rota e siga a que está destacada.", "A ordem pode mudar se o supervisor ajustar. Conclua a rota quando terminar todas."],
  "/entregador/entrega": ["Siga as abas da esquerda para a direita: chegar, checklist, fotos, assinar e finalizar. O próximo passo abre sozinho.", "Faltou algum produto? Em Finalizar, toque em Faltou produto e acerte a quantidade. Se nada foi entregue, toque em Não entregue."],
  "/entregador/ponto": ["Registre entrada, pausa, retorno e saída. O próximo registro já aparece no botão maior."],
  "/entregador/avaria": ["Para produto danificado na carga. Precisa de pelo menos uma foto. O supervisor vê o registro."],
  "/entregador/devolucao": ["Para o que volta do cliente, mesmo de entrega antiga. Na troca, diga se já deixou o produto novo.", "É o mesmo registro do botão Devolução ou troca, dentro da entrega. Entregue o produto no depósito ao voltar."],
  "/entregador/historico": ["Suas últimas entregas, pontos, avarias e devoluções."],
};
TEXTS["/entregador/home"] = TEXTS["/entregador"];

export function ScreenInfo({ className }: { className?: string }) {
  const path = useLocation().pathname.replace(/\/+$/, "");
  const text = TEXTS[path] || TEXTS[path.split("/").slice(0, 3).join("/")];
  if (!text) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Sobre esta tela" title="Sobre esta tela"
          className={cn("inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full align-middle text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2", className)}>
          <Info className="h-5 w-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="space-y-2 text-sm font-normal leading-relaxed">
        {text.map((t) => <p key={t}>{t}</p>)}
      </PopoverContent>
    </Popover>
  );
}
