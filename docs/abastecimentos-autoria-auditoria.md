# Autoria e auditoria de abastecimentos — orientação para Gabriel Arruda

## Sequência e pré-requisitos

A migration `20261207130000_abastecimentos_autoria_auditoria.js` depende do schema atual de `abastecimentos` e `auditorias`, incluindo as migrations anteriores até `20261207120000`. Ela é aditiva e executa dentro da transação do Knex. Faça primeiro a validação em um banco descartável local e depois em homologação com backup recente e a janela operacional aprovada.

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

A migration preenche `registrado_por_id` apenas quando há exatamente um evento de criação compatível na auditoria, com usuário identificado. Ausência, duplicidade ou divergência de evidência deixa o campo nulo. Não faça atualização manual para inferir autoria a partir de `motorista_id`. Esses registros permanecem consultáveis, mas motoristas não podem editá-los ou excluí-los; gestores competentes e administradores mantêm as permissões da matriz.

Novos lançamentos exigem o usuário autenticado em `registrado_por_id`. Trigger impede inserir sem esse autor ou trocar a autoria depois. As edições gravam valores anteriores e posteriores no campo JSONB `auditorias.detalhes` dentro da mesma transação da atualização. A migration não remove nem converte registros de abastecimento.

## Verificações depois de migrar

Confirme o estado final com `npm run migrate:status`. Em seguida, em PostgreSQL descartável ou homologação, confira que: (1) novos lançamentos registram o usuário da sessão; (2) a role `app` consegue ler e gravar por serviço, mas não altera a autoria por SQL; (3) tentativa de inserir lançamento sem autor ou mudar o autor falha; (4) uma edição registra JSON `antes`/`depois` e PATCH sem mudança não grava auditoria; (5) registros legados ambíguos ficam sem autor e são somente leitura para motoristas. Arquive saída da migration e resultado dos testes para a evidência de implantação.

## Rollback e RBAC #304

O `down` é deliberadamente bloqueado depois que houver qualquer autoria preenchida ou detalhes estruturados de auditoria, para impedir perda de trilha. Nesse caso, corrija por roll-forward; não edite histórico nem execute SQL manual para limpar colunas. Em homologação vazia, o rollback só pode ser avaliado depois de confirmar que o schema ainda não contém informação nestes campos.

O PR #328 conserva as regras de competência atuais no serviço. No PR #304, Gabriel deve ligar as permissões RBAC distintas para criar, editar o próprio registro, editar por gestão de frota e excluir logicamente. O servidor continua responsável por conferir o autor imutável, vínculo operacional atual do veículo, frota do gestor e transação de quilômetros; RBAC não pode permitir troca de motorista para assumir autoria nem trocar o veículo.
