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
  - **Horário:** não fica no editor; é o da viagem inteira, nos campos que o formulário já tem (Q18).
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

## Integração com a API da SCRUM-281 (#240)

- `services/api/roteiroAdministrativoApi.ts`: cliente das rotas da 281, com leitura estrita da resposta.
  - `GET /solicitacoes-viagem/:id/roteiro`: roteiro vigente, com o estado de cada parada.
  - `GET /solicitacoes-viagem/:id/roteiro/versoes`: histórico (Administrador e Gestor de Frota).
  - `PUT /solicitacoes-viagem/:id/roteiro`: nova versão, com `versaoRoteiro` esperada, justificativa e roteiro.
  - Na criação, `camposRoteiroNovaSolicitacao` acrescenta as coordenadas de origem e destino e as paradas ao `POST /solicitacoes-viagem`.
- **Nova solicitação** (`ModalNovaSolicitacao`): com a chave `multiplasParadas`, origem e destino viram o `EditorRoteiro`. Com a chave desligada, o formulário e o envio ficam iguais aos de antes.
- **Análise da solicitação** (`SecaoRoteiroAdministrativo`, dentro do `ModalAnaliseSolicitacao`):
  - mostra a versão vigente, o estado de cada parada, o retorno e o método da distância;
  - quem analisa pode **revisar**: o editor abre com as paradas decididas travadas (Q17), e o motivo é obrigatório;
  - a versão esperada vai no envio. Em conflito (`ROTEIRO_DESATUALIZADO`), a edição continua na tela e aparece "Recarregar versão atual". Nada é reenviado sozinho;
  - os outros 409 da 281 (parada decidida, origem ou início consolidados) aparecem com a regra em português;
  - "Ver histórico de versões" lista versão, data, número de paradas e justificativa;
  - se o servidor responder `RECURSO_DESATIVADO`, a seção some.
- O horário do roteiro é o da viagem inteira (Q18): `inicioPrevisto` é a saída desejada, e `fimPrevisto` é o retorno ou, sem ele, saída + 1 h (a mesma regra do back na criação).

## Validação com HTTP real

Fluxo rodado contra o back do #240 (SHA `8d0ddc6`, 01/12), com PostgreSQL 18 descartável e as migrations da develop:

1. Criar com duas paradas: 201.
2. Consultar: 2 paradas PENDENTE, coordenadas de origem preservadas, retorno ligado. O método fica `INDISPONIVEL`, porque uma parada não tem coordenada.
3. Revisar (reordenar, incluir uma parada, tirar o retorno): versão nova, com a nova ordem.
4. Histórico com a justificativa.
5. Repetir a revisão com a versão antiga: 409 `ROTEIRO_DESATUALIZADO`.
6. Nove paradas: 400.

Não executado: navegador real, WebGL e celular.

## O que falta

1. **Merge do #240 (SCRUM-281)**: este front depende das rotas dele. As datas previstas enviadas na revisão hoje são aceitas pelo #240 e não são gravadas (ponto aberto na revisão do PR).
2. **Agendamento e reprogramação** (`ModalNovaViagem`, `DrawerDetalhesViagem`): o #240 aceita `roteiro_administrativo` na criação da viagem, mas o contrato de agendamento com roteiro ainda está em revisão. Fica para depois do merge.
3. **Desenho da rota no mapa** na análise: usar o `VisualizadorRotaMapa` com a `geometriaRoteiro` salva.
