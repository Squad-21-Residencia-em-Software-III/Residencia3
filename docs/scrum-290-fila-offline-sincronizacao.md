# SCRUM-290 — Fila Local Protegida e Sincronização Automática na Reconexão

## 1. Resumo e Escopo
Implementa a fila local protegida em IndexedDB e o motor de sincronização automática causal no PWA para que o motorista possa continuar registrando marcos operacionais com GPS (saída, chegada SVO, paradas administrativas, entrega e encerramento), fotos do odômetro (Opção B) e lotes periódicos de percurso mesmo sob instabilidade ou queda de conexão, com janela de validade de **24 horas** e limpeza imediata no logout ou troca de conta.

- **Escopo estrito:** 100% Frontend/PWA (`src/frontend/src/**`) e documentação (`docs/`).
- **Fora de escopo / preservado intacto:** nenhuma alteração em `src/backend/**`, migrations/PostgreSQL, `.github/**`, `package.json` ou `src/frontend/src/sw.ts` (rotas `/api/*` continuam estritamente `NetworkOnly` no Workbox).

## 2. Armazenamento Protegido e Privacidade (LGPD)
Banco IndexedDB `fsph-fila-operacional` (versão 1) em `src/frontend/src/services/offline/filaOfflineDb.ts`, estruturado em 3 object stores:
- **`itens`:** metadados leves (~2 KB/item) de marcos, paradas e lotes de percurso, indexados por `contaId`, `sequencia`, `grupoCausal` e `status`.
- **`midias_offline`:** armazena isoladamente os `Blob`s de fotos do odômetro (Opção B), lidos apenas no instante do upload para evitar consumo de RAM ao listar/contar pendências.
- **`politicas_sessao`:** cache efêmero da política GPS da sessão ativa (`contaId:operacao:id`) para permitir captura de GPS real quando o modal é aberto já offline.

**Garantias de privacidade e isolamento:**
- **Zero credenciais** gravadas em qualquer store (nunca access token, refresh token, cookie, senha ou e-mail).
- **Isolamento por `contaId` + `perfil`:** ao autenticar outra conta, `purgarContasDiferentes(contaId)` remove qualquer resíduo anterior.
- **Limpeza determinística de mídia e fila:** `AuthContext.logout()` aciona `notificarMudancaFilaEntreAbas('LIMPA')` e `limparFilaOffline()`, removendo imediatamente `itens`, `midias_offline` (`Blob`s) e `politicas_sessao`. `Blob`s também são removidos no `2xx` do Passo 2, no descarte manual e na expiração (> 24 h).
- **Degradação segura:** em navegadores onde IndexedDB esteja indisponível/bloqueado, opera em fallback em memória na aba atual exibindo alerta explícito no painel.

## 3. Cotas, TTL e Ordem Causal
- **Limites por conta:** até **50 ações operacionais** (marcos/paradas), **50 lotes de percurso** e **5 fotos / 25 MB** em `midias_offline` (com validação prévia de cada arquivo via `validarFotoOdometro`).
- **TTL de 24 horas:** calculado a partir do `ocorridoEm` real (ou primeira amostra do lote), alinhado à janela aceita pelo backend (`SCRUM-288` / `SCRUM-291`).
- **Ordem causal por `grupoCausal`:** dentro da mesma viagem ou deslocamento, o motor executa estritamente por `sequencia` (`INICIAR_VIAGEM` → `DECIDIR_PARADA_ADM` / `CHEGADA_LOCAL_SVO` → `LOTE_PERCURSO_GPS` → `FINALIZAR_VIAGEM` / `FINALIZAR_DESLOCAMENTO_SVO`). Se um item anterior falha ou entra em `REQUER_ATENCAO`, dependentes do mesmo grupo aguardam, sem bloquear outros grupos.
- **Coordenação multi-aba:** `navigator.locks` (`fsph-sync-fila-operacional`) + `BroadcastChannel('fsph_fila_operacional')`.

## 4. Estados, Retries, Backoff e Opção B (2 Passos)
- **Estados do item:** `PENDENTE`, `SINCRONIZANDO`, `REQUER_ATENCAO`, `EXPIRADO`.
- **Estados do motor:** `OCIOSO`, `OFFLINE`, `SINCRONIZANDO`, `AGUARDANDO_BACKOFF`, `PAUSADO_SESSAO`, `SOMENTE_ATENCAO`.
- **Backoff exponencial:** `2 s → 4 s → 8 s → 16 s → 32 s → 60 s` (teto de 60 s), respeitando `Retry-After` do servidor (`429`/`503`).
- **Classificação HTTP:**
  - `2xx` com recibo válido: remove item + `Blob` e notifica telas (`ViagensPage`, `useViagensMotorista`, `ParadasDaViagem`) para recarregar.
  - Rede (`0`), `408`, `429`, `5xx`, `502`: preserva mesma chave UUID e payload e agenda backoff.
  - `401`/`403`: pausa imediatamente (`PAUSADO_SESSAO`) sem perder a fila; retoma apenas se a mesma conta reautenticar.
  - `409` em marcos de viagem/coleta: reconcilia via `reconciliarOperacaoGps` (`CONCLUIDO` limpa item + `Blob`; demais estados marcam `REQUER_ATENCAO`).
  - `400`/`404`/`413`/`415`/`422` definitivos: marca `REQUER_ATENCAO` com código/mensagem do servidor para revisão e descarte consciente.
- **Opção B (foto do odômetro em 2 passos):**
  - Passo 1 (`POST /evidencias-odometro` com `chaveIdempotenciaFoto` e `viagemReferenciaId`, usando `encerramento.ordemReferenciaId` no encerramento físico SVO) grava `evidenciaIdObtido` + `evidenciaExpiraEm` mantendo o `Blob` até o Passo 2 confirmar.
  - Se a validade provisória de 30 min (`VALIDADE_PROVISORIA_MS`) vencer antes do Passo 2 ou o servidor retornar `422 EVIDENCIA_EXPIRADA` / `EVIDENCIA_INVALIDA`, o motor renova `chaveIdempotenciaFoto` (até 2 vezes) e reenvia o `Blob` mantendo intactos `marco_gps.chave` e `marco_gps.ocorridoEm`.

## 5. Guia de Verificação Manual
1. **Enfileiramento offline:** com usuário motorista autenticado, abra DevTools → *Network* → *Offline*, confirme uma saída/chegada/finalização ou parada; verifique o alerta *"Salvo na fila offline"* (sem falso sucesso), a `BarraFilaOffline` no topo e o badge *"Sincronização pendente"* no cartão da viagem.
2. **Persistência após recarregar:** recarregue a página ainda offline e abra **Ver fila**; confirme que os itens, cota de fotos e ordem causal permanecem intactos.
3. **Reconexão causal e Opção B:** volte para *Online* (ou clique em **Sincronizar agora**); observe o envio em ordem causal (Passo 1 foto → Passo 2 marco) e a recarga automática das viagens/paradas após confirmação.
4. **Conflito, expiração e descarte:** em `PainelFilaOffline`, verifique o alerta de conflito/expiração e a confirmação inline ao clicar em **Descartar**.
5. **Logout / troca de conta:** clique em **Sair da conta** e confirme via DevTools → *Application* → *IndexedDB* (`fsph-fila-operacional`) que `itens`, `midias_offline` e `politicas_sessao` foram esvaziados.

## 6. Evidências e Limitações
- **Testes automatizados (Vitest + Testing Library):**
  - `src/frontend/src/services/offline/filaOfflineDb.test.ts` (isolamento por conta, purga de contas diferentes, duplicidade, cota `5 fotos / 25 MB`, limpeza no logout e fallback degradado).
  - `src/frontend/src/services/offline/motorFilaOffline.test.ts` (Opção B em 2 passos, retry `503` sem reenviar foto, `422 EVIDENCIA_EXPIRADA` preservando chave GPS, ordem causal e retenção de dependentes, reconciliação `409` via `reconciliarOperacaoGps`, pausa em `401`, encerramento físico SVO com `ordemReferenciaId` e expiração > 24 h removendo `Blob`).
  - `src/frontend/src/components/pwa/FilaOffline.test.tsx` (`BarraFilaOffline`, `PainelFilaOffline`, confirmação inline de descarte, limpeza de expirados e enfileiramento no modal).
  - Suíte completa de regressão (`npm test`), build (`npm run build` + SW), `prettier --check` e `git diff --check`.
- **Homologação física em aparelhos Android/iOS (PWA instalado, comportamento real de eviction de IndexedDB pelo SO e rede móvel real):** **Não executado** neste ambiente de desenvolvimento local; pendente para validação de campo (`SCRUM-297`).
