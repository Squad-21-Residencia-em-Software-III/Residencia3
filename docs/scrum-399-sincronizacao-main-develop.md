# SCRUM-399 · Sincronização entre `main` e `develop` e Preparação da Release

Conferência atualizada em **06/12/2026 às 21h08 (horário de Brasília)** para a [SCRUM-399](https://squad21.atlassian.net/browse/SCRUM-399).

> [!IMPORTANT]
> Este documento trata exclusivamente da **preparação da release**, inventário de entregas integradas, auditoria de migrations, configurações e estratégia de implantação. Ele **não** equivale à implementação funcional de outras tarefas, aprovação independente do QA, implantação em produção nem homologação institucional (consolidada no PR `#326` — [SCRUM-262](https://squad21.atlassian.net/browse/SCRUM-262)).

---

## 1. Situação atual das branches (`main` × `develop`)

| Item | Valor verificado |
| --- | --- |
| `origin/main` | `2cf9841134737744b458d9ab85ddc82c0ac5ab53` (merge PR `#298`, `develop → main`, 03/12/2026) |
| `origin/develop` | `b684766670b1aa25001cd61062e800681f27754f` (merge PR `#317` / SCRUM-326, 06/12/2026) |
| Ancestral comum (`merge-base`) | `d3fe36c9b421d1bb9efb7fb5edabf83bd3742952` |
| Comparação bidirecional (`main...develop`) | **1** commit exclusivo na `main` · **124** commits exclusivos na `develop` |
| Árvore de arquivos (`main^{tree}` vs `merge-base^{tree}`) | Idênticas (`feb47bb8a27acad1f63d9905bde9f6c175a1b511`) |
| `git diff --name-only origin/develop...origin/main` e `git diff --name-only d3fe36c9...origin/main` | **Vazio** (0 arquivos exclusivos da `main` em relação ao `merge-base`) |
| `git diff --stat origin/main..origin/develop` | **257 arquivos** alterados (`+20.217` / `−1.871` linhas), em **23 PRs** mesclados |

**Conclusão operacional:** O único commit exclusivo de `origin/main` (`2cf98411`) é o próprio commit de merge da release anterior (`#298`), cujo conteúdo de arquivos é idêntico ao ancestral comum `d3fe36c9` já presente na `develop`. **Não existe nenhuma alteração funcional ou de código exclusiva da `main` a ser reintegrada.** A divergência de 1 commit desaparece naturalmente no próximo PR `develop → main`, sem merge reverso, `force-push`, `rebase` destrutivo ou bypass de proteção.

---

## 2. Inventário atualizado das entregas integradas na `develop`

PRs efetivamente mesclados na `origin/develop` após a release `#298` (`d3fe36c9` → `b6847666`):

| PR | SCRUM | SHA de merge | Entrega verificada | Situação |
| --- | --- | --- | --- | --- |
| `#296` | — | `83c1464b` | `chore(deps): bump terser from 5.51.2 to 5.51.4 in /src/frontend` | Integrado na `develop` |
| `#299` | — | `b4edd929` | Libera feature flags funcionais por padrão e remove aliases legados `FASE3_*` / `VITE_FASE3_*` | Integrado na `develop` |
| `#300` | SCRUM-401 | `ccdfae93` | Bloqueia início de manutenção quando há viagem ou coleta ativa | Integrado na `develop` |
| `#301` | — | `3d3924f2` | Ordenação por coluna na tabela de solicitações | Integrado na `develop` |
| `#302` | — | `d2242f87` | Ordenação por coluna na tabela de viagens | Integrado na `develop` |
| `#303` | SCRUM-411 | `7bc239f2` | Aceita CPF ou CNPJ no portal externo SVO e expõe detalhes protegidos na triagem (com migration) | Integrado na `develop` |
| `#305` | SCRUM-405 | `cc1d9b1f` | Protege alterações estruturais de veículos com compromissos ativos | Integrado na `develop` |
| `#306` | SCRUM-317 | `f5dc8b7c` | Exclusão lógica auditada de solicitações ADM e SVO internas (com migration) | Integrado na `develop` |
| `#308` | SCRUM-324 | `f2d66129` | Proteção contra fechamento acidental de modais e painéis laterais ao clicar no fundo | Integrado na `develop` |
| `#309` | SCRUM-325 | `101c6624` | Remoção de botões duplicados em rodapé de modais | Integrado na `develop` |
| `#310` | SCRUM-318 | `f10f06f3` | Exibe solicitações aprovadas aguardando agendamento na Central/Início | Integrado na `develop` |
| `#311` | SCRUM-408 | `a5b7da26` | Remoção segura de usuários preservando vínculos, integridade operacional e auditoria (2 migrations) | Integrado na `develop` |
| `#312` | SCRUM-400 | `290bb4f2` | Indicadores da Central de Operações no escopo de cada perfil | Integrado na `develop` |
| `#313` | SCRUM-403 | `2145459e` | Alertas de vencimento de documentos no escopo da frota e com total completo | Integrado na `develop` |
| `#314` | SCRUM-321 | `2b19f87f` | Autoaprovação de solicitações dentro da competência administrativa do gestor | Integrado na `develop` |
| `#315` | SCRUM-314 | `d19d1bc7` | Regularização de motoristas sem CNH na listagem | Integrado na `develop` |
| `#316` | SCRUM-316 | `98d3f28e` | Alteração de categoria da CNH sem combinação recusada | Integrado na `develop` |
| `#317` | SCRUM-326 | `b6847666` | Cadastro e listagem de usuários e alinhamento do menu com a matriz de acesso | Integrado na `develop` |
| `#318` | SCRUM-315 | `a2c5f207` | Ação de cancelar viagem sempre visível na tabela | Integrado na `develop` |
| `#319` | SCRUM-406 | `2410662a` | Autorização transacional e serialização de abastecimentos do mesmo veículo | Integrado na `develop` |
| `#322` | SCRUM-404 | `fd3abff8` | Históricos de abastecimentos e manutenções completos, com filtros e paginação no servidor | Integrado na `develop` |
| `#323` | SCRUM-402 | `629cc66a` | Cadastro, consulta e renovação de documentos de veículos | Integrado na `develop` |
| `#324` | SCRUM-407 | `d63873f0` | Inativação e reativação de veículos com motivo, pendências e auditoria (com migration) | Integrado na `develop` |

---

## 3. Dependências ainda em desenvolvimento (PRs abertos na `develop`)

Nenhum dos PRs abertos abaixo integra a `develop` até o momento (mesmo os que possuem CI verde) e **não** devem ser assumidos na release até merge efetivo e aprovação do QA:

| PR | SCRUM | Branch | Head SHA | Mergeabilidade | Situação e impacto na release |
| --- | --- | --- | --- | --- | --- |
| `#304` | SCRUM-414 / 416–420 | `feat/scrum-414-rbac-dinamico` | `95cff7df` | `MERGEABLE` | **Atenção crítica:** RBAC dinâmico (banco, autorização, sessões, classes de usuários e UI). CI do backend em execução no último push. **Não publicar versão intermediária incompatível nem declarar incluído até integração e aprovação integral.** |
| `#307` | SCRUM-322 | `feat/scrum-322-recuperacao-acesso-svo-externo` | `00c8ef7c` | `CONFLICTING` | Recuperação assistida de acesso externo SVO; requer resolução de conflitos com a `develop` antes de merge. |
| `#320` | SCRUM-327 | `fix/scrum-327-tabelas-quebra` | `cce24b2a` | `MERGEABLE` | Correções visuais e responsividade desktop. |
| `#321` | SCRUM-398 | `fix/scrum-398-ticket-pdf` | `c3b76675` | `MERGEABLE` | Ficha individual da viagem em PDF. |
| `#325` | SCRUM-399 | `docs/scrum-399-sincronizacao-main-develop` | — | `MERGEABLE` | Este PR documental de preparação da release. |
| `#326` | SCRUM-262 | `docs/scrum-262-homologacao-fase3` | `f0dddb1c` | `MERGEABLE` | Documentação de homologação consolidada da Fase 3. |

---

## 4. Migrations e coordenação com a frente DB (Gabriel Arruda)

### 4.1 Classificação do estado das migrations

| Categoria | Quantidade / Detalhamento |
| --- | --- |
| **1. Existentes no código (`src/backend/database/migrations/`)** | **65 arquivos** (de `20261014000001_create_initial_schema.js` até `20261206190000_scrum_407_veiculo_inativo.js`). |
| **2. Adicionadas desde a última release (`2cf98411`)** | **5 arquivos** (listados na tabela abaixo). |
| **3. Validadas em PostgreSQL descartável (CI)** | **Todas as 65 migrations**, validadas na CI do HEAD da `develop` (`b6847666`) com provisionamento de role restrita (`frotas_app_*`). |
| **4. Comprovadamente aplicadas no Neon** | **Não verificado** (sem acesso ao banco Neon compartilhado nesta tarefa). |
| **5. Situação no Neon ainda não verificada** | As **5 migrations** adicionadas desde `2cf98411` — não se pode assumir pendência nem aplicação prévia sem `migrate:status` no Neon. |
| **6. Exigem aplicação antes da publicação** | Dentre as 5 migrations abaixo, todas as que ainda não constarem em `knex_migrations` no Neon (além de eventuais migrations de `#307` ou `#304` caso venham a ser mescladas antes do corte da release). |

### 4.2 Inventário das 5 migrations adicionadas desde `2cf98411` (em ordem de aplicação)

| Ordem | Arquivo | SCRUM | Alterações, locks, grants e reversão |
| --- | --- | --- | --- |
| 1 | `20261206000000_scrum_411_cnpj_portal_svo.js` | SCRUM-411 | `LOCK TABLE solicitacoes_svo, solicitacoes_svo_dados_externos, solicitacoes_svo_credenciais_externas IN ACCESS EXCLUSIVE MODE`. Adiciona `cnpj_solicitante`, atualiza `chk_svo_externa_ciclo_pessoal`, recria `retencao_fase3.aplicar_base` e reaplica grants mínimos para `POSTGRES_APP_USER` (exige a variável definida fora de banco descartável local). |
| 2 | `20261206120000_scrum_317_exclusao_logica_solicitacoes.js` | SCRUM-317 | `LOCK TABLE solicitacoes_viagem, solicitacoes_svo, viagens_frota, ordens_svo IN ACCESS EXCLUSIVE MODE`. Adiciona colunas `excluida_em`, `excluida_por`, `motivo_exclusao`, índices parciais e trigger `proteger_exclusao_logica_solicitacoes`. **Rollback bloqueado** se houver solicitações excluídas logicamente. |
| 3 | `20261206160000_scrum_408_remocao_segura_usuarios.js` | SCRUM-408 | `LOCK TABLE usuarios IN ACCESS EXCLUSIVE MODE`. Adiciona `removido_em`, `removido_por`, `motivo_remocao`, `email_removido_sha256`, índices e trigger `proteger_usuario_removido`. **Rollback bloqueado** se houver usuários arquivados definitivamente. |
| 4 | `20261206170000_scrum_408_integridade_operacional.js` | SCRUM-408 | Cria tabela `trava_administradores_ativos` (com RLS e `REVOKE ALL FROM PUBLIC`) e triggers `SECURITY DEFINER` de proteção do último administrador e novos vínculos. |
| 5 | `20261206190000_scrum_407_veiculo_inativo.js` | SCRUM-407 | Amplia `chk_veiculos_status` para aceitar `'INATIVO'`. Não altera dados existentes. **Rollback bloqueado** se existir veículo com status `'INATIVO'`. |

### 4.3 Procedimento de implantação para Gabriel Arruda (Neon)

Executar no diretório **`src/backend/`**, com as credenciais autorizadas da frente DB (`POSTGRES_MIGRATION_USER`, `POSTGRES_MIGRATION_PASSWORD`, `POSTGRES_APP_USER`, `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB` e `POSTGRES_SSL=true`):

1. **Confirmação do SHA candidato:** confirmar com a liderança o SHA exato da `develop` aprovado para release antes de iniciar.
2. **Ponto de recuperação:** criar snapshot/branch de recuperação no Neon antes de qualquer DDL.
3. **Verificação do estado atual:** executar `npm run migrate:status` para identificar quais das 5 migrations (ou novas, se `#307`/`#304` entrarem) já foram aplicadas e quais faltam.
4. **Validação de compatibilidade:** conferir que `POSTGRES_APP_USER` está definido no ambiente de execução (obrigatório na migration `20261206000000`) e que não há locks longos concorrentes.
5. **Aplicação controlada:** executar `npm run migrate` somente para as migrations pendentes.
6. **Privilégios mínimos:** executar `npm run db:provisionar-app-user` (garante `SELECT, INSERT, UPDATE, DELETE` e permissões mínimas na role da aplicação sem conceder DDL ou bypass de RLS).
7. **Validação pós-migration:** confirmar `npm run migrate:status` sem pendências e integridade básica de leitura com a role restrita.
8. **Recuperação em caso de falha:** nenhuma restauração de snapshot pode descartar gravações legítimas posteriores ao ponto de recuperação. Qualquer decisão de restauração exige avaliação prévia de compatibilidade, impacto, preservação dos dados gravados após o snapshot e autorização expressa da frente DB. Havendo gravações posteriores ou uso das estruturas novas (SCRUM-317, 408 ou 407), **não executar rollback destrutivo nem restauração que perca dados** — preferir **roll-forward** com correção aditiva.

---

## 5. Configurações efetivas e matriz Render / Vercel

### 5.1 Achados de configuração no código atual

- Aliases legados `FASE3_*` e `VITE_FASE3_*` foram **removidos** no PR `#299` e não devem ser reintroduzidos.
- Em `src/backend/src/config/recursosOperacionais.ts` e `src/frontend/src/config/recursosBackend.ts`, os recursos funcionais aprovados iniciam **`true` por padrão** (com kill switch explícito `false`). Controles sensíveis/destrutivos (`EMERGENCIA_GPS_ATIVA` + `EMERGENCIA_GPS_AUTORIZADA`, `VITE_EMERGENCIA_GPS_ATIVA` e as três chaves `RETENCAO_*`) permanecem **`false` por padrão**.
- O proxy em `src/frontend/vercel.json` encaminha `^(/api(?:/.*)?)$` para `https://fsph-api.onrender.com$1`, injetando `x-proxy-secret` a partir de `PROXY_SECRET`.
- A recuperação assistida de acesso externo SVO (`SCRUM-322`, PR `#307`) **ainda não integra a `develop`**; suas variáveis eventuais não compõem esta release candidata.

### 5.2 Matriz objetiva de configuração (Render × Vercel)

| Recurso | Variável efetiva | Ambiente | Padrão no código | Comportamento esperado | Dependências | Estado verificado | Ação necessária | Responsável |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| URL da API | `VITE_API_URL` | Vercel (build) | `/api` | Usa rewrite same-origin `/api` no Vercel | `vercel.json` apontando para Render | **Não executado** (sem acesso ao painel Vercel) | Confirmar ausência ou URL válida | DevOps / Liderança |
| Proxy e IP real | `PROXY_SECRET`, `TRUST_PROXY` | Vercel + Render | `PROXY_SECRET` opcional; `TRUST_PROXY` obrigatório em prod | Valida borda Vercel→Render e IP real para rate limit | Mesmo valor em Vercel e Render (`TRUST_PROXY=1` no Render) | **Não executado** | Conferir presença no painel sem expor valores | DevOps / Liderança |
| CORS e cookies | `CORS_ORIGIN`, `COOKIE_SECURE` | Render (runtime) | `CORS_ORIGIN=[]` em prod; `COOKIE_SECURE=true` em prod | Same-origin via proxy dispensa CORS; se acesso direto, exigir HTTPS | Domínio oficial HTTPS se definido | **Não executado** | Confirmar compatibilidade com origem oficial | DevOps / Liderança |
| Sessão JWT | `JWT_SECRET`, `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` | Render (runtime) | `JWT_SECRET` obrigatório (≥32 chars); `2h` / `12h` | Assinatura HS256 e renovação por cookie `HttpOnly` | Segredo forte distinto de exemplos | **Não executado** | Manter segredo rotacionado/válido no Render | DevOps |
| Mapas e múltiplas paradas | `MAPAS_INTERNOS_ATIVOS`, `MAPAS_SVO_ATIVOS`, `MULTIPLAS_PARADAS_ATIVAS` (+ `VITE_*`) | Render + Vercel (build) | `true` | Mapas e roteiros multi-parada ativos | `MAPAS_CACHE_ENTRADAS=750`; CSP liberando `tiles.openfreemap.org` | **Não executado** nos painéis | Remover eventuais `FASE3_*` residuais; não travar em `false` | DevOps |
| GPS obrigatório e captura | `GPS_OBRIGATORIO_ATIVO`, `CAPTURA_PERIODICA_GPS_ATIVA` (+ `VITE_*`) | Render + Vercel (build) | `true` | Exige checkpoints e captura em lote (`30s`, `50m`, `120s`) | `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS` explícita para visualizador | **Não executado** nos painéis | Confirmar política vigente (DEV 7) e continuidade | DevOps / Liderança |
| Confirmação automática | `CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA`, `PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS` (+ `VITE_*`) | Render + Vercel (build) | `true` | Confirma chegada automática (`30000ms`, `50m`) | Depende de `multiplasParadas` e `capturaPeriodica` | **Não executado** nos painéis | Confirmar se parâmetros padrão atendem à operação | DevOps / Liderança |
| Portal e acompanhamento SVO | `PORTAL_SVO_ATIVO`, `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO`, `CREDENCIAL_EXTERNA_SVO_SECRET`, `AVISO_PRIVACIDADE_SVO_VERSOES` (+ `VITE_AVISO_PRIVACIDADE_SVO_VERSAO`) | Render + Vercel (build) | Flags `true`; segredo/versões obrigatórios em prod | Habilita abertura pública e acompanhamento por protocolo | `CREDENCIAL_EXTERNA_SVO_SECRET` dedicado (≠ `JWT_SECRET`); `AVISO_PRIVACIDADE_SVO_VERSOES` compatível com `2026-11-v1` | **Não executado** nos painéis | Verificar presença obrigatória no Render antes do deploy | DevOps / Liderança |
| Escrita e conferência CNH | `MOTORISTAS_ESCRITA_ATIVA`, `CONFERENCIA_CNH_ATIVA` (+ `VITE_*`) | Render + Vercel (build) | `true` | Cadastro, edição e conferência manual de CNH | Migrations SCRUM-308/310 no Neon | **Não executado** nos painéis | Garantir alinhamento FE/BE | DevOps |
| Web Push | `NOTIFICACOES_ATIVAS`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` + `VITE_WEB_PUSH_ATIVO` | Render + Vercel (build) | `true` (UI/SW); entrega exige `VAPID_*` | Avisos na central e envio push no navegador | Par ECDSA válido + `mailto:` ou `https://` | `/api/notificacoes/vapid-public-key` respondeu `401` (rota protegida ativa) | Conferir presença de `VAPID_*` no Render; se ausente, desligar `VITE_WEB_PUSH_ATIVO` | DevOps |
| Fila offline e PWA | `VITE_FILA_OFFLINE_ATIVA` | Vercel (build) | `true` | Fila IndexedDB e Service Worker (`sw.js` `must-revalidate`) | HTTPS e sessão válida | **Não executado** nos painéis | Manter `true` no build da Vercel | DevOps |
| Emergência GPS e retenção | `EMERGENCIA_GPS_ATIVA`, `EMERGENCIA_GPS_AUTORIZADA`, `RETENCAO_*` (+ `VITE_EMERGENCIA_GPS_ATIVA`) | Render + Vercel | `false` | Desligados por segurança até autorização formal | Autorização institucional + role de retenção | **Não executado** nos painéis | **Manter `false`**; não habilitar sem autorização | Liderança / DB |

> **Nota:** Qualquer alteração em variáveis `VITE_*` na Vercel exige **novo build** para refletir no bundle do frontend.

---

## 6. Estado da CI e análise de instabilidades conhecidas

| Referência | SHA | Run | Resultado | Observação |
| --- | --- | --- | --- | --- |
| HEAD atual da `develop` (merge `#317`) | `b684766670b1aa25001cd61062e800681f27754f` | [47718959733](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47718959733) | **Passou** (`Verificar Frontend` e `Verificar Backend`) | Executou todas as suítes, incluindo PostgreSQL descartável com role restrita. |
| Merge histórico `#306` (SCRUM-317) | `f5dc8b7c8da0393b3389837f337223222ed12d27` | [47697527221](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47697527221) | **Tentativa 1 falhou / Tentativa 2 (rerun) passou** | Histórico de instabilidades em `exclusaoLogicaSolicitacoesPostgres.test.ts` (SCRUM-317) inclui: (a) contagem de badge `2` em vez de `1` (linha 735, tentativa 1 de `f5dc8b7`), enquanto `2aa6851` (mesmo tree) e o rerun passaram; e (b) falha de concorrência entre exclusão lógica e atualização de solicitação observada em execuções anteriores da CI. |

**Classificação técnica da instabilidade em `exclusaoLogicaSolicitacoesPostgres.test.ts`:**
- **Origem:** Herdada da `develop` (PR `#306` / SCRUM-317); **não** introduzida pelo PR `#325`.
- **Natureza:** **Instabilidade reproduzida com causa raiz ainda não determinada definitivamente** (execuções distintas sobre o mesmo tree produzem resultados diferentes, o que não descarta condição de corrida ou vazamento de estado assíncrono em notificações/badge).
- **Diretriz:** Reruns verdes não substituem investigação. A responsável pela SCRUM-317 deve investigar a causa raiz para estabilização definitiva, e qualquer nova falha bloqueia a publicação de release.

---

## 7. Compatibilidade entre frontend, backend, banco e estratégia de implantação

1. **Riscos de incompatibilidade em deploys assíncronos:**
   - **Frontend novo antes do backend novo:** chamadas às novas rotas (`SCRUM-402` documentos, `SCRUM-407` situação de veículo, `SCRUM-317` exclusão lógica, `SCRUM-404` paginação) retornam `404` até o Render concluir o deploy.
   - **Backend novo antes das migrations no Neon:** consultas ou inserções que referenciem `cnpj_solicitante`, `excluida_em`, `removido_em`, `trava_administradores_ativos` ou status `'INATIVO'` causam erro `500` por incompatibilidade de schema.
   - **PWA / Service Worker / Fila offline:** `vercel.json` configura `Cache-Control: public, max-age=0, must-revalidate` para `sw.js` e `registerSW.js`, mas clientes com aba aberta podem manter assets em memória até recarregamento e operações antigas na fila IndexedDB precisam permanecer compatíveis com os endpoints vigentes.
   - **RBAC dinâmico (futuro PR `#304`):** quando integrado, alterará estrutura de classes, sessões e permissões. Versões anteriores de backend/frontend **não** serão compatíveis com as novas tabelas/classes — exigirá **roll-forward** em vez de rollback simples.
2. **Sequência segura de implantação e controle dos deploys automáticos da `main`:**
   - Como o merge `develop → main` aciona automaticamente os deploys do **Render** (backend) e da **Vercel** (frontend) em paralelo, a ordem **Neon → Render → Vercel** deve ser garantida por controles explícitos de publicação:
   1. Congelar SHA candidato na `develop` com CI verde e aprovação do QA.
   2. **Neon (Gabriel Arruda, antes do merge na `main`):** executar snapshot, `npm run migrate:status`, `npm run migrate` (se houver pendentes) e `npm run db:provisionar-app-user` em `src/backend/`. **Não abrir ou mesclar `develop → main` antes da confirmação da frente DB.**
   3. **Merge `develop → main` + Render (Backend):** após o merge, acompanhar o deploy automático do Render e confirmar `200 OK` em `GET /api/status`.
   4. **Vercel (Frontend):** como a Vercel também inicia o build no push da `main` e costuma concluir antes do Render, utilizar promoção controlada na Vercel (ou aguardar o Render concluir caso o build ainda esteja em curso; se a Vercel publicar antes e houver janela transitória, verificar se o backend já está no ar antes de liberar o tráfego/validação).
   5. **Validação pós-publicação** conforme checklist da Seção 9.
3. **Estratégia de recuperação (Rollback × Roll-forward):**
   - Para o escopo atual (sem `#304`), as 5 migrations são aditivas ou ampliam `CHECK`. Se não houver gravações novas nem incompatibilidade, redeploy do SHA anterior (`2cf98411`) no Render e Vercel é possível.
   - **Proibição de perda de dados:** nenhuma restauração de snapshot no Neon pode descartar gravações legítimas posteriores ao ponto de recuperação. Qualquer restauração exige avaliação prévia de compatibilidade, impacto, preservação dos dados e autorização expressa da frente DB.
   - Havendo gravações legítimas posteriores ao snapshot ou uso de estruturas novas sob SCRUM-317, 408 ou 407 (cujos `down` são bloqueados), **preferir roll-forward** (correção aditiva / hotfix). Após eventual entrada do RBAC dinâmico (`#304`), roll-forward é obrigatório.

---

## 8. Validação não destrutiva da versão atualmente publicada

Verificações exclusivamente de leitura realizadas em **06/12/2026 por volta das 21h07 (BRT)** contra o ambiente atualmente publicado (**versão vigente anterior à release candidata**):

| Verificação | Resultado observado | Observação e limitação |
| --- | --- | --- |
| `GET https://fsph-api.onrender.com/api/status` | **200 OK** (`{"status":"API funcionando perfeitamente!","banco_conectado":true,"horario_banco":"2026-12-07T00:07:48.136Z"}`) | Primeira tentativa excedeu 15s (cold start do Render); segunda tentativa respondeu 200. Endpoint não expõe o SHA publicado. |
| `GET https://fsph-web.vercel.app/` | **200 OK** (`969 bytes`) | Página inicial da SPA disponível. |
| `GET https://fsph-web.vercel.app/api/status` | **200 OK** (`109 bytes`) | Proxy `/api` da Vercel comunicando com o Render e banco conectado. |
| `GET https://fsph-web.vercel.app/api/notificacoes/vapid-public-key` | **401 Não Autorizado** | Rota protegida recusando acesso anônimo conforme esperado. |
| SHA publicado no Render/Vercel e variáveis efetivas | **Não executado** | Sem acesso aos painéis Render, Vercel e Neon; `/api/status` não informa SHA. |
| Fluxos autenticados, escrita e smoke em produção | **Não executado** | Proibido criar registros reais ou executar testes destrutivos em produção; sem contas de teste dedicadas. |

> **Ressalva:** A saúde da versão atualmente publicada **não comprova** o funcionamento da futura release candidata (`develop` `b6847666` ou posterior).

---

## 9. Checklist definitivo da publicação

### Antes da publicação
- [ ] **1.** Integração de todos os PRs definidos pela liderança para a release (definir escopo quanto a `#320`, `#321`, `#307` e `#304`).
- [ ] **2.** Aprovação independente do QA (alinhada à consolidação da `SCRUM-262` / PR `#326`).
- [ ] **3.** CI verde no SHA candidato definitivo na `develop` (sem reruns mascarando falhas recorrentes).
- [ ] **4.** Confirmação de migrations e compatibilidade do schema no Neon por **Gabriel Arruda** (snapshot + `npm run migrate:status` + `npm run migrate` + `npm run db:provisionar-app-user` em `src/backend/`).
- [ ] **5.** Conferência de variáveis e dependências no Render e na Vercel conforme a Seção 5 (sem expor segredos).
- [ ] **6.** Validação da estratégia de rollback ou roll-forward conforme o escopo final (obrigatório roll-forward se `#304` entrar).
- [ ] **7.** Revisão do PR `develop → main` (sem `force-push` nem bypass de proteção).
- [ ] **8.** Autorização explícita da liderança para merge e publicação.

### Após a publicação
- [ ] **1.** Identificação do SHA efetivamente publicado no Render.
- [ ] **2.** Identificação do SHA efetivamente publicado no Vercel.
- [ ] **3.** Health check (`GET /api/status` via Vercel) e comunicação frontend ↔ API.
- [ ] **4.** Login e autorização dos 7 perfis (e classes dinâmicas, se `#304` integrar a release).
- [ ] **5.** Smoke tests não destrutivos dos recursos aprovados (mapas, GPS, portal SVO, CNH, documentos, inativação, históricos).
- [ ] **6.** Verificação de acessos permitidos e negados (isolamento ADM × SVO, ex.: Gestor de Frota em recurso SVO = `403`).
- [ ] **7.** Verificação de compatibilidade da PWA, Service Worker e fila offline.
- [ ] **8.** Registro de evidências na [SCRUM-262](https://squad21.atlassian.net/browse/SCRUM-262) (PR `#326`).
- [ ] **9.** Registro de incidentes, limitações e pendências operacionais.

---

## 10. Texto preparado para o futuro PR `develop → main`

```markdown
## Release develop → main (SHA <sha-candidato>)

Base: `origin/main` (`2cf98411`) → `origin/develop` (`<sha-candidato>`).
Referências: SCRUM-399 (PR #325 — preparação) e SCRUM-262 (PR #326 — homologação consolidada).

### Entregas integradas
- Correções e melhorias integradas na `develop` (#296, #299–#303, #305–#306, #308–#319, #322–#324) + eventuais PRs DEV 8 aprovados antes do corte.

### Antes do merge
- [ ] CI verde em `<sha-candidato>`: <link-do-run>
- [ ] Frente DB (Gabriel Arruda): snapshot Neon, `npm run migrate:status`, `npm run migrate` e `npm run db:provisionar-app-user` (em `src/backend/`)
- [ ] Variáveis do Render e do Vercel conferidas conforme `docs/scrum-399-sincronizacao-main-develop.md`
- [ ] Aprovação do QA e autorização da liderança

### Depois do deploy
- [ ] Confirmar SHA publicado no Render e no Vercel
- [ ] Validar `GET /api/status` via proxy da Vercel, login dos perfis, isolamento ADM/SVO, PWA e smoke tests
- [ ] Registrar evidências na SCRUM-262
- [ ] Recuperação: rollback para `2cf98411` apenas se compatível com o schema; havendo dados novos (SCRUM-317/407/408) ou RBAC dinâmico, seguir roll-forward
```
