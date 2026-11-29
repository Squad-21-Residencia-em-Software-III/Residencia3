# Captura Periódica de Percurso GPS e Lacunas (SCRUM-291)

## 1. Objetivo e Garantias

- Captura periódica ativa **exclusivamente** em viagem/deslocamento em andamento com PWA visível (`CAPTURA_PERIODICA_GPS_ATIVA`, desligada por padrão).
- **Sem monitoramento ao vivo** e **sem promessa de captura em background**: ao suspender o PWA (`visibilitychange`), o watcher é encerrado e uma lacuna `PWA_SUSPENSO` é registrada na retomada.
- Reconstrução aproximada de lacunas é explicitamente rotulada `ESTIMADO` com `provaDePresenca: false` e **nunca** é consumida pela confirmação automática de paradas (`SCRUM-285`).

## 2. Proposta de Parâmetros e Estimativa de Armazenamento (para homologação)

| Parâmetro proposto | Valor sugerido | Justificativa |
| :--- | :--- | :--- |
| Frequência de amostragem | 30 s (ou deslocamento >= 50 m) | Equilíbrio entre bateria e continuidade urbana |
| Intervalo máximo de continuidade | 120 s | Acima disso registra `LACUNA` (`INTERVALO_EXCEDIDO`) |
| Tamanho máximo por lote HTTP | 50 amostras | Limita payload e respeita timeouts do Render |
| Retenção sugerida (pontos intermediários) | 90 dias (pendente aprovação formal) | Menor que 12 meses; reduz volume no Neon |

- **Estimativa de armazenamento (PostgreSQL Neon):** ~160 bytes/linha com índices em `pontos_percurso_gps`. Para 30 viagens/dia de 40 min (~80 pontos/viagem = 2.400 pontos/dia), o crescimento estimado é de **~384 KB/dia (~11,5 MB/mês, ~35 MB em 90 dias)**, amplamente compatível com a cota gratuita do Neon.

## 3. Evidências e Limitações

- **Testes automatizados (Vitest):** `npx --prefix src/backend vitest run src/tests/capturaPeriodicaGps.test.ts`.
- **Homologação física em aparelhos reais (Android/iOS com tela bloqueada, Waze/Google Maps e 4G fraco):** **Não executado** neste ambiente — obrigatório antes de ativar `CAPTURA_PERIODICA_GPS_ATIVA=true` em produção.
