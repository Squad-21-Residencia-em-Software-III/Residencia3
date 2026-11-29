# Checkpoints, Exceções e Percurso GPS (SCRUM-287)

## 1. Objetivo

Modela no PostgreSQL os marcos operacionais de GPS (`checkpoints_gps`), as autorizações prévias de dispensa (`excecoes_gps_autorizacoes`) e a trilha periódica com registro explícito de lacunas (`pontos_percurso_gps`), alinhado às regras da `SCRUM-288` e `SCRUM-293`.

## 2. Tabelas (`20261129030000_scrum_287_checkpoints_excecoes_percurso_gps.js`)

1. **`excecoes_gps_autorizacoes`:** autorizações de dispensa (`GPS` | `FOTO` | `AMBAS`) vinculadas ao marco operacional (`ADMINISTRATIVA` ou `SVO`), motorista, prazo de expiração e consumo/revogação.
2. **`checkpoints_gps`:** marcos (`SAIDA`, `PARADA`, `CHEGADA`, `ENTREGA`, `FINAL`) com origem (`GPS`, `DISPENSA`, `REGISTRO_ADMINISTRATIVO`, `EMERGENCIA`), alerta de baixa precisão (`> 150 m`), revisão pendente para emergência e vínculo estrito por operação.
3. **`pontos_percurso_gps`:** pontos intermediários (`PONTO`) e intervalos sem sinal (`LACUNA`) indexados por viagem/deslocamento e instante de captura.

## 3. Privilégios e Validação

- Em `provisionar-usuario-app.cjs`, `DELETE` é revogado das três tabelas para `frotas_app` (expurgo reservado à rotina de retenção `SCRUM-295`).
- Validação em PostgreSQL real: `npm --prefix src/backend run db:validar-checkpoints-gps`.
