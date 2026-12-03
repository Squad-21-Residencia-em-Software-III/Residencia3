# SCRUM-286: navegação externa na área do motorista

## Entregue neste PR

- **"Google Maps" e "Waze"** no cartão da viagem do motorista (`CartaoViagem`), acima dos botões de ação, para a ação principal continuar mais perto do polegar.
- **Quando:**
  - viagem administrativa agendada ou em andamento: até o destino;
  - coleta SVO agendada ou a caminho: até o local da coleta.
  - integrante do SVO: pelos detalhes de Minhas coletas, quando alocada ou em deslocamento. A API existente devolve `origem` apenas para o integrante com designação vigente. O link utiliza somente esse local (Q29).
- **Quando não aparece:** com a coleta já no local (o próximo destino, a entrega, ainda não vem na viagem), sem endereço, viagem encerrada ou chave da operação desligada (`mapasInternos` ou `mapasSvo`).
- **Link seguro** (`utils/navegacaoExterna.ts`):
  - HTTPS, abre fora do PWA (`target="_blank"`, `rel="noopener noreferrer"`), e o aplicativo continua aberto ao voltar;
  - na URL vai só o local: coordenadas quando houver (SCRUM-274), senão o endereço codificado. Nunca nome, identificador ou histórico.
- **Ação manual:** nada abre sozinho nem pede toque durante a condução. O nome acessível avisa que abre outro aplicativo.
- **Roteiro completo** (`roteiroCompletoGoogleMaps`): pronto para as paradas da SCRUM-280/281. Paradas na ordem definida (Q14) e destino final.
  - **Waze:** aceita só um destino, então ali o roteiro é sempre o próximo destino.
  - **Google Maps:** a plataforma de destino precisa ter suporte confirmado. O navegador móvel aceita até 3 intermediárias e os produtos com suporte ampliado aceitam até 9. O retorno é o destino final. O link completo também exige todos os locais e URL codificada de até 2.048 caracteres. Em caso de dúvida, ofereça o próximo destino (Q21). [Documentação do Google Maps](https://developers.google.com/maps/documentation/urls/get-started#directions-action).

## Passagem pelas paradas (viagem administrativa)

Cartão "Paradas" logo abaixo do cartão da viagem (`ParadasDaViagem`, montado com `key` pela viagem). Aparece só em viagem administrativa em andamento, para quem executa a viagem, com a chave `multiplasParadas`.

- **Lista:** as paradas do roteiro vigente (`GET /solicitacoes-viagem/:id/roteiro`, SCRUM-281), com o estado de cada uma, a contagem "N de M registradas" e a próxima marcada (`aria-current="step"`). O `viagemId` devolvido precisa ser o desta viagem.
- **Próxima parada:**
  - Google Maps e Waze até ela (coordenadas quando houver, senão o endereço);
  - **"Cheguei na parada N":** lê a localização do aparelho em até duas tentativas da SCRUM-288/289 (5 s e, se o tempo esgotar ou a posição não vier, 15 s), sempre leitura nova e precisa. Permissão negada não insiste. Sem horário de captura válido, a leitura não vale (o relógio do aparelho não substitui). Envia REALIZADA com a evidência GPS (`POST /viagens/administrativas/:id/paradas/:paradaId/decidir`, SCRUM-285);
  - **sem localização:** a tela explica e oferece a **dispensa do gestor** (SCRUM-288): "Pedir dispensa" (`POST /viagens/gps/dispensas`, com motivo) e "Verificar dispensa" (`POST /viagens/gps/dispensas/consultar`). Com uma dispensa aprovada, com autorização, não revogada e dentro da validade, aparece "Registrar chegada com a dispensa aprovada", que envia a evidência `{ origem: 'DISPENSA', autorizacaoId }`. Nenhuma coordenada ou horário é inventado;
  - **"Não passei por esta parada":** pede o motivo (obrigatório) e envia NAO_REALIZADA. O texto não se perde ao voltar.

### Confirmação do servidor

- **Recibo conferido** (`normalizarResultadoDecisao`): mesma parada do pedido, estado igual à decisão enviada, origem `MANUAL` ou `AUTOMATICA` (sem padrão inventado), horário válido, checkpoint presente em REALIZADA e ausente em NAO_REALIZADA. Fora disso, o resultado é **incerto**.
- **Resultado incerto** (rede, 5xx ou recibo incoerente):
  - nada aparece como registrado;
  - a decisão fica pendente, com "Enviar de novo a parada N", com a mesma chave e o mesmo conteúdo, sem nova leitura de GPS;
  - o roteiro é consultado de novo.
- **Origem da decisão:** a mensagem de sucesso usa a do recibo ("confirmação automática" quando o servidor disser).
- **409:** explica a regra. Só diz "A lista foi atualizada" se a recarga funcionou; se falhou, diz que não foi possível atualizar.
- **401 e 403:** nada fica pendente para reenvio, nem sob outra conta.

### Estado da tela

- **Ações só com o roteiro confirmado:** se a consulta falhar, a lista antiga pode continuar visível, mas as ações somem até recarregar. Isso vale também depois de um 409 ou de um sucesso seguido de falha na recarga.
- **Trava:** uma ação por vez, da captura do GPS até a resposta e a recarga. Duplo toque não captura nem envia duas vezes.
- **Revalidação:** ao voltar para o aplicativo (Waze, Maps), recuperar o foco ou a conexão, o roteiro é consultado de novo. Uma revisão feita no meio do caminho passa a valer na decisão seguinte.
- **Identidade:** a tentativa pendente fica presa à viagem, à parada, à versão e à conta. Troca de conta descarta a pendência; troca de viagem recomeça o cartão. Respostas atrasadas de uma montagem anterior são ignoradas.
- **SVO:** nada muda. Coleta e entrega continuam manuais, sem confirmação automática (D07).

### Validação com HTTP real

Rodada em 02/12 contra a develop (`255f49c`, com #240 e #242), PostgreSQL 18 descartável. O seed da develop ainda falha no `TRUNCATE` (trigger da 280); os dois seeds rodaram sem essa linha, num banco vazio, com todos os triggers ativos. O teste usou os próprios clientes do front, com a conferência do recibo:

1. Solicitação com 2 paradas, aprovada, agendada e iniciada.
2. Decidir a 2ª antes da 1ª: 409 `PARADA_ESTADO_DESATUALIZADO`.
3. "Cheguei" na 1ª com GPS: recibo REALIZADA, origem MANUAL, checkpoint 1. O recibo passou na conferência do front.
4. Reenvio com a mesma chave: o mesmo checkpoint. Mesma chave com outro conteúdo: 409 `PARADA_REENVIO_CONFLITO`.
5. 2ª parada sem GPS: o motorista pediu a dispensa; a consulta mostrou o pedido pendente (sem dispensa válida); o gestor aprovou com validade; a consulta mostrou a autorização; a decisão com `DISPENSA` voltou REALIZADA com checkpoint 2.
6. Administrador tentando decidir: 403.

Rodada antes (01/12, `8d0ddc6` + `5acefbe`): "Não passei" com motivo gravou NAO_REALIZADA com a justificativa.

## Fora desta entrega

- **Confirmação automática:** protegida pela flag existente, desligada por padrão. A captura periódica em primeiro plano emite um aviso interno após o servidor confirmar um lote; a interface consulta a proximidade verificada no servidor, apresenta a solicitação e só então registra sua apresentação. O servidor exige ponto real recente, preciso, do motorista designado, na versão vigente e dentro do raio conservador de 100 m. Avaliações posteriores dependem de novos lotes confirmados e são decididas pelo servidor: cinco minutos sem resposta e pelo menos um minuto de permanência contínua. O temporizador local não decide a parada. Uma sessão revogada, resposta antiga, roteiro alterado ou parada fora de ordem não é aceita como confirmação.
- **Ativação:** mantém-se desligada até prova física SCRUM-291, homologação dos parâmetros de amostragem e precisão, privacidade, capacidade, validação integrada SCRUM-297 e autorização institucional. Não há promessa de GPS contínuo em segundo plano. A consulta de proximidade usa os parâmetros já configurados no servidor, sem novos limiares de amostragem no frontend.
- **Fila sem conexão de até 24 h:** é da SCRUM-290. Hoje a decisão pendente fica só na tela aberta, e nenhuma posição de GPS é guardada fora do contrato.

## Não executado

- Em Android e iOS, com o veículo parado, abrir Google Maps e Waze pelo cartão e voltar ao PWA.
- "Cheguei" com o GPS real de um aparelho físico.
- Roteiro com 8 paradas e retorno no navegador real.

O registro da apresentação pelo motorista envia `versaoRoteiro`; o servidor compara a versão sob bloqueio e responde 409 se ela tiver mudado desde a apresentação. A consulta de proximidade é sem cache e não inicia o prazo. Parâmetros usados em testes locais são sintéticos e não representam homologação institucional.


### Evidência integrada em ambiente isolado

No SHA de aplicação `f9d7bab2ec39fb162fec85e137e12f62fdf3fc8f`, Chromium headless 158 com geolocalização emulada, PostgreSQL 18 descartável, role restrita e triggers ativos, `src/frontend/scripts/validar-paradas-automaticas-browser.mjs` registrou a apresentação do pedido depois do recebimento de GPS, preservou a parada pendente enquanto os critérios não foram atendidos e confirmou automaticamente após pelo menos cinco minutos sem resposta e uma cadeia contínua de pelo menos um minuto. Houve uma decisão e um checkpoint; a evidência sanitizada está em `docs/qa/scrum-286/confirmacao-automatica-sintetica.json`. Parâmetros do ensaio eram sintéticos, com flags ligadas apenas no ambiente isolado.

Uma tentativa anterior terminou por timeout após uma lacuna de sinal emulado: a última cadeia observada tinha apenas 56 segundos, e a parada continuou pendente. O prazo do roteiro foi ampliado para permitir recuperação após lacunas; a regra de permanência não foi relaxada. Não houve validação de GPS físico ou aparelhos Android/iOS.
