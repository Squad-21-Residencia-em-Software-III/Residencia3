# Coordenadas e endereços estruturados (SCRUM-274)

A migration 20261129010000 adiciona pares opcionais de coordenadas a unidades, solicitações administrativas e solicitações SVO. Os textos existentes continuam disponíveis. Cada par deve estar inteiro preenchido ou inteiro nulo. Os limites são ±90° de latitude e ±180° de longitude, com rejeição de NaN e infinitos. O contrato de VIAGENS_UNIFICADAS_SQL permanece o mesmo.

## Unidades

HEMOSE, SVO e LACEN ficam com a localização nula até que haja dados homologados. A migration não atualiza linhas de unidades e preserva chk_unidades_nome. A edição auditada é responsabilidade da SCRUM-278. Um roteiro guarda os valores usados no seu snapshot para que uma alteração da unidade não mude o planejamento histórico. O rollback é bloqueado quando existe qualquer endereço ou coordenada de unidade persistido, mesmo que somente parte da localização estruturada esteja preenchida.

## Ocorrência externa

Para canal EXTERNA, a fonte canônica é solicitacoes_svo_dados_externos.latitude_ocorrencia/longitude_ocorrencia. A SCRUM-263 grava esse par junto com a solicitação, na mesma transação. O par local_lat/local_lng é reservado ao canal INTERNA. Uma constraint impede a cópia para a fila externa. As listagens e os retornos legados não projetam os novos campos geográficos.

A SCRUM-268 deve atualizar ou limpar as duas colunas canônicas em uma única operação na transação que bloqueia a solicitação e registra a auditoria. A consulta operacional autorizada deve selecionar apenas o par canônico após verificar o acesso à ordem. Geografia usada no planejamento pertence à revisão autorizada. A SCRUM-295 deve incluir as coordenadas canônicas, os pares operacionais internos e todas as cópias de geografia nos snapshots dentro da política de descarte.

## Estimativa e revisão

Na solicitação administrativa, distancia_estimada_metros guarda metros inteiros não negativos. OSRM requer os dois pontos e a distância e pode guardar geometria polyline5 em geometria_roteiro. HAVERSINE_APROXIMADO representa Haversine × 1,3 e requer ambos os pontos e a distância, com geometria nula. INDISPONIVEL guarda distância e geometria nulas. Método nulo representa ausência de estimativa e preserva registros legados. Se um ponto necessário for removido, a mesma alteração deve invalidar a estimativa anterior.

As SCRUM-280 e SCRUM-283 são responsáveis por associar os valores de todos os pontos, a distância, o método e a geometria à revisão que os produziu. A SCRUM-281 deve calcular a distância usando todos os pontos efetivos da revisão, inclusive o retorno, quando presente. Um ponto obrigatório sem coordenadas impede a estimativa completa. Para consumir histórico, leia a revisão gravada.

## Validação

Execute npm run db:validar-coordenadas-enderecos em PostgreSQL descartável. O validador exercita upgrade populado, localização nula, pares inválidos, NaN/Infinity, remoção de coordenadas, estimativa, fonte externa única e rollback. Quando houver dados persistidos nos campos novos, use roll-forward.
