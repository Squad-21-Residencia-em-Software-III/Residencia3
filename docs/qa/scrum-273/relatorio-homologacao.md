# SCRUM-273 — Relatório de homologação parcial

**Parecer atualizado: REPROVADO.** A recusa externa pela triagem possui incompatibilidade funcional demonstrada; requisitos adicionais permanecem sem evidência. O ciclo completo em navegador, dispositivos, acessibilidade e integração interna não foi comprovado. As aprovações pontuais abaixo não autorizam aceite ou publicação. Reutilizar as evidências na [SCRUM-297](https://squad21.atlassian.net/browse/SCRUM-297) e submeter à revisão independente.

## Referências e ambiente

- [SCRUM-273](https://squad21.atlassian.net/browse/SCRUM-273), consultada em 02/12/2026; código e documentação de `develop`, incluindo `docs/scrum-233-notificacoes-svo.md`. DVP e decisões institucionais originais não foram obtidos nesta execução; não se presume seu conteúdo.
- Base: `origin/develop` atualizada em 02/12/2026, SHA `0b53193bf83cd0bdb853ec9bd5abd4eceb45ad3e`; branch `qa/scrum-273-homologacao-portal-svo`. Nenhum código de produto alterado.
- Windows, Node `v24.22.1`, Docker `29.9.2`; contêiner PostgreSQL 18 novo, banco `frotas_teste`, acesso publicado apenas em 127.0.0.1:55473; 57 migrations. Role da aplicação validada sem superusuário, criação de banco/role, replicação, bypass RLS ou herança. Dados de teste sintéticos; push desativado.
- Frontend e backend locais com flags de portal, acompanhamento e correção ativas; mapa sem ativação explícita. Flags também exercitadas por testes automatizados, sem inspeção integral visual de todos os modos. Dependências copiadas de instalações locais com lockfiles correspondentes após `npm ci` não concluir; isso limita a reprodutibilidade da instalação.
- A [CI do SHA base](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/46946304484) terminou com sucesso. Ela é evidência complementar, não uma CI do commit deste relatório.

## Resultados executados

- `npx vitest run src/tests/solicitacaoSvoExternaPostgres.test.ts src/tests/portalSvoProtecao.test.ts --no-file-parallelism`, com `ENDPOINT_PUBLICO_SVO_POSTGRES_TESTS=1`, `PORTAL_SVO_POSTGRES_TESTS=1` e role de aplicação: **2 arquivos, 46 testes passaram**, nenhum ignorado reportado. Incluem HTTP com banco real, transação/rollback, recuperação, concorrência, estados, correção, cancelamento, cotas e NAT conforme casos dos arquivos.
- 11 arquivos de backend direcionados a schemas, rotas, serviços, acompanhamento, isolamento, correção, idempotência, matriz e fila: **867 testes passaram**. Incluem mocks e não substituem integração real.
- 8 arquivos frontend (formulário, ações externas, triagem, rotas e componentes de acessibilidade): **101 testes passaram** em jsdom.
- `npx vitest run src/test/axe.test.tsx --no-file-parallelism`: **8 testes passaram** em jsdom. As composições não incluem o portal SVO; contraste está desabilitado e houve aviso de canvas não implementado. Não é avaliação WCAG integral.
- Navegador Chromium incorporado em desktop: `/solicitar-svo` abriu sem login; avançar vazio mostrou erros e focou nome; Tab avançou ao CPF. Sem captura persistida. Não houve ciclo válido completo, viewport móvel, reflow ou teste físico.
- Tentativa inicial com segredo JWT de teste curto impediu carregamento de suítes; corrigida a configuração de QA. A execução restrita pelo sandbox não permitiu portas HTTP temporárias; a repetição autorizada fora dessa restrição passou. Não são defeitos demonstrados do produto.

## Matriz, dependências e limitações

A [matriz](matriz-cenarios.md) contém agora 20 cenários agregados: 11 Passou, 1 Falhou, 8 Não executado e 0 Fora de escopo. Não são os 1022 testes individuais. Na continuação foi identificada falha de integração na recusa externa; nenhuma correção de produto foi efetuada. Ausência de falha encontrada não prova ausência de defeitos.

No Jira, SCRUM-263–268, 272, 277, 295, 296, 306 e 307 constavam Feito; SCRUM-269 em revisão (Vinicius Loboock); SCRUM-270 em andamento (Kaylan); SCRUM-271 em andamento (Gabriel de Arruda Cordeiro); SCRUM-304 em andamento (Yarllei Alves Lima). Status não comprova entrega integrada.

Faltam execução real do ciclo completo de interface e da triagem/agendamento, contraste, zoom, reflow 320 px, temas/persistência, inspeção completa de storage/cache/PWA, axe sobre as telas reais, leitores de tela e dispositivos Android/iOS. Não foram obtidas evidências fotográficas nem inspeção de retenção completa; as limitações não foram convertidas em aprovação.

## Condições para conclusão

Completar os cenários Não executado, verificar e corrigir falhas comprovadas com seus responsáveis e reexecutar regressões; inspecionar retenção e privacidade de acordo com decisões vigentes; registrar evidências sanitizadas, CI do SHA final e revisão independente. Pendências institucionais: campos, CPF, saúde, privacidade, elegibilidade, prazo de 24 h, território, canais, retenção, antirrobô e publicação. A ativação exige aprovação institucional separada.

## Continuação em 02/12/2026

A develop `82dadd0711ea8ce01d55f2eb0484958541b18d4a` foi integrada no commit de merge `22dfe4e3cd429702c16cd7b9a545d6c8725dd422`. Os dez commits adicionais tratam de multas, sem alterações diretas no portal; incluem três migrations e ajuste de privilégios de multas. O banco descartável recebeu as três migrations e a role restrita foi reprovisionada. Builds backend e frontend passaram. Regressão selecionada `solicitacaoSvoExternaPostgres.test.ts -t "a aplicação roda|sucesso:|rollback:"`: 3 passaram, 29 ignorados pelo filtro. `AuthContext.publico.test.tsx`: 15 passaram em jsdom.

Chromium 158.0.8127.89, viewport emulado 320×800: fluxo sintético com endereço manual, cadastro HTTP 201, acompanhamento 200, início de análise por HTTP com gestor sintético, correção pela interface 200 e pedido de cancelamento pela interface 200. Os cabeçalhos das respostas públicas verificadas continham `no-store`; busca pontual no URL, localStorage e sessionStorage não encontrou o segredo. A evidência sanitizada de estados e cabeçalhos está em [chromium-portal.json](evidencias/chromium-portal.json); [captura do formulário vazio](evidencias/formulario-inicial-320.png). A inspeção não abrangeu todos os navegadores, caches, logs ou auditorias.

Axe-core foi executado no Chromium nas telas reais inicial, erro, formulário preenchido, comprovante, acompanhamento, correção e cancelamento: nenhuma violação reportada nesses estados. O reflow inicial em 320 CSS px não apresentou rolagem horizontal. Isso não comprova medição manual de contraste, zoom 200%, todos os estados, teclado completo ou conformidade WCAG. Não houve aparelho físico ou leitor de tela real.

O roteiro existente `src/frontend/scripts/homologar-acompanhamento-svo.mjs` percorreu estados reais, mas primeiro retornou HTTP 400 em recusa porque a fixture omitia a justificativa pública exigida. A fixture foi atualizada; as repetições seguintes pararam em 429 antes de completar o roteiro, mesmo após limpeza das cotas sintéticas entre rodadas. Suas etapas posteriores, inclusive zoom e inspeção completa de cache, não são consideradas aprovadas. Não foram alterados os limites de proteção.

**Defeito de integração — QA3-06:** `DrawerTriagemSvo.tsx` chama `solicitacoesSvoApi.recusar` com um único motivo; a API frontend envia somente `motivo_recusa`. Para solicitação externa o backend exige `motivo_recusa_publico` distinto: a chamada equivalente retornou 400 no roteiro, impedindo recusa externa por essa interface. Responsável pela integração: SCRUM-270, Kaylan. A correção depende de complementar o fluxo visual de decisão e não foi assumida nesta homologação.

Na inspeção local, `PublicLayout.tsx` e `SecaoAcessibilidade.tsx` não oferecem seleção de tema claro/escuro/automático; SCRUM-304 segue sob Yarllei Alves Lima. Persistência de tema e rascunho, telas sob os três temas, triagem e agendamento completos, análise integral de PWA/logs/auditoria e testes de tecnologia assistiva seguem pendentes. Buscas no repositório, diretórios locais do projeto e anexos não localizaram o DVP ou o documento das 88 decisões. Não se presume conteúdo ou aprovação institucional.

A suíte `RETENCAO_FASE3_POSTGRES_TESTS=1 npx vitest run src/tests/retencaoDadosFase3Postgres.test.ts --no-file-parallelism --silent` executou **6 testes aprovados** em PostgreSQL 18, banco descartável `fsph_pr260` com 60 migrations e roles distintas para aplicação e rotina. Os casos incluem expiração relativa, preservação sob hold, descarte de cópias e credenciais elegíveis e restrições de acesso. Não há comprovação de aprovação institucional dos prazos.
