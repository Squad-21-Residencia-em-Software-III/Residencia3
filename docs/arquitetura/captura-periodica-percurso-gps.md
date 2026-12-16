# Captura periódica de percurso GPS (SCRUM-291)

O PWA usa localização nas telas do motorista enquanto elas estão visíveis, a sessão continua válida e o servidor confirma uma operação ativa. No SVO, o vínculo é o deslocamento físico, inclusive durante o retorno, conforme o #259. Em suspensão, o controlador encerra o watcher. Na retomada, revalida a autorização antes de voltar a capturar e registra o intervalo conhecido como `PWA_SUSPENSO`. Permissão negada, sinal perdido e GPS indisponível geram intervalos próprios, fechados quando se obtém uma posição válida ou muda o motivo. O encerramento da captura por saída da tela ou troca de sessão interrompe o watcher. Uma falha de internet pode coexistir com amostras GPS reais.

## Integração e API

Aplicar o #258 antes do #262. Para o fluxo SVO compartilhado e o retorno físico, integrar também o #259. Ambas as chamadas exigem Bearer de motorista e devolvem `Cache-Control: private, no-store`. As APIs permanecem NetworkOnly no Workbox.

- `GET /api/percurso-gps/captura` devolve o contexto e os parâmetros da operação ativa atribuída, ou `null`. O estado vem da viagem administrativa ou do deslocamento físico SVO.
- `POST /api/percurso-gps/lotes` recebe `operacao`, `viagemId`, UUIDs em `sessao`, `geracao` e `chaveLote`, e até 50 amostras. No SVO, `viagemId` identifica o deslocamento. A sessão é a identidade do login já autenticado, preservada nas renovações. A geração muda quando começa um novo ciclo de captura. Cada sequência identifica uma amostra dentro da geração.
- `201` confirma a gravação. `200` devolve o recibo de um lote idêntico, usando o horário do primeiro commit. `409` sinaliza conflito de identidade, conteúdo ou estado. `400` indica formato inválido, `422` indica tempo incompatível, `401/403` indicam perda de acesso ou sessão e `503` indica indisponibilidade. Em erro transitório, reutilizar a mesma chave e o mesmo conteúdo.
- O horário de captura precisa estar no período efetivo da operação e nas últimas 24 horas. Em operação encerrada, o reenvio só é aceito com horário de encerramento conhecido, mesma sessão válida e atribuição confirmada. O recebimento é carimbado pelo PostgreSQL. A resposta de confirmação sai após a transação e preserva o resultado no reenvio. O recibo traz contagens e horários.

O transporte na tela mantém até quatro lotes voláteis e tenta o envio ao reconectar enquanto a sessão permanece ativa. A fila protegida e persistente, inclusive para recuperação após fechar o PWA ou recarregar a página, pertence à SCRUM-290. Ela pode usar o mesmo contrato `LotePercursoGps`, preservar chave, geração e conteúdo, isolar pendências por conta e sessão, aplicar expiração de 24 h e verificar a resposta antes de remover a pendência. A captura permanece disponível para remessas dentro dos limites quando o GPS continua funcionando sem internet. O navegador revalida a operação ao retomar, reconectar ou concluir uma ação e periodicamente enquanto está visível. Alterações feitas em outro dispositivo precisam chegar ao PWA para serem detectadas. Logout local cancela imediatamente o watcher e os envios locais.

## Histórico e parâmetros

Pontos reais conservam precisão, horários e sequência. `LIGACAO_VISUAL` classifica continuidade temporal para regras consumidoras; não é geometria rodoviária e não vira linha no mapa. Lacunas permanecem explícitas. A reconstrução rodoviária histórica é separada, roda apenas no backend quando há autorização específica do provedor e usa exclusivamente horários efetivos de captura/evento (nunca o horário de recebimento do lote). Todas essas representações têm `provaDePresenca: false`. A SCRUM-285 usa as amostras reais e suas próprias regras aprovadas, incluindo solicitação manual, espera mínima de cinco minutos e evidência suficiente de um minuto de permanência no raio de 100 metros.

A captura fica desativada por padrão. Além de `CAPTURA_PERIODICA_GPS_ATIVA` no servidor e `VITE_CAPTURA_PERIODICA_GPS_ATIVA` no PWA, a ativação exige homologação institucional em `CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS` e três valores explícitos: `CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS`, `CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS` e `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS`. Os valores de 30 s, 50 m, 120 s e 90 dias para retenção intermediária continuam sendo propostas. A retenção independente aplica-se conforme a SCRUM-295.

Como estimativa aritmética, 30 viagens de 40 minutos por dia, com um ponto a cada 30 s, geram 2.400 pontos/dia. A 160 bytes estimados por ponto com índices, seriam aproximadamente 384 kB/dia, 11,5 MB em 30 dias ou 34,6 MB em 90 dias. O cálculo exclui pontos adicionais por deslocamento, lacunas, lotes e sobrecarga operacional. São premissas de capacidade, pendentes de medição no PostgreSQL e nos aparelhos.

## Verificação

Os testes do controlador simulam geolocalização, conectividade, visibilidade e sessão. O teste HTTP exige PostgreSQL descartável local `gps_http_262`, migrations compostas, credenciais separadas para aplicação e migration, parâmetros de teste e `GPS_PERCURSO_POSTGRES_TESTS=1`.

**Homologação física Android/iOS: não executada.** A validação em PWA instalada, navegação em primeiro plano, bloqueio de tela, suspensão, retorno do Waze/Google Maps, perda e retorno de conexão e consumo de bateria é necessária antes da ativação. O registro do percurso fica restrito ao PWA autorizado em primeiro plano.
