# SCRUM-317 — Exclusão lógica de solicitações com preservação de auditoria

## 1. Objetivo e diferenciação de conceitos

Permite retirar solicitações elegíveis das listagens, buscas, contadores e pendências operacionais **sem apagar fisicamente linhas** e **sem perder o histórico nem o registro de auditoria**.

A exclusão lógica utiliza metadados ortogonais (`excluida_em`, `excluida_por`, `motivo_exclusao`) e **não altera o `status` operacional histórico**, diferenciando-se claramente de:
- **Recusa** (`RECUSADA`): decisão formal da gestão na análise/triagem;
- **Cancelamento** (`CANCELADA`): encerramento operacional de pedido/atendimento;
- **Expiração** (`EXPIRADA`): vencimento automático de prazo de agendamento;
- **Retenção/Expurgo Fase 3** (`SCRUM-295`): descarte programado de dados pessoais de solicitações externas SVO.

---

## 2. Regras de elegibilidade, escopo e bloqueios

### Solicitações de Viagem Administrativas (`DELETE /api/solicitacoes-viagem/:id`)
- **Corpo obrigatório (`z.strictObject`):** `{ "motivo": string }` (5 a 200 caracteres após `trim`, sem caracteres de controle).
- **Autorização:**
  - `ADMINISTRADOR` e `GESTOR_FROTA`: qualquer solicitação administrativa elegível.
  - `SOLICITANTE` e `GESTOR_SVO`: apenas solicitações de própria autoria (`solicitante_id = autor.id`); tentativa em solicitação de terceiros retorna `403`.
  - Demais perfis (`MOTORISTA_FROTA`, `MOTORISTA_SVO`, `INTEGRANTE_SVO`): `403`.
- **Estados elegíveis:** `PENDENTE_APROVACAO`, `RECUSADA`, `CANCELADA`, `EXPIRADA`.
- **Bloqueios (`409 Conflict`):**
  - Já excluída logicamente (`SOLICITACAO_JA_EXCLUIDA`);
  - Status `APROVADA`, `AGENDADA` ou `CONCLUIDA` (`STATUS_NAO_PERMITIDO_EXCLUSAO`);
  - Existência de qualquer viagem vinculada em `viagens_frota`, ativa ou histórica (`SOLICITACAO_COM_VIAGEM_VINCULADA`).

### Solicitações SVO (`DELETE /api/solicitacoes-svo/:id`)
- **Corpo obrigatório (`z.strictObject`):** `{ "motivo": string }` (5 a 200 caracteres após `trim`, sem caracteres de controle).
- **Autorização:** `ADMINISTRADOR` ou `GESTOR_SVO` associado à unidade SVO (`exigirAssociacaoSvo`). Demais perfis ou gestor sem associação recebem `403`.
- **Canal:** somente `canal_origem = 'INTERNA'`. Solicitações `EXTERNA` (portal público, com acompanhamento e política de retenção Fase 3) nunca podem ser excluídas por atalho (`409 EXCLUSAO_EXTERNA_PROIBIDA` + CHECK constraint no banco).
- **Estados elegíveis:** `EM_TRIAGEM`, `RECUSADA`, `CANCELADA`.
- **Bloqueios (`409 Conflict`):**
  - Já excluída logicamente (`SOLICITACAO_JA_EXCLUIDA`);
  - `canal_origem = 'EXTERNA'` (`EXCLUSAO_EXTERNA_PROIBIDA`);
  - Status `CONFIRMADA`, `EM_ANDAMENTO` ou `CONCLUIDA` (`STATUS_NAO_PERMITIDO_EXCLUSAO`);
  - Existência de qualquer ordem vinculada em `ordens_svo`, ativa ou histórica (`SOLICITACAO_COM_ORDEM_VINCULADA`).

---

## 3. Integridade no PostgreSQL (`20261206120000_scrum_317_exclusao_logica_solicitacoes.js`)

- **Colunas aditivas** em `solicitacoes_viagem` e `solicitacoes_svo`: `excluida_em TIMESTAMPTZ`, `excluida_por INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT`, `motivo_exclusao VARCHAR(200)`.
- **Constraints:** coerência dos três metadados, restrição de status elegíveis e proibição de exclusão lógica quando `canal_origem <> 'INTERNA'` em `solicitacoes_svo`.
- **Triggers (`SET search_path FROM CURRENT`, `REVOKE ALL FROM PUBLIC`):**
  - `trg_proteger_exclusao_logica_solicitacao_viagem` e `trg_proteger_exclusao_logica_solicitacao_svo`: impedem reativação/alteração após exclusão lógica e bloqueiam exclusão quando existir viagem/ordem vinculada.
  - `trg_impedir_viagem_solicitacao_excluida` e `trg_impedir_ordem_solicitacao_svo_excluida`: bloqueiam a linha pai em `solicitacoes_viagem` / `solicitacoes_svo` com `SELECT excluida_em ... FOR SHARE` antes de validar `excluida_em IS NULL`. Como `FOR SHARE` conflita com `FOR NO KEY UPDATE`/`FOR UPDATE` da marcação de `excluida_em`, exclusão lógica e criação/reassociação de vínculo ficam mutualmente serializadas na solicitação pai (sem lock global de tabela e mantendo a ordem canônica `solicitação -> viagem/ordem`, sem `40P01`).
- **Privilégios da role restrita de expiração (`frotas_cron_expiracao`):**
  - Tanto a migration (bloco `DO` de upgrade para roles existentes com `SELECT (data_saida_desejada)` e `UPDATE (status)` em `solicitacoes_viagem`) quanto `scripts/provisionar-roles-cron.cjs` concedem exclusivamente `SELECT (excluida_em)` adicional em `solicitacoes_viagem`.
  - A role de expiração continua proibida (`42501`) de ler `excluida_por`/`motivo_exclusao` e de atualizar qualquer coluna de exclusão lógica.
- **Índices parciais:** `idx_solicitacoes_viagem_ativas_saida` e `idx_solicitacoes_svo_ativas_status_id` (`WHERE excluida_em IS NULL`).
- **Rollback (`down`):** bloqueado quando houver qualquer solicitação excluída logicamente (política roll-forward).

---

## 4. Filtros operacionais, notificações, contratos de interface e auditoria

- **Consultas operacionais:** Listagens (`GET /api/solicitacoes-viagem`, `GET /api/solicitacoes-viagem/minhas`, `GET /api/solicitacoes-svo`), detalhes (`GET /api/solicitacoes-svo/:id`), contadores do dashboard (`dashboardModel.indicadores`), disponibilidade (`disponibilidadeService`), agendamento/alocação (`viagemService`), roteiro administrativo (`roteiroAdministrativoService`) e expiração automática ignoram registros com `excluida_em IS NOT NULL`.
- **Política de notificações e pendências (`notificacaoModel` / `notificacaoService` / `notificacaoOutboxModel`):**
  - Notificações históricas **não são apagadas**; a tabela `notificacoes` e a contagem histórica `nao_lidas` mantêm a semântica vigente de histórico auditável (inclusive podendo ser marcadas como lidas sem expor o conteúdo).
  - Para `SOLICITACAO_VIAGEM` e `SOLICITACAO_SVO`, `temAcessoSql` e `obterAutorizada` exigem origem não excluída (`excluida_em IS NULL`). Após exclusão lógica:
    - `GET /api/notificacoes` aplica `semConteudo` (`acesso_revogado: true`, `titulo: "Registro indisponível"`, `url_destino: "/"`, `referencia_tipo: null`, `referencia_id: null`), ocultando texto/destino;
    - `GET /api/notificacoes/:id` retorna `404`;
    - `contarElegiveisParaBadge` deixa de contabilizar o aviso como pendência operacional;
    - `notificacaoOutboxModel.destino` (via `podeEntregar`) retorna `'ACESSO_REVOGADO'`, fazendo o worker marcar o push pendente como `IGNORADO` sem entregá-lo.
  - Avisos sem referência (`referencia_tipo IS NULL`) e referências de outros tipos (`VIAGEM_FROTA`, `ORDEM_SVO`) permanecem inalterados.
- **Indicador estrutural de elegibilidade nos DTOs:**
  - `GET /api/solicitacoes-viagem`, `GET /api/solicitacoes-viagem/minhas` e `GET /api/solicitacoes-svo/:id` retornam `possui_vinculo_operacional: boolean` calculado via `EXISTS` (considerando qualquer viagem/ordem ativa ou histórica/cancelada, sem N+1).
  - O frontend utiliza `!possui_vinculo_operacional` combinado a permissão, titularidade, canal e status, preservando a validação transacional definitiva no `DELETE` e limpando confirmações obsoletas em caso de `401/403/404/409` ou mudança de registro/sessão.
- **Auditoria transacional:** A marcação de exclusão lógica e o registro em `auditorias` (`EXCLUIU_LOGICAMENTE_SOLICITACAO_VIAGEM` / `EXCLUIU_LOGICAMENTE_SOLICITACAO_SVO`, com `id`, `status` anterior, `usuario_id`, timestamp e motivo) ocorrem na mesma transação; falha na auditoria desfaz integralmente a exclusão. A leitura de auditorias permanece restrita ao `ADMINISTRADOR`.

---

## 5. Inventário de capacidades para RBAC dinâmico (`SCRUM-414` / `SCRUM-418`)

Para incorporação posterior ao catálogo dinâmico da `SCRUM-418` (sem alterar o RBAC dinâmico neste PR):

| Ação frontend atual | Rota backend | Perfis atualmente autorizados | Escopo / titularidade e limites |
| :--- | :--- | :--- | :--- |
| `solicitacoes.excluir` | `DELETE /api/solicitacoes-viagem/:id` | `ADMINISTRADOR`, `GESTOR_FROTA`, `SOLICITANTE`, `GESTOR_SVO` | `ADMINISTRADOR`/`GESTOR_FROTA`: qualquer solicitação ADM elegível; `SOLICITANTE`/`GESTOR_SVO`: apenas própria autoria (`solicitante_id = autor.id`). Status permitidos: `PENDENTE_APROVACAO`, `RECUSADA`, `CANCELADA`, `EXPIRADA`. Proibido se houver qualquer viagem em `viagens_frota`. |
| `triagemSvo.excluir` | `DELETE /api/solicitacoes-svo/:id` | `ADMINISTRADOR`, `GESTOR_SVO` (associado à unidade SVO) | Somente `canal_origem = 'INTERNA'` (externas sempre proibidas). Status permitidos: `EM_TRIAGEM`, `RECUSADA`, `CANCELADA`. Proibido se houver qualquer ordem em `ordens_svo`. |
