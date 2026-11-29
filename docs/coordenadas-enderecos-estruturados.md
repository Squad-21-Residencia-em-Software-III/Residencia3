# Coordenadas e Endereços Estruturados (SCRUM-274)

## 1. Objetivo

Evolução aditiva de banco de dados para persistir endereços e coordenadas opcionais em `unidades`, `solicitacoes_viagem` e `solicitacoes_svo`, preservando integralmente os campos textuais existentes (`origem`, `destino`, `local_ocorrencia` em `VARCHAR(255)`), os registros legados e `VIAGENS_UNIFICADAS_SQL`.

## 2. Alterações de Schema (`20261129010000_scrum_274_coordenadas_enderecos.js`)

1. **`unidades` (+3 colunas, preservando `chk_unidades_nome`):**
   - `endereco VARCHAR(255) NULL` (`chk_unidades_endereco`: nulo ou `length(btrim(endereco)) >= 3`).
   - `latitude DOUBLE PRECISION NULL`, `longitude DOUBLE PRECISION NULL` (`chk_unidades_coordenadas`: sempre em par válido dentro de `[-90, 90]` e `[-180, 180]`).
   - Backfill inicial não destrutivo para `HEMOSE`, `SVO` e `LACEN` apenas onde os três campos estão nulos.
2. **`solicitacoes_viagem` (+5 colunas):**
   - `origem_lat`, `origem_lng`, `destino_lat`, `destino_lng` (`DOUBLE PRECISION NULL`, validados em par finito por `chk_solicitacoes_viagem_origem_coordenadas` e `chk_solicitacoes_viagem_destino_coordenadas`).
   - `distancia_estimada_metros INTEGER NULL` (`chk_solicitacoes_viagem_distancia_estimada`: nulo ou `>= 0`).
3. **`solicitacoes_svo` (+5 colunas):**
   - `local_lat`, `local_lng` (`DOUBLE PRECISION NULL`, `chk_solicitacoes_svo_local_coordenadas`) — projeção operacional de coordenadas da fila (nas solicitações externas, o dado protegido de origem permanece em `solicitacoes_svo_dados_externos.latitude_ocorrencia/longitude_ocorrencia` e deve ser sincronizado na criação/correção autorizada).
   - `destino VARCHAR(255) NULL` (`chk_solicitacoes_svo_destino_texto`), `destino_lat`, `destino_lng` (`DOUBLE PRECISION NULL`, `chk_solicitacoes_svo_destino_coordenadas`).

## 3. Rollback e Validação

- O `down` bloqueia rollback caso existam coordenadas ou destinos persistidos em `solicitacoes_viagem` ou `solicitacoes_svo`, ou edições manuais em `unidades` divergentes do backfill inicial (estratégia de roll-forward).
- Validação em PostgreSQL real: `npm --prefix src/backend run db:validar-coordenadas-enderecos`.
