# SCRUM-289 — Captura Obrigatória de GPS e Exceções nos Modais Operacionais

## 1. Resumo da Entrega
Integração da captura pontual de geolocalização (5 s → 15 s), avisos de baixa precisão (> 150 m), pedidos e decisões de dispensa independentes (GPS, foto ou ambas), registro administrativo sem captura de GPS do escritório e revisão de emergências nos modais operacionais de viagens administrativas e coletas SVO, sob feature flags (`VITE_GPS_OBRIGATORIO_ATIVO` e `VITE_EMERGENCIA_GPS_ATIVA`).

## 2. Componentes e Contratos Integrados
- **Utilitário de captura** (`src/frontend/src/utils/geolocalizacaoOperacional.ts`):
  - Valida contexto seguro (HTTPS/`localhost`) e suporte a `navigator.geolocation`.
  - Executa 1ª tentativa de até 5 s e, em falha por tempo ou indisponibilidade, 2ª tentativa de até 15 s (permissão negada interrompe imediatamente).
  - Cancelamento seguro via `AbortSignal` ao desmontar, fechar ou trocar sessão/conta.
  - Alerta visual para precisão `> 150 m` sem bloquear por divergência de endereço.
- **Cliente HTTP de GPS** (`src/frontend/src/services/api/marcoGpsApi.ts` e `viagensApi.ts`):
  - `GET /api/viagens/gps/politica/:tipo/:id`
  - `POST /api/viagens/gps/dispensas`, `POST /api/viagens/gps/dispensas/consultar`, `PATCH /api/viagens/gps/dispensas/:id`, `PATCH /api/viagens/gps/dispensas/:id/revogar`
  - `GET /api/viagens/gps/emergencias`, `PATCH /api/viagens/gps/emergencias/:id`
  - Envio opcional de `marco_gps` em `iniciar`, `registrarChegadaLocalSvo`, `finalizar` e `finalizarDeslocamentoSvo`, com chave UUID idempotente mantida em memória durante retries ambíguos.
- **Hook e UI operacional**:
  - `useMarcoGps.ts` + `SecaoMarcoGps.tsx` integrados em `ModalIniciarViagem.tsx`, `ModalFinalizarViagem.tsx` (ADM, entrega SVO e encerramento físico SVO) e `ModalChegadaLocalSvo.tsx` (chegada SVO).
  - Isolamento estrito por conta, perfil, revisão efetiva de sessão (`versaoSessao` + `tokenStorage.revisao()`), operação, registro, etapa e versão com `AbortController` + geração monotônica (inclusive em `solicitarDispensa` e nas ações gerenciais), invalidando estado protegido em `401`/`403`.
  - Recuperação explícita de `409 GPS_MARCO_CONFLITO` (bloqueio de envio obsoleto, reconsulta da política canônica/dispensas e renovação de chave somente após reconciliação, preservando retry idempotente em `5xx`/rede e `GPS_REENVIO_CONFLITO`).
  - Revalidação temporal da dispensa aprovada enquanto o modal permanece aberto (`setTimeout` no vencimento, `visibilitychange`/`focus` e conferência no instante de preparar nova intenção, mantendo intacto payload já congelado em retry ambíguo).
  - Perfis gerenciais (`ADMINISTRADOR`, `GESTOR_FROTA`, `GESTOR_SVO`) nunca invocam `navigator.geolocation` e utilizam `REGISTRO_ADMINISTRATIVO` com justificativa obrigatória.
  - `SecaoDispensasGpsGestor.tsx` (em `DrawerDetalhesViagem.tsx`, com escopo por operação e cobertura completa de dispensas de `SAIDA`, `CHEGADA`, `ENTREGA`, `FINAL` e `PARADA` administrativa com revalidação após revisão de roteiro) e aba `Revisão de emergências GPS` (em `ModalExcecoesOdometro.tsx`, consumindo o cursor `apos` real sem ocultar outra operação atrás de páginas cheias).
- **Independência preservada**:
  - Dispensa de foto nunca dispensa GPS e vice-versa; quando há dispensa de foto no mesmo marco (`SAIDA`/`FINAL`), o pedido de dispensa de GPS vincula `excecaoFotoId` para decisão conjunta (`AMBAS`).

## 3. Evidências e Limitações
- **Testes automatizados frontend (Vitest + Testing Library — 129/129 arquivos, 1.387/1.387 testes):**
  - `geolocalizacaoOperacional.test.ts` (captura 5 s/15 s, permissão negada, HTTPS, cancelamento por `AbortSignal`, precisão `> 150 m`).
  - `marcoGpsApi.test.ts` (política, dispensas com `excecaoFotoId`, aprovação/revogação, `ordemSaidaId`, rejeição `502`).
  - `MarcoGpsModais.test.tsx` (13 cenários: flag off, baixa precisão, recaptura, retry idempotente após `503`, dispensa independente, registro administrativo sem GPS do escritório, emergência com flag ligada, `ModalChegadaLocalSvo`, isolamento de `solicitarDispensa` após troca de viagem/sessão com sucesso e erro tardios, recuperação de `409 GPS_MARCO_CONFLITO` + preservação em `GPS_REENVIO_CONFLITO` + bloqueio `401`/`403`, fluxo gerencial de `PARADA` ADM com revalidação pós-revisão de roteiro, dispensa expirada com relógio controlado + preservação de retry `503`, e paginação por cursor `apos` > 50 emergências sem duplicação).
  - Regressão mantida verde em toda a suíte (`ModalIniciarViagem`, `ModalExcecoesOdometro`, `PainelRoteiroSvo`, `ParadasDaViagem`, `motorista`, `DrawerDetalhesViagem`, `viagensApi`, `axe-core`), além de `npm run build`, `prettier --check` e `git diff --check`.
- **Integração real com o backend `SCRUM-288` em PostgreSQL 18 descartável local (role restrita `frotas_app_qa_svo_externo`, 60 migrations):**
  - Saída ADM com GPS real (`GET /api/viagens/gps/politica/ADMINISTRATIVA/:id` → `200`, `PATCH /api/viagens/:id/iniciar` → `200`).
  - Fluxo completo de dispensa de `PARADA` ADM (`POST /api/viagens/gps/dispensas` `201` → consulta roteiro + dispensas pelo gestor `200` → aprovação `PATCH /api/viagens/gps/dispensas/:id` `200` → decisão da parada com `DISPENSA` `200` → bloqueio de reuso em outra parada `422`).
  - Recuperação real de `409 GPS_MARCO_CONFLITO` (`PUT /api/solicitacoes-viagem/:id/roteiro` `v1 → v2` → `PATCH /api/viagens/:id/finalizar` com `v1` retornando `409 GPS_MARCO_CONFLITO` → reconsulta `politica` retornando `versao: 2` → novo `finalizar` com `v2` retornando `200`).
  - Contrato de `GET /api/viagens/gps/emergencias?apos=0` validado com RBAC (`403` motorista, `200` admin).
- **Fila offline local e sincronização na reconexão:** implementada na `SCRUM-290` (`docs/scrum-290-fila-offline-sincronizacao.md`), reaproveitando `EntradaMarcoGps`, a chave UUID estável e `reconciliarOperacaoGps`.
- **Homologação em aparelho físico Android/iOS (PWA real) e aprovação institucional:** **Não executado** neste ambiente de desenvolvimento local sem dispositivo móvel físico acoplado; pendente para homologação de campo (`SCRUM-297`) e ativação institucional.
