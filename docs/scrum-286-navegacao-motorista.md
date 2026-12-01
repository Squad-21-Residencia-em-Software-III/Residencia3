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

Cartão "Paradas" logo abaixo do cartão da viagem (`ParadasDaViagem`). Aparece só em viagem administrativa em andamento, para quem executa a viagem, com a chave `multiplasParadas`.

- **Lista:** as paradas do roteiro vigente (`GET /solicitacoes-viagem/:id/roteiro`, SCRUM-281), com o estado de cada uma, a contagem "N de M registradas" e a próxima marcada (`aria-current="step"`).
- **Próxima parada:**
  - Google Maps e Waze até ela (coordenadas quando houver, senão o endereço);
  - **"Cheguei na parada N":** lê a localização do aparelho (leitura nova e precisa, sem cache) e envia a decisão REALIZADA com a evidência GPS no contrato da 288 (`POST /viagens/administrativas/:id/paradas/:paradaId/decidir`, SCRUM-285). O servidor valida e grava o checkpoint. Localização imprecisa não é bloqueada na tela: o servidor marca como baixa precisão;
  - **"Não passei por esta parada":** pede o motivo (obrigatório) e envia NAO_REALIZADA.
- **Situação do envio:**
  - nada aparece como registrado antes da resposta do servidor;
  - falha de rede ou do servidor deixa a decisão **pendente**, com "Enviar de novo a parada N". O reenvio usa a mesma chave de idempotência, então não grava duas vezes nem pede nova leitura de GPS;
  - 409 (roteiro mudou, parada já decidida, fora de ordem) explica e recarrega a lista;
  - sem permissão de localização ou sem GPS: explica e não envia nada.
- **SVO:** nada muda. Coleta e entrega continuam manuais, sem confirmação automática (D07).

### Validação com HTTP real

Rodada com o código do #240 (`8d0ddc6`) e do #242 (`5acefbe`) juntos, PostgreSQL 18 descartável e as migrations da develop, usando os próprios clientes do front. O fluxo:

1. Solicitação com 2 paradas, aprovada, agendada e iniciada.
2. O motorista leu as 2 paradas pendentes.
3. Decidir a 2ª antes da 1ª: 409 `PARADA_ESTADO_DESATUALIZADO`.
4. "Cheguei" na 1ª com GPS: REALIZADA, origem MANUAL, com checkpoint.
5. Reenvio com a mesma chave: o mesmo checkpoint, sem duplicar.
6. "Não passei" na 2ª com motivo: NAO_REALIZADA, com a justificativa no roteiro.
7. Administrador tentando decidir: 403.

O log do back não teve nenhum 500.

## Pendente

- **Confirmação automática** (5 min sem resposta + 1 min em 100 m, C03): depende da captura periódica da 291 e da homologação dos parâmetros. A tela já mostra a decisão do servidor, mas o roteiro ainda não informa a origem (manual ou automática) da decisão. Isso fica para quando a 285 expuser esse campo na leitura.
- **Fila sem conexão de até 24 h:** é da SCRUM-290 (Yarllei). Hoje a decisão pendente fica só na tela aberta.
- **Merge:** depende do #240 (281) e do #242 (285). Esta branch parte da 282 (#282), que traz o cliente do roteiro.

## Não executado

- Em Android e iOS, com o veículo parado, abrir Google Maps e Waze pelo cartão e voltar ao PWA.
- "Cheguei" com o GPS real de um aparelho físico.
- Roteiro com 8 paradas e retorno no navegador real.
