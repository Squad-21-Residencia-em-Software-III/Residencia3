# SCRUM-282: editor de roteiro com várias paradas (front)

## O que existe

- `src/frontend/src/utils/roteiroAdministrativo.ts`: estado do roteiro na tela, no mesmo formato do `roteiroAdministrativoSchema` da SCRUM-281 (#240). Tem:
  - `moverParada`: troca a parada com a vizinha; recusa se uma das duas já tem decisão registrada (Q17);
  - `validarRoteiro`: as mesmas regras de entrada da 281, para avisar antes de enviar;
  - `pontosDoRoteiro`: pontos na ordem do percurso, com `null` onde falta coordenada;
  - `roteiroParaEnvio`: corpo da 281, sem as chaves da tela e com o `id` das paradas já salvas.
- `src/frontend/src/components/roteiro/EditorRoteiro.tsx`: componente controlado (`roteiro` + `onChange`).
  - **Origem, paradas e destino** com o `SeletorLocalMapa`.
  - **Até 8 paradas** (Q13), em ordem manual com Subir e Descer (Q14).
  - **Retorno à origem** opcional (Q15).
  - **Paradas decididas** (realizadas ou não realizadas) preservam identidade, posição e local. Remover uma parada anterior também fica indisponível se mudar a posição histórica (Q17).
  - **Origem travada** (`origemTravada`) com a viagem em andamento ou com alguma parada decidida.
  - **Horário:** não fica no editor; é o da viagem inteira (Q18).
  - **Prévia da distância:** recalcula 600 ms depois da última mudança e cancela a consulta anterior.
    - Rota calculada: mostra a distância.
    - Serviço de rotas fora: mostra a estimativa pela soma das distâncias Haversine entre os pontos multiplicada por 1,3.
    - Falta coordenada: explica que não dá para calcular o roteiro completo, sem cortar a rota (Q21, Q49).
    - Erro: deixa continuar e salvar (Q47).
  - **Acessibilidade:**
    - lista ordenada;
    - botões com o número da parada no nome acessível;
    - aviso em região viva a cada mudança;
    - o foco fica no botão da parada movida (ou no que ainda funciona, quando ela chega na ponta) e vai para a vizinha ao remover.

## Integração com a API da SCRUM-281 (#240, já na develop)

- `services/api/roteiroAdministrativoApi.ts`: cliente das rotas da 281, com leitura estrita da resposta.
  - `GET /solicitacoes-viagem/:id/roteiro`: roteiro vigente, com o estado de cada parada e o **período vigente** (`inicioPrevisto`, `fimPrevisto`).
  - `GET /solicitacoes-viagem/:id/roteiro/versoes`: histórico (Administrador e Gestor de Frota).
  - `PUT /solicitacoes-viagem/:id/roteiro`: nova versão, com `versaoRoteiro` esperada, justificativa e roteiro.
  - Na criação, `camposRoteiroNovaSolicitacao` acrescenta as coordenadas de origem e destino e as paradas ao `POST /solicitacoes-viagem`.
- **Período na revisão** (`periodoParaRevisao`): a revisão só muda locais (a 281 recusa mudança de horário com `ROTEIRO_PERIODO_REQUER_REPROGRAMACAO`). O front devolve o período que o servidor informou: o da viagem agendada (inclusive depois de uma reprogramação A6) ou, sem viagem, o da solicitação. Sem fim explícito, vale a meia-noite seguinte em Brasília, a mesma regra do servidor (`periodoDaSolicitacao`). O horário pedido na solicitação nunca é usado como se fosse o agendado, e a regra antiga de saída + 1 h saiu.

### Onde o roteiro aparece

| Tela | O que faz |
|---|---|
| **Nova solicitação** (`ModalNovaSolicitacao`) | Com a chave `multiplasParadas`, origem e destino viram o `EditorRoteiro`. Com a chave desligada, o formulário e o envio ficam iguais aos de antes. |
| **Análise** (`ModalAnaliseSolicitacao`) | `SecaoRoteiroAdministrativo`: versão vigente, estado das paradas, histórico e revisão. Depois de revisar, o trajeto do topo do modal e a lista de solicitações são atualizados. |
| **Agendamento** (`ModalNovaViagem`) | A mesma seção aparece para a solicitação escolhida. Uma revisão ali atualiza o trajeto na lista de solicitações do modal e consulta a disponibilidade de novo. O servidor grava a versão vigente no agendamento (`versao_roteiro_aprovada`). |
| **Detalhes da viagem** (`DrawerDetalhesViagem`) | Para Administrador e Gestor de Frota, em viagem administrativa. Revisão permitida com a viagem agendada ou em andamento (origem travada); concluída ou cancelada, só leitura. A lista de viagens recarrega depois da revisão. Não aparece para motorista, na visão de quem só pediu, nem em viagem SVO. |

Com a chave `mapasInternos`, a seção desenha a rota salva da versão vigente no `VisualizadorRotaMapa` (SCRUM-292), sem nova consulta ao provedor; método diferente de OSRM aparece como aproximado.

### Revisão e concorrência

- A edição fica presa à versão em que começou (`base`, imutável). O envio leva essa versão e o período dela.
- Conflitos que dependem do estado do servidor (`ROTEIRO_DESATUALIZADO`, `ROTEIRO_PARADA_INDEVIDA`, `ROTEIRO_PARADA_DECIDIDA`, `ROTEIRO_ORIGEM_CONSOLIDADA`, `ROTEIRO_INICIO_CONSOLIDADO`, `ROTEIRO_PERIODO_REQUER_REPROGRAMACAO`):
  1. nada é reenviado; o editor e o botão de salvar ficam bloqueados;
  2. a versão atual é recarregada;
  3. a tela mostra o que mudou da versão-base para a atual (locais, ordem, inclusão e remoção de paradas, retorno) e as alterações da pessoa que não foram salvas;
  4. para salvar de novo, a pessoa recomeça a edição sobre a versão atual (o motivo digitado é mantido) ou descarta a edição.
- Se a recarga falhar, o conteúdo antigo continua bloqueado, com "Tentar carregar de novo".
- Cada consulta, revisão e histórico pertence à solicitação e à montagem da seção. Trocar de solicitação ou fechar descarta respostas atrasadas.
- 401 e 403 na revisão encerram a edição e mostram o erro.
- "Ver histórico de versões" lista versão, data, número de paradas e justificativa. Com `RECURSO_DESATIVADO`, a seção some.

## Validação com HTTP real

Rodada em 02/12 contra a develop (`255f49c`, com #240 e #242), PostgreSQL 18 descartável. O seed da develop ainda falha no `TRUNCATE` (trigger da 280); os dois seeds rodaram sem essa linha, num banco vazio, com todos os triggers ativos.

1. Solicitação sem fim explícito, com 2 paradas. O período devolvido pelo front (saída e meia-noite seguinte em Brasília) foi aceito.
2. Dois gestores (Administrador e Gestor de Frota da unidade):
   - B publicou uma mudança na parada 2;
   - A, a partir da versão antiga, mudou a parada 1 e recebeu 409 `ROTEIRO_DESATUALIZADO`;
   - a diferença mostrada a A foi "Parada 2: HEMOSE → HEMOSE - doação";
   - A recomeçou sobre a versão atual, e a versão final ficou com as duas mudanças.
3. Viagem agendada e reprogramada (A6): a revisão com o período antigo recebeu 409 `ROTEIRO_PERIODO_REQUER_REPROGRAMACAO`; depois de recarregar, o período era o da viagem e a revisão passou.
4. Viagem em andamento: mudar a origem recebeu 409 `ROTEIRO_ORIGEM_CONSOLIDADA`; mudar uma parada pendente passou.
5. Histórico com as 6 versões e as justificativas.
6. Solicitante não revisa.

Rodadas antes (01/12, `8d0ddc6`): nove paradas recusadas (400) e criação com duas paradas.

**Não executado:** navegador real, WebGL e celular.
