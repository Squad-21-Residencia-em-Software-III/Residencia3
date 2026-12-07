# SCRUM-420 — Homologação Integrada, Operação e Implantação do RBAC Dinâmico

Este documento consolida as evidências de homologação do RBAC dinâmico (**SCRUM-414** — subtarefas **SCRUM-415** a **SCRUM-420**), o guia operacional de gestão de classes/delegação/sessões, notas para atualização posterior das documentações **SCRUM-399** e **SCRUM-262**, e o **procedimento exato de implantação no banco compartilhado (Neon)** destinado exclusivamente a **Gabriel Arruda** (D66/D67).

---

## 1. Conformidade Consolidada às Decisões D01–D67 (SCRUM-415)

| Bloco | Decisões | Implementação e Evidência |
| --- | --- | --- |
| **Modelo e Ciclo de Vida** | D01–D11 | Uma classe ativa por conta (`fk_usuarios_perfil_acesso_ativo`), 7 classes padrão backfilled, criação vazia por padrão (D10), estados `ATIVO`/`DESATIVADO`/`ARQUIVADO` (arquivamento terminal no banco e na API), bloqueio de desativação/arquivamento com contas vinculadas incluindo removidas (`409 CLASSE_EM_USO`) e realocação nominal paginada (`GET /:id/impacto`, `ModalRealocacaoClasse`). |
| **Catálogo e Granularidade** | D12–D25 | Catálogo versionado (`20261206010000_rbac.cjs` + `20261206190000_scrum_418_catalogo_e_funcoes_rbac.js`), granularidade por capacidade + operação (`ADM`/`SVO`/`GLOBAL`) + alcance (`OPERACAO`/`UNIDADES`/`PROPRIO`/`VINCULADO`/`GLOBAL`), negação por padrão (*deny-by-default*), separação estrita ADM vs SVO e cobertura integral das SCRUMs 317, 321, 322, 398, 402, 407, 408 e 411. |
| **Proteções e Delegação** | D26–D35 | Administrador original imutável (exceto renomeação de apresentação, D26), proteção concorrente do último Administrador ativo no trigger `rbac_proteger_ultimo_administrador` por `perfil_acesso_id` (D27), delegação explícita somente via `PUT /:id/delegacao` pelo Administrador original, proibição de subdelegação (`classes.delegar` reservada), autoelevação bloqueada e autoridade estrita sobre concessões (D28–D32). |
| **Identidade Operacional e Privacidade** | D36–D48 | Identidades operacionais preservadas (`motoristas.tipo_motorista`, `equipes_svo_integrantes`, `ordens_svo_integrantes`); contas personalizadas impedidas pelo banco de usar perfis gerenciais legados (`20261206200000_scrum_418_ativar_classes_personalizadas.js`); mascaramento CPF/CNPJ e revelação auditada com finalidades distintas (`SCRUM-411`); filtragem antes de paginação, indicadores e exportações; auditoria atômica em `auditorias.detalhes_rbac`. |
| **Sessões, Cache e Offline** | D49–D52 | `D49`: troca de classe incrementa `versao_autorizacao`, invalida o access token anterior (`401`) e permite refresh preservando o prazo absoluto `sessao_exp`. `D50`: edição efetiva de permissões/delegação incrementa `versao_permissoes` e `usuarios.versao_sessao` das contas afetadas, revogando access e refresh tokens imediatamente (edições cosméticas não revogam). `D51`: `AuthContext` e `RotaProtegida` recarregam `/api/auth/autorizacao`, descartam respostas atrasadas e remontam telas ao mudar a autoridade. `D52`: captura/replay GPS revalidam sessão e capacidade antes de aceitar duplicação. |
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

> **Importante:** nenhum agente ou desenvolvedor executa comandos contra o banco Neon compartilhado. A execução abaixo deve ser realizada exclusivamente por **Gabriel Arruda** no momento coordenado de publicação da branch após aprovação do QA independente e merge do PR #304 em `develop`/`main`.

### 3.1. Migrations Aditivas Introduzidas pelo PR #304 (Ordem Exata)

1. `20261206010000_scrum_416_persistencia_rbac.js` — cria tabelas `perfis_acesso`, `permissoes`, `permissao_escopos`, `perfil_permissoes`, colunas `usuarios.perfil_acesso_id`, `usuarios.estado_perfil_acesso`, `usuarios.versao_autorizacao`, `auditorias.detalhes_rbac`, backfill idempotente dos 7 perfis legados e triggers de integridade.
2. `20261206020000_scrum_417_grants_api_classes_rbac.js` — grants mínimos para a role de aplicação nas tabelas RBAC.
3. `20261206021000_scrum_417_arquivamento_irreversivel.js` — trava irreversível de arquivamento em `perfis_acesso`.
4. `20261206190000_scrum_418_catalogo_e_funcoes_rbac.js` — completa catálogo (10 capacidades), desbloqueia 22 capacidades operacionais migradas e atualiza funções SQL `autor_gps_competente` e `motorista_gps_designado`.
5. `20261206200000_scrum_418_ativar_classes_personalizadas.js` — remove `fk_usuarios_perfil_acesso_legado`, adiciona `'PERSONALIZADO'` em `chk_usuarios_perfil`/`chk_usuarios_tipo_usuario` e evolui `rbac_sincronizar_usuario()` e `rbac_proteger_ultimo_administrador()`.

### 3.2. Sequência de Aplicação Segura

1. **Snapshot / Backup lógico prévio** no Neon antes de aplicar as migrations (obrigatório — D67).
2. **Confirmar que o backend novo será publicado junto** (ou imediatamente após) a migration `20261206200000`, evitando janela em que contas personalizadas existam sob código antigo.
3. **Aplicar migrations com a role proprietária (owner):**
   ```bash
   cd src/backend
   npm run migrate
   ```
4. **Reaplicar e validar privilégios da role restrita de aplicação:**
   ```bash
   npm run db:provisionar-app-user
   ```
5. **Verificações SQL obrigatórias pós-migration (somente leitura):**
   - Confirmar exatamente 7 classes padrão (`codigo_legado IS NOT NULL`) em `perfis_acesso`, todas em estado `ATIVO`.
   - Confirmar `SELECT count(*) FROM usuarios WHERE perfil_acesso_id IS NULL;` retorna `0`.
   - Confirmar preservação integral de total de usuários, IDs, hashes de senha, motoristas, unidades e históricos.
   - Confirmar `SELECT count(*) FROM permissoes WHERE bloqueada = true;` retorna `0` e `SELECT codigo FROM permissoes WHERE reservada = true ORDER BY codigo;` retorna `classes.delegar`, `notificacoes.consultar_metricas` e `usuarios.remover`.
6. **Publicar backend e frontend atualizados** e executar smoke tests:
   - Login como Administrador → verificar `GET /api/auth/autorizacao` (`modo: "RBAC_DINAMICO"`).
   - Abrir `/equipe` e confirmar ordem das abas: `Usuários → Classes de usuário → Motoristas → Equipe SVO`.
   - Criar classe personalizada de teste (ex.: somente leitura), vincular conta sintética de teste, validar consulta permitida (`200`) e mutação negada (`403`), depois arquivar/limpar a conta sintética.

### 3.3. Política de Recuperação (D67)

- **Nunca executar rollback destrutivo** (`knex migrate:rollback`) após existirem classes personalizadas ou contas vinculadas — tanto a `20261206010000` quanto a `20261206200000` bloqueiam rollback destrutivo para evitar perda de classes, vínculos ou auditoria.
- Em caso de anomalia funcional pós-deploy, adotar **roll-forward controlado** (correção aditiva em nova migration/release) ou, em último caso antes de criar qualquer classe personalizada, restauração coordenada do snapshot pré-janela.

---

## 4. Notas para Atualização Posterior das Documentações SCRUM-399 e SCRUM-262

- **SCRUM-399 (Manual do Usuário / Operação):** documentar a nova aba **Classes de usuário** dentro de **Equipe** (ordem `Usuários → Classes de usuário → Motoristas → Equipe SVO`), o fluxo de criação de classes combinadas ADM+SVO e somente leitura, o seletor dinâmico de classe e identidade operacional no cadastro de usuários, e o comportamento esperado de renovação/relogin em mudanças de permissão (D49/D50).
- **SCRUM-262 (Homologação / Publicação):** incluir o novo passo obrigatório de validação das 5 migrations RBAC + `db:provisionar-app-user` no checklist de release e registrar os novos testes automatizados de CI (`scrum416-rbac-postgres.test.cjs`, `scrum417-rbac-postgres.test.cjs`, `classesAcessoPostgres.test.ts` e `rbacClassesPersonalizadasPostgres.test.ts`).
