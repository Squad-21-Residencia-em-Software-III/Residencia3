# SCRUM-407 — Inativação e Reativação de Veículos

## Regras de Negócio e Integridade

1. **Endpoints:** `PATCH /api/veiculos/:id/inativar` e `PATCH /api/veiculos/:id/reativar` exigem `{ motivo }` (string de 5 a 500 caracteres após normalização de espaços, schema `strict`). O status operacional não pode ser alterado arbitrariamente no cadastro ou na edição (`POST`/`PUT /veiculos`).
2. **Competência:**
   - `ADMINISTRADOR`: frota `ADMINISTRATIVA` e `SVO`.
   - `GESTOR_FROTA`: apenas frota `ADMINISTRATIVA`.
   - `GESTOR_SVO`: apenas frota `SVO`, com associação obrigatória à unidade SVO em `gestores_unidades`.
   - Demais perfis: `403 Forbidden`.
3. **Compromissos que impedem a inativação (`409 VEICULO_COM_PENDENCIAS`):**
   - Viagens administrativas `AGENDADA` ou `EM_ANDAMENTO`.
   - Ordens SVO com reserva ou em andamento (`ALOCADA`, `EM_DESLOCAMENTO`, `NO_LOCAL`).
   - Deslocamentos físicos SVO `PLANEJADO` ou `EM_CURSO` (considerando `deslocamentos_svo.veiculo_id`, inclusive quando a ordem individual vinculada já foi encerrada).
   - Designações operacionais vigentes (`ordens_svo_integrantes` com `revogado_em IS NULL`) associadas a compromissos ativos do veículo.
   - Vínculos históricos encerrados e designações revogadas (`revogado_em IS NOT NULL`) não bloqueiam. Nada é cancelado automaticamente.
   - Manutenções abertas não impedem a inativação (ex.: baixa/sinistro em oficina).
4. **Concorrência e Locks:**
   - As operações adquirem `travarAgendaSvo(trx)` antes do lock `FOR UPDATE` em `veiculos` (mesma ordem global da SCRUM-405 e do SVO), revalidam competência, estado e pendências dentro da transação e registram auditoria atomicamente (`INATIVOU_VEICULO` / `REATIVOU_VEICULO` no módulo `VEICULOS`).
   - `abastecimentoService.criar` trava `veiculos` com `FOR UPDATE` dentro da transação antes de validar `status === 'INATIVO'`.
5. **Bloqueios e Reativação:**
   - Veículos `INATIVO` ficam fora da disponibilidade (`disponibilidadeService`, `listarSvoDisponiveis`, `filaSvoService`, `roteiroSvoService`), indicadores de veículos disponíveis (`dashboardModel`), novos agendamentos, alocações SVO e abastecimentos, preservando consultas históricas (manutenções, abastecimentos, multas, documentos, relatórios).
   - A conclusão ou atualização de manutenções, viagens ou coletas preserva `INATIVO` (`recalcularStatusVeiculo`).
   - Ao reativar, o status é recalculado por `recalcularStatusVeiculo` (manutenção em andamento → `MANUTENCAO`; viagem/deslocamento em curso → `EM_USO`; reserva/deslocamento planejado → `RESERVADO`; livre → `DISPONIVEL`).

## Orientação de Implantação (Banco de Dados)

- Aplicar a migration `20261206190000_scrum_407_veiculo_inativo.js` (`npm run migrate`) **antes** de disponibilizar a funcionalidade em produção/homologação (responsável pelas operações no Neon: Gabriel Arruda).
- A migration apenas amplia o `CHECK` `chk_veiculos_status` para incluir `INATIVO` sem alterar dados existentes. O `down` recusa rollback enquanto houver qualquer veículo com `status = 'INATIVO'`.
