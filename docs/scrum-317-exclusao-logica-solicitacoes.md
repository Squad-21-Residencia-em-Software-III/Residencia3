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
- **Triggers (`SET search_path FROM CURRENT`):**
  - `trg_proteger_exclusao_logica_solicitacao_viagem` e `trg_proteger_exclusao_logica_solicitacao_svo`: impedem reativação/alteração após exclusão lógica e bloqueiam exclusão quando existir viagem/ordem vinculada.
  - `trg_impedir_viagem_solicitacao_excluida` e `trg_impedir_ordem_solicitacao_svo_excluida`: impedem vincular viagem ou ordem a solicitação já excluída logicamente.
- **Índices parciais:** `idx_solicitacoes_viagem_ativas_saida` e `idx_solicitacoes_svo_ativas_status_id` (`WHERE excluida_em IS NULL`).
- **Rollback (`down`):** bloqueado quando houver qualquer solicitação excluída logicamente (política roll-forward).

---

## 4. Filtros operacionais e auditoria transacional

- Listagens (`GET /api/solicitacoes-viagem`, `GET /api/solicitacoes-viagem/minhas`, `GET /api/solicitacoes-svo`), detalhes (`GET /api/solicitacoes-svo/:id`), contadores do dashboard (`dashboardModel.indicadores`), disponibilidade (`disponibilidadeService`), agendamento/alocação (`viagemService`), roteiro administrativo (`roteiroAdministrativoService`) e expiração automática ignoram registros com `excluida_em IS NOT NULL`.
- A atualização de exclusão lógica e o evento em `auditorias` (`EXCLUIU_LOGICAMENTE_SOLICITACAO_VIAGEM` / `EXCLUIU_LOGICAMENTE_SOLICITACAO_SVO`, com `id`, `status` anterior, `usuario_id`, timestamp e motivo) ocorrem na **mesma transação**. A consulta de auditorias permanece restrita ao perfil `ADMINISTRADOR`.
