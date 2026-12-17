# SmartRoute AI — Como usar

O romaneio em PDF vira rota, o sistema escolhe a ordem das entregas e o motorista recebe tudo no aplicativo.

---

## 1. O dia a dia

```text
Importar Romaneio (PDF)  →  conferir motorista, clientes e data
        ▼
Rotas do Dia  →  ajustar motorista, ordem e prioridade
        ▼
20h: o sistema organiza e libera as rotas de amanhã
        ▼
Motorista vê a rota de amanhã no aplicativo
        ▼
No dia: navegar · chegar · checklist · comprovante
```

**Data da rota:** é o dia seguinte à data impressa no romaneio. Romaneio de sábado vai para segunda. Dá para mudar a data na importação ou depois.

---

## 2. Importar Romaneio

1. Escolha o PDF. O sistema lê as paradas, os valores e o entregador.
2. Confira o **motorista**. Na primeira vez, escolha quem é a pessoa do apelido do romaneio; nas próximas ele reconhece sozinho. Se outra pessoa vai fazer a rota naquele dia, é só trocar.
3. Confira os **clientes**. O reconhecimento é pelo código. Cliente novo é cadastrado na hora.
4. Confirme. O sistema localiza os clientes novos no mapa, o que pode levar cerca de um minuto, e sugere uma ordem.

O mesmo romaneio não entra duas vezes sem confirmação.

---

## 3. Rotas do Dia

| Ação | O que faz |
|---|---|
| **Motorista / Veículo / Data** | Troca na hora. O aplicativo do novo motorista passa a mostrar a rota. |
| **Arrastar ou setas** | Muda a ordem. A entrega movida fica fixada e a regra das 20h não mexe nela. |
| **Alfinete** | Fixa ou solta a posição de uma entrega. |
| **Estrela** | Prioridade: a entrega vai para o quanto antes quando a rota for organizada. |
| **Organizar** | Recalcula a melhor ordem agora. |
| **Analisar com IA** | A IA avalia a rota e pode sugerir outra ordem. Nada muda até alguém tocar em **Usar esta ordem**. |
| **Liberar agora** | Manda para o motorista sem esperar as 20h. |
| **Voltar para ajuste** | Tira do motorista, se a rota ainda não começou. |
| **Quem mudou** | Mostra cada mudança, quem fez e quando. |

A ordem pode ser mudada mesmo com o motorista na rua. Entrega já atendida não sai do lugar.

### O que não foi entregue

Entrega não feita ou feita em parte aparece no alto de Rotas do Dia, em **Não entregues: o que fazer?**. Para cada uma, escolha:

- **Reentregar** no próximo dia, ou em **Outro dia**. Só o que faltou entra, sozinho, na rota do mesmo motorista. Se ele não tiver rota naquele dia, a regra das 20h cria uma só de reentregas.
- **Devolver**: encerra o pedido e abre um caso em **Devoluções e Trocas**, para o depósito conferir.

Se tirar uma reentrega da rota, ela volta para este quadro.

---

## 4. A regra das 20h

Todos os dias às 20h (horário de São Paulo), para as rotas de amanhã que ainda estão **em ajuste**:

1. Calcula as distâncias a partir do Centro de Distribuição.
2. Escolhe a ordem com menos tempo, respeitando o horário de recebimento, as prioridades e as posições fixadas.
3. Libera para o motorista e pede a análise da IA.

Rota que já foi liberada não é refeita. Romaneio importado depois das 20h é organizado e liberado logo após a importação.

---

## 5. Regras de cada cliente

Em **PDVs / Clientes**:

| Campo | Efeito na rota |
|---|---|
| **Janela ou horário de recebimento** | A ordem é montada para chegar dentro do horário. Se não der, aparece um aviso. |
| **Dias permitidos** | Se o cliente não recebe no dia, aparece um aviso. A entrega **não** sai da rota sozinha. |
| **Tempo de descarga** | Entra no cálculo da hora de chegada das entregas seguintes. |
| **Tem freezer** | Com "Sim", o checklist do freezer aparece sozinho na entrega. Com "Não sei", o motorista responde na primeira visita e o sistema guarda. |
| **Checklist próprio** | Perguntas só deste cliente, além das automáticas. |

**Checklist do freezer:** em **Checklists**, clique em **Criar checklist do freezer** uma vez e ajuste as perguntas. As obrigatórias precisam ser respondidas para o motorista concluir a entrega. As respostas e fotos aparecem em **Rotas do Dia**, no botão **Ver** de cada entrega feita.

**Foto do produto:** o motorista fotografa a embalagem e a IA preenche produto, lote e validade. Ele confere e corrige se precisar. Sem IA, a foto é guardada e ele digita. Produto vencido ou a 30 dias de vencer aparece nos alertas da **Torre de Controle**. A chave da IA fica em **Superadmin → IA Anatriello**.

**Localização:** quando o mapa acha só a rua, ou não acha o endereço, a rota usa uma estimativa e avisa. O lugar certo é aprendido no primeiro check-in do motorista, ou pode ser corrigido no cadastro.

---

## 6. Aplicativo do motorista

- Mostra as rotas de **hoje** e, depois de liberadas, as de **amanhã**. Só é possível iniciar no dia.
- Mostra a ordem e a hora prevista de chegada. Se o supervisor mudar a ordem, a tela se atualiza sozinha.
- Em cada entrega, na ordem: **Chegar** (mapa e check-in pelo GPS), **Checklist** (quando houver), **Fotos**, **Assinar** e **Finalizar**. Mostra também os produtos e o horário do cliente.
- **Faltou produto**, dentro de Finalizar: o motorista acerta a quantidade que ficou com o cliente e diz o motivo. Vira entrega parcial.
- **Devolução ou troca**: motivo, produto, quantidade e foto. Serve também para produto de entrega antiga, como vencido ou estufado. Na troca, o motorista diz se já deixou o produto novo ou se é para levar depois. Também funciona sem internet.
- **Ocorrência** avisa o supervisor e a entrega continua. **Não entregue** encerra a parada com o motivo, quando nada foi entregue.
- A rota só pode ser concluída quando não houver entrega em aberto.
- **Funciona sem internet.** Depois de aberto uma vez com sinal, o dia inteiro fica guardado no celular. Chegada, checklist, fotos, assinatura, conclusão e ponto são guardados com a hora certa e enviados sozinhos, na ordem, quando o sinal volta. Uma faixa no alto mostra quantos registros faltam enviar.
- Sem internet não funcionam: o comprovante em PDF e a leitura automática da foto do produto (o sistema lê quando a foto chegar).
- Se o sistema não puder aceitar um registro feito sem sinal, por exemplo porque a entrega saiu da rota, ele vira uma ocorrência para o supervisor.
- Não desinstale o aplicativo nem limpe os dados do navegador com registros na fila: eles ainda estão só no celular.
- Ponto e avarias aparecem para o supervisor em **Ocorrências & SLA → Registros do motorista**.

---

## 7. Outras telas

- **Torre de Controle:** motoristas no mapa, alertas e eventos do dia.
- **Ocorrências & SLA:** problemas registrados nas entregas.
- **Análise Pós-Rota:** como foi a rota depois de terminada.
- **Todas as Rotas:** consulta de qualquer data, romaneio em PDF, link de rastreio e replay.
- **Instruções da IA:** orientações próprias para a análise, como evitar o centro em certo horário.
- **Configurações:** horário de saída das rotas, distância do check-in, comprovante e avisos no WhatsApp.

---

## 8. Devoluções e Trocas

Cada registro fica **em aberto** até resolver tudo, e mostra só o que falta:

1. **Depósito:** alguém confere a chegada do produto e diz se vai para descarte ou volta ao estoque.
2. **Produto novo**, na troca que não foi feita na hora: escolha o dia. A entrega entra sozinha na rota do mesmo motorista e, quando for entregue, o passo se completa.
3. **Desconto**, na devolução: diga se o cliente precisa. Se precisar, o caso fica aberto até alguém marcar que foi feito.

Sem nada faltando, o caso vai sozinho para **Resolvidos**. Em **Ver** ficam a foto e o histórico de quem fez cada passo. Caso aberto há 3 dias ou mais fica destacado.

Para dar acesso só a esta tela a quem trabalha no depósito, marque **Devoluções e Trocas** no perfil de permissão da pessoa.

---

## 9. Avisos no WhatsApp

Em **Configurações → Avisos no WhatsApp**:

1. Escolha **qual conexão** envia. Sem conexão escolhida, nada é enviado.
2. Ligue **quem recebe**: motorista (rota pronta ou mudada), cliente (saiu para entrega, com previsão e link) e supervisor (só problemas).
3. Mande um **teste** para o seu número antes de ligar.

Em **Últimos avisos** aparece o que foi enviado e o que não foi, com o motivo. O cliente só recebe se o cadastro dele tiver um celular. Enquanto o sistema estiver em modo teste, a conexão também precisa estar com o envio liberado em **Conexões**.

---

## 10. Perguntas frequentes

**O motorista do romaneio faltou. E agora?**
Em Rotas do Dia, troque o motorista. O apelido do romaneio continua ligado à pessoa de sempre.

**A IA muda a rota sozinha?**
Não. Ela sugere, e uma pessoa aceita ou não.

**Uma pessoa pode fazer duas rotas no mesmo dia?**
Sim. As duas aparecem no aplicativo.

**A distância diz "estimada em linha reta". O que é isso?**
O serviço de mapas não respondeu naquele momento. Toque em Organizar mais tarde para usar as distâncias pelas ruas.
