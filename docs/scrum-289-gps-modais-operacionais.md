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
  - Perfis gerenciais (`ADMINISTRADOR`, `GESTOR_FROTA`, `GESTOR_SVO`) nunca invocam `navigator.geolocation` e utilizam `REGISTRO_ADMINISTRATIVO` com justificativa obrigatória.
  - `SecaoDispensasGpsGestor.tsx` (em `DrawerDetalhesViagem.tsx`) e aba `Revisão de emergências GPS` (em `ModalExcecoesOdometro.tsx`).
- **Independência preservada**:
  - Dispensa de foto nunca dispensa GPS e vice-versa; quando há dispensa de foto no mesmo marco (`SAIDA`/`FINAL`), o pedido de dispensa de GPS vincula `excecaoFotoId` para decisão conjunta (`AMBAS`).

## 3. Evidências e Limitações
- **Testes automatizados (Vitest + Testing Library):**
  - `geolocalizacaoOperacional.test.ts` (captura 5 s/15 s, permissão negada, HTTPS, cancelamento por `AbortSignal`, precisão `> 150 m`).
  - `marcoGpsApi.test.ts` (política, dispensas com `excecaoFotoId`, aprovação/revogação, `ordemSaidaId`, rejeição `502`).
  - `MarcoGpsModais.test.tsx` (flag off, baixa precisão, recaptura, retry idempotente após `503`, dispensa independente, registro administrativo sem GPS do escritório, emergência com flag ligada, `ModalChegadaLocalSvo`, painel gerencial de dispensas e emergências).
  - Regressão mantida verde: `ModalIniciarViagem.test.tsx`, `ModalExcecoesOdometro.test.tsx`, `PainelRoteiroSvo.test.tsx`, `ParadasDaViagem.test.tsx`, `motorista.test.tsx`, `viagensApi.test.ts`.
- **Fila offline local e sincronização na reconexão:** escopo dedicado da `SCRUM-290` (`feat/fila-offline`), já preparada para reaproveitar `EntradaMarcoGps` e a chave UUID estável.
- **Homologação em aparelho físico Android/iOS (PWA real):** **Não executado** neste ambiente de desenvolvimento local sem dispositivo móvel físico acoplado; pendente para homologação de campo (`SCRUM-297`).
