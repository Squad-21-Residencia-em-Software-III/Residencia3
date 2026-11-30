# Retenção de dados geográficos e SVO externo

O comando `npm run dados:retencao-fase3` usa simulação por padrão. A saída informa contagens agregadas. O limite e a quantidade de lotes controlam quantos elegíveis são apresentados, sem repetir registros entre lotes. Os bloqueios (`bloqueadosPreservacao`, `bloqueadosRevisao`, `bloqueadosCopias`) contabilizam apenas registros já encerrados cujo prazo de 12 meses venceu e aparecem uma vez, no primeiro lote.

- **Checkpoints GPS.** Os 12 meses calendários em UTC contam da chegada efetiva de uma viagem ADM concluída ou da conclusão do deslocamento físico SVO em estado `CONCLUIDO`. Preservação legal e revisão pendente impedem o expurgo. Um retorno em curso impede a contagem do prazo mesmo após a conclusão de todas as entregas.
- **SVO externo.** O prazo mais restritivo entre `retencao_ate` e 12 meses do fechamento se aplica. Quando há deslocamento iniciado, a retenção considera também a sua conclusão física e aguarda um retorno em curso. A rotina trata os campos pessoais (incluindo metadados de análise `analise_iniciada_em`/`analise_iniciada_por` exigidos pela constraint de ciclo pessoal), os endereços, o destino e suas coordenadas nas tabelas cadastrais, bem como as credenciais e os envelopes de recuperação. Preservação legal e cancelamento em análise impedem o expurgo. A expiração de credenciais para a consulta pública segue a política própria.
- **Cópias em roteiros SVO.** A composição com o #259 pode armazenar endereços e coordenadas em etapas, geometria e snapshots de versões, inclusive de etapas retiradas do roteiro atual. A rotina contabiliza solicitações vinculadas a esses roteiros entre os bloqueios por cópia. O descarte dessas solicitações fica pendente de um procedimento aprovado para tratar as cópias e preservar o histórico de roteiros, a sequência e os vínculos.
- **Pontos intermediários GPS.** A saída apresenta o inventário em `inventariados` e mantém `elegiveis` em zero enquanto o prazo estiver pendente de decisão institucional. A aplicação desse expurgo permanece bloqueada. Lotes de percurso, odômetro e histórico operacional seguem seus próprios contratos.

## Provisionamento autorizado

As flags e suas travas de inventário, simulação e autorização formal permanecem desligadas por padrão. O provisionamento abaixo é para ambiente descartável ou procedimento institucional aprovado. Nenhuma conta recebe autorização de execução durante a migration.

1. O DBA cria `fsph_retencao_fase3_definer` como role `NOLOGIN` e um login exclusivo do job. Ambas as roles devem ter privilégios administrativos e associações a outras roles desabilitados.
2. Com as credenciais de administração do schema, o DBA roda `npm run db:provisionar-retencao-fase3` com `POSTGRES_RETENCAO_FASE3_USER` apontando para o login dedicado. A role do login recebe acesso à função de retenção. As operações de tabela ficam restritas à função, sob a role `NOLOGIN`.
3. O DBA registra a autorização temporária em `retencao_fase3.autorizacoes`, vinculando `login`, `executor_id`, `politica` e `autorizada_ate`. O executor deve ser administrador ativo no momento de cada lote. Se o #259 for instalado depois do provisionamento, execute novamente o provisionamento para incluir a leitura do vínculo de roteiro.
4. Em aplicação autorizada, o job usa `POSTGRES_RETENCAO_FASE3_USER` e `POSTGRES_RETENCAO_FASE3_PASSWORD`. A função revalida os critérios sob bloqueio e grava a auditoria agregada na mesma transação. O banco registra alterações de preservação em `checkpoints_gps.preservacao_legal` pela conta autorizada a administrar o dado. A role geral da aplicação mantém a leitura e a revisão permitida de checkpoints.

O teste destrutivo usa exclusivamente PostgreSQL descartável e dados sintéticos.
