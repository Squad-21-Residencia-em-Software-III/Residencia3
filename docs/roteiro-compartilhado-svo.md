# Roteiro compartilhado SVO (SCRUM-283)

O roteiro é publicado por deslocamento físico. Cada ordem vinculada tem uma coleta e uma entrega com endereços próprios e coordenadas opcionais. A sequência é manual e a coleta precede a entrega correspondente. A edição é exclusiva de administrador ou gestor associado à unidade SVO.

## Contrato do editor

- POST /api/viagens com tipo_operacao SVO aceita roteiro_svo opcional. O primeiro agendamento envia versao 0, justificativa e roteiro. Para adicionar outra ordem, indique deslocamentoId e a versão corrente, incluindo no roteiro todas as ordens já vinculadas e a nova. Em deslocamento já EM_CURSO, novas ordens ou reprogramações precisam caber dentro do período previsto em execução do deslocamento. Agenda, designações, roteiro e auditoria são confirmados juntos.
- GET /api/viagens/deslocamentos-svo/sede fornece o local padrão para a origem e o destino final quando a unidade possui endereço homologado. Campos sem informação institucional permanecem nulos.
- O roteiro usa origem, etapas e destinoFinal. Cada etapa tem ordemId, tipo, endereco e coordenadas. O editor pode enviar chave. Preserve id ao editar etapas carregadas do servidor. retornarOrigem adiciona a origem após o destino final. O servidor calcula a estimativa antes de adquirir travas transacionais de agenda.
- GET e PUT /api/viagens/deslocamentos-svo/:id/roteiro consultam e publicam. A publicação recebe versao, justificativa e roteiro. Um concorrente que publicou antes gera 409. O GET por ordem está em /api/viagens/ordens-svo/:id/roteiro.
- GET /api/viagens/deslocamentos-svo/:id/roteiro/versoes entrega as revisões persistidas para a gestão. O integrante recebe somente etapas de suas designações vigentes (não revogadas e em ordens com reserva ativa ALOCADA, EM_DESLOCAMENTO ou NO_LOCAL), sem origem física, destino final, geometria ou dados de outras ordens.
- O motorista designado pode ler o roteiro e registrar uma solicitação por POST /api/viagens/deslocamentos-svo/:id/roteiro/correcoes. Envie versao e motivo, com evidenciaId opcional vinculado ao deslocamento. O PATCH no identificador da solicitação recebe RECUSADA com justificativa, ou ATENDIDA com uma revisão completa.

## Execução e integridade

A primeira saída física associa a versão vigente ao deslocamento. A chegada manual ao local confirma a etapa de coleta. A entrega individual confirma a etapa de entrega e libera a capacidade da ordem. Uma etapa confirmada mantém seu identificador, sequência, endereço, coordenadas, autor e data. A versão original e as publicações seguintes guardam os pontos, o cálculo e a geometria registrados à época. O roteamento não confirma etapas por GPS.

Em deslocamentos com roteiro, PATCH /api/viagens/deslocamentos-svo/:id/finalizar registra o encerramento físico, após as entregas, com km_final e evidencia_id conforme a política de odômetro existente. Uma eventual foto de chegada só é aceita quando todas as ordens do deslocamento já foram concluídas ou canceladas e vinculada à ordem de referência da finalização (última entregue). O veículo e o motorista continuam ocupados durante o período previsto do deslocamento (ou integralmente enquanto o deslocamento em curso estiver atrasado além do maior fim_previsto), permitindo agendamentos futuros fora dessa janela quando a execução está no prazo. A finalização física dispara o S7 existente. Ordens sem roteiro continuam usando o fluxo legado.

OSRM pode gravar geometria polyline5. O fallback HAVERSINE_APROXIMADO usa Haversine × 1,3 com geometria nula. INDISPONIVEL guarda distância e geometria nulas. Um ponto obrigatório sem coordenadas impede calcular a rota completa.

As etapas referenciam o vínculo real entre ordem e deslocamento. O histórico é append-only e o rollback é bloqueado quando existe roteiro persistido. Execute npm run db:validar-roteiro-svo com PostgreSQL descartável e a role restrita criada.
