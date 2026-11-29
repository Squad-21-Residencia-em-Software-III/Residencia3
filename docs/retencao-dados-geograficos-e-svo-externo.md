# Retenção Segura de Dados Geográficos e SVO Externo (SCRUM-295)

## 1. Objetivo

Implementa inventário, simulação (`dry-run` padrão) e execução auditada em lotes para as três políticas de retenção previstas na Fase 3:
- `externa`: descaracterização conjunta de solicitações externas SVO após `retencao_ate` (12 meses), preservando `preservacao_legal = true` e o histórico operacional (`solicitacoes_svo`/`ordens_svo`), removendo credenciais e envelopes de recuperação.
- `gps_checkpoints`: expurgo controlado de checkpoints GPS sem `revisao_pendente`.
- `gps_intermediarios`: expurgo controlado de pontos intermediários/lacunas em `pontos_percurso_gps`.

## 2. Travas Obrigatórias e Execução

- O modo padrão é **simulação** (sem alterações no banco).
- `--aplicar` só é aceito quando a trava quádrupla correspondente em `recursosOperacionais.ts` está ativa (`*_ATIVA`, `*_INVENTARIO_VALIDADO`, `*_SIMULACAO_VALIDADA`, `*_AUTORIZADA`).
- Comando: `npm --prefix src/backend run dados:retencao-fase3 -- --politica=externa --limite=100` (adicione `--aplicar --executor-id=<id> --motivo=RETENCAO_LEGAL_12_MESES` apenas com autorização formal e role segregada).
