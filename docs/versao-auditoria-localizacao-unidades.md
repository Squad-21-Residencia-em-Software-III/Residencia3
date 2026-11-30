# Versão monotônica e auditoria JSONB de localização de unidades (SCRUM-278)

Migration aditiva: `20261129070000_scrum_278_versao_auditoria_localizacao_unidades.js` (preserva integralmente a migration `20261129010000_scrum_274_coordenadas_enderecos.js` já mesclada na `develop`).

## Alterações de schema

1. **Coluna `unidades.versao_localizacao`:**
   - `INTEGER NOT NULL DEFAULT 1` com constraint `chk_unidades_versao_localizacao (versao_localizacao >= 1)`.
   - Trigger `trg_unidades_versao_localizacao` (`BEFORE UPDATE ON unidades`):
     - Rejeita (`23514`) qualquer atribuição manual de `versao_localizacao` (o valor é gerenciado exclusivamente pelo banco).
     - Incrementa `versao_localizacao` atomicamente em `+1` sempre que `endereco`, `latitude` ou `longitude` mudam de valor (incluindo ciclos `A -> B -> A`), e mantém inalterada em no-op.
   - **Controle otimista de concorrência:** feito pela aplicação na transação sob `FOR UPDATE` (validando `versao_esperada` ou usando `WHERE versao_localizacao = :versao_esperada`), enquanto o banco garante o avanço monotônico atômico sem regressão ou salto.

2. **Tabela imutável `auditorias_localizacao_unidade`:**
   - Armazena o detalhe estruturado completo (`estado_antes` e `estado_depois` em `JSONB`, ambos objetos) associado 1:1 ao registro curto em `auditorias.acao` (sem truncamento em 255 caracteres).
   - Colunas:
     - `id SERIAL PRIMARY KEY`
     - `auditoria_id INTEGER NOT NULL UNIQUE REFERENCES auditorias(id) ON DELETE RESTRICT`
     - `unidade_id INTEGER NOT NULL REFERENCES unidades(id) ON DELETE RESTRICT`
     - `versao_anterior INTEGER NOT NULL CHECK (versao_anterior >= 1)`
     - `versao_nova INTEGER NOT NULL CHECK (versao_nova = versao_anterior + 1)`
     - `estado_antes JSONB NOT NULL CHECK (jsonb_typeof(estado_antes) = 'object')`
     - `estado_depois JSONB NOT NULL CHECK (jsonb_typeof(estado_depois) = 'object')`
     - `criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`
   - Unicidade `uq_auditorias_loc_unidade_versao (unidade_id, versao_nova)` e índice de consulta `idx_auditorias_loc_unidade_consulta (unidade_id, criado_em DESC, id DESC)`.
   - **Coerência de versão e data (`trg_preparar_auditoria_localizacao_unidade` — `BEFORE INSERT`):** trava a unidade (`FOR UPDATE`), exige `versao_nova = unidades.versao_localizacao` e `versao_anterior = unidades.versao_localizacao - 1` (`23514`), e sobrescreve `criado_em := clock_timestamp()` pelo relógio do servidor.
   - **Obrigatoriedade 1:1 (`trg_exigir_auditoria_localizacao_unidade` — `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`):** ao final da transação de qualquer `UPDATE` em `unidades` que altere `endereco`, `latitude` ou `longitude`, exige a existência do registro correspondente em `auditorias_localizacao_unidade` para `(unidade_id, versao_nova = NEW.versao_localizacao)` (`23514`).
   - **Imutabilidade (`trg_proteger_auditoria_localizacao_unidade` — `BEFORE UPDATE OR DELETE OR TRUNCATE ... FOR EACH STATEMENT`):** impede qualquer edição, exclusão ou truncamento (inclusive via `TRUNCATE ... CASCADE`) da tabela de auditoria (`23514`).

## Privilégios mínimos e segurança

- A migration e o script `db:provisionar-app-user` revogam `UPDATE, DELETE, TRUNCATE` em `auditorias_localizacao_unidade` de `PUBLIC` e de `POSTGRES_APP_USER`, concedendo à role da aplicação apenas `SELECT, INSERT` (e `USAGE, SELECT` na sequence).
- O rollback (`down`) é bloqueado caso existam registros em `auditorias_localizacao_unidade` ou qualquer unidade com `versao_localizacao > 1` (estratégia roll-forward).
- A migration respeita `current_schema()`, permitindo execução e validação em schemas isolados sem colisão com `public`.

## Validação em PostgreSQL descartável

Execute em PostgreSQL descartável local (`POSTGRES_HOST=127.0.0.1`):

```bash
npm --prefix src/backend run db:validar-localizacao-unidades
```
