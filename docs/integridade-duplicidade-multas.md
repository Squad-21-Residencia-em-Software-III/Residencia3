# Integridade, autorização e duplicidade de multas

## Contrato da API

- A infração aceita `YYYY-MM-DD` e timestamps ISO. Data civil significa meia-noite em `America/Sao_Paulo`. Um horário sem offset é interpretado nesse mesmo fuso, adotado nas operações administrativas do projeto. Um offset explícito define o instante, preservado em `timestamptz` e devolvido como ISO em UTC. O vencimento é uma data civil `YYYY-MM-DD` ou `null`. Ele deve ser igual ou posterior ao dia da infração no fuso operacional.
- A API valida o estado final de uma atualização parcial. Campos omitidos conservam seus valores. No vencimento e na identificação, vazio é convertido em `null`. Motorista pode ser removido com `null`. Dados legados conservam os instantes gravados, inclusive quando a origem do timestamp já não permite recuperar o fuso informado originalmente.
- Criação e atualização rejeitam campos desconhecidos. Atualizações precisam conter pelo menos um campo. IDs positivos e pontos não negativos são inteiros de até 2.147.483.647, limite do `INTEGER`. O valor deve ser positivo e caber em `DECIMAL(10,2)`, até 99.999.999,99 e duas casas decimais. Órgão e auto comportam até 255 caracteres. A descrição é `TEXT`. Os estados aceitos são `PENDENTE`, `PAGO` e `CANCELADO`.

## Escopo e registros legados

| Perfil | Acesso |
| --- | --- |
| Administrador | Ambas as frotas |
| Gestor de Frota | Frota administrativa e motoristas do tipo `FROTA` |
| Gestor SVO e demais perfis | Sem acesso ao módulo |

O serviço bloqueia a linha do autor com `FOR SHARE` e confere se ele está ativo e mantém a competência da requisição. Depois bloqueia a multa com `FOR UPDATE` quando existente e consulta os veículos e motoristas anteriores e resultantes com `FOR SHARE`, em ordem de ID por tabela. O vínculo resultante precisa combinar o motorista `FROTA` com veículo administrativo ou motorista `SVO` com veículo SVO. O administrador pode corrigir um vínculo legado incompatível removendo ou substituindo o motorista em uma edição auditada. Vínculos legados incompatíveis fora da competência do gestor exigem essa correção administrativa. A auditoria e a gravação são confirmadas ou revertidas juntas.

## Identificação e avisos

- Quando os dois campos estão preenchidos, a identificação forte usa o par órgão e auto. API, inventário e índice retiram apenas espaço ASCII, tabulação e caracteres ASCII de quebra de linha nas bordas. Maiúsculas, minúsculas, zeros, acentos e separadores internos são preservados. A comparação do índice usa a colação `C`. Equivalências específicas por órgão e a ativação definitiva da semântica de chave forte em ambiente de produção dependem do aceite formal de negócio registrado na `SCRUM-298`.
- Em concorrência, o PostgreSQL garante a unicidade desse par. O conflito no índice `uq_multas_orgao_id_infracao` retorna HTTP 409 com `codigo: MULTA_DUPLICADA`. O mesmo auto em órgãos diferentes é permitido.
- Identificação ausente ou parcial admite cadastro e edição. Outra multa do mesmo veículo, dia operacional e valor gera `aviso_duplicidade: true` na resposta, com registro na auditoria. A edição recalcula o aviso se enviar um campo que participa da comparação e exclui o próprio ID da busca. A integração visual pode usar esse campo opcional nas respostas POST e PUT.

## Inventário, aplicação e recuperação

1. Aponte a configuração do backend para o banco a inventariar, com credencial autorizada para leitura, e execute `npm --prefix src/backend run db:inventariar-multas`. A transação é somente leitura e retorna órgão, auto e IDs das multas em colisão.
2. Encaminhe as colisões ao DBA e ao responsável autorizado pelo dado. Confirme a origem de cada registro e documente a decisão antes de qualquer correção manual. Repita o inventário para confirmar que as colisões foram resolvidas.
3. Confira `npm --prefix src/backend run migrate:status` antes e depois de `npm --prefix src/backend run migrate`. A migration bloqueia escritas em `multas` com `SHARE`, permite leituras comuns durante a checagem e a construção do índice e limita a espera por aquisição de trava a 5 segundos. Planeje a janela conforme o volume da tabela. Escritas concorrentes ficam à espera até commit ou rollback.
4. Se houver colisão, timeout ou falha na criação, a transação reverte o índice e a migration permanece pendente. Verifique o catálogo e o histórico do Knex, resolva a causa e repita. O rollback remove somente o índice e deve ser coordenado antes de reabrir escritas, pois retira a garantia de unicidade. Se o histórico de algum ambiente já registrar uma versão anterior dessa migration, a implantação nele exige uma migration corretiva de avanço.

## Verificação em PostgreSQL descartável

Use um banco dedicado `frotas_pr263` em `127.0.0.1` e credenciais distintas de migração e aplicação. Após as migrations, execute `npm run db:provisionar-app-user`, `npm run db:validar-multas-integridade` e `npm run db:inventariar-multas` a partir do backend. Execute `npx vitest run src/tests/multaIntegridadeDuplicidade.test.ts src/tests/multaRoutes.test.ts` para validação de schema e HTTP com mocks. Para HTTP e transações reais com a role restrita, defina `MULTAS_POSTGRES_TESTS=1` e execute `npx vitest run src/tests/multaPostgres.test.ts`. As fixtures são sintéticas e permanecem no banco descartável até ele ser removido.
