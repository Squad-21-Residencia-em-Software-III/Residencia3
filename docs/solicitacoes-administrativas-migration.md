# Implantação do schema de solicitações administrativas

A API usa `solicitacoes_viagem.criado_em` para listar e retornar a data/hora de criação. A migration existente `20261209073000_adiciona_criado_em_solicitacoes_viagem.js` adiciona essa coluna como `TIMESTAMPTZ`, define `CURRENT_TIMESTAMP` para novas solicitações e mantém `NULL` nos registros legados sem data confiável. Não crie uma segunda migration para a mesma coluna nem preencha datas históricas por estimativa.

## Ordem em ambientes compartilhados

1. Confirme projeto, ambiente, database, schema e role antes de executar qualquer comando. Use apenas o acesso de migration autorizado; nunca copie credenciais para logs, tickets ou terminal compartilhado.
2. Gere e confira um backup recuperável conforme o procedimento vigente do Neon. Não prossiga se o backup, a restauração ou a role de migration não puderem ser confirmados.
3. Com a configuração de conexão do ambiente já fornecida pelo operador, execute `npm run migrate:status` em `src/backend` e registre somente os nomes e estados das migrations. A migration de `criado_em` deve aparecer como pendente antes da aplicação.
4. Execute `npm run migrate` com a role de migration. O comando de inicialização da API (`npm start`) não aplica migrations e a role restrita da aplicação não deve receber privilégios adicionais.
5. Consulte `information_schema.columns`, `pg_constraint`, `pg_indexes` e `knex_migrations` para verificar, respectivamente, o tipo/nulabilidade/default da coluna, a constraint temporal, o índice parcial e o registro da migration. Confirme também `current_database()`, `current_schema()` e `current_user` para garantir que a conferência foi feita no destino esperado. Essas verificações não precisam ler dados pessoais ou operacionais.
6. Só então publique o backend que consulta a nova coluna. Após a publicação, verifique `/api/status` e os fluxos de listagem administrativa e fila de aprovação com uma conta de teste autorizada. `/api/status` comprova conectividade, mas não substitui a conferência do schema.

Se a migration falhar, pare e preserve o banco para diagnóstico; não remova colunas, não altere a role da aplicação e não tente corrigir com `down()` em produção. Se o schema e o código divergirem, mantenha os endpoints em estado de erro explícito até a correção aprovada, em vez de reportar uma lista vazia.

## Registros antigos

`criado_em = NULL` é válido para solicitações anteriores à migration cuja data real não foi registrada. A interface deve apresentar esses registros sem inventar uma data. Solicitações novas recebem o horário do banco pelo default. A coluna `material_sensivel`, o status, os vínculos com viagens, a exclusão lógica e a auditoria não são alterados por essa migration.
