# SCRUM-290 — Fila Local Protegida e Sincronização Automática na Reconexão (PWA)

## 1. Resumo Arquitetural

A fila operacional offline foi implementada exclusivamente no frontend (`src/frontend/src/**`), sem alterações em backend, migrations, `package.json`, `vite.config.ts` ou `src/frontend/src/sw.ts`, preservando a autoridade transacional, idempotência e isolamento de conta do servidor.

### Controle independente de rollout (Feature Flag)
- **Chave:** `VITE_FILA_OFFLINE_ATIVA` (`RECURSOS_BACKEND.filaOffline`, padrão `false`), documentada em `docs/configuracao-recursos-operacionais.md`.
- **Quando desligada (`false`):** modais (`ModalIniciarViagem`, `ModalChegadaLocalSvo`, `ModalFinalizarViagem`), `ParadasDaViagem` e `useCapturaPercursoMotorista` preservam integralmente o fluxo online anterior (nenhum novo enfileiramento e nenhum replay automático). Eventuais resíduos de uma ativação anterior continuam sujeitos à varredura de TTL (24 h), limpeza no logout e descarte manual observável na interface.
- **Quando ligada (`true`):** ativa enfileiramento local protegido, sincronização automática na reconexão e produtor unificado de lotes periódicos de percurso GPS.

---

## 2. Armazenamento Protegido (IndexedDB `fsph-fila-operacional` v2)

| Object Store | Conteúdo | Isolamento / Cotas / Limpeza |
| :--- | :--- | :--- |
| `itens` | Ações operacionais (`INICIAR_VIAGEM`, `CHEGADA_LOCAL_SVO`, `DECIDIR_PARADA_ADM`, `FINALIZAR_VIAGEM`, `FINALIZAR_DESLOCAMENTO_SVO`) e lotes `LOTE_PERCURSO_GPS`. | Vinculado a `(contaId, perfil, geracaoSessao)`. Cotas: `50` ações, `50` lotes, `5 MB` de metadados. |
| `midias_offline` | `Blob` das fotos do odômetro (Opção B — envio em 2 etapas). | Cota rígida `5 fotos / 25 MB`. Removido deterministicamente em `2xx`, descarte, expiração 24 h ou logout/troca de conta. |
| `politicas_sessao` | Cache auxiliar de política GPS para abertura de modais offline. | Vinculado a `(contaId, perfil, geracaoSessao)`. Limite de `100` entradas e TTL de 24 h. |
| `controle_trava` | Lease transacional entre abas (`lease_sincronizacao`) e indicador verificável de limpeza pendente (`limpeza_pendente`). | Garante exclusão mútua quando Web Locks não está disponível e evita sucesso falso de limpeza no logout. |

### Política de Degradação e Falhas de Armazenamento
- **`INDEXEDDB`:** modo padrão persistente.
- **`MEMORIA_TEMPORARIA`:** ativado **apenas** quando `indexedDB` é indisponível desde a inicialização do processo, com aviso explícito no painel de que os registros não sobrevivem ao fechamento/reload.
- **`ERRO_PERSISTENCIA`:** se o banco já foi aberto/persistido e ocorre falha posterior de leitura, gravação, quota (`QuotaExceededError`) ou limpeza, **nunca** troca silenciosamente a fonte de verdade para mapa vazio; exibe erro observável, bloqueia avanço causal e registra `limpezaPendente` quando uma limpeza falha.

---

## 3. Motor Causal, Proprietário Único de Percurso e Revalidação Prévia

### Proprietário único do percurso GPS
- Com `filaOffline = true`, `entregaPercursoGps.ts` atua exclusivamente como **produtor serializado** de lotes selados para o IndexedDB, sem enviar diretamente para `percursoGpsApi.enviarLote`.
- `motorFilaOffline.ts` é o **único proprietário** do envio de ações operacionais e lotes `LOTE_PERCURSO_GPS`, respeitando ordem causal por `grupoCausal` inequívoco (`ADMINISTRATIVA:<viagemId>`, `SVO:DESLOCAMENTO:<deslocamentoId>` ou `SVO:ORDEM:<ordemId>`).
- O evento `fsph:lote-percurso-sincronizado` (que habilita `fsph:gps-percurso-reconciliado` da SCRUM-286) só é disparado após recibo válido (`recebido.chaveLote === lote.chaveLote`) **e** confirmação no IndexedDB de que o grupo causal inteiro está drenado (sem pendentes, lacunas retidas, falhas definitivas ou expirados).

### Revalidação canônica obrigatória antes de cada etapa
Antes de cada upload de foto (Etapa 1) e de cada mutação operacional (Etapa 2, parada ou lote), inclusive após backoff ou renovação de evidência:
- **Viagens/SVO (`SAIDA`, `CHEGADA`, `ENTREGA`, `FINAL`):** `reconciliarOperacaoGps` valida vínculo (solicitação, veículo, motorista), deslocamento, status e versão congelada (nunca atualiza a versão no payload).
- **Encerramento físico SVO (`FINALIZAR_DESLOCAMENTO_SVO`):** `reconciliarDeslocamentoSvo` consulta `roteiroSvoApi.porOrdem` + `viagensApi.listar` + `marcoGpsApi.consultarPolitica`. Ordem de referência `CONCLUIDA` com deslocamento `EM_CURSO` **não** conclui nem remove a pendência; só reconcilia como `CONCLUIDO` quando `roteiro.deslocamentoId === dados.deslocamentoId && roteiro.status === 'CONCLUIDO'`.
- **Paradas administrativas (`DECIDIR_PARADA_ADM`):** consulta `roteiroAdministrativoApi.consultar` e valida `viagemId`, `versaoRoteiro`, existência e posição da parada.
- **Lotes de percurso (`LOTE_PERCURSO_GPS`):** consulta `percursoGpsApi.consultarCaptura` e valida `operacao`, `viagemId` e `sessao`.

### Payload idempotente congelado e Opção B (foto do odômetro)
- Quando há tentativa online cujo transporte falha (`status === 0`), o `marco_gps` congelado é preservado **byte-a-byte** (sem acrescentar `ocorridoEm` retroativamente à mesma chave, evitando `409 GPS_REENVIO_CONFLITO` no hash SHA-256 do servidor).
- Quando a foto do odômetro já estava enviada e o `PATCH` falhou por rede, o `Blob` permanece salvo em `midias_offline` para permitir renovação controlada caso a evidência provisória de 30 min expire (`422 EVIDENCIA_EXPIRADA`, limitado a `MAX_REENVIOS_FOTO_EXPIRADA = 2`, preservando `marco_gps.chave` e `ocorridoEm`).
- Contratos sem chave idempotente no servidor (ex.: `PATCH` de viagem com GPS desligado) que já tiveram transmissão incerta (`jaTransmitidoComIncerteza = true`) não sofrem retry automático cego: entram em `REQUER_ATENCAO` para decisão explícita após revalidação.

### Exclusão mútua entre abas e descarte atômico
- `comTravaDeSincronizacao` utiliza `navigator.locks.request` (sem reexecutar a callback fora da trava quando a própria callback lança erro) com fallback para lease transacional em `controle_trava` (TTL 30 s, renovação 10 s); se nenhuma camada puder garantir exclusividade, bloqueia a sincronização automática.
- `descartarItemAtomico` verifica sob trava e transação IDB se o item pertence à conta/perfil ativo e não está em `SINCRONIZANDO` (`ITEM_EM_TRANSMISSAO`).
- Itens órfãos encontrados em `SINCRONIZANDO` após queda/reload são retomados com `jaTransmitidoComIncerteza = true` e revalidados antes de qualquer reenvio.

### TTL de 24 h global e sanitização LGPD
- `varrerExpiracaoFilaOffline` roda na abertura/retomada (inclusive offline), a cada 60 s enquanto o PWA está ativo e entre etapas.
- Aplica-se a **todos** os estados, `midias_offline`, `politicas_sessao` e `LOTE_PERCURSO_GPS`. Ao vencer, remove o `Blob` e substitui o payload por `EXPIRADO_SANITIZADO` (eliminando coordenadas, justificativas, amostras e evidências), mantendo apenas metadados mínimos de aviso e preservando o bloqueio causal dos dependentes.
- **Limitação natural de navegadores:** com o navegador completamente fechado, nenhum código JavaScript executa no segundo exato do vencimento; a varredura ocorre obrigatoriamente **antes** de hidratar, expor ou enviar ao reabrir o aplicativo.

---

## 4. Comportamento Real Após Reload Offline

- A autenticação do sistema utiliza cookie `HttpOnly` validado por `POST /api/auth/refresh` (sem tokens nem credenciais persistidas em `localStorage`/IndexedDB).
- Consequentemente, se o motorista recarregar a página (`F5`) **sem conexão**, `AuthContext` não cria sessão fictícia e o `FilaOfflineProvider` **não** expõe registros para sessão desconhecida. Os registros permanecem preservados e isolados no IndexedDB (sujeitos ao TTL de 24 h) e voltam a aparecer/sincronizar automaticamente assim que a sessão for confirmada com rede.
- Em `ParadasDaViagem`, enquanto existir uma decisão manual pendente na fila para a próxima parada, a confirmação automática local fica pausada para evitar conflito visual, respeitando sempre a decisão canônica do servidor na reconciliação.

---

## 5. Validação e Limitações

| Verificação | Ambiente | Resultado |
| :--- | :--- | :--- |
| `cd src/frontend && npm test` | Vitest + jsdom (mocks de API/IDB em memória) | **Aprovado — 134/134 arquivos, 1.449/1.449 testes** (inclui regressões de causalidade, revalidação prévia, SVO, Opção B, idempotência, TTL sanitizado, locks, descarte atômico e flag `filaOffline`) |
| `cd src/frontend && npm run build` | TypeScript (`tsc -b`) + Vite + Service Worker (`dist/sw.js`) | **Aprovado (`exit 0`)** |
| `npx prettier --check` | Arquivos tocados no frontend | **Aprovado** |
| `git diff --check` | Repositório Git | **Aprovado (sem erros de whitespace)** |
| Validação em Chromium real (2 abas + IndexedDB real) | Pendente de Playwright no ambiente local (não instalado no workspace) | **Não executado localmente** (coberto por testes unitários/componente e disponível para execução em pipeline com Playwright) |
| Validação em aparelhos físicos Android/iOS (perda real de rede, GPS real e segundo plano) | Dispositivo físico | **Não executado** — pendente de homologação física e autorização institucional antes de ativar `VITE_FILA_OFFLINE_ATIVA=true` em produção |
