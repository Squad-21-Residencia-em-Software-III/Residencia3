# Roteiro Compartilhado SVO (SCRUM-283)

## 1. Objetivo

Modela no PostgreSQL e no backend o roteiro compartilhado de deslocamentos SVO (`deslocamentos_svo_roteiros`, `deslocamentos_svo_roteiro_etapas` e `deslocamentos_svo_solicitacoes_correcao`), garantindo coleta antes da entrega por ordem, proteção de etapas já realizadas, versionamento otimista e filtro de visibilidade por designação para integrantes SVO (`SCRUM-283` / `SCRUM-284`).

## 2. Validação

- PostgreSQL real: `npm --prefix src/backend run db:validar-roteiro-svo`.
- Testes unitários: `npx --prefix src/backend vitest run src/tests/roteiroSvo.test.ts`.
