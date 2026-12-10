# Atualização do schema de solicitações administrativas

A API usa `solicitacoes_viagem.criado_em` para listar e devolver a data de criação. A migration existente `20261209073000_adiciona_criado_em_solicitacoes_viagem.js` cria a coluna como `TIMESTAMPTZ`, define `CURRENT_TIMESTAMP` para novas solicitações e conserva `NULL` nos registros legados sem data confiável. Não crie outra migration para a mesma alteração nem estime datas históricas.

Em 10/12/2026, Gabriel Arruda e a liderança do Squad 21 confirmaram operacionalmente que o Neon está atualizado e funcionando. A confirmação foi fornecida pelos responsáveis; não foi verificada independentemente no Neon nesta rodada porque não havia conexão Neon autorizada configurada. Nenhuma migration foi reaplicada. A confirmação não substitui a checagem somente de leitura do histórico, schema, constraints, índice e grants descrita abaixo.

O diagnóstico HTTP diferencia falhas conhecidas de schema SVO em rotas dedicadas e em operações compartilhadas somente depois da autorização correspondente. Isso inclui alocação via `POST /api/viagens`, cancelamento via `/api/viagens/:id/cancelar` e decisão de cancelamento externo; criação administrativa e requisições sem contexto autorizado mantêm o tratamento genérico. Não houve alteração de schema nem migration nesta rodada.

## Pré-requisitos para qualquer execução compartilhada

`npm run migrate` executa `knex migrate:latest`: aplica **todas** as migrations pendentes do checkout, em ordem, e não somente a migration de `criado_em`. Use-o apenas depois de identificar e aprovar cada migration pendente para aquele ambiente.

1. Obtenha do operador o acesso autorizado. Confirme projeto Neon, ambiente, host/destino, database, schema, role e versão/commit do código. Nunca use a configuração local padrão como se fosse produção.
2. Confirme com Gabriel Arruda que não há outra atualização em andamento e coordene janela, responsável e comunicação. Registre somente nomes de migrations e estados; não copie credenciais.
3. Confirme um backup recente, íntegro e recuperável e o procedimento de restauração. Quando exigido pelo procedimento Neon, restaure em um branch/banco isolado e confirme a recuperação. Sem essa evidência, pare.
4. Execute `npm run migrate:status` em `src/backend` com a conexão já identificada. Registre todas as migrations aplicadas e pendentes.
5. Revise integralmente cada migration pendente: efeitos sobre dados, operações destrutivas, locks, tempo esperado, compatibilidade com o código publicado e privilégios exigidos. Valide o conjunto aprovado em ambiente isolado compatível.
6. Se houver qualquer migration pendente não relacionada e não aprovada para produção, pare. Não aplique somente uma migration pelo nome nem modifique manualmente `knex_migrations`. Alinhe o checkout à `main` e à versão aprovada antes de executar.
7. Use exclusivamente a role de migration autorizada e o procedimento oficial. `npm start` não aplica migrations; a role da aplicação deve continuar com privilégio mínimo.
8. Depois da execução, confira `current_database()`, `current_schema()` e `current_user`; o histórico `knex_migrations`; tipo, nulabilidade e default em `information_schema.columns`; constraint em `pg_constraint`; índice parcial em `pg_indexes`; e privilégios da role da aplicação. Não leia dados pessoais/operacionais para essa verificação.
9. Valide a API e os fluxos de listagem, criação e fila de aprovação com contas sintéticas autorizadas. Confirme que solicitações antigas continuam preservadas com `criado_em = NULL`, que novas usam o default e que os vínculos, material sensível, auditoria e exclusão lógica permanecem intactos. Só então publique o código compatível.

## Como decidir por cenário

| Evidência | Ação |
|---|---|
| Migration registrada e coluna correta | Não reaplique. Verifique default, constraint, índice, grants e ambiente. |
| Migration pendente | Revise todas as pendentes e aplique o conjunto aprovado com backup recuperável e role autorizada. |
| Migration registrada, coluna ausente | Pare. Confirme database/schema e investigue divergência com Gabriel; proponha uma migration corretiva aditiva somente após comprovar a inconsistência. |
| Coluna existente com tipo ou default incorreto | Não altere manualmente. Avalie migration corretiva revisada e compatível, com validação e plano de recuperação. |
| Constraint ou índice ausente | Confirme a definição esperada e o histórico; corrija por migration aprovada, nunca removendo controles para contornar erro. |
| Role da aplicação sem privilégio necessário | Compare com a matriz de menor privilégio e ajuste somente o grant específico pelo procedimento autorizado. Não conceda privilégios administrativos. |
| Database/schema diferente do esperado | Interrompa. Corrija a identificação da conexão com o operador antes de qualquer ação. |
| Outras migrations pendentes | Revise todas. `migrate:latest` aplicará todas; não prossiga enquanto alguma não estiver aprovada para aquele ambiente. |
| Sem backup verificável ou sem coordenação | Não execute. Preserve o banco e escale para o responsável. |

## Restrições e recuperação

- Nunca execute seeds, resets, `TRUNCATE`, exclusões, rollback indiscriminado ou restauração de backup sobre produção para testar.
- Nunca altere manualmente o histórico Knex, preencha datas antigas artificialmente, remova constraints ou desative triggers de integridade.
- Se uma migration falhar, pare, preserve o estado para diagnóstico e siga o plano de recuperação aprovado. Não tente `down()` como primeira resposta em produção.
- A migration de `criado_em` não deve remover nem reescrever `material_sensivel`, status, vínculos, viagens, registros de exclusão lógica, históricos, auditorias, notificações ou evidências.
- Se o acesso ao Neon, à role de migration, ao backup ou à coordenação não estiver disponível, não execute comandos de banco. Registre a pendência para o responsável e conclua somente as verificações locais/isoladas possíveis.
