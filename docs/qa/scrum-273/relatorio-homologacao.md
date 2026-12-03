# SCRUM-273 — Relatório de homologação

**Parecer técnico: PARCIAL.** Foram concluídos 18 dos 20 cenários agregados; os cenários 03 (temas e rascunho após recarga) e 06 (acessibilidade integral) seguem parciais por lacunas observadas ou por verificações que não puderam ser feitas nesta estação. Não há cenário agregado inteiramente não executado. Este parecer não aprova ativação em produção nem substitui decisões institucionais.

## Referências e escopo

- PR existente: [#286](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/286), branch `qa/scrum-273-homologacao-portal-svo`, base `develop`. O PR permanece aberto e em rascunho. O checkout foi sincronizado com `origin/develop` em `84c1ca3668e9ea2690f4bdf00f870a2aab8ab1c8`, pelo merge local `678a94d5352f286ebdc5932996afe5637f97151e` (primeiro pai: `df6a1ba147fc1906bc21324a566c829bd38d55f2`).
- A sincronização alterou áreas que sustentavam evidências: triagem e seus endpoints/serviço, seletor de mapa e `solicitacaoSvoExternaPostgres.test.ts`. Por isso foram repetidos os testes PostgreSQL dessa rota, as duas suítes de acesso afetadas, os fluxos atuais de triagem/agendamento/recusa/correção no Chromium e a degradação de mapas.
- Foram usados somente dados sintéticos e PostgreSQL 18 descartável, sem dados nem infraestrutura de produção. O banco de QA usou a role restrita `frotas_app_qa_svo_externo`. Cadastro público/flags estavam habilitados no ambiente local; push ficou fora dos fluxos.
- Ambiente observado: Windows, Node.js `v24.22.1`, Docker `29.9.2`, PostgreSQL `18`, Chromium/Chrome `158.0.8127.89`, Vite `8.4.0`, axe-core `4.14.1`, Vitest frontend `5.1.0` e backend `5.1.1`.
- As fontes locais foram pesquisadas para o DVP e o documento das 88 decisões. Não foram encontrados. `docs/Documentacao_do_Squad_21.md` apenas referencia o DVP; não foi usado para inferir o conteúdo ausente.

## Comandos e resultados desta continuação

Os comandos foram executados nos diretórios indicados; os scripts e configurações mantêm as variáveis de ambiente necessárias para usar os serviços locais descartáveis.

| Diretório | Comando/roteiro | Resultado observado |
|---|---|---|
| `src/backend` | `$env:ENDPOINT_PUBLICO_SVO_POSTGRES_TESTS='1'; npx vitest run src/tests/solicitacaoSvoExternaPostgres.test.ts --no-file-parallelism` | 33/33, PostgreSQL 18 descartável; cobre validação HTTP, transação/rollback, repetição, concorrência e acompanhamento. O arquivo mudou com a sincronização. |
| `src/backend` | `npx vitest run src/tests/matrizAcesso.test.ts src/tests/acessoPublicoInternoSvo.test.ts --no-file-parallelism` | 691/691. A primeira tentativa sem permissão de listener local foi bloqueada pelo sandbox; a repetição autorizada passou. |
| `src/frontend` | `npx vitest run src/components/ui/PrimitivosAcessiveis.test.tsx src/pages/publico/SolicitarSvoPage.test.tsx --no-file-parallelism` | 18/18. Inclui regressões para contraste do botão destrutivo e mensagens/foco do formulário. Testes `jsdom` não são a comprovação de acessibilidade real do portal. |
| `src/frontend` | `npx vite build` (mapas desligados e ligados) | Ambos os builds concluíram. O bundle emite avisos de chunk acima de 500 kB e de `inlineDynamicImports` do plugin PWA. |
| `src/frontend` | `node --check scripts/validar-triagem-svo-browser.mjs`; `node --check scripts/validar-degradacao-mapa-svo-browser.mjs`; `node --check scripts/validar-zoom-reflow-320-browser.mjs`; `node --check scripts/homologar-acompanhamento-svo.mjs` | Sintaxe dos roteiros de navegador conferida. |
| `src/frontend` | `node scripts/validar-triagem-svo-browser.mjs` | Chromium real percorreu formulário válido e inválido, preferências, envio, triagem, correção concorrente, recusa, cancelamento, ordem única e agendamento; ver detalhes e respostas em `evidencias/triagem-svo-sintetica.json`. |
| `src/frontend` | `node scripts/validar-degradacao-mapa-svo-browser.mjs` | Chromium com WebGL desabilitado e resposta sintética 503 exibiu fallback e manteve endereço manual utilizável. Build sem mapas também aceitou cadastro sintético HTTP 201. |
| `src/frontend` | `node scripts/validar-zoom-reflow-320-browser.mjs` | Zoom nativo do Chrome a 200%, viewport efetivo 320×452 CSS, largura do documento 320 e nenhum elemento cortado em `/solicitar-svo` e `/acompanhar`. |
| `src/backend` | `RETENCAO_FASE3_POSTGRES_TESTS=1 npx vitest run src/tests/retencaoDadosFase3Postgres.test.ts --no-file-parallelism --silent` (execução anterior nesta homologação) | 6/6 em banco PostgreSQL 18 descartável `fsph_pr260`, 60 migrations. O diff da sincronização não tocou retenção; por isso não foi repetido. |

O roteiro `src/frontend/scripts/homologar-acompanhamento-svo.mjs` já concluiu em execuções anteriores desta continuação: estados públicos, credenciais, sessões, expiração com relógio injetado, respostas tardias, rate limit, flags, cache/PWA, storage, logs e auditoria. Uma tentativa posterior de repetição parou antes do navegador porque o Docker Desktop não iniciou e a conexão ao PostgreSQL descartável recusou `127.0.0.1:55473`; não substituímos a execução concluída nem contamos a tentativa incompleta como nova aprovação.

As suítes gerais de 867 testes backend, 101 frontend e 46 PostgreSQL não foram repetidas em bloco. Foram executadas as suítes direcionadas às áreas alteradas e às lacunas da matriz.

## Acessibilidade observada no portal real

O axe-core `4.14.1` foi executado em Chrome real nas telas públicas efetivamente renderizadas: formulário, erros, preferências, CPF inválido, endereço sem mapa, revisão, comprovante, triagem/agendamento e acompanhamento. Foram obtidas 27 avaliações axe nos dois roteiros; nenhuma reportou violação. Em 11 estados axe marcou `color-contrast` como incompleto, portanto ausência de violação automática não prova contraste suficiente nesses alvos. Os estados de hover examinados manualmente mediram 6,70:1 no botão primário e 5,91:1 na ação destrutiva depois da correção de contraste.

Foram observados foco após erro, `aria-invalid`, associação de mensagem, Tab e operação de botões por teclado em fluxos amostrados. O zoom nativo de 200% com reflow a 320 CSS px passou nas duas páginas públicas. Preferências de texto ampliado, alto contraste, movimento reduzido e paleta alternativa persistiram após recarga. Isso não cobre todo o portal, combinação de estados, navegação completa por teclado ou avaliação manual de contraste de todos os componentes.

O Narrador está instalado, mas a tentativa técnica de iniciá-lo pelo controle de interface disponível não produziu janela observável; não foi possível verificar anúncio falado. Não havia Android ou iOS físico disponível. A emulação móvel com toque em Chromium foi registrada como emulação, nunca como teste físico. Esses itens mantêm o cenário 06 parcial.

## Privacidade, expiração, retenção e dependências

No navegador foram observadas 63 requisições de API sintéticas, incluindo método, rota, chaves de query, presença de cabeçalhos/cookies e status. Duas consultas ficaram deliberadamente pendentes e foram abortadas nos cenários de resposta tardia. As consultas públicas não enviaram credenciais em query, `Authorization` ou cookie. As respostas públicas examinadas tinham `Cache-Control: no-store, no-cache, must-revalidate, private, max-age=0`, `Pragma: no-cache`, `Expires: 0` e sem `Set-Cookie`. `localStorage` e `sessionStorage` ficaram vazios; o service worker precacheou 18 recursos estáticos e nenhuma resposta de API; o IndexedDB observado era a base de push e não guardava a credencial. 61 linhas estruturadas de log continham esquema de transporte/tempo, sem os marcadores privados sintéticos; uma auditoria sintética de conferência foi localizada. Credencial válida foi aceita 1 ms antes do limite e rejeitada no limite de 30 dias pelo relógio injetado no serviço real.

Os testes de retenção exercitaram expiração, hold, cópias e credenciais elegíveis usando fixtures e PostgreSQL descartável. Isso comprova os comportamentos técnicos cobertos, não aprovação institucional dos prazos ou da política de retenção.

SCRUM-270 foi conferida pela implementação integrada à `develop` em `src/frontend/src/pages/triagemSvo/DrawerTriagemSvo.tsx`, `src/frontend/src/services/api/solicitacoesSvoApi.ts` e `src/backend/src/services/triagemExternaSvoService.ts`; os fluxos disponíveis foram exercitados pela interface, incluindo triagem, recusa externa com justificativas pública/interna distintas, correção, decisão de cancelamento e agendamento. Não se implementou tarefa de outro responsável. SCRUM-304 não apresenta na implementação atual seleção/estado de tema claro, escuro ou automático; foram inspecionados `src/frontend/src/components/layout/PublicLayout.tsx` e `src/frontend/src/components/acessibilidade/SecaoAcessibilidade.tsx`. A tela também reinicia o rascunho após recarga real, embora preserve dados ao voltar entre etapas. Responsável registrado para SCRUM-304: Yarllei Alves Lima. Impacto: o cenário 03 não comprova os temas pedidos nem recuperação do rascunho após recarga. Essa funcionalidade ausente não foi implementada nesta tarefa.

## Índice de evidências

- A [matriz consolidada](matriz-cenarios.md) lista os 20 cenários, status individual e limites.
- [acompanhamento.json](evidencias/acompanhamento.json) registra requests/responses, estados, axe, privacidade, sessões, PWA, logs e expiração, com valores sintéticos.
- [triagem-svo-sintetica.json](evidencias/triagem-svo-sintetica.json) registra formulário, validação, fluxo operacional, axe e temas observados.
- [mapa-degradacao.json](evidencias/mapa-degradacao.json) registra WebGL desabilitado, resposta 503 e contingência manual.
- [solicitacao-zoom-200-320.json](evidencias/solicitacao-zoom-200-320.json) registra viewport, zoom e reflow das duas páginas; capturas de tela e demais evidências PNG sanitizadas estão na pasta [evidencias](evidencias/).
- As referências aos testes PostgreSQL no código estão na [suíte de solicitação externa](../../../src/backend/src/tests/solicitacaoSvoExternaPostgres.test.ts) e na [suíte de retenção](../../../src/backend/src/tests/retencaoDadosFase3Postgres.test.ts).

## Limitações de build e parecer

`npx vite build` passou nos dois modos de mapa; a etapa combinada local `npm run build` (TypeScript `tsc -b` seguido de Vite) não concluiu por erros preexistentes de configuração/resolução de tipos em `tsconfig.node.json` (`TS18003` e tipos ausentes). `npm ci` também não concluiu nesta estação; as dependências já instaladas foram usadas, o que limita a reprodução limpa da instalação. O estado da CI correspondente ao SHA publicado é conferido separadamente na entrega final.

**Conclusão:** a homologação desta rodada terminou tecnicamente com 18 cenários aprovados, 2 parciais, 0 falhos e 0 agregados inteiramente não executados. O parecer permanece parcial por falta dos temas/rascunho após recarga e por verificações de acessibilidade que não puderam ser confirmadas neste computador. O DVP e as 88 decisões não estavam disponíveis localmente, portanto nenhum conteúdo deles foi presumido.
