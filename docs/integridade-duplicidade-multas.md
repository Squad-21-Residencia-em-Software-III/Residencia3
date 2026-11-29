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

## Identificação e avisos

- A API e o inventário retiram somente espaços e quebras ASCII das bordas de órgão e auto. Campos vazios após essa operação são incompletos. O inventário agrupa pares completos com comparação sensível à caixa em colação `C`, preservando zeros, acentos e separadores internos.
- A chave forte por órgão aguarda aceite formal na SCRUM-298, conforme dependência da SCRUM-311. As migrations automáticas desta entrega não instalam o índice. A proposta em `database/proposta-unicidade-multas.cjs` mantém o inventário prévio sob lock de escrita e o índice único parcial para validação descartável. Quando o índice está instalado, o PostgreSQL garante a unicidade concorrente e o conflito retorna HTTP 409 com `codigo: MULTA_DUPLICADA`.
- Identificação ausente ou parcial admite cadastro e edição. Outra multa acessível do mesmo veículo, dia operacional e valor gera `aviso_duplicidade: true` na resposta, com registro na auditoria. A edição recalcula o aviso se enviar um campo que participa da comparação e exclui o próprio ID da busca. A tela exibe o aviso nas respostas de criação e edição.

## Inventário e aceite

1. Execute `npm --prefix src/backend run db:inventariar-multas` com acesso autorizado ao banco a inventariar. A transação é somente leitura e retorna órgão, auto e IDs das multas em colisão.
2. Encaminhe as colisões ao DBA e ao responsável autorizado pelo dado. Confirme a origem e documente qualquer decisão de tratamento. Preserve os registros até haver autorização.
3. Após aceite da regra e revisão do inventário, publique a imposição em uma migration própria. A proposta limita a espera da trava a 5 segundos e reverte a instalação do índice em caso de colisão, timeout ou outra falha. Se algum ambiente já aplicou a versão anterior da migration, revise seu catálogo e histórico antes de atualizar e trate o avanço com o DBA.

## Verificação em PostgreSQL descartável

Use um banco dedicado `frotas_pr263` em `127.0.0.1` e credenciais distintas de migração e aplicação. Após as migrations, execute `npm run db:provisionar-app-user`, `npm run db:validar-multas-integridade` e `npm run db:inventariar-multas` a partir do backend. Execute `npx vitest run src/tests/multaIntegridadeDuplicidade.test.ts src/tests/multaRoutes.test.ts` para validação de schema e HTTP com mocks. Para HTTP e transações reais com a role restrita, defina `MULTAS_POSTGRES_TESTS=1` e execute `npx vitest run src/tests/multaPostgres.test.ts`. As fixtures são sintéticas e permanecem no banco descartável até ele ser removido.
