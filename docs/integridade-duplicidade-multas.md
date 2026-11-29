# Integridade, Autorização e Duplicidade de Multas (SCRUM-311)

## 1. Validações e Regras Aplicadas

- **Datas e limites numéricos (`multaSchemas.ts`):** valida data civil (`YYYY-MM-DD`) e timestamp ISO rejeitando datas impossíveis (ex.: `2026-02-31`), exige `data_vencimento >= data_infracao`, `valor <= 99999999.99` com no máximo 2 casas decimais (`DECIMAL(10,2)`), `pontos` entre `0` e `100`, e preserva zeros à esquerda em `id_infracao`.
- **Autorização e escopo transacional (`multaService.ts`):** valida veículo (`FOR SHARE`) e motorista (`FOR SHARE`) dentro da mesma transação de criação/atualização/exclusão (`FOR UPDATE` na multa), impedindo cruzamento de frotas por `GESTOR_FROTA` (`403`).
- **Duplicidade forte vs. identificação fraca (`20261129050000_scrum_311_integridade_duplicidade_multas.js`):**
  - Índice `UNIQUE` parcial normalizado `uq_multas_orgao_id_infracao` em `(upper(btrim(orgao_autuador)), upper(btrim(id_infracao)))` quando ambos estão preenchidos, mapeado para `409 MULTA_DUPLICADA` (mesmo auto em órgãos distintos continua válido).
  - Inventário prévio na migration bloqueia aplicação caso haja duplicatas legadas, sem descartar nem fundir registros.
  - Em registros sem identificação forte, sinaliza `aviso_duplicidade: true` quando há outra multa no mesmo veículo/data/valor sem bloquear o cadastro.

## 2. Validação

- PostgreSQL real: `npm --prefix src/backend run db:validar-multas-integridade`.
- Testes unitários: `npx --prefix src/backend vitest run src/tests/multaIntegridadeDuplicidade.test.ts`.
