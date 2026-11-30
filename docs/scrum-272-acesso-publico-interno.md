# SCRUM-272 · Política de Acesso Público e Interno no Portal SVO

Este documento registra a política de separação entre o **Portal Público SVO** (`/solicitar-svo` e `/acompanhar`) e o **fluxo interno autenticado** (`/solicitacoes?aba=svo` e `/api/solicitacoes-svo/*`), conforme as decisões `Q46` e `C05` da Fase 3.

---

## 1. Matriz de Comportamento por Sessão e Perfil

| Situação / Perfil | `POST /api/solicitacoes-svo/externas` (Backend) | `/solicitar-svo` (`RotaPortalSvo` no Frontend) | `/acompanhar` e `/externas/acompanhamento` |
| :--- | :--- | :--- | :--- |
| **Visitante anônimo (sem `Authorization`)** | **`201`** — grava `EXTERNA`, `registrante_id = null`. | Abre o formulário público direto (**0 chamadas** a `/auth/refresh`). | **`200`** com protocolo + credencial válidos. |
| **`ADMINISTRADOR`** | **`403`** (`USAR_FLUXO_INTERNO_SVO`) com `destino_interno: '/solicitacoes?aba=svo'`. | Exibe `OrientacaoFluxoInternoSvo` com botão para `/solicitacoes?aba=svo` e opção de logout. | **`200`** independente de sessão (apenas pela credencial). |
| **`GESTOR_SVO` com associação ativa à unidade `SVO`** | **`403`** (`USAR_FLUXO_INTERNO_SVO`) com `destino_interno: '/solicitacoes?aba=svo'`. | Exibe `OrientacaoFluxoInternoSvo` com botão para `/solicitacoes?aba=svo` e opção de logout. | **`200`** independente de sessão (apenas pela credencial). |
| **`GESTOR_SVO` sem associação à unidade `SVO`** | **`201`** — sem permissão efetiva interna, atua como cidadão (`EXTERNA`, `registrante_id = null`). | Exibe `OrientacaoFluxoInternoSvo` (permite sair da conta para usar como cidadão). | **`200`** independente de sessão. |
| **`MOTORISTA_FROTA`, `MOTORISTA_SVO`, `INTEGRANTE_SVO`, `SOLICITANTE`, `GESTOR_FROTA`** | **`201`** — atua como cidadão (`EXTERNA`, `registrante_id = null`), **sem ampliar RBAC**. | Abre o formulário público com faixa compacta *"Modo cidadão"* + atalho para `/inicio`. | **`200`** independente de sessão. |
| **Token inválido, expirado, adulterado ou `versao_sessao` revogada** | **`401`** explícito (não trata sessão inválida como anônimo nem como autorizado). | Se enviado via `publicoComSessaoOpcional`, limpa o token em memória e dispara `EVENTO_SESSAO_EXPIRADA` sem loop de `/auth/refresh`. | **`200`** independente de sessão. |
| **Usuário desativado (`ativo = false`)** | **`403`** explícito. | Sessão encerrada; não executa ação autenticada. | **`200`** independente de sessão. |
| **Flag `PORTAL_SVO_ATIVO=false`** | **`404`** (`RECURSO_DESATIVADO`) antes de qualquer checagem de sessão. | Rota protegida por `RotaComRecurso recurso="portalSvo"` → `/404`. | Controlada por flag independente (`ACOMPANHAMENTO_EXTERNO_SVO_ATIVO`). |

---

## 2. Garantias de Segurança, NAT e Isolamento

1. **Zero loop de refresh sob NAT hospitalar:** `AuthContext.tsx` identifica `/solicitar-svo` e `/acompanhar` via `rotasPublicas.ts` e **não** dispara `POST /api/auth/refresh` para visitantes anônimos.
2. **Cookies e CSRF:** Os endpoints de `/api/solicitacoes-svo/externas/*` não leem cookies de sessão (`refreshToken`). No frontend, `http.ts` envia `credentials: 'omit'` e `cache: 'no-store'` tanto em `publico: true` quanto em `publicoComSessaoOpcional: true`. As rotas que emitem/consomem cookies (`/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/senha`) mantêm `verificarOrigem`.
3. **Sem ampliação de RBAC:** Possuir protocolo e credencial de acompanhamento externo **nunca** autoriza acesso a `GET /api/solicitacoes-svo`, `GET /api/solicitacoes-svo/:id` ou ações de triagem.
4. **Fonte de verdade no servidor:** `verificarAcessoPortalSvo` consulta sempre o usuário vigente no banco (`authService.usuarioDoToken`) e a associação ativa à unidade `SVO` (`unidadeModel.estaAssociadoPorNome`), ignorando qualquer perfil enviado pelo cliente.

---

## 3. Pontos de Integração com `SCRUM-265`
* Envolver a rota `/solicitar-svo` (dentro de `RotaComRecurso recurso="portalSvo"` + `PublicLayout`) com `<RotaPortalSvo />` exportado de `src/frontend/src/routes/guards.tsx`.
* No envio do formulário (`POST /api/solicitacoes-svo/externas`), utilizar `request('POST', '/solicitacoes-svo/externas', { ..., publicoComSessaoOpcional: true })` para que o servidor valide a regra `C05` caso exista sessão ativa na aba, sem cookies nem loop de refresh.
