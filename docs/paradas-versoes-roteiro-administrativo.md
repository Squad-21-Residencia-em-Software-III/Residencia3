# Paradas e versões de roteiro administrativo (SCRUM-280)

O roteiro vigente é identificado por solicitacoes_viagem.versao_roteiro e por uma FK à revisão da mesma solicitação. Registros legados ficam com versão nula e retorno desativado. A revisão 1 registra o primeiro planejamento publicado. Cada revisão guarda os endereços, coordenadas, paradas ordenadas, retorno, distância, método, geometria, autor, justificativa e data observados na publicação.

## Publicação

Após autorizar a operação, a SCRUM-281 chama roteiroAdministrativoModel.salvarVersao com a versão esperada, usando 0 para a primeira publicação. A chamada pode participar de uma transação de agendamento ou execução. Ela bloqueia a solicitação antes de comparar a versão, devolve 409 em caso de concorrência, preserva decisões existentes e publica o snapshot e o ponteiro vigente na mesma transação. As paradas podem trocar posições dentro da transação. A validação diferida exige que os locais vigentes coincidam com o snapshot ao confirmar a transação.

O cálculo deve usar, na mesma ordem, a origem, as paradas, o destino e o retorno habilitado. OSRM usa metros inteiros e pode gravar polyline5. HAVERSINE_APROXIMADO corresponde a Haversine × 1,3 com geometria nula. INDISPONIVEL mantém distância e geometria nulas. Um ponto necessário sem coordenadas impede guardar uma distância completa.

## Aprovação, execução e checkpoints

No vínculo com viagens_frota, o fluxo autorizado registra versao_roteiro_aprovada na aprovação e versao_roteiro_inicio no início físico. Cada referência é imutável após preenchimento. Se houver edição durante a execução, informe viagem_frota_id ao publicar a nova revisão. O banco exige que essa viagem esteja ativa e pertença à solicitação. A versão de programação A6 e seus horários são independentes.

Cada parada mantém o mesmo ID. Uma parada pendente removida do planejamento fica sem ordem vigente e continua nas revisões anteriores. Paradas decididas preservam posição, local, estado, autor, data e motivo, inclusive depois de nova publicação. Os estados das paradas no snapshot refletem o instante em que ele foi publicado. A decisão posterior permanece na parada estável.

A SCRUM-287 pode usar a FK composta (solicitacao_id, versao, parada_id) para solicitacoes_viagem_roteiro_paradas em conjunto com a FK (viagem_frota_id, solicitacao_id, versao) para viagens_frota_roteiro_usos. Essa tabela recebe o roteiro usado na saída e as revisões publicadas durante a execução. A gravação do checkpoint deve verificar, na mesma transação, que a revisão registrada era a vigente quando a evidência foi produzida. A SCRUM-285 atualiza somente o estado e a decisão da parada autorizada. A SCRUM-293 lê as revisões persistidas e as respectivas paradas, sem chamar OSRM novamente.

## Privilégios e recuperação

A migration e o provisionamento revogam UPDATE, DELETE e TRUNCATE do histórico para a role da aplicação. Só a publicação insere vínculos de paradas para a role restrita. Os triggers também protegem as tabelas contra reescrita. O rollback é permitido com schema vazio de roteiros e é bloqueado após o primeiro dado persistido. Execute npm run db:validar-paradas-roteiro-adm em PostgreSQL descartável com a role restrita já criada.
