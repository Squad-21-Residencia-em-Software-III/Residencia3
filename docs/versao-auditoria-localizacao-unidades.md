# Versão monotônica e auditoria JSONB de localização de unidades (SCRUM-278)

Migration aditiva: `20261129070000_scrum_278_versao_auditoria_localizacao_unidades.js` (preserva integralmente a migration `20261129010000_scrum_274_coordenadas_enderecos.js` já mesclada na `develop`).

## Alterações de schema

1. **Coluna `unidades.versao_localizacao`:**
   - `INTEGER NOT NULL DEFAULT 1` com constraint `chk_unidades_versao_localizacao (versao_localizacao >= 1)`.
   - Trigger `trg_unidades_versao_localizacao` (`BEFORE UPDATE ON unidades`):
     - Incrementa `versao_localizacao` atomicamente em `+1` sempre que `endereco`, `latitude` ou `longitude` mudam de valor (incluindo ciclos `A -> B -> A`).
     - Rejeita (`23514`) qualquer tentativa de regressão, salto manual de versão ou alteração de versão sem mudança efetiva nos campos de localização.
     - Compatível tanto com `UPDATE unidades SET endereco = ..., latitude = ..., longitude = ...` quanto com envio explícito de `versao_localizacao = versao_localizacao + 1`.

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
     - `criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP`
   - Unicidade `uq_auditorias_loc_unidade_versao (unidade_id, versao_nova)` e índice de consulta `idx_auditorias_loc_unidade_consulta (unidade_id, criado_em DESC, id DESC)`.
   - Trigger `trg_proteger_auditoria_localizacao_unidade` (`BEFORE UPDATE OR DELETE`) impede qualquer edição ou exclusão de registros históricos (`23514`).

## Privilégios mínimos e segurança

- A migration e o script `db:provisionar-app-user` revogam `UPDATE, DELETE, TRUNCATE` em `auditorias_localizacao_unidade` de `PUBLIC` e de `POSTGRES_APP_USER`, concedendo à role da aplicação apenas `SELECT, INSERT` (e `USAGE, SELECT` na sequence).
- O rollback (`down`) é bloqueado caso existam registros em `auditorias_localizacao_unidade` ou qualquer unidade com `versao_localizacao > 1` (estratégia roll-forward).
- A migration respeita `current_schema()`, permitindo execução e validação em schemas isolados sem colisão com `public`.

## Validação em PostgreSQL descartável

Execute em PostgreSQL descartável local (`POSTGRES_HOST=127.0.0.1`):

```bash
npm --prefix src/backend run db:validar-localizacao-unidades
```
