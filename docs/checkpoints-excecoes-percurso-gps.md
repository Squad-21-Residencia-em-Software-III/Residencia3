# Checkpoints, Exceções e Percurso GPS (SCRUM-287)

## 1. Objetivo

Modela no PostgreSQL os marcos operacionais de GPS (`checkpoints_gps`), as autorizações prévias de dispensa (`excecoes_gps_autorizacoes`) e a trilha periódica com registro explícito de lacunas (`pontos_percurso_gps`), alinhado às regras da `SCRUM-288` e `SCRUM-293`.

## 2. Tabelas (`20261129030000_scrum_287_checkpoints_excecoes_percurso_gps.js`)

1. **`excecoes_gps_autorizacoes`:** autorizações de dispensa (`GPS` | `FOTO` | `AMBAS`) vinculadas ao marco operacional (`ADMINISTRATIVA` ou `SVO`), motorista, prazo de expiração e consumo/revogação.
2. **`checkpoints_gps`:** marcos (`SAIDA`, `PARADA`, `CHEGADA`, `ENTREGA`, `FINAL`) com origem (`GPS`, `DISPENSA`, `REGISTRO_ADMINISTRATIVO`, `EMERGENCIA`), alerta de baixa precisão (`> 150 m`), revisão pendente para emergência e vínculo estrito por operação.
3. **`pontos_percurso_gps`:** pontos intermediários (`PONTO`) e intervalos sem sinal (`LACUNA`) indexados por viagem/deslocamento e instante de captura.

## 3. Integridade dos marcos

A migration aditiva `20261129050000_scrum_287_integridade_gps.js` usa índices únicos por viagem e etapa, por viagem e identidade estável da parada, por deslocamento e etapa física, e por deslocamento, ordem e etapa individual. Uma revisão de roteiro preserva o ID das paradas decididas e a versão vinculada à evidência anterior.

As FKs ligam o marco administrativo à solicitação da viagem, à parada dessa solicitação e à versão imutável do roteiro. O snapshot da versão deve conter a parada com seu `id` estável. Em viagens com versão materializada, o banco deriva a versão em uso quando o chamador a omite. Uma viagem legada sem snapshot pode registrar saída e final. Paradas exigem a versão materializada.

O banco usa o próprio relógio para validar e registrar o consumo da dispensa após a inserção do checkpoint. A inserção e o consumo confirmam na mesma transação. O campo `consumida_em` indica consumo **de GPS**. A fotografia utiliza o fluxo existente do odômetro. Na SCRUM-288, uma decisão para ambas as evidências exige aprovar os dois registros aplicáveis e revalidá-los na transição, cada qual segundo suas regras. A dispensa de foto usa a autorização do odômetro.

Emergências novas permanecem desativadas. Registros legados pendentes podem receber decisão única, datada pelo banco, com gestor competente e justificativa. O registro administrativo exige justificativa e gestor competente. As coordenadas pertencem a evidências capturadas.

## 4. Integração e privilégios

- Integrar #257 antes de #258 para instalação automática das FKs administrativas. Integrar o contrato SVO do #259 antes de ativar o fluxo da SCRUM-288. Aplicar #258 antes de #262. O #258 pode ser testado isoladamente, com gravações vinculadas ao roteiro administrativo bloqueadas até que as FKs estejam presentes.
- Se o #257 for aplicado depois da migration corretiva, executar `SELECT public.instalar_fks_roteiro_checkpoint_gps();` com a role de migration após `migrate:latest`. A função é idempotente e só fica acessível ao proprietário. Rodar o provisionamento normalmente se a role ainda não existir.
- A migration e o provisionamento restringem a role da aplicação. Checkpoints só admitem atualização dos campos de revisão e autorizações só admitem atualização dos campos de revogação. O trigger consome dispensas. A role de retenção da SCRUM-295 recebe permissões específicas pelo fluxo de retenção.
- Lotes persistem chave UUID por operação e viagem ou deslocamento, identidade do motorista e digest do conteúdo. As amostras vinculam-se ao lote do mesmo contexto e têm chave estável por geração e sequência. O histórico pode paginar por `(capturado_em, id)`. Os lotes guardam metadados e digest, e sua limpeza acompanha a retenção dos pontos sem eliminar a janela autorizada de reenvio.
- O rollback é permitido enquanto as tabelas GPS estiverem vazias. Com dados, utilize roll-forward. Uma inconsistência histórica que impeça criar um índice único ou FK interrompe a migration. Investigar e reconciliar a trilha de forma auditada antes de reaplicar.

Execute `npm --prefix src/backend run db:validar-checkpoints-gps` em PostgreSQL descartável já migrado. Configure a credencial de aplicação restrita para verificar os privilégios efetivos.
