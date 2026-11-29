# Retenção Segura de Dados Geográficos e SVO Externo (SCRUM-295)

## 1. Políticas e Travas de Segurança

- **Modo padrão:** simulação (`dry-run`), sem qualquer mutação de dados e logs apenas com contagens agregadas (sem PII/coordenadas).
- **Sem override CLI de prazo:** não existe parâmetro `--dias-gps` para reduzir prazos aprovados.
- **`externa` (12 meses calendários após `encerrado_operacional_em`):** respeita `preservacao_legal = false`, `retencao_ate <= CURRENT_TIMESTAMP`, exige `--executor-id`, descaracteriza `solicitacoes_svo` (incluindo `local_lat`/`local_lng`/`destino`/`destino_lat`/`destino_lng`) e `solicitacoes_svo_dados_externos`, remove credenciais/envelopes e registra auditoria neutra.
- **`gps_checkpoints` (12 meses calendários após encerramento físico efetivo):** exige `viagens_frota.status = 'CONCLUIDA'` com `data_hora_efetiva_chegada` (ADM) ou `deslocamentos_svo.encerrado_em` (SVO — nunca entrega individual), `revisao_pendente = false`, `--executor-id` obrigatório e auditoria transacional preservando viagens, deslocamentos e evidências de odômetro.
- **`gps_intermediarios`:** prazo menor que 12 meses **permanece pendente de decisão institucional** — execução com `--aplicar` **falha fechado** (permitindo apenas inventário/simulação).
- **Nunca executar `--aplicar` no Neon.**
