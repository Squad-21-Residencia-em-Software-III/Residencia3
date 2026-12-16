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

Emergências novas permanecem desativadas por padrão. A SCRUM-288 acrescenta autorização independente no banco e fila de revisão. Registros legados pendentes podem receber decisão única, datada pelo banco, com gestor competente e justificativa. O registro administrativo exige justificativa e gestor competente. As coordenadas pertencem a evidências capturadas.

## 4. Integração e privilégios

- Integrar #257 antes de #258 para instalação automática das FKs administrativas. Integrar o contrato SVO do #259 antes de ativar o fluxo da SCRUM-288. Aplicar #258 antes de #262. O #258 pode ser testado isoladamente, com gravações vinculadas ao roteiro administrativo bloqueadas até que as FKs estejam presentes.
- Se o #257 for aplicado depois da migration corretiva, executar `SELECT public.instalar_fks_roteiro_checkpoint_gps();` com a role de migration após `migrate:latest`. A função é idempotente e só fica acessível ao proprietário. Rodar o provisionamento normalmente se a role ainda não existir.
- A migration e o provisionamento restringem a role da aplicação. Checkpoints só admitem atualização dos campos de revisão e autorizações só admitem atualização dos campos de revogação. O trigger consome dispensas. A role de retenção da SCRUM-295 recebe permissões específicas pelo fluxo de retenção.
- Lotes persistem chave UUID por operação e viagem ou deslocamento, identidade do motorista e digest do conteúdo. As amostras vinculam-se ao lote do mesmo contexto e têm chave estável por geração e sequência. O histórico pode paginar por `(capturado_em, id)`. Os lotes guardam metadados e digest, e sua limpeza acompanha a retenção dos pontos sem eliminar a janela autorizada de reenvio.
- O rollback é permitido enquanto as tabelas GPS estiverem vazias. Com dados, utilize roll-forward. Uma inconsistência histórica que impeça criar um índice único ou FK interrompe a migration. Investigar e reconciliar a trilha de forma auditada antes de reaplicar.

Execute `npm --prefix src/backend run db:validar-checkpoints-gps` em PostgreSQL descartável já migrado. Configure a credencial de aplicação restrita para verificar os privilégios efetivos.

A migration 20261130180000 pode ser revertida antes de registrar histórico operacional ou autorizar emergência. Com histórico da SCRUM-288, aplique a correção por roll-forward.

A migration corretiva 20261130200000 acrescenta `ocorrido_em` imutável, valida os vínculos e os carimbos de decisão das dispensas, exige revisão emergencial independente e indexa os recibos para o descarte dos checkpoints. Os horários históricos de ocorrência permanecem nulos. A reversão é bloqueada após gravar ocorrências.

## 5. Contrato de transição (SCRUM-288)

As operações mantêm seus payloads e aceitam `marco_gps` na saída e final administrativos (`PATCH /api/viagens/:id/iniciar` e `/:id/finalizar`), na saída física SVO (início da primeira ordem), na chegada (`PATCH /api/viagens/ordens-svo/:id/chegar-local`), na entrega (finalizar a ordem com `tipo_operacao: "SVO"`) e na finalização física (`PATCH /api/viagens/deslocamentos-svo/:id/finalizar`). A primeira saída física grava um checkpoint. Ordens que ingressam no deslocamento em curso usam a saída já registrada. Em deslocamentos com roteiro ou iniciados com GPS obrigatório, a última entrega conserva a reserva até a finalização física, inclusive quando só restam ordens canceladas.

Para a SCRUM-289, `GET /api/viagens/gps/politica/:tipo/:id` informa `gpsObrigatorio`, `versao`, `deslocamentoId`, `saidaFisicaRegistrada` e `ordemReferenciaFinal`. Passe uma viagem ADM ou uma ordem SVO como `id`.

Envie a versão vigente, ou `null` para operação sem roteiro. No SVO, inclua `deslocamentoId` quando conhecido. Na primeira saída sem roteiro, o servidor cria e vincula o deslocamento na confirmação.

~~~json
{
  "marco_gps": {
    "chave": "ee80cc16-eddd-4cf3-ad53-e8afd01dd8d4",
    "versao": 2,
    "ocorridoEm": "2026-11-30T15:00:02-03:00",
    "evidencia": {
      "origem": "GPS",
      "gps": { "latitude": -10.9, "longitude": -37.1, "precisaoMetros": 151, "capturadoEm": "2026-11-30T15:00:00-03:00" }
    }
  }
}
~~~

- GPS exige latitude, longitude, precisão e horário original. Precisão acima de 150 m produz `baixaPrecisao: true`. O PostgreSQL grava `recebido_em` na inserção. O backend dispensa consultas ao mapa para validar a posição.
- `ocorridoEm` é o horário declarado da operação, inclusive para uma dispensa offline. `gps.capturadoEm` é o horário original da amostra e deve ser igual ou anterior à ocorrência declarada. O servidor aceita horários das últimas 24 horas, a partir da atribuição e da abertura conhecidas do marco, sem tolerância para horários futuros. A dispensa deve estar aprovada na ocorrência declarada e continuar vigente na confirmação. O horário declarado entra no digest do reenvio e é armazenado separadamente dos carimbos de recebimento e confirmação. A declaração não constitui prova de localização e a liberação de recursos ocorre na confirmação do servidor.
- A fila da SCRUM-290 preserva chave, sessão, versão e payload e envia as ações em ordem causal. Na ausência de `ocorridoEm`, a sequência usa a captura original, quando disponível, ou o recebimento do servidor. Em operações legadas sem checkpoint anterior, a referência é o horário de saída registrado. A recuperação legada após uma tentativa de emergência recusada usa uma transição sem evidência e sem horário declarado quando a política permitir.
- O servidor resolve conta, motorista cadastral, atribuição, perfil e versão no contexto autenticado. A saída fixa a política de GPS da operação. Clientes legados podem omitir `marco_gps` nas operações sem exigência. A ausência de `evidencia` equivale a `null`.
- `marcoGps` na resposta contém `checkpointId`, `confirmadoEm` e, quando GPS foi gravado, `baixaPrecisao`. Até 24 horas após o commit, a repetição idêntica devolve o mesmo recibo e a representação atual da operação. Alterar conteúdo, sessão, motorista ou escopo com a mesma chave retorna `409 GPS_REENVIO_CONFLITO`. O recibo conserva somente metadados e um digest. A retenção pode excluir o checkpoint sem que o reenvio recrie a evidência.
- `DISPENSA` aceita `autorizacaoId` depois da aprovação. Para a primeira saída SVO sem roteiro, use `pedidoId` da dispensa aprovada por ordem. O vínculo com o deslocamento e o consumo confirmam na mesma transação da saída.
- `REGISTRO_ADMINISTRATIVO` exige `motivo` nas ações administrativas autorizadas. O checkpoint registra autor e justificativa, com coordenadas nulas. Quilometragem e fotografia seguem as regras de odômetro.
- Campos inválidos retornam `400`. GPS ausente, dispensa inadequada ou captura fora da janela retornam `422 GPS_OBRIGATORIO`, `422 GPS_DISPENSA_INVALIDA` ou `422 GPS_HORARIO_INVALIDO`. Versão ou deslocamento incompatível retorna `409 GPS_MARCO_CONFLITO`. Uma captura já vinculada retorna `409 GPS_CAPTURA_REUTILIZADA`. Falhas de autenticação e de acesso retornam `401` e `403`.

### Paradas e histórico

A SCRUM-285 (#242) deve bloquear a viagem, registrar a decisão `REALIZADA` da parada e chamar `registrarCheckpointParadaAdministrativa(trx, viagemId, paradaId, autor, marcoGps)` na mesma transação. O serviço valida o vínculo e o snapshot e devolve o recibo após a gravação. A decisão operacional e a evidência são confirmadas juntas. O registro de passagem vem do estado da parada.

A SCRUM-293 pode chamar `checkpointGpsModel.listarPorViagemFrota` e `listarPorDeslocamentoSvo` a partir do serviço de histórico autorizado. Os registros vêm ordenados por `(recebido_em, id)`, com etapa, vínculos, origem, `ocorrido_em`, `capturado_em`, `recebido_em`, precisão e versão ADM ou SVO. Use também o estado de retenção do histórico e a decisão operacional de cada parada. Dispensa, emergência e registro administrativo têm coordenadas nulas.

### Dispensas e emergência

- `POST /api/viagens/gps/dispensas` recebe `{ marco, motivo, excecaoFotoId? }`. O marco ADM tem `operacao`, `viagemId`, `etapa` e `versao`, com `paradaId` na parada. O SVO usa `deslocamentoId`, `etapa` e `versao`, com `ordemId` na chegada ou entrega. Uma saída SVO alocada sem deslocamento usa `ordemSaidaId` e `versao: null`.
- `POST /api/viagens/gps/dispensas/consultar` recebe `{ marco }` e retorna até 50 pedidos do contexto autorizado. `PATCH /api/viagens/gps/dispensas/:id` recebe `{ decisao, justificativa, expiraEm? }`. `APROVADA` exige validade futura. A aprovação mantém a transição pendente. Para revogar uma aprovação ainda disponível, use `PATCH /api/viagens/gps/dispensas/:id/revogar` com `{ justificativa }`. A resposta inclui `autorizacao_id`, preenchido na primeira saída física quando o pedido foi registrado por ordem SVO sem deslocamento.
- Um pedido recusado, revogado ou vencido permanece no histórico e permite uma nova solicitação. Um pedido pendente ou uma aprovação vigente mantém o mesmo identificador para o mesmo conteúdo. Um conteúdo divergente num marco ativo recebe `409`.
- Para FOTO, use `/api/evidencias-odometro/excecoes`. Para AMBAS, vincule `excecaoFotoId` ao pedido GPS após solicitar a dispensa de foto. Aprove a foto pelo fluxo de odômetro antes de aprovar GPS. Na transição, cada registro cobre seu próprio tipo de evidência e a autorização de foto vinculada precisa efetivamente suprir a fotografia.
- `EMERGENCIA` recebe `motivo`. Exige GPS obrigatório, as flags e a autorização institucional da SCRUM-296 e a autorização de banco gerida pela role de migration. A aplicação tem acesso de leitura à autorização. `GET /api/viagens/gps/emergencias?apos=0` pagina registros pendentes visíveis para a gestão. `PATCH /api/viagens/gps/emergencias/:id` recebe `{ decisao, justificativa }` e grava a revisão única e auditada. A fila permanece disponível com a emergência desligada.
