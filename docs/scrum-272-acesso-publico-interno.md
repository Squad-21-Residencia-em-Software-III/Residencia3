# SCRUM-272 · Política de Acesso Público e Interno no Portal SVO

Este documento registra a política de separação entre o **Portal Público SVO** (`/solicitar-svo` e `/acompanhar`) e o **fluxo interno autenticado** (`/solicitacoes?aba=svo` e `/api/solicitacoes-svo/*`), conforme as decisões `Q46` e `C05` da Fase 3.

---

## 1. Matriz de Comportamento por Sessão e Perfil

| Situação / Perfil | `POST /api/solicitacoes-svo/externas` (Backend) | `/solicitar-svo` (`RotaPortalSvo` no Frontend) | `/acompanhar` e `/externas/acompanhamento` |
| :--- | :--- | :--- | :--- |
| **Visitante genuinamente anônimo (sem `Authorization` e sem sessão conhecida)** | **`201`** — grava `EXTERNA`, `registrante_id = null`. | Abre o formulário público direto (**0 chamadas** a `/auth/refresh` e **0 chamadas** a `/auth/me`). | **`200`** com protocolo + credencial válidos (**0 chamadas** a `/auth/refresh`). |
| **Sessão previamente iniciada (F5 / nova aba em `/solicitar-svo`)** | Recebe o `Bearer` restaurado e aplica a regra de perfil abaixo. | Executa verificação única controlada via `/auth/refresh` (bloqueando envio enquanto resolve) e consulta `GET /api/auth/me`. Em falha, exige decisão explícita (*Entrar novamente* / *Tentar novamente* / *Continuar como cidadão*). | **`200`** independente de sessão (**0 chamadas** a `/auth/refresh`). |
| **`ADMINISTRADOR`** | **`403`** (`USAR_FLUXO_INTERNO_SVO`) com `destino_interno: '/solicitacoes?aba=svo'`. | `GET /api/auth/me` retorna `pode_registrar_svo_interno: true` → exibe `OrientacaoFluxoInternoSvo` com botão para `/solicitacoes?aba=svo` e opção de logout. | **`200`** independente de sessão (apenas pela credencial). |
| **`GESTOR_SVO` com associação ativa à unidade `SVO`** | **`403`** (`USAR_FLUXO_INTERNO_SVO`) com `destino_interno: '/solicitacoes?aba=svo'`. | `GET /api/auth/me` retorna `pode_registrar_svo_interno: true` → exibe `OrientacaoFluxoInternoSvo` com botão para `/solicitacoes?aba=svo` e opção de logout. | **`200`** independente de sessão (apenas pela credencial). |
| **`GESTOR_SVO` sem associação à unidade `SVO` (ou associação revogada)** | **`201`** — sem permissão efetiva interna, atua como cidadão (`EXTERNA`, `registrante_id = null`). | `GET /api/auth/me` retorna `pode_registrar_svo_interno: false` → abre o formulário em **Modo cidadão** sem precisar sair da conta. | **`200`** independente de sessão. |
| **`MOTORISTA_FROTA`, `MOTORISTA_SVO`, `INTEGRANTE_SVO`, `SOLICITANTE`, `GESTOR_FROTA`** | **`201`** — atua como cidadão (`EXTERNA`, `registrante_id = null`), **sem ampliar RBAC**. | `GET /api/auth/me` retorna `pode_registrar_svo_interno: false` → abre o formulário em **Modo cidadão** com atalho para `/inicio`. | **`200`** independente de sessão. |
| **Token inválido, expirado, adulterado ou `versao_sessao` revogada** | **`401`** explícito (não trata sessão inválida como anônimo nem como autorizado). | Em `publicoComSessaoOpcional`, limpa o token em memória e dispara `EVENTO_SESSAO_EXPIRADA` (somente se `revisao === revisaoSessao`), sem refresh nem retry anônimo. | **`200`** independente de sessão. |
| **Usuário desativado (`ativo = false`)** | **`403`** explícito com `codigo: 'USUARIO_INATIVO'`. | `http.ts` reconhece `403` + `USUARIO_INATIVO` (com guarda de revisão), limpa a sessão local e dispara `EVENTO_SESSAO_EXPIRADA`; não reenvia como anônimo. `403 USAR_FLUXO_INTERNO_SVO` preserva intacta a sessão válida. | **`200`** independente de sessão. |
| **Flag `PORTAL_SVO_ATIVO=false`** | **`404`** (`RECURSO_DESATIVADO`) antes de qualquer checagem de sessão. | Rota protegida por `RotaComRecurso recurso="portalSvo"` → `/404`. | Controlada por flag independente (`ACOMPANHAMENTO_EXTERNO_SVO_ATIVO`). |

---

## 2. Garantias de Segurança, NAT e Isolamento

1. **Zero loop de refresh sob NAT hospitalar:** `AuthContext.tsx` utiliza um indicador **não sensível** (`fsph.auth.sessao-ativa = '1'`, nunca token, PII ou autorização) apenas para distinguir sessões previamente iniciadas neste navegador em `/solicitar-svo`. Visitantes genuinamente anônimos e qualquer acesso a `/acompanhar` realizam **0 chamadas** a `POST /api/auth/refresh`.
2. **Cookies e CSRF:** Os endpoints de `/api/solicitacoes-svo/externas/*` não leem cookies de sessão (`refreshToken`). No frontend, `http.ts` envia `credentials: 'omit'` e `cache: 'no-store'` tanto em `publico: true` quanto em `publicoComSessaoOpcional: true`. As rotas que emitem/consomem cookies (`/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/senha`) mantêm `verificarOrigem`.
3. **Sem ampliação de RBAC:** Possuir protocolo e credencial de acompanhamento externo **nunca** autoriza acesso a `GET /api/solicitacoes-svo`, `GET /api/solicitacoes-svo/:id` ou ações de triagem.
4. **Fonte única de verdade no servidor:** tanto `verificarAcessoPortalSvo` quanto `GET /api/auth/me` (`pode_registrar_svo_interno`) compartilham `possuiPermissaoInternaSvo`, consultando sempre o usuário vigente no banco (`authService.usuarioDoToken`) e a associação ativa à unidade `SVO` (`unidadeModel.estaAssociadoPorNome`). A guarda do frontend é orientação de interface; o servidor permanece a autoridade final.
5. **Proteção contra corridas e troca de conta:** `http.ts` verifica `revisao === revisaoSessao`, `AuthContext.tsx` verifica `geracaoAuth` e `RotaPortalSvo` usa `AbortController` + chave `usuario.id:versaoSessao`, impedindo que respostas atrasadas de uma conta anterior afetem a sessão atual.

---

## 3. Dependências de Integração (não entregues neste PR)
* **`SCRUM-265` (formulário `/solicitar-svo`):** `src/frontend/src/routes/index.tsx` ainda não registra `/solicitar-svo`. Quando a `SCRUM-265` entrar, deve envolver a rota com `RotaComRecurso recurso="portalSvo"` → `PublicLayout` → `RotaPortalSvo` e enviar `POST /api/solicitacoes-svo/externas` com `publicoComSessaoOpcional: true`, preservando idempotência e tratamento do `403 USAR_FLUXO_INTERNO_SVO`.
* **`SCRUM-271` (proteção contra abuso):** entra na cadeia de `solicitacaoSvoExternaRoutes.ts` antes de operações dispendiosas, sem duplicação neste PR.
* **`SCRUM-273` / `SCRUM-296`:** homologação integrada e autorização de ativação das feature flags (mantidas desligadas por padrão).
