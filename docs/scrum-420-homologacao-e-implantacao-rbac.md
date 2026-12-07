# SCRUM-420 — Homologação Integrada, Operação e Implantação do RBAC Dinâmico

Este documento consolida as evidências de homologação do RBAC dinâmico (**SCRUM-414** — subtarefas **SCRUM-415** a **SCRUM-420**), o guia operacional de gestão de classes/delegação/sessões, notas para atualização posterior das documentações **SCRUM-399** e **SCRUM-262**, e o **procedimento exato de implantação no banco compartilhado (Neon)** destinado exclusivamente a **Gabriel Arruda** (D66/D67).

---

## 1. Conformidade Consolidada às Decisões D01–D67 (SCRUM-415)

| Bloco | Decisões | Implementação e Evidência |
| --- | --- | --- |
| **Modelo e Ciclo de Vida** | D01–D11 | Uma classe ativa por conta (`fk_usuarios_perfil_acesso_ativo`), 7 classes padrão backfilled, criação vazia por padrão (D10), estados `ATIVO`/`DESATIVADO`/`ARQUIVADO` (arquivamento terminal no banco e na API), bloqueio de desativação/arquivamento com contas vinculadas incluindo removidas (`409 CLASSE_EM_USO`) e realocação nominal paginada (`GET /:id/impacto`, `ModalRealocacaoClasse`). |
| **Catálogo e Granularidade** | D12–D25 | Catálogo versionado (`20261206010000_rbac.cjs` + `20261206190000_scrum_418_catalogo_e_funcoes_rbac.js`), granularidade por capacidade + operação (`ADM`/`SVO`/`GLOBAL`) + alcance (`OPERACAO`/`UNIDADES`/`PROPRIO`/`VINCULADO`/`GLOBAL`), negação por padrão (*deny-by-default*), separação estrita ADM vs SVO e cobertura integral das SCRUMs 317, 321, 322, 398, 402, 407, 408 e 411. |
| **Proteções e Delegação** | D26–D35 | Administrador original imutável (exceto renomeação de apresentação, D26), proteção concorrente do último Administrador ativo no trigger `rbac_proteger_ultimo_administrador` por `perfil_acesso_id` (D27), trava compartilhada `FOR SHARE` da associação SVO em mutações (`motoristas`, `conferenciaCnh`, `multas`, `autorizarOperacaoSvo`, `autorizarNaFrota`) com ordem canônica (`perfis_acesso -> usuarios -> gestores_unidades -> recurso`), delegação explícita somente via `PUT /:id/delegacao` pelo Administrador original, proibição de subdelegação (`classes.delegar` reservada), autoelevação bloqueada e autoridade estrita sobre concessões (D28–D32). |
| **Identidade Operacional e Privacidade** | D36–D48 | Identidades operacionais preservadas (`motoristas.tipo_motorista`, `equipes_svo_integrantes`, `ordens_svo_integrantes`); gestor combinado ADM + SVO comprovado com escrita real nas duas frotas (aprovação ADM + início de análise SVO) e auditoria nominal; contas personalizadas impedidas pelo banco de usar perfis gerenciais legados (`20261206200000_scrum_418_ativar_classes_personalizadas.js`); mascaramento CPF/CNPJ e revelação auditada com finalidades distintas (`SCRUM-411`); filtragem antes de paginação, indicadores e exportações; auditoria atômica em `auditorias.detalhes_rbac`. |
| **Sessões, Cache e Offline** | D49–D52 | `D49`: troca de classe incrementa `versao_autorizacao`, invalida o access token anterior (`401`) e permite refresh preservando o prazo absoluto `sessao_exp`. `D50`: edição efetiva de permissões/delegação incrementa `versao_permissoes` e `usuarios.versao_sessao` das contas afetadas, revogando access e refresh tokens imediatamente (edições cosméticas não revogam). Revalidação concorrente em `carregarAutorizacaoTravada` / `carregarAutorizacaoDaSessao` bloqueando sessão revogada em corrida HTTP antes da gravação (`Cenário J`). `D51`: `AuthContext` e `RotaProtegida` recarregam `/api/auth/autorizacao`, descartam respostas atrasadas e remontam telas ao mudar a autoridade. `D52`: captura/replay GPS revalidam sessão e capacidade antes de aceitar duplicação. |
| **Interface Administrativa** | D53–D59 | Aba em `/equipe` na ordem exata **`Usuários → Classes de usuário → Motoristas → Equipe SVO`** (D53), fallback para a primeira aba autorizada sem montar nem disparar consultas proibidas; matriz agrupada por módulo com escopo explícito, avisos de dados sensíveis e seleção em massa apenas elegíveis (D54/D55); diff antes/depois, impacto e confirmação explícita em alterações críticas (D56/D57); cadastro/edição de usuários carregando classes ativas da API (D58). |
| **Qualidade e Entrega** | D60–D67 | PR integrado em Draft (`#304`), validação em PostgreSQL 18 com role de mínimo privilégio (`scrum416`, `scrum417`, `classesAcessoPostgres`, `rbacClassesPersonalizadasPostgres` e suítes de domínio), migrations 100% aditivas e política de roll-forward controlado sem perda de dados (D67). |

---

## 2. Manual Operacional — Gestão de Classes, Delegação e Sessões

1. **Acesso:** menu **Equipe** (`/equipe`), aba **Classes de usuário** (`?aba=classes`).
2. **Criação:** clique em **Nova Classe** (inicia vazia — D10), selecione as capacidades e respectivos escopos (`Administrativa`, `SVO` ou `Global` e alcance). Use **Selecionar elegíveis** para marcar apenas capacidades elegíveis do módulo (nunca marca reservadas ou acima da sua autoridade).
3. **Edição e revogação (D50):**
   - Alterar apenas **nome** ou **descrição** é cosmético e **não** desconecta usuários.
   - Adicionar ou remover **concessões** exige revisão do resumo (antes/depois) e confirmação explícita; ao salvar, todas as contas vinculadas têm access e refresh tokens revogados imediatamente e precisam efetuar novo login.
4. **Atribuição e realocação (D49 / D08):**
   - Ao cadastrar ou editar um usuário na aba **Usuários**, selecione qualquer classe ativa (padrão ou personalizada). Para classes personalizadas, a identidade operacional (`Motorista Frota`, `Motorista SVO`, `Integrante SVO` ou padrão) é configurada separadamente.
   - Na reatribuição de classe, o access token anterior é invalidado imediatamente (`401`) e o cliente renova a sessão com as novas capacidades sem ampliar o tempo máximo da sessão (D49).
   - Para desativar ou arquivar uma classe em uso, abra **Contas vinculadas**, realoque os usuários listados e conclua a alteração de estado.
5. **Administração delegada (D28–D32):**
   - Exclusivamente o **Administrador original** configura capacidades `classes.*` em outras classes ativas pelo botão **Delegação**.
   - Delegados só visualizam e operam sobre classes cuja configuração esteja integralmente contida na sua própria autoridade, nunca editam a própria classe, nunca acessam o Administrador original e nunca podem subdelegar (`classes.delegar`).

---

## 3. Procedimento Exato de Implantação no Neon (Responsável: Gabriel Arruda — D66/D67)

> **Importante:** nenhum agente ou desenvolvedor executa comandos contra o banco **Neon** compartilhado. A execução abaixo deve ser realizada exclusivamente por **Gabriel Arruda** no momento coordenado de publicação da branch após aprovação independente de QA e merge do PR #304.

### 3.1. Status das 8 Migrations Aditivas RBAC Introduzidas pelo PR #304 (Ordem Exata)

| Ordem | Arquivo de Migration | Finalidade | Validação Local (PG18 descartável) | Validação CI (PR #304) | Estado no Neon |
| --- | --- | --- | --- | --- | --- |
| 1 | `20261206010000_scrum_416_persistencia_rbac.js` | Cria tabelas `perfis_acesso`, `permissoes`, `permissao_escopos`, `perfil_permissoes`, colunas `usuarios.perfil_acesso_id`, `estado_perfil_acesso`, `versao_autorizacao`, `auditorias.detalhes_rbac`, backfill idempotente dos 7 perfis legados e triggers iniciais. | Validada (banco vazio e populado) | Validada | Pendente de conferência via `migrate:status` |
| 2 | `20261206020000_scrum_417_grants_api_classes_rbac.js` | Concede grants mínimos de leitura/escrita para a role de aplicação nas tabelas RBAC. | Validada (`DB_ROLE=app`) | Validada | Pendente de conferência via `migrate:status` |
| 3 | `20261206021000_scrum_417_arquivamento_irreversivel.js` | Trigger SQL tornando o estado `ARQUIVADO` terminal em `perfis_acesso`. | Validada | Validada | Pendente de conferência via `migrate:status` |
| 4 | `20261206180000_scrum_418_proteger_administrador_original.js` | Consolida a proteção do último Administrador ativo pelo ID técnico da classe `ADMINISTRADOR` com trava serializada `trava_administradores_ativos` (SCRUM-408). | Validada (`REPEATABLE READ`) | Validada | Pendente de conferência via `migrate:status` |
| 5 | `20261206190000_scrum_418_catalogo_e_funcoes_rbac.js` | Completa o catálogo (10 capacidades), adiciona escopo SVO em `dashboard.indicadores`, desbloqueia as 22 capacidades operacionais migradas e atualiza funções SQL `autor_gps_competente` e `motorista_gps_designado`. | Validada | Validada | Pendente de conferência via `migrate:status` |
| 6 | `20261206200000_scrum_418_ativar_classes_personalizadas.js` | Remove `fk_usuarios_perfil_acesso_legado`, inclui `'PERSONALIZADO'` em `chk_usuarios_perfil`/`chk_usuarios_tipo_usuario` e ativa atribuição de classes personalizadas (rollback bloqueado — D67). | Validada | Validada | Pendente de conferência via `migrate:status` |
| 7 | `20261207010000_scrum_418_funcao_destinatarios_rbac.js` | Cria função `SECURITY DEFINER` `rbac_usuarios_com_capacidade(...)` (`search_path = pg_catalog`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE` apenas para roles de aplicação e cron de expiração). | Validada (role app + cron restrita) | Validada | Pendente de conferência via `migrate:status` |
| 8 | `20261207020000_scrum_418_blindagem_identidade_e_admin.js` | Blinda `rbac_sincronizar_usuario()` contra reatribuição implícita de classe personalizada e exige `perfil_acesso_id` com `'PERSONALIZADO'`; consolida `rbac_proteger_ultimo_administrador()` com checagem de `removido_em` e `trava_administradores_ativos` (rollback bloqueado — D67). | Validada (API + SQL direto `DB_ROLE=app`) | Validada | Pendente de conferência via `migrate:status` |

> **Nota sobre estado no Neon:** as 8 migrations acima compõem a cadeia RBAC do PR #304 e **não** foram aplicadas nem verificadas no banco compartilhado por este PR. **Gabriel Arruda** deve executar `npm run migrate:status` no ambiente alvo antes de aplicar qualquer alteração para confirmar exatamente quais migrations estão pendentes.

### 3.2. Sequência Coordenada de Publicação (Neon → Render → Vercel)

1. **Conferir commit/SHA aprovado e status atual de migrations no Neon (somente leitura):**
   ```bash
   cd src/backend
   npm run migrate:status
   ```
   Confirmar a presença das 8 migrations RBAC acima como pendentes (ou já aplicadas em sequência íntegra) e nenhuma divergência de histórico.
2. **Criar snapshot/branch de ponto de recuperação no Neon antes da janela** (obrigatório — D67). *Atenção:* não utilizar restauração de snapshot caso já tenham ocorrido gravações operacionais posteriores no ambiente; após abertura de tráfego produtivo, adotar apenas roll-forward controlado.
3. **Janela coordenada de banco e backend (Neon → Render):**
   - Aplicar as migrations com a role proprietária (*owner*):
     ```bash
     cd src/backend
     npm run migrate
     npm run migrate:status
     ```
   - Reaplicar e validar os privilégios mínimos da role de aplicação:
     ```bash
     npm run db:provisionar-app-user
     ```
   - Reaplicar e validar os privilégios da role restrita de cron de expiração (quando configurada no ambiente), concedendo `EXECUTE` exclusivamente em `public.rbac_usuarios_com_capacidade(...)` sem ampliar acesso a `usuarios` ou tabelas RBAC:
     ```bash
     node scripts/provisionar-roles-cron.cjs
     ```
4. **Verificações SQL obrigatórias pós-migration (somente leitura):**
   - Exatamente 7 classes padrão ativas (`SELECT count(*) FROM perfis_acesso WHERE codigo_legado IS NOT NULL AND estado = 'ATIVO';` → `7`).
   - Nenhuma conta sem classe (`SELECT count(*) FROM usuarios WHERE perfil_acesso_id IS NULL;` → `0`).
   - Preservação integral de total de usuários, IDs, senhas, motoristas, unidades, vínculos e auditoria.
   - Zero capacidades bloqueadas (`SELECT count(*) FROM permissoes WHERE bloqueada = true;` → `0`) e exatamente 3 capacidades reservadas (`classes.delegar`, `notificacoes.consultar_metricas`, `usuarios.remover`).
   - Presença de um único trigger de último administrador (`trg_proteger_ultimo_administrador` em `usuarios`) e da função `rbac_usuarios_com_capacidade` com `REVOKE ALL FROM PUBLIC`.
   - Conferir que a role de aplicação (`DB_ROLE=app`) não possui privilégios de superusuário, `CREATEDB`, `CREATEROLE`, `BYPASSRLS` nem escrita em `permissoes`/`permissao_escopos`.
5. **Publicar backend (Render) e em seguida frontend (Vercel)** apontando para o mesmo SHA aprovado.
   - **Critério de interrupção:** se `npm run migrate`, `db:provisionar-app-user`, `provisionar-roles-cron.cjs` ou qualquer verificação SQL do passo 4 divergir, **interromper antes de publicar o novo backend/frontend** e diagnosticar com base no log antes de avançar.
6. **Smoke tests pós-publicação (homologação controlada):**
   - Login como Administrador original → confirmar `GET /api/auth/autorizacao` retornando `modo: "RBAC_DINAMICO"`.
   - Abrir `/equipe` → confirmar ordem exata das abas: `Usuários → Classes de usuário → Motoristas → Equipe SVO`.
   - Criar classe personalizada sintética (ex.: somente leitura), atribuir a conta sintética de teste, validar consulta permitida (`200`) e rota/ação proibida (`403`), realocar/desativar/arquivar a classe de teste após validação.

### 3.3. Política de Recuperação (D67)

- **Nunca executar rollback destrutivo** (`knex migrate:rollback`) sobre a cadeia RBAC (`20261206010000`, `20261206200000` e `20261207020000` bloqueiam rollback explicitamente para preservar classes, vínculos, triggers de proteção e auditoria).
- Em caso de anomalia pós-publicação com tráfego real já gravado, **não restaurar backups antigos** (evitando perda de viagens, triagens SVO ou auditorias gravadas); aplicar **roll-forward controlado** via nova migration aditiva e novo deploy coordenado.

---

## 4. Notas para Atualização Posterior das Documentações SCRUM-399 e SCRUM-262

- **SCRUM-399 (Manual do Usuário / Operação e Sincronização `develop → main`):** documentar a aba **Classes de usuário** dentro de **Equipe** (ordem `Usuários → Classes de usuário → Motoristas → Equipe SVO`), criação vazia (D10), classes combinadas ADM+SVO, seletor dinâmico de classe e identidade operacional no cadastro de usuários, e o comportamento de renovação/relogin em mudanças de permissão (D49/D50/D51). Ao sincronizar `develop → main`, repetir integralmente a checklist da Seção 3.2 no banco alvo.
- **SCRUM-262 (Homologação / Publicação):** incluir o passo obrigatório de validação das 8 migrations RBAC + `db:provisionar-app-user` + `provisionar-roles-cron.cjs` no checklist de release e registrar os testes automatizados em PostgreSQL 18 (`scrum416-rbac-postgres.test.cjs`, `scrum417-rbac-postgres.test.cjs`, `classesAcessoPostgres.test.ts`, `rbacClassesPersonalizadasPostgres.test.ts`, `avisosSolicitacaoPostgres.test.ts`, `evidenciaOdometroPostgres.test.ts`, `manutencaoPostgres.test.ts` e `remocaoSeguraUsuariosPostgres.test.ts`).
