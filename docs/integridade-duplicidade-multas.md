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

O serviço bloqueia a linha do autor com `FOR SHARE` e confere se ele está ativo e mantém a competência da requisição. Depois bloqueia a multa com `FOR UPDATE` quando existente e consulta os veículos e motoristas anteriores e resultantes com `FOR SHARE`, em ordem de ID por tabela. O vínculo resultante precisa combinar o motorista `FROTA` com veículo administrativo ou motorista `SVO` com veículo SVO. O administrador pode corrigir um vínculo legado incompatível removendo ou substituindo o motorista em uma edição auditada. Vínculos legados incompatíveis fora da competência do gestor exigem essa correção administrativa. Na listagem do gestor, uma multa da frota administrativa com vínculo fora desse escopo é somente leitura (`somente_leitura: true`), com `motorista_id: null` na resposta e vínculo original preservado no banco. A auditoria e a gravação são confirmadas ou revertidas juntas.

## Identificação e avisos (Aceite técnico registrado — SCRUM-298 / SCRUM-311)

- **Aprovação técnica da liderança do Squad 21 (SCRUM-298):** a chave de identificação forte definitiva é composta por **órgão autuador + número do auto de infração + placa do veículo** (`orgao_autuador`, `id_infracao`, `placa_veiculo`), com normalização que remove apenas espaços e quebras ASCII nas extremidades (`btrim(..., E' \t\n\r\f\013') COLLATE "C"`), preservando zeros, maiúsculas/minúsculas, acentos, pontuação e separadores internos.
- **Placa histórica:** a migration `20261130150000_scrum_311_unicidade_multas_placa.js` adiciona `multas.placa_veiculo`, realiza o backfill a partir de `veiculos.placa` e instala a trigger `trg_multas_placa_historica`. A placa é sempre obtida do veículo autorizado no cadastro ou na troca de veículo, e alterações posteriores de placa em `veiculos` não alteram a identidade histórica da multa.
- **Unicidade definitiva:** o índice único parcial `uq_multas_orgao_id_infracao_placa` bloqueia criação e atualização duplicadas para o mesmo trio `(órgão, auto, placa)` independentemente do status (`PENDENTE`, `PAGO` ou `CANCELADO`), retornando HTTP 409 com `codigo: MULTA_DUPLICADA`. O mesmo número de auto em órgãos distintos ou o mesmo órgão + auto em placas distintas continuam permitidos.
- **Identificação incompleta:** ausência de órgão ou auto admite cadastro e edição; outra multa acessível do mesmo veículo, dia operacional e valor gera `aviso_duplicidade: true` na resposta, com registro na auditoria. A edição recalcula o aviso se enviar um campo que participa da comparação e exclui o próprio ID da busca. A tela exibe o aviso nas respostas de criação e edição.

## Inventário e aplicação

1. Execute `npm --prefix src/backend run db:inventariar-multas` com acesso autorizado ao banco a inventariar. A transação é somente leitura, detecta automaticamente se `multas.placa_veiculo` já existe e retorna órgão, auto, placa e IDs das multas em colisão.
2. Caso existam colisões no legado, preserve os registros (sem exclusão ou fusão automática) e reconcilie individualmente com auditoria antes de aplicar a migration.
3. A migration `20261130150000_scrum_311_unicidade_multas_placa.js` limita a espera de lock a 5 segundos, executa backfill da placa histórica, revalida o inventário antes de criar `uq_multas_orgao_id_infracao_placa` e reverte atomicamente em caso de colisão ou timeout.

## Verificação em PostgreSQL descartável

Use um banco dedicado `frotas_pr263` em `127.0.0.1` e credenciais distintas de migração e aplicação. Após as migrations, execute `npm run db:provisionar-app-user`, `npm run db:validar-multas-integridade` e `npm run db:inventariar-multas` a partir do backend. Execute `npx vitest run src/tests/multaIntegridadeDuplicidade.test.ts src/tests/multaRoutes.test.ts` para validação de schema e HTTP com mocks. Para HTTP e transações reais com a role restrita, defina `MULTAS_POSTGRES_TESTS=1` e execute `npx vitest run src/tests/multaPostgres.test.ts`. As fixtures são sintéticas e permanecem no banco descartável até ele ser removido.
