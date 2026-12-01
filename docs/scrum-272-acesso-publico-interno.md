# SCRUM-272 · Política de Acesso Público e Interno no Portal SVO

Este documento registra a política de separação entre o **Portal Público SVO** (`/solicitar-svo` e `/acompanhar`) e o **fluxo interno autenticado** (`/solicitacoes?aba=svo` e `/api/solicitacoes-svo/*`), conforme as decisões `Q46` e `C05` da Fase 3.

---

## 1. Matriz de Comportamento por Sessão e Perfil

| Situação / Perfil | `POST /api/solicitacoes-svo/externas` (Backend) | `/solicitar-svo` (`RotaPortalSvo` no Frontend) | `/acompanhar` e `/externas/acompanhamento` |
| :--- | :--- | :--- | :--- |
| **Visitante genuinamente anônimo (sem `Authorization` e sem indicador de sessão conhecida)** | **`201`** — grava `EXTERNA`, `registrante_id = null`. | Abre o formulário público direto (**0 chamadas** a `/auth/refresh` e **0 chamadas** a `/auth/me`). | **`200`** com protocolo + credencial válidos (**0 chamadas** a `/auth/refresh`). |
| **Sessão previamente iniciada (F5 / nova aba em `/solicitar-svo`)** | Recebe o `Bearer` restaurado e aplica a regra de perfil abaixo. | Executa verificação única controlada via `/auth/refresh` (bloqueando envio enquanto resolve) e consulta `GET /api/auth/me`. Em falha, exige decisão explícita (*Entrar novamente* / *Tentar novamente* / *Continuar como cidadão*). | **`200`** independente de sessão (**0 chamadas** a `/auth/refresh`). |
| **`ADMINISTRADOR`** | **`403`** (`USAR_FLUXO_INTERNO_SVO`) com `destino_interno: '/solicitacoes?aba=svo'`. | `GET /api/auth/me` retorna `pode_registrar_svo_interno: true` → exibe `OrientacaoFluxoInternoSvo` com botão para `/solicitacoes?aba=svo`, opção *Atualizar permissões* e opção de logout. | **`200`** independente de sessão (apenas pela credencial). |
| **`GESTOR_SVO` com associação ativa à unidade `SVO`** | **`403`** (`USAR_FLUXO_INTERNO_SVO`) com `destino_interno: '/solicitacoes?aba=svo'`. | `GET /api/auth/me` retorna `pode_registrar_svo_interno: true` → exibe `OrientacaoFluxoInternoSvo` (com revalidação sob demanda ou ao retomar foco/visibilidade). | **`200`** independente de sessão (apenas pela credencial). |
| **`GESTOR_SVO` sem associação à unidade `SVO` (ou associação revogada)** | **`201`** — sem permissão efetiva interna, atua como cidadão (`EXTERNA`, `registrante_id = null`). | `GET /api/auth/me` retorna `pode_registrar_svo_interno: false` → abre o formulário em **Modo cidadão** sem precisar sair da conta (com ação *Atualizar permissões* disponível). | **`200`** independente de sessão. |
| **`MOTORISTA_FROTA`, `MOTORISTA_SVO`, `INTEGRANTE_SVO`, `SOLICITANTE`, `GESTOR_FROTA`** | **`201`** — atua como cidadão (`EXTERNA`, `registrante_id = null`), **sem ampliar RBAC**. | `GET /api/auth/me` retorna `pode_registrar_svo_interno: false` → abre o formulário em **Modo cidadão** com atalho para `/inicio`. | **`200`** independente de sessão. |
| **Token inválido, expirado, adulterado ou `versao_sessao` revogada** | **`401`** explícito (não trata sessão inválida como anônimo nem como autorizado). | Em `publicoComSessaoOpcional`, limpa o token em memória e dispara `EVENTO_SESSAO_EXPIRADA` (somente se `revisao === revisaoSessao`), sem refresh nem retry anônimo. | **`200`** independente de sessão. |
| **Usuário desativado (`ativo = false`)** | **`403`** explícito com `codigo: 'USUARIO_INATIVO'`. | `http.ts` reconhece `403` + `USUARIO_INATIVO` (com guarda de revisão), limpa a sessão local e dispara `EVENTO_SESSAO_EXPIRADA`; não reenvia como anônimo. `403 USAR_FLUXO_INTERNO_SVO` preserva intacta a sessão válida. | **`200`** independente de sessão. |
| **Resposta incompatível em `GET /api/auth/me`** | N/A | Validação defensiva em runtime exige `id === usuario.id` e `typeof pode_registrar_svo_interno === 'boolean'`. Ausente, `null` ou tipo inválido entra em erro recuperável (*Tentar novamente* / *Voltar ao sistema*), sem assumir `false`. | **`200`** independente de sessão. |
| **Flag `PORTAL_SVO_ATIVO=false`** | **`404`** (`RECURSO_DESATIVADO`) antes de qualquer checagem de sessão. | Rota protegida por `RotaComRecurso recurso="portalSvo"` → `/404`. | Controlada por flag independente (`ACOMPANHAMENTO_EXTERNO_SVO_ATIVO`). |

---

## 2. Ciclo de Vida Multi-Aba, Revalidação e Garantias de Segurança

1. **Indicador opaco por geração (`fsph.auth.sessao-ativa`):**
   - Armazena apenas um identificador aleatório opaco (`g_<uuid>`, sem token, ID de usuário, e-mail, perfil ou PII). Nunca comprova autenticação nem permissão.
   - Gravado após `login()` e também após toda restauração bem-sucedida em `authApi.refresh` (em rotas protegidas ou em `/solicitar-svo`), garantindo cobertura inclusive para sessões iniciadas antes da implantação da `SCRUM-272`.
   - Visitantes genuinamente anônimos (sem indicador) e qualquer acesso a `/acompanhar` realizam **0 chamadas** a `POST /api/auth/refresh`.
2. **Separação entre limpeza local da aba e invalidação compartilhada:**
   - `limparSessaoLocalAba()` limpa exclusivamente o estado em memória da aba receptora, sem remover `fsph.auth.sessao-ativa`.
   - `invalidarIndicadorCompartilhado(geracaoAlvo)` só remove a chave se o valor atual em `localStorage` ainda pertencer àquela mesma geração.
   - `login()` publica `{ tipo: 'SESSAO_SUBSTITUIDA', geracao }` no `BroadcastChannel`: abas antigas limpam apenas sua memória local, mesmo quando recebem a mensagem de forma atrasada, preservando intacta a nova geração compartilhada.
   - `logout()` explícito remove apenas sua geração, vincula `fsph.auth.logout-pendente` àquela geração (impedindo que um `concluirLogout` offline atrasado derrube um login mais recente) e publica `{ tipo: 'LOGOUT', geracao }`.
   - `continuarComoAnonimo()` atua localmente na aba (`ignorarSessaoNestaAba = true` + limpeza de memória local), sem apagar o indicador de outra aba com sessão ativa.
   - **Limitações de ambiente:** quando o navegador bloqueia `localStorage`, o indicador opera apenas em memória da aba (sem persistência entre recarregamentos/novas abas, mantendo fallback seguro sem refresh em massa). Sem `BroadcastChannel`, eventos `storage` mantêm a sincronização quando o armazenamento está disponível.
3. **Revalidação controlada de capacidade SVO:**
   - A alteração de associação à unidade `SVO` não é detectada instantaneamente sem comunicação: `RotaPortalSvo` oferece o botão acessível **"Atualizar permissões"** (tanto em `OrientacaoFluxoInternoSvo` quanto na faixa **Modo cidadão**) e revalidação automática ao retomar foco/visibilidade (`visibilitychange` / `focus`) com intervalo mínimo de 15s (nunca para anônimos e sem polling contínuo).
   - Durante a revalidação de um formulário já montado em Modo cidadão (ou em falha transitória da revalidação), o `<Outlet />` permanece montado para não descartar dados digitados, mas bloqueado para envio (`inert` + `usePortalSvo().bloqueadoParaEnvio === true`). A autoridade final permanece sempre no backend em cada requisição.
4. **Cookies, CSRF e isolamento RBAC:**
   - `/api/solicitacoes-svo/externas/*` não lê cookies; `http.ts` usa `credentials: 'omit'` e `cache: 'no-store'` em `publico` e `publicoComSessaoOpcional`. Rotas com cookie (`/auth/*`) mantêm `verificarOrigem`. Protocolo + credencial públicos nunca concedem acesso interno.

---

## 3. Dependências de Integração (não entregues neste PR)
* **`SCRUM-265` (formulário `/solicitar-svo`):** `src/frontend/src/routes/index.tsx` ainda não registra `/solicitar-svo`. Na `SCRUM-265`, envolver a rota com `RotaComRecurso recurso="portalSvo"` → `PublicLayout` → `RotaPortalSvo`, consumir `usePortalSvo()` (`bloqueadoParaEnvio` e `revalidarPermissoes` ao receber `403 USAR_FLUXO_INTERNO_SVO`) e submeter com `publicoComSessaoOpcional: true`, preservando idempotência e sem retry anônimo automático.
* **`SCRUM-271` (proteção contra abuso):** entra na cadeia de `solicitacaoSvoExternaRoutes.ts` antes de operações dispendiosas.
* **`SCRUM-273` / `SCRUM-296`:** homologação integrada e autorização de ativação das feature flags (mantidas desligadas por padrão).
