# BL27 — Triagem, confirmação e recusa SVO

A API permite consultar solicitações SVO para análise e confirmar ou recusar o
atendimento. A confirmação gera a ordem de coleta na mesma transação; a recusa
exige justificativa e encerra a solicitação sem gerar ordens. Implementa RF20,
RF21 e RN09.

## Endpoints

Exigem token JWT e perfil `GESTOR_SVO` ou `ADMINISTRADOR`. Gestores precisam estar associados à unidade SVO.

| Método | Rota | Resposta |
|---|---|---|
| GET | `/api/solicitacoes-svo` | `200`, `{ dados, paginacao }` |
| GET | `/api/solicitacoes-svo/:id` | `200`, campos da solicitação + `ordem` (ordem ativa ou `null`) e `analise_iniciada_em` (`null` quando ausente) |
| PATCH | `/api/solicitacoes-svo/:id/iniciar-analise` | `200`, `{ solicitacao, analise_iniciada_em }` |
| PATCH | `/api/solicitacoes-svo/:id/confirmar` | `201` na geração; `200` na repetição; `{ solicitacao, ordem }` |
| PATCH | `/api/solicitacoes-svo/:id/recusar` | `200`, `{ solicitacao }` com `status: "RECUSADA"` e `motivo_recusa` |

A listagem aceita `status`, `pagina` (padrão 1) e `limite` (padrão 20, máximo
100). O detalhe inclui dados do solicitante, local da ocorrência, indicador de
material sensível e `motivo_recusa` (quando recusada). A confirmação aceita
corpo ausente ou `{}` e rejeita campos adicionais.

## Início da análise de chamado externo

O primeiro PATCH válido registra o marco em transação. Repetir enquanto o chamado
estiver em triagem devolve o mesmo horário. Chamado interno, fora de triagem ou
sem registro complementar retorna `409`. O detalhe consulta somente o horário
nesse registro e a fila continua usando a projeção operacional sem os dados
protegidos do portal.

A integração SCRUM-270 ainda depende de contratos de detalhe externo sob demanda,
duplicidade revisável, alteração de endereço, autenticação da ocorrência, pedido
e decisão de cancelamento e publicação de justificativa pública distinta. O
seletor da SCRUM-277 está disponível para compor o fluxo de endereço quando
houver uma operação persistente de correção autorizada.

## Recusa da solicitação (RF20)

- Endpoint `PATCH /api/solicitacoes-svo/:id/recusar` exige corpo JSON com
  `motivo_recusa` (ou `motivo`) não vazio após `trim()`, de 1 a 500 caracteres.
- Corpo ausente, vazio, apenas espaços, acima de 500 caracteres ou com campos
  extras retorna `400`.
- Somente solicitações em `EM_TRIAGEM` podem ser recusadas. Tentativas sobre
  solicitações já `RECUSADA`, `CONFIRMADA`, `EM_ANDAMENTO`, `CONCLUIDA` ou
  `CANCELADA` retornam `409`.
- Executa dentro de transação com `FOR UPDATE` (`buscarParaAtualizar`),
  serializando chamadas concorrentes entre si e com `PATCH /:id/confirmar`.
- Persiste `status = 'RECUSADA'` e `motivo_recusa` (coluna `TEXT` existente),
  sem gerar ou cancelar ordens de coleta.
- Registra auditoria no módulo `SOLICITACOES_SVO` com o autor (`usuario_id`),
  data/hora e motivo sanitizado.

## Confirmação e alocação

- A confirmação muda a solicitação de `EM_TRIAGEM` para `CONFIRMADA` e registra
  `confirmado_por`, `confirmado_em` e auditoria.
- A ordem nasce em `AGUARDANDO_ALOCACAO`, vinculada à solicitação, com capacidade
  utilizada 1 e sem veículo, motorista ou equipe.
- Confirmação, ordem e auditoria são persistidas na mesma transação.
- Repetir a confirmação retorna a ordem existente. Solicitação `CONFIRMADA`
  exige ordem aguardando alocação; `EM_ANDAMENTO` exige ordem alocada ou em
  deslocamento. Estados incompatíveis retornam `409`.
- Solicitações recusadas, canceladas ou concluídas não podem ser confirmadas.
- `POST /api/viagens` com `tipo_operacao: "SVO"` aloca a ordem existente e retorna
  `200`. Exige solicitação confirmada e ordem aguardando alocação; mantém as
  validações de recursos, CNH e capacidade. Viagens administrativas retornam `201`.
  **Atenção, front:** na alocação SVO o status de sucesso é `200`, não `201`,
  porque nenhuma ordem nova é criada.
- Ordens aguardando alocação são consultadas pelo detalhe SVO (campo `ordem`) e
  ficam fora da listagem de viagens.
- Em `/api/viagens`, o `inicio_previsto` das ordens SVO é o `data_hora_chamado`,
  preenchido quando a ordem é gerada, ou seja, no momento da confirmação.
- `PATCH /api/viagens/:id/cancelar` com `{ "tipo_operacao": "SVO" }` cancela a
  ordem **aguardando alocação** ou **alocada** (o `id` da ordem vem do detalhe
  SVO). Sem `cancelar_solicitacao`, a solicitação volta à triagem e
  `confirmado_por`/`confirmado_em` são limpos; com `cancelar_solicitacao: true`,
  a solicitação é cancelada e a confirmação fica registrada. A ordem aguardando
  alocação não tem veículo nem motorista, então não há recursos a liberar. A
  confirmação seguinte gera outra ordem, preservando a cancelada no histórico.
- A auditoria usa o módulo `SOLICITACOES_SVO`, o mesmo do registro (BL26).

Erros: `400` para dados inválidos, `401` sem autenticação, `403` sem permissão,
`404` para solicitação inexistente e `409` para conflito de estado. Seguem o
formato `{ erro }`; erros de validação também incluem `detalhes`.

## Banco de dados

Aplicar `npm run migrate` em `src/backend`. A migration
`20261112120000_bl27_confirmacao_e_ordem_svo.js` roda depois da
`20261111140211_ajustes_solicitacoes_svo.js` (que já criou a coluna
`motivo_recusa` e os status `CONFIRMADA` e `RECUSADA`) e adiciona
`confirmado_por`, `confirmado_em` (`timestamptz`), o estado
`AGUARDANDO_ALOCACAO` das ordens, um índice único de ordem ativa por solicitação
e restrições de recursos conforme o estado da ordem. A confirmação e a recusa
bloqueiam a solicitação com `FOR UPDATE`.

Solicitações legadas em triagem com ordens alocadas/em deslocamento passam a
`EM_ANDAMENTO`; suas ordens são preservadas, com autor/data de confirmação nulos.
Duplicatas ativas e ordens alocadas sem recursos fazem a migration falhar.
O rollback é bloqueado enquanto existirem ordens `AGUARDANDO_ALOCACAO`. A
constraint de status das solicitações (com `CONFIRMADA` e `RECUSADA`) pertence à
migration 20261111140211 e não é alterada no rollback; as colunas
`confirmado_por`/`confirmado_em` são removidas.

## Testes

Em `src/backend`: `npm run typecheck`, `npm test` e `npm run build`.
Os testes cobrem consulta, confirmação, repetição, recusa com justificativa
obrigatória, concorrência entre recusa e confirmação, estados incompatíveis,
validação de entrada, permissões, alocação sem geração de outra ordem e
cancelamento da ordem aguardando alocação. Listagem e paginação ficam em
`solicitacaoSvoRoutes.test.ts` (BL26).
### Recusa externa — correção parcial SCRUM-270 / SCRUM-273

A triagem solicita justificativas interna e pública distintas para chamados externos. A pública é exibida ao solicitante e não deve conter dados pessoais, de saúde ou informações administrativas restritas. A recusa interna continua enviando apenas o motivo interno. A confirmação exige ação explícita e o backend permanece responsável pela validação e persistência.

A cobertura de interface usa mocks; a comprovação do fluxo completo no portal, detalhes externos, duplicidade, autenticidade, correção de localização e decisão de cancelamento ainda é necessária antes de considerar a SCRUM-270 concluída ou retomar a homologação integrada da SCRUM-273.

O detalhe de triagem também apresenta o indicador de possível duplicidade como aviso não bloqueante e permite ao gestor decidir pedidos de cancelamento pelo contrato existente. A decisão exige justificativa interna, confirmação explícita e, quando informada, mensagem pública distinta. O pedido isolado não cancela a operação. Respostas 401/403 das ações e da consulta descartam os dados e rascunhos do painel.

A triagem consulta sob demanda `GET /solicitacoes-svo/:id/detalhes-externos` sem cache (`private, no-store`) e com auditoria (`CONSULTOU_DETALHES_EXTERNOS_SVO`): retorna identificação/tipo do solicitante, instituição, documento do solicitante e do falecido **mascarados por padrão**, contato, falecido, data/hora, descrição, endereço/localização e apenas o indicador booleano `possui_informacoes_medicas` (credenciais nunca entram na resposta). O acesso completo aos documentos ou às informações médicas sensíveis exige ação explícita e auditada em `POST /solicitacoes-svo/:id/detalhes-externos/revelar` com escopo e finalidade categorizados (sem valores pessoais na trilha; ver `docs/scrum-411-cpf-cnpj-triagem-svo.md`). A conferência manual é registrada pelo gestor em `POST /:id/verificacao-autenticidade`, com auditoria, sem consulta automática a bases externas. A correção de endereço usa `PATCH /:id/local-triagem`, com versão, bloqueio transacional e auditoria. O endereço operacional em `solicitacoes_svo.local_ocorrencia` continua canônico; coordenadas opcionais são gravadas conjuntamente ou invalidadas.

Os novos endpoints revalidam sessão, perfil e associação SVO dentro da transação, mantendo bloqueios de leitura até o commit. A prova HTTP em PostgreSQL 18 descartável com role restrita cobre negação por perfil, dados minimizados, auditoria e duas correções concorrentes. A revisão independente continua necessária; não se trata de homologação institucional.


### Evidência integrada da triagem externa

No SHA de aplicação `d90cb878873b463960dc053fe5ad2e9f8c059404`, Chromium headless 158 e PostgreSQL 18 descartável com role restrita, o roteiro `src/frontend/scripts/validar-triagem-svo-browser.mjs` criou solicitações sintéticas pelo portal, registrou conferência manual auditada, corrigiu endereço sem mapa, recusou uma solicitação com duas justificativas e confirmou que somente a justificativa pública aparece no acompanhamento. Também pediu cancelamento pelo portal, verificou que não há cancelamento automático, aceitou o pedido pela triagem e conferiu o acompanhamento. Uma confirmação pela interface concorrente com outro gestor retornou a mesma ordem e uma única linha persistida. O portal inicial e o painel de triagem em 320×800 não apresentaram transbordamento horizontal; o axe-core não reportou violações no painel examinado, e a conferência foi acionada por teclado. Isso não equivale a auditoria completa de acessibilidade. Detalhes sanitizados: `docs/qa/scrum-270/triagem-svo-sintetica.json`.

Ainda são necessárias revisão independente, revalidação da SCRUM-273 e comprovação de tecnologia assistiva e aparelhos físicos quando exigidos.
