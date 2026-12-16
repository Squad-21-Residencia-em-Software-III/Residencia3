# Autoria e auditoria de abastecimentos — orientação para Gabriel Arruda

## Sequência e pré-requisitos

A migration `20261207130000_abastecimentos_autoria_auditoria.js` depende do schema atual de `abastecimentos` e `auditorias`; a migration `20261207120000_abastecimentos_edicao_exclusao_logica` precisa estar aplicada antes dela. Ela é aditiva e executa dentro da transação do Knex. Se um ambiente estiver no estado intermediário (12 aplicada, 13 pendente), aplique a 13 pela sequência normal, após backup recente e na janela operacional aprovada; não desative triggers nem reative registros para preparar o backfill. Se a migration 13 já constar aplicada em `knex_migrations`, não a reverta nem reaplique: a correção da migration destina-se a instalações em que ela esteja pendente ou cuja execução tenha falhado sem ser registrada.

Use as credenciais administrativas de migration do fluxo normal da aplicação; nunca use a role `app` para aplicar DDL:

```powershell
cd src/backend
$env:DB_ROLE = 'migration'
npm run migrate:status
npm run migrate
npm run db:provisionar-app-user
```

O provisionamento reaplica as permissões de mínimo privilégio depois das alterações de schema. Em seguida, validar com a role da aplicação e rodar `npx vitest run src/tests/abastecimentoEdicaoExclusaoPostgres.test.ts src/tests/historicosPaginadosPostgres.test.ts --no-file-parallelism` em banco dedicado de testes. Não apontar estes comandos a Neon.

## Efeito sobre o legado

A migration preenche `registrado_por_id` apenas em registros ativos (`excluido_em IS NULL`) quando há exatamente um evento de criação compatível na auditoria, com usuário identificado. Ausência, duplicidade ou divergência de evidência deixa o campo nulo. Registros já excluídos também permanecem com autor nulo: o trigger da migration 12 bloqueia qualquer UPDATE sobre eles, então o backfill os ignora sem suspender proteção, reativar linhas ou inferir autoria. Não faça atualização manual para inferir autoria a partir de `motorista_id`. Registros sem autor continuam consultáveis, mas motoristas não podem editá-los ou excluí-los; gestores competentes e administradores mantêm as permissões da matriz.

Novos lançamentos exigem o usuário autenticado em `registrado_por_id`. Trigger impede inserir sem esse autor ou trocar a autoria depois. As edições gravam valores anteriores e posteriores no campo JSONB `auditorias.detalhes` dentro da mesma transação da atualização. A migration não remove nem converte registros de abastecimento.

## Verificações depois de migrar

Confirme o estado final com `npm run migrate:status`. Em seguida, em PostgreSQL descartável ou homologação, confira que: (1) novos lançamentos registram o usuário da sessão; (2) a role `app` consegue ler e gravar por serviço, mas não altera a autoria por SQL; (3) tentativa de inserir lançamento sem autor ou mudar o autor falha; (4) uma edição registra JSON `antes`/`depois` e PATCH sem mudança não grava auditoria; (5) registros legados ambíguos ficam sem autor e são somente leitura para motoristas. Arquive saída da migration e resultado dos testes para a evidência de implantação.

## Rollback e RBAC #304

O `down` é deliberadamente bloqueado depois que houver qualquer autoria preenchida ou detalhes estruturados de auditoria, para impedir perda de trilha. Nesse caso, corrija por roll-forward; não edite histórico nem execute SQL manual para limpar colunas. Em homologação vazia, o rollback só pode ser avaliado depois de confirmar que o schema ainda não contém informação nestes campos.

O PR #328 está integrado ao RBAC dinâmico (`SCRUM-414` / `SCRUM-418`) pela migration aditiva `20261207140000_scrum_418_rbac_abastecimentos_edicao_exclusao.js`, que registra `abastecimentos.editar` e `abastecimentos.excluir` (com escopos `ADM/OPERACAO`, `ADM/VINCULADO`, `SVO/OPERACAO`, `SVO/UNIDADES` e `SVO/VINCULADO`) e concede apenas às classes legadas equivalentes (`ADMINISTRADOR`, `GESTOR_FROTA`, `MOTORISTA_FROTA` e `MOTORISTA_SVO`), sem ampliar classes personalizadas, somente leitura ou vazias. As rotas `PATCH` e `DELETE` exigem `exigirCapacidade` e o serviço revalida autorização sob trava transacional (`carregarAutorizacaoTravada`), conferindo autor imutável, vínculo operacional atual do veículo, frota/unidade e sequência de quilômetros; RBAC não permite troca de motorista para assumir autoria nem troca de veículo.
