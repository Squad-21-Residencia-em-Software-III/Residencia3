# SCRUM-262 · Homologação Consolidada da Fase 3

Conferência atualizada em **06/12/2026** para a [SCRUM-262](https://squad21.atlassian.net/browse/SCRUM-262), sobre a branch `origin/develop` no SHA **`b684766670b1aa25001cd61062e800681f27754f`** (`b6847666`, merge do PR `#317`).

> [!IMPORTANT]
> Este documento consolida exclusivamente critérios de homologação, rastreabilidade da matriz nominal **QA3**, evidências verificáveis por camada, regressões da Fase 2 e pendências explícitas. A preparação da release, inventário de migrations e matriz de variáveis Render/Vercel pertencem ao PR `#325` ([`docs/scrum-399-sincronizacao-main-develop.md`](scrum-399-sincronizacao-main-develop.md), **SCRUM-399**). **Aprovação técnica em automação ou navegador local não equivale a homologação física, homologação em ambiente publicado nem aprovação institucional da FSPH.**

---

## 1. Escopo e Referências Oficiais

### 1.1 Hierarquia de fontes aplicada
1. **DVP — Gestão de Veículo (v1.0, set/2026):** separação estrita ADM × SVO, 3 viaturas próprias SVO (capacidade máx. 4 óbitos/veículo, lotação de cabine com reserva de assento do motorista), abastecimento em rede credenciada e escopo aprovado.
2. **Documentação do Squad 21 (v1.0):** `RF01–RF30`, `RNF01–RNF14`, `RN01–RN21` ([`docs/Documentacao_do_Squad_21.md`](Documentacao_do_Squad_21.md)).
3. **Decisões posteriores aprovadas:**
   - **Fase 2 (26/11/2026):** [`docs/notificacoes-fase2.md`](notificacoes-fase2.md), [`docs/matriz-de-acesso.md`](matriz-de-acesso.md) (17 eventos `A1–A10, S1, S3–S8`; `S2` formalmente excluído; `NF-01` a `NF-28`).
   - **Fase 3 (27/11/2026):** 88 decisões aprovadas (`D01–D10`, `Q01–Q72`, `C01–C06`) que adaptam os ADRs 01–09 (checkpoints em tabela separada, GPS obrigatório com exceções e timeout `5s/15s`, múltiplas paradas ADM até 8, confirmação automática `5 min / ≥ 1 min / ≤ 100 m`, portal/acompanhamento SVO externo, retenção 12 meses / 90 dias / 30 dias, custo zero).
   - **Pós-Fase 3 (nov–dez/2026):** acessibilidade (`SCRUM-305–307`), CNH (`SCRUM-308–310`), multas (`SCRUM-311+`), CPF/CNPJ e triagem protegida (`SCRUM-411`), configuração ativa por padrão com kill switches (`docs/configuracao-recursos-operacionais.md`), autoaprovação por competência (`SCRUM-321`) e 67 decisões `D01–D67` de RBAC dinâmico (`SCRUM-415`, ainda em integração no PR `#304`).
4. **Jira (`squad21.atlassian.net`):** [`SCRUM-262`](https://squad21.atlassian.net/browse/SCRUM-262), [`SCRUM-273`](https://squad21.atlassian.net/browse/SCRUM-273) (`Feito`), [`SCRUM-296`](https://squad21.atlassian.net/browse/SCRUM-296) (`Feito`), [`SCRUM-297`](https://squad21.atlassian.net/browse/SCRUM-297) (`Falta fazer`), [`SCRUM-298`](https://squad21.atlassian.net/browse/SCRUM-298) (`Falta fazer`) e [`SCRUM-399`](https://squad21.atlassian.net/browse/SCRUM-399) (`Em Revisão`).
5. **Restrição aplicada:** a Seção 3.2 (endpoints antigos) do Documento de Entrega Parcial foi integralmente desconsiderada; contratos reais conferidos diretamente no código de `src/backend/src/routes/`.

---

## 2. Data da Conferência e SHA de Referência

| Item | Valor verificado |
| --- | --- |
| **Data da conferência** | **06/12/2026** |
| **Branch base avaliada** | `origin/develop` |
| **SHA de referência** | `fa32b4e0cf77ce22fd49a17fbb2bf256bfbda2a3` (`fa32b4e0`, merge PR `#325` — SCRUM-399 sobre `b6847666`) |
| **CI de referência (develop)** | [`47721572854`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47721572854) (`fa32b4e0`) e [`47718959733`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47718959733) (`b6847666`) — **Passou** (`Verificar Frontend` e `Verificar Backend`) |
| **Release anterior em `main`** | `2cf9841134737744b458d9ab85ddc82c0ac5ab53` (merge PR `#298`, 03/12/2026) |

---

## 3. Ambiente de Execução e Camadas de Evidência

### 3.1 Classificação dos resultados e estado de disponibilização
| Status do teste | Significado aplicado |
| --- | --- |
| **Passou** | Existe evidência verificável de execução do critério no ambiente e camada correspondentes. |
| **Falhou** | O critério foi executado e o comportamento esperado não foi obtido. |
| **Não executado** | Não existe evidência suficiente de execução (ausência de dispositivo físico, leitor de tela real, ambiente publicado, autorização ou implementação na `develop`). |
| **Fora de escopo** | Requisito comprovadamente excluído do escopo aprovado por decisão formal (ex.: evento `S2` da Fase 2). |

O **estado de disponibilização** é registrado separadamente do resultado de teste:
- **Implementada e testada (ativa por padrão):** recursos funcionais integrados na `develop` com flag padrão `true` (`docs/configuracao-recursos-operacionais.md`).
- **Implementada, mas não ativada / aguardando autorização institucional:** recursos integrados e testados com flag `false` por padrão até aprovação formal (Emergência GPS `EMERGENCIA_GPS_*` e as 3 retenções destrutivas `RETENCAO_*`).
- **Ainda não implementada / não integrada na `develop`:** entregas ainda em PR aberto (`#304` RBAC, `#307` SCRUM-322, `#320` SCRUM-327, `#321` SCRUM-398) ou sem implementação localizada (`SCRUM-303` tema escuro).
- **Excluída do escopo:** evento `S2` (decisão formal de 26/11/2026).

### 3.2 Camadas de evidência e ambientes
1. **Camada 1 — Automação (`CI ubuntu-latest`, Node `24`, PostgreSQL `18` descartável, Vitest/jsdom, axe-core):** diferencia testes unitários, integração, HTTP (`supertest`), PostgreSQL real com role de mínimo privilégio (`frotas_app_*`) e testes de concorrência. **Testes em `jsdom` não equivalem a navegador real.**
2. **Camada 2 — Navegador local (Windows, Node `24`, PostgreSQL `17`/`18` descartável em contêiner, Chrome/Edge headless com API real e seed sintético `*@exemplo.com`):** valida interface real, fluxos ponta a ponta, reflow, zoom e contraste. **Emulação mobile em navegador desktop não equivale a aparelho físico.**
3. **Camada 3 — Dispositivo físico, acessibilidade assistiva real e ambiente publicado:** subdividida em **Android físico**, **iOS físico**, **PWA instalada no SO**, **Acessibilidade assistiva real** (NVDA, VoiceOver, TalkBack, Narrador completo, Alto Contraste Windows) e **Ambiente publicado** (Render, Vercel, Neon). **Nenhum ambiente publicado foi acessado nesta consolidação.**

---

## 4. Matriz Nominal QA3 (SCRUM-273 e SCRUM-297)

Critérios oficiais preservados integralmente a partir das descrições vigentes da [`SCRUM-273`](https://squad21.atlassian.net/browse/SCRUM-273) (`QA3-01` a `QA3-09`, `QA3-01A`, `QA3-01B`, `QA3-09A`) e [`SCRUM-297`](https://squad21.atlassian.net/browse/SCRUM-297) (`QA3-10` a `QA3-36`). Cada linha registra o status individual nas três camadas (**C1: Automação**, **C2: Navegador local**, **C3: Físico / Assistiva / Publicado**), diferenciando **Passou** (aprovação integral na camada), **Parcial** (cobertura existente com lacuna explícita) e **Não executado**.

| ID QA3 | SCRUM | Requisito e comportamento esperado | Perfil / Classe | Frota / Vínculo | Ambiente / Tipo de evidência | SHA / PR ou Workflow | Resultado observado | C1 (Auto) | C2 (Nav) | C3 (Fís/Pub) | Data / Responsável | Limitação ou pendência |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `QA3-01` | 273, 263, 265, 411 | Campos obrigatórios/condicionais, CPF ou CNPJ (alfanumérico) e acessibilidade do formulário público SVO | Visitante / Interno sem SVO | SVO externa | Unitário + HTTP + PG 18 (`solicitacaoSvoExternaPostgres`) + Chrome | `b6847666` (`47718959733`), `#303` (`7bc239f2`), `scrum-265` | Validação XOR PF/CNPJ, limpeza ao alternar tipo e acessibilidade validados | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / Matheus / QA | Falta validação em Android/iOS físico e ambiente publicado |
| `QA3-01A` | 273, 305 | Tema claro/escuro/automático, troca sem conta, persistência e combinação com alto contraste/paletas | Visitante | Pública | Chrome desktop + `preferenciasAcessibilidade.test.ts` | `b6847666` (`47718959733`), `scrum-305-306-307` | Alto contraste, paletas e escala persistem e sincronizam entre abas; **tema escuro (`SCRUM-303`) ausente na `develop`** | **Não executado** | **Parcial** | **Não executado** | 06/12/2026 · CI / QA | `SCRUM-303` ainda não implementada na `develop` |
| `QA3-01B` | 273, 305–307 | Teclado, foco/retorno em diálogos, rótulos/leitor, zoom 200%, reflow 320 px e alvo de toque | Visitante | Pública | `axe.test.tsx` (jsdom) + Chrome/Edge headless (`axe-core` contraste) + amostra Narrador Windows | `b6847666` (`47718959733`), `scrum-305-306-307`, `scrum-267` | Reflow 320 px, zoom 200%, foco e 0 violações axe; amostra Narrador OK; jsdom não calcula contraste e amostra não substitui leitor completo | **Parcial** | **Parcial** | **Não executado** | 06/12/2026 · CI / QA | Faltam NVDA, VoiceOver, TalkBack e toque em aparelho físico |
| `QA3-02` | 273, 263, 264 | Commit/rollback transacional, retry após resposta perdida e emissão única de protocolo/credencial | Visitante | SVO externa | HTTP + PG 18 role restrita (`solicitacaoSvoExternaPostgres`) | `b6847666` (`47718959733`), `scrum-264` | Rollback sem registro parcial, idempotência e protocolo/segredo confirmados | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Cold start e persistência no caminho Vercel→Render→Neon pendentes |
| `QA3-03` | 273, 266, 267 | Credencial secreta, isolamento cruzado, expiração (1 ms antes/depois) e revogação | Visitante | SVO externa | HTTP + PG 17/18 + Chrome (`homologar-acompanhamento-svo.mjs`) | `b6847666` (`47718959733`), `scrum-266`, `scrum-267` | Resposta uniforme em credencial errada/cruzada/expirada/revogada; sem vazamento em storage/URL | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Depende de verificação no ambiente publicado (`SCRUM-399`) |
| `QA3-04` | 273, 266, 267 | Sete estados externos e DTO público sem exposição de dados internos | Visitante | SVO externa | Chrome + API real + PG 17 (`scrum-267`) + PG 18 CI | `b6847666` (`47718959733`), `scrum-267` | Todos os 7 estados e mensagens conferidos na tela com transições reais | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Falta smoke em produção |
| `QA3-05` | 273, 269 | Correção externa limitada (contato/local em análise) e concorrência | Visitante / Gestor SVO | SVO externa | Unitário + HTTP + PG 18 (`solicitacaoSvoExternaPostgres`) | `b6847666` (`47718959733`), `scrum-269` | Edição permitida apenas em análise, bloqueada após triagem/concorrência | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Sem roteiro dedicado em navegador pós-triagem concorrente |
| `QA3-06` | 273, 269 | Pedido de cancelamento externo, decisão do gestor e justificativa pública distinta da interna | Visitante / Gestor SVO | SVO externa | Unitário + HTTP + PG 18 + Chrome (`scrum-267`) | `b6847666` (`47718959733`), `scrum-269` | Pedido externo registrado e decidido na triagem preservando justificativa pública separada | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Falta validação em ambiente publicado |
| `QA3-07` | 273, 271 | Proteção contra abuso/NAT, honeypot, `429` com `Retry-After` e alerta de duplicidade | Visitante | SVO externa | HTTP + PG 18 (`portalSvoProtecao`) + Chrome (`scrum-267`) | `b6847666` (`47718959733`), `scrum-271`, `scrum-267` | 14/14 testes PG com role restrita + `429 Retry-After` real no navegador | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Antirrobô acessível sob abuso em produção segue pendente institucional (`Q41`) |
| `QA3-08` | 273, 270, 411 | Triagem externa, ordem única, espera/prioridade, revelação auditada e evento `S1` (sem `S2`) | ADM / Gestor SVO | SVO (unidade associada) | HTTP + PG 18 + JSON síntese (`triagem-svo-sintetica.json`) | `b6847666` (`47718959733`), `#303` (`7bc239f2`), `scrum-270` | Ordem única transacional, `S1` emitido, documentos mascarados e `POST /revelar` auditado | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI / Matheus | Base legal LGPD formal da FSPH pendente institucional |
| `QA3-09` | 273, 272 | Sete perfis + anônimo (`403 USAR_FLUXO_INTERNO_SVO`), privacidade e flags `false` | 7 perfis + Visitante | ADM / SVO | HTTP + PG 18 + Chrome (`scrum-267`) | `b6847666` (`47718959733`), `scrum-272`, `scrum-267` | ADM e Gestor SVO associado bloqueados no portal público; motoristas/integrantes autorizados como cidadãos; `404 RECURSO_DESATIVADO` com flag off | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Sem verificação em produção |
| `QA3-09A` | 273, 276, 307 | Endereço manual e alternativa a gestos, mapa indisponível, legibilidade sem depender só de cor | Visitante / Interno | ADM / SVO | Chrome (`chrome-fallback.png`, `scrum-305-306-307`) + Vitest | `b6847666` (`47718959733`), `scrum-276`, `scrum-305-306-307` | Endereço textual e ícones/padrões funcionam com WebGL indisponível | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Falta validação em aparelho físico |
| `QA3-10` | 297, 275, 277, 278 | Mapa/CEP/unidades, teclado, edição auditada e viés territorial Sergipe | ADM / GF / GS / Solicitante | ADM / SVO | HTTP + PG 18 (`localizacaoUnidadePostgres` 9/9) + Chrome (`scrum-276`) | `b6847666` (`47718959733`), `scrum-275`, `seletor-local-mapa` | CEP, listbox, ajuste manual e auditoria de unidades validados | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Coordenadas oficiais definitivas de HEMOSE/SVO/LACEN pendentes |
| `QA3-11` | 297, 275, 276 | Provedor indisponível, fallback, timeout em cadeia, cache LRU, cota e `/api` `NetworkOnly` | Todos | ADM / SVO / Pública | Unitário + HTTP (`scrum-275`) + Chrome (`chrome-fallback.png`) | `b6847666` (`47718959733`), `scrum-275`, `infra-mapas-pwa` | Cache LRU, timeout 3,5s, fallback `Haversine × 1,3` e `NetworkOnly` no SW validados | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Cotas/disponibilidade OpenFreeMap, Photon e OSRM sob tráfego real não medidas |
| `QA3-12` | 297, 280–282 | ADM com 0, 8 e 9 paradas (bloqueio >8), ordem manual, retorno opcional, teclado e legados | Solicitante / GF / ADM | ADM | PG 18 (`paradasAdministrativasPostgres`, `roteiroAdministrativoPostgres`) | `b6847666` (`47718959733`), `scrum-282` | Limite 8 paradas, ordem manual, retorno e compatibilidade legada passaram | **Passou** | **Parcial** | **Não executado** | 06/12/2026 · CI | Roteiro dedicado completo em navegador para 8 paradas pendente |
| `QA3-13` | 297, 275, 281 | Ponto sem coordenadas, fallback identificado e km por todos os trechos | Solicitante / GF / ADM | ADM | Unitário + PG 18 (`roteiroAdministrativoPostgres`) | `b6847666` (`47718959733`), `paradas-versoes-roteiro-administrativo` | Fallback `Haversine × 1,3` e somatório por trechos sem multiplicar ida×2 | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Sem roteiro dedicado de navegador |
| `QA3-14` | 297, 280, 281 | Alterações de roteiro pré-saída e em execução, concorrência e compatibilidade A6 | GF / ADM | ADM | PG 18 (`roteiroAdministrativoPostgres`, `paradasAdministrativasPostgres`) | `b6847666` (`47718959733`), `paradas-versoes-roteiro-administrativo` | Versionamento, bloqueio de versão obsoleta e A6 passaram | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Sem roteiro dedicado de navegador |
| `QA3-15` | 297, 283, 288 | SVO compartilhado, destinos distintos, ocupação liberada por entrega e retorno ativo | GS / Motorista SVO / ADM | SVO (deslocamento) | PG 18 (`roteiroSvoPostgres`) | `b6847666` (`47718959733`), `scrum-284`, `roteiro-compartilhado-svo` | Coleta antes da entrega, ocupação por ordem e deslocamento ativo após última ordem | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Sem roteiro dedicado em navegador para roteiro SVO compartilhado |
| `QA3-16` | 297, 287–289 | GPS obrigatório nos marcos, timeout de obtenção `5 s / 15 s` (`Q06`), captura periódica (padrão demo `30 s / 50 m / 120 s`), precisão >150 m e evidência imutável | Motorista Frota / SVO | ADM / SVO | PG 18 (`evidenciaOdometroPostgres -t SCRUM-288` 6/6) + `geolocalizacaoOperacional.test.ts` + jsdom (`scrum-289`) | `b6847666` (`47718959733`), `checkpoints-excecoes-percurso-gps` | Timeouts `TENTATIVAS_GPS_MS = [5_000, 15_000]`, alerta `>150 m` e marcos imutáveis validados; captura periódica configurada com `CAPTURA_PERIODICA_GPS_PADRAO` (`30 s`, `50 m`, `120 s`) distinta dos timeouts de obtenção | **Passou** | **Parcial** | **Não executado** | 06/12/2026 · CI | GPS real, permissão negada, precisão baixa e calibração em Android/iOS físicos pendentes |
| `QA3-17` | 297, 288, 289 | GPS/foto independentes, dispensa administrativa justificada, emergência off e revisão | Motorista / GF / GS / ADM | ADM / SVO | PG 18 (`evidenciaOdometroPostgres`) + jsdom (`scrum-289`) | `b6847666` (`47718959733`), `configuracao-recursos-operacionais` | Fluxos independentes; **Emergência GPS aguardando autorização institucional (`false`)** | **Passou** | **Parcial** | **Não executado** | 06/12/2026 · CI | Emergência GPS aguarda aprovação formal da liderança (`C01`) |
| `QA3-18` | 297, 285, 286, 291 | Confirmação automática ADM: requisito oficial `5 min` sem resposta + `≥1 min` em `≤100 m` (`C03`), corrida manual/auto e negativa em passagem rápida/precisão ruim | Motorista Frota / Sistema | ADM | Unitário (`permanenciaParada.ts`) + integração + Chromium headless emulado (`confirmacao-automatica-sintetica.json`) | `b6847666` (`47718959733`), `scrum-286` | `permanenciaParada.ts` aplica o requisito oficial (`CINCO_MINUTOS_MS`, `UM_MINUTO_MS`, `RAIO_METROS=100`); fixture `confirmacao-automatica-sintetica.json` comprovou `>=5 min` sem resposta e `38` pontos com parâmetros sintéticos (`10 s`, `20000 ms`, `15 m`, `25000 ms`); configuração padrão de demonstração usa `CONFIRMACAO_PARADAS_PADRAO` (`30000 ms`, `50 m`) | **Passou** | **Parcial** | **Não executado** | 06/12/2026 · CI / QA | Emulação não equivale a campo físico; calibração e operação institucional aguardam homologação (`SCRUM-296/298`) |
| `QA3-19` | 297, 290, 291 | Offline com GPS, fila ordenada em IndexedDB, retry após commit, TTL 24h, quota, abas e sessão | Motorista Frota / SVO | ADM / SVO | Vitest + `fake-indexeddb`/simulação (`scrum-290`) | `b6847666` (`47718959733`), `scrum-290` | Sequência, dependências, descarte e troca de conta passaram em automação | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Rede instável, TTL 24h e troca de conta em Android/iOS físicos pendentes |
| `QA3-20` | 297, 285, 291, 292 | Perda real de GPS, lacuna explícita, aproximação rotulada e ausência de auto presença | Motorista / GF / GS / ADM | ADM / SVO | Vitest + PG 18 (`historicoGeograficoPostgres`) | `b6847666` (`47718959733`), `captura-periodica-percurso-gps` | Proibição de inventar pontos e rotulagem de lacuna validadas | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Perda real de GPS em deslocamento físico pendente |
| `QA3-21` | 297, 289–291 | Tela bloqueada, app fechado, abertura Waze/Maps, retomada e PWA físico Android/iOS | Motorista Frota / SVO | ADM / SVO | Sem execução em aparelho físico | `scrum-290`, `scrum-286` | Não executado por indisponibilidade de Android/iOS físicos | **Não executado** | **Não executado** | **Não executado** | 06/12/2026 · QA | Requer dispositivos físicos Android e iOS com PWA instalado |
| `QA3-22` | 297, 292–294 | Histórico planejado/real/estimado e viagens legadas sem chamada OSRM | Motorista (próprio) / GF / GS / ADM | ADM / SVO | PG 18 (`historicoGeograficoPostgres` 5/5) + componente | `b6847666` (`47718959733`), `scrum-294`, `visualizador-rota-mapa` | Retorno e segregação no servidor validados; visualizador testado em componente | **Passou** | **Parcial** | **Não executado** | 06/12/2026 · CI | Confirmar `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS` em produção (`SCRUM-399`) |
| `QA3-23` | 297, 286 | Navegação externa sem truncamento e fallback de próximo destino | Motorista Frota / SVO | ADM / SVO | Unitário + jsdom (`scrum-286`) | `b6847666` (`47718959733`), `scrum-286` | Reenvio por parada e geração de URL externa validados | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Abertura real de Google Maps/Waze em Android/iOS pendente |
| `QA3-24` | 297, 283, 293, 294 | Sete perfis, escopo, revogação, IDs coincidentes ADM×SVO e exportação auditada | 7 perfis | ADM / SVO | `matrizAcesso.test.ts` + PG 18 (`historicoGeograficoPostgres`) | `b6847666` (`47718959733`), `matriz-de-acesso` | Isolamento, IDs coincidentes e exportação restrita a ADM/gestores validados | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | RBAC dinâmico (`#304`) ainda não integrado |
| `QA3-25` | 297, 264, 271, 275, 276, 293, 296 | Ausência de PII/segredos em logs, cache, notificações e payload de terceiros | Todos | ADM / SVO / Pública | Unitário + HTTP + PG 18 + Chrome (`scrum-267`, `scrum-411`) | `b6847666` (`47718959733`), `#303` (`7bc239f2`), `logs-tecnicos` | Mascaramento, `Cache-Control: no-store` e logs categóricos validados | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Inspeção de logs reais em Render/Vercel pendente |
| `QA3-26` | 297, 295 | Retenção, dry-run sem escrita, corrida, holds, corte e cópias de coordenadas | Role retenção / ADM | ADM / SVO / Externa | PG 18 (`historicoGeograficoPostgres` 5/5) + `diario-retencao-github.test.cjs` (4/4) | `b6847666` (`47718959733`), `retencao-dados-geograficos-e-svo-externo` | Dry-run e travas validados; **expurgo produtivo aguardando autorização institucional (`false`)** | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Não habilitar `RETENCAO_*` sem aprovação institucional formal |
| `QA3-27` | 297, 263, 274, 280, 283, 287, 296 | Migrations em PostgreSQL vazio e upgrade populado, grants mínimos e sequência | DBA / Migration / App | Banco inteiro | CI PG 18 (`65` migrations + `db:provisionar-app-user` + validadores) | `b6847666` (`47718959733`), `#324` (`d63873f0`), `scrum-399` | 65 migrations + grants mínimos validados em PG descartável na CI; **Neon não acessado** | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Aplicação das 5 novas migrations no Neon sob responsabilidade de Gabriel Arruda |
| `QA3-28` | 297, 275, 290, 291, 296 | Carga, consumo e armazenamento em planos gratuitos e limites de lotes | Sistema / DevOps | Infraestrutura | Estimativa documental (`scrum-296-rollout-fase3.md`) | `scrum-296-rollout-fase3` | Somente projeção analítica (~35 MiB/30d para 20 viagens/dia); **nenhum teste de carga/cota executado** | **Não executado** | **Não executado** | **Não executado** | 06/12/2026 · DevOps/QA | Medição real no Render Free, Vercel Hobby, Neon Free e OpenFreeMap pendente |
| `QA3-29` | 297, 296 | Rollout/desativação com viagem ativa, `S1`, 17 eventos e ausência de `S2` | DevOps / Gestores | ADM / SVO | Unitário + PG (`scrum-296`) | `b6847666` (`47718959733`), `scrum-296-rollout-fase3` | Contrato de viagem em andamento e `S1` sem `S2` validados em automação | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Validação efetiva de variáveis/rollout no Render e Vercel pendente (`SCRUM-399`) |
| `QA3-30` | 297, 277, 282, 284, 286, 292, 294 | Acessibilidade em telas de operação e histórico, contraste, foco, leitor e fallback sem mapa | 7 perfis | ADM / SVO | `axe.test.tsx` (jsdom) + Chrome (`scrum-305-306-307`) | `b6847666` (`47718959733`), `scrum-305-306-307` | Cobertura parcial em componentes base, reflow 320 px e fallback sem mapa; histórico completo e leitores reais ausentes | **Parcial** | **Parcial** | **Não executado** | 06/12/2026 · CI / QA | Faltam NVDA/VoiceOver/TalkBack, Alto Contraste Windows e inspeção completa de histórico |
| `QA3-31` | 297, 303, 305 | Tema claro/escuro/automático, recarga, reabertura PWA, anônimo e duas contas | Todos + Visitante | Pública / Interna / Motorista | Chrome desktop (`scrum-305-306-307`) | `b6847666` (`47718959733`), `scrum-305-306-307` | Claro + preferências + troca de conta em Chrome OK; **tema escuro (`SCRUM-303`) e Android/iOS/PWA físicos ausentes** | **Não executado** | **Parcial** | **Não executado** | 06/12/2026 · QA | Depende da `SCRUM-303` e aparelhos físicos |
| `QA3-32` | 297, 305–307 | WCAG 2.2 AA e eMAG: contraste, teclado, foco, leitores reais, alto contraste, zoom 200%, reflow 320 px, toque | Todos | Todas | `axe.test.tsx` (jsdom) + Edge/Chrome (`axe-core` contraste) + amostra Narrador (`scrum-305-306-307`) | `b6847666` (`47718959733`), `scrum-305-306-307` | Axe em amostras + amostra Narrador OK; jsdom não substitui navegador nem leitores reais completos | **Parcial** | **Parcial** | **Não executado** | 06/12/2026 · CI / QA | Requer execução manual com NVDA, TalkBack, VoiceOver e Alto Contraste nativo do Windows |
| `QA3-33` | 297, 307 | Daltonismo (protanopia, deuteranopia, tritanopia), ícones/padrões, mapa e preservação de fotos | Todos | Todas | `paletas.test.ts` + Chrome 158 (56 combinações em 320 px) | `b6847666` (`47718959733`), `scrum-305-306-307` | 56 combinações sem overflow; contraste ≥4,5:1; fotos/mapas sem filtro CSS | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI / QA | Conferência visual em dispositivos móveis físicos pendente |
| `QA3-34` | 297, 308–310, 314, 316 | CNH cadastral: normalização, zeros, categoria, validade Brasília, mascaramento, concorrência PG e conferência manual | GF / GS / ADM / Motorista | ADM / SVO | PG 18 (`motoristaCnhPostgres` 26/26, `situacaoCnhPostgres` 7/7, `conferenciaCnhPostgres` 11/11) + `#315`, `#316` | `b6847666` (`47718959733`), `scrum-308`, `scrum-309`, `scrum-310` | Toda a suíte PG + regularização sem CNH (`#315`) + troca categoria (`#316`) passaram | **Passou** | **Passou** | **Não executado** | 06/12/2026 · CI | Bloqueio por conferência/categoria/intervalos múltiplos aguarda decisão institucional (`SCRUM-298`) |
| `QA3-35` | 297, 311+ | Multas: contrato valor/fuso, placa histórica, duplicidade forte `(orgao, id_infracao, placa)`, vínculo, conferência manual | GF / ADM | ADM | PG 18 (`multaPostgres` 6/6, `multaVinculoPostgres` 12/12, `multaConferenciaPostgres` 15/15) | `b6847666` (`47718959733`), `integridade-duplicidade-multas`, `multas-conferencia-orgao` | Integridade, concorrência e mínimo privilégio PG passaram; `SENATRAN_SERPRO` desabilitada | **Passou** | **Não executado** | **Não executado** | 06/12/2026 · CI | Canais oficiais por órgão e contestação/regularização pendentes (`SCRUM-298`) |
| `QA3-36` | 297, 262 | Regressão geral e RBAC por perfil/unidade/frota/registro, banco vazio/populado, sessão, odômetro, alertas | 7 perfis | ADM / SVO | CI `b6847666` (`142` FE + `143` BE + `21` etapas PG dedicadas) | `b6847666` (`47718959733`), `#317`, `#322`, `#323`, `#324` | Toda regressão integrada e suítes PG passaram em `b6847666`; RBAC dinâmico (`#304`) ainda fora | **Passou** | **Parcial** | **Não executado** | 06/12/2026 · CI | Aguarda integração do RBAC (`#304`), ambiente publicado (`SCRUM-399`) e testes físicos |

---

## 5. Matriz Consolidada por Área da Fase 3

| Área | Entregas | Disponibilização | Camada 1: Automação (`b6847666`) | Camada 2: Navegador local (API real) | Camada 3: Físico / Assistiva / Publicado | Evidência principal |
| --- | --- | --- | --- | --- | --- | --- |
| Proxy e infraestrutura de mapas | SCRUM-275, 276 | Ativa por padrão | **Passou** (`47718959733`) | **Passou** (CEP, listbox, ajuste, fallback sem WebGL) | **Não executado** (cotas e tiles em produção) | [275](scrum-275-proxy-mapas.md), [infra](infra-mapas-pwa.md) |
| Múltiplas paradas ADM e versões | SCRUM-281, 282 | Ativa por padrão | **Passou** (`roteiroAdministrativoPostgres`, `paradasAdministrativasPostgres`) | **Parcial** (editor validado; 8 paradas completo pendente) | **Não executado** | [282](scrum-282-editor-paradas.md), [versões](paradas-versoes-roteiro-administrativo.md) |
| Roteiro e mapas SVO | SCRUM-283, 284 | Ativa por padrão | **Passou** (`roteiroSvoPostgres`) | **Não executado** (sem roteiro próprio) | **Não executado** | [284](scrum-284-roteiro-svo.md), [roteiro](roteiro-compartilhado-svo.md) |
| Portal público SVO (entrada) | SCRUM-263–265, 271, 411 | Ativa por padrão (exige segredo/aviso em prod; aceite institucional pendente) | **Passou** (`solicitacaoSvoExternaPostgres` 34/34) | **Passou** (formulário + CPF/CNPJ + validações) | **Não executado** (físico e Vercel→Render→Neon) | [263](scrum-263-solicitacoes-externas-svo.md), [411](scrum-411-cpf-cnpj-triagem-svo.md) |
| Acompanhamento externo SVO | SCRUM-266, 267, 269 | Ativa por padrão | **Passou** (`portalSvoProtecao` 14/14) | **Passou** (7 estados, 429 `Retry-After`, sessão, 320 px) | **Não executado** (físico, assistiva, produção) | [266](scrum-266-credenciais-acompanhamento-externo.md), [267](scrum-267-homologacao.md) |
| Recuperação de acesso externo | SCRUM-322 | **Não integrada** (PR `#307` aberto com conflitos) | **Não executado na `develop`** (passou na branch do `#307`) | — | **Não executado** | PR `#307` (`00c8ef7c`) |
| Acesso público × interno | SCRUM-272 | Ativa por padrão | **Passou** (`403 USAR_FLUXO_INTERNO_SVO`) | **Passou** (`scrum-267`) | **Não executado** | [272](scrum-272-acesso-publico-interno.md) |
| Checkpoints GPS e exceções | SCRUM-287–289 | Ativa por padrão | **Passou** (`evidenciaOdometroPostgres` SCRUM-288 6/6) | **Parcial** (modais em jsdom) | **Não executado** (Android/iOS: GPS real, permissão, precisão) | [checkpoints](checkpoints-excecoes-percurso-gps.md), [289](scrum-289-gps-modais-operacionais.md) |
| Captura periódica de percurso | SCRUM-291 | Ativa por padrão | **Passou** | **Não executado** | **Não executado** (2º plano e bateria em Android/iOS) | [captura](captura-periodica-percurso-gps.md) |
| Confirmação automática de paradas | SCRUM-285, 286 | Ativa por padrão (`30000 ms / 50 m`) | **Passou** (`confirmacao-automatica-sintetica.json`) | **Não executado** | **Não executado** (calibração em campo) | [configuração](configuracao-recursos-operacionais.md) |
| Emergência GPS | SCRUM-288 | **Implementada, desligada (`false`)** — aguarda autorização institucional | **Passou** (autorização/revisão em automação) | **Não executado** | **Não executado** (aguarda autorização formal `C01`) | [configuração](configuracao-recursos-operacionais.md) |
| Navegação externa do motorista | SCRUM-286 | Ativa por padrão | **Passou** | **Parcial** (jsdom) | **Não executado** (abertura Waze/Maps em Android/iOS) | [286](scrum-286-navegacao-motorista.md) |
| Histórico geográfico e visualizador | SCRUM-292, 294 | Ativa por padrão | **Passou** (`historicoGeograficoPostgres` 5/5) | **Parcial** (componente visualizador) | **Não executado** | [294](scrum-294-historico-geografico.md), [visualizador](visualizador-rota-mapa.md) |
| Fila offline do PWA | SCRUM-290 | Ativa por padrão | **Passou** (IndexedDB, sequência, troca de conta) | **Parcial** (preferências offline Chrome) | **Não executado** (Android/iOS físicos, rede instável 24h) | [290](scrum-290-fila-offline-sincronizacao.md) |
| Notificações e Web Push | Fase 2 + SCRUM-296 | Central ativa; Push depende de `VAPID_*` | **Passou** (suítes Fase 2 na CI `b6847666`) | **Passou** (88 combinações sino; SW update Edge) | **Não executado** (Push com app fechado, badge SO, `VAPID_*` Render) | [Fase 2](scrum-243-homologacao-fase2.md), [matriz](scrum-296-matriz-notificacoes.md) |
| CNH: cadastro, situação e conferência | SCRUM-308–310, 314, 316 | Ativa por padrão | **Passou** (44 testes PG CNH + `#315`, `#316`) | **Passou** (fluxos CNH/motoristas) | **Não executado** (política de bloqueio/intervalos pendente `SCRUM-298`) | [308](scrum-308-cadastro-cnh.md), [309](scrum-309-situacao-cnh.md), [310](scrum-310-conferencia-cnh.md) |
| Acessibilidade | SCRUM-305–307 | Ativa por padrão (sem `SCRUM-303`) | **Passou** (`axe-core`, `paletas.test.ts`, foco) | **Passou** (Chrome/Edge contraste, 320 px, 200%, amostra Narrador) | **Não executado** (NVDA, VoiceOver, TalkBack, Alto Contraste Windows, tema escuro) | [305–307](scrum-305-306-307-acessibilidade.md) |
| Retenção GPS e dados externos | SCRUM-295 | **Implementada, desligada (`false`)** — aguarda autorização institucional | **Passou** (`dry-run` em `historicoGeograficoPostgres` + diário) | — | **Não executado** (execução destrutiva proibida sem autorização) | [retenção](retencao-dados-geograficos-e-svo-externo.md) |
| Matriz de acesso (7 perfis) | Fase 2 + DEV 8 | Ativa no backend | **Passou** (`matrizAcesso.test.ts` + suítes PG) | **Passou** (rodadas DEV 8 nos perfis) | **Não executado** (ambiente publicado; RBAC `#304` pendente) | [matriz](matriz-de-acesso.md) |
| Regras preservadas da Fase 2 | `NF-01` a `NF-28`, 17 eventos, odômetro | Ativa | **Passou** (suítes Fase 2 na CI `b6847666`) | **Passou** (amostra Edge/Chrome Fase 2) | **Não executado** (`NF-05, 07, 18–25, 27, 28` pendentes físicos/prod) | [Fase 2](scrum-243-homologacao-fase2.md), [odômetro](evidencias-odometro.md) |

---

## 6. Regressão das Funcionalidades da Fase 2

As regras da Fase 2 permanecem preservadas na `develop` (`b6847666`) sem regressão identificada nas suítes automatizadas da CI [`47718959733`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47718959733):
- **17 eventos aprovados (`A1–A10`, `S1`, `S3–S8`):** preservados. **`S2`** permanece **Fora de escopo** por decisão formal de 26/11/2026.
- **Fluxos ADM e SVO:** solicitação, autoaprovação restrita por competência (`SCRUM-321`), agendamento sem conflito temporal, reprogramação A6, ordens únicas SVO, deslocamentos compartilhados, capacidade máx. 4 óbitos/veículo, lotação de cabine com reserva de motorista, designação nominal de integrantes, odômetro com fotos JPEG sem EXIF e dispensas auditadas.
- **Abastecimentos, manutenções, multas, documentos, auditoria e relatórios:** validados com proteção de concorrência (`SCRUM-401, 405, 406`), paginação >25 mil registros (`SCRUM-404`) e documentos/inativação (`SCRUM-402, 403, 407`).
- **Pendências da Fase 2 preservadas sem reabrir issues antigas:** os itens físicos/operacionais marcados como **Não executado** em [`docs/scrum-243-homologacao-fase2.md`](scrum-243-homologacao-fase2.md) (`NF-04`, `NF-05`, `NF-07`, `NF-18` a `NF-25`, `NF-27` e `NF-28`, além de `F-01`, `F-03` e `F-04`) continuam **Não executado** nesta consolidação até teste em aparelho físico e ambiente publicado.

---

## 7. Atualização Completa das Entregas DEV 8

### 7.1 Entregas DEV 8 já integradas na `develop` (`b6847666`)

Todas as 19 entregas abaixo estão **mescladas na `origin/develop`** e cobertas pela CI verde [`47718959733`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47718959733):

| SCRUM | PR | Merge SHA | Escopo verificado | Evidências específicas preservadas |
| --- | --- | --- | --- | --- |
| **SCRUM-401** | `#300` | `ccdfae93` | Bloqueio de início de manutenção em viagem/coleta ativa | Locks ordenados (`travarAgendaSvo` + `FOR UPDATE`), `409` sem gravação parcial; 206/206 testes unitários/concorrência (`manutencao`/`viagem`); agendamento `AGENDADA` preservado. |
| **SCRUM-411** | `#303` | `7bc239f2` | CPF/CNPJ alfanumérico (IN RFB 2.229/2024) no portal SVO e triagem protegida | Migration `20261206000000`; XOR PF/CNPJ; mascaramento padrão e ocultação de `informacoes_medicas`; `POST /revelar` auditado com `no-store`; 1.473 testes FE + `matrizAcesso` + `solicitacaoSvoExternaPostgres` (34/34) + role restrita sem `UPDATE` em `cnpj_solicitante`. |
| **SCRUM-405** | `#305` | `cc1d9b1f` | Proteção de alterações estruturais de veículos com compromissos ativos | `veiculoEdicaoPostgres.test.ts` (6/6 na CI com concorrência SVO e locks) + `veiculoEdicaoCompromissos.test.ts` + `capacidadeSvoConcorrencia.test.ts`. |
| **SCRUM-317** | `#306` | `f5dc8b7c` | Exclusão lógica auditada de solicitações ADM e SVO internas | Migration `20261206120000` com triggers `FOR SHARE` (`trg_impedir_viagem_solicitacao_excluida` / `trg_impedir_ordem_solicitacao_svo_excluida`) e bloqueio de rollback; `exclusaoLogicaSolicitacoesPostgres.test.ts` (4/4 em `b6847666`). **Histórico de falhas:** (a) na revisão do PR `#306` (`2088424f`), houve falha de concorrência entre exclusão lógica e atualização/vínculo de solicitação; (b) no merge `f5dc8b7c` (run `47697527221`, tentativa 1), o teste de badge (`linha 735`) retornou `2` em vez de `1`, passando no rerun. **Causa raiz ainda não determinada definitivamente.** |
| **SCRUM-324** | `#308` | `f2d66129` | Proteção contra fechamento acidental de modais/painéis ao clicar fora | Proteção de backdrop em modais/drawers preservando `Escape` acessível e validação em suítes FE. |
| **SCRUM-325** | `#309` | `101c6624` | Remoção de botões de rodapé duplicados ao `X` em modais | Remoção de ações redundantes nos rodapés e validação em testes de diálogos/páginas. |
| **SCRUM-318** | `#310` | `f10f06f3` | Exibição de solicitações aprovadas aguardando agendamento na Central | Listagem correta na Central/Início sem confundir com expiradas ou já agendadas. |
| **SCRUM-408** | `#311` | `a5b7da26` | Remoção segura de usuários (exclusão física sem histórico / arquivamento definitivo) | 2 migrations (`20261206160000`, `20261206170000`); trava `trava_administradores_ativos` (RLS); proteção do último Administrador ativo (`409`); bloqueio de autorremoção (`422`) e de remoção com compromissos ativos (`409`); preservação de FKs/auditoria; `remocaoSeguraUsuariosPostgres.test.ts` (6/6 na CI com role `frotas_app_qa_408`). |
| **SCRUM-400** | `#312` | `290bb4f2` | Indicadores da Central de Operações no escopo de cada perfil | Isolamento ADM/SVO para Gestor de Frota e Gestor SVO associado; `403` para Solicitante; `dashboardPostgres.test.ts` (4/4 na CI com role restrita). |
| **SCRUM-403** | `#313` | `2145459e` | Alertas de vencimento de documentos no escopo da frota e com total completo | Filtro por frota (`GF` só ADM, `ADM` ambas, `GS`/demais `403`); `documentosVencimentosPostgres.test.ts` (5/5 na CI com 262 docs sintéticos e role restrita). |
| **SCRUM-321** | `#314` | `2b19f87f` | Autoaprovação administrativa dentro da competência do gestor | `ADMINISTRADOR` e `GESTOR_FROTA` aprovam/recusam solicitação própria mantendo `APROVADA` (sem criar viagem) e auditando autor real; `SOLICITANTE` e `GESTOR_SVO` continuam `403`; 723 testes BE + 165 FE. |
| **SCRUM-314** | `#315` | `d19d1bc7` | Exibição e regularização cadastral de motoristas sem CNH | Lista usuários elegíveis sem CNH, `409 MOTORISTA_JA_CADASTRADO` no reenvio, `403` para Solicitante; 63 testes FE. |
| **SCRUM-316** | `#316` | `98d3f28e` | Alteração da categoria da CNH sem combinação recusada | Troca válida de categoria sem rejeição indevida; 189 testes FE (`motoristas/*`, `MotoristasPage`, `utils`). |
| **SCRUM-326** | `#317` | `b6847666` | Cadastro, listagem, filtros, concorrência e segurança de usuários | Nova conta visível na lista; menu `Veículos` e rota `/veiculos` alinhados à matriz (403 no BE mantido); controle de requisições obsoletas na UI e invalidação de mutações pendentes na troca de sessão; 735 testes BE + 131 FE. |
| **SCRUM-315** | `#318` | `a2c5f207` | Ação de cancelar viagem sempre visível e auditada | `CANCELOU_VIAGEM` auditado, notificação a motorista/solicitante, `403` para Solicitante/GS em ADM, `404` inexistente; 250 testes FE. |
| **SCRUM-406** | `#319` | `2410662a` | Serialização transacional de abastecimentos do mesmo veículo | Releitura pós-lock (`FOR UPDATE`); 15 rodadas concorrentes garantindo não regressão de km e `400` sem auditoria parcial; `abastecimentoConcorrenciaPostgres.test.ts` (7/7 na CI com `DB_ROLE=app`). |
| **SCRUM-404** | `#322` | `fd3abff8` | Históricos paginados de abastecimentos e manutenções e indicadores consolidados | Paginação/agregação no PostgreSQL com >27.500 registros (<100 ms), isolamento por frota e proteção contra conversão concorrente; `historicosPaginadosPostgres.test.ts` (7/7 na CI além da pág. 55 / >25k registros) + 783 BE + 66 FE. |
| **SCRUM-402** | `#323` | `629cc66a` | Cadastro, consulta e renovação de documentos de veículos | 1 doc/tipo por veículo (`FOR UPDATE`), `409` duplicidade case/espaço, renovação auditada, revalidação de competência concorrente ADM→SVO; `documentosVeiculoPostgres.test.ts` (11/11 na CI com role restrita) + 5 testes FE. |
| **SCRUM-407** | `#324` | `d63873f0` | Inativação e reativação de veículos com motivo, pendências e auditoria | Migration `20261206190000` (`chk_veiculos_status` com `'INATIVO'`); locks ordenados `travarAgendaSvo` → `FOR UPDATE`; bloqueio `409` com pendências; `situacaoVeiculoPostgres.test.ts` (10/10 na CI com `DB_ROLE=app`). |

### 7.2 PRs ainda abertos (NÃO integrados na `develop`)

Nenhum dos itens abaixo integra o SHA de referência `b6847666` e **não** pode ser considerado entregue em `develop` ou produção:

| PR | SCRUM | Branch (`Head SHA`) | Evidência na branch do PR | Aprovação indep. QA | Estado da CI | Integração `develop` | Regressão integrada / Candidato / Produção |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `#321` | SCRUM-398 | `fix/scrum-398-ticket-pdf` (`c3b76675`) | `fichaViagem.test.ts` (13), `DrawerDetalhesViagem.ficha.test.tsx` (3), E2E API sintética com auditoria `EXPORTOU_FICHA_VIAGEM` e 403/404 por perfil | Pendente | **Verde** (`47683211006`, `MERGEABLE`) | **Não** | **Não executado** |
| `#307` | SCRUM-322 | `feat/scrum-322-recuperacao-acesso-svo-externo` (`00c8ef7c`) | `recuperacaoAcessoSvoExternoPostgres.test.ts` + 731 BE + 71 FE + migration `20261206140000` | Pendente (+ institucional) | **Verde** no head antigo (`47669925600`), porém **`CONFLICTING`** com `develop` | **Não** | **Não executado** |
| `#320` | SCRUM-327 | `fix/scrum-327-tabelas-quebra` (`cce24b2a`) | 8 suítes / 147 testes FE + build; limitação documentada em 3 telas por payload mockado | Pendente | **Verde** (`47720085512`, `MERGEABLE`) | **Não** | **Não executado** |
| `#304` | SCRUM-414 / 416–420 | `feat/scrum-414-rbac-dinamico` (`351b0a29`) | Implementação parcial (SCRUM-416/417 `Feito`, SCRUM-418 `Sendo feito`, SCRUM-419/420 `Falta fazer`) | Pendente (`SCRUM-420`) | FE **Verde** / BE **Em execução** (`MERGEABLE`) | **Não** | **Não executado** |

> **Nota sobre `#325` (`SCRUM-399`):** já integrado na `develop` em `fa32b4e0` (CI [`47721572854`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47721572854) verde), disponibilizando [`docs/scrum-399-sincronizacao-main-develop.md`](scrum-399-sincronizacao-main-develop.md).

---

## 8. Matriz dos Sete Perfis Legados

A autorização efetiva ocorre no servidor em três camadas (`autenticar` → `autorizar` → checagem de registro/vínculo em serviço), verificada rota a rota por `src/backend/src/tests/matrizAcesso.test.ts` e pelas suítes PostgreSQL com role restrita. Ocultação de menu/botão no frontend é apenas UX, nunca barreira de segurança.

| Perfil | Escopo permitido e verificado no backend | Negação explícita e isolamento verificado |
| --- | --- | --- |
| **ADMINISTRADOR** | Gestão de usuários/unidades/gestores, ambas as frotas (ADM e SVO), relatórios, auditoria (`GET /auditorias`), métricas push, revelação auditada na triagem SVO. | Não remove/inativa a própria conta (`422`) nem o último administrador ativo (`409`); bloqueado de abrir solicitação pública no portal externo (`403 USAR_FLUXO_INTERNO_SVO`); não executa marco `chegar-local` exclusivo do motorista SVO. |
| **SOLICITANTE** | `POST /solicitacoes-viagem`, `GET /solicitacoes-viagem/minhas`, exclusão lógica de solicitação própria elegível (`SCRUM-317`), central In-App própria, portal público SVO como cidadão. | `403` em `/usuarios`, `/veiculos`, `/abastecimentos`, `/manutencoes`, `/multas`, `/documentos`, `/dashboard`, `/auditorias`, `/solicitacoes-svo/*`, `/viagens`, aprovação/recusa (inclusive própria) e exportações. |
| **GESTOR_FROTA** | Frota `ADMINISTRATIVA` completa: veículos, documentos/alertas, manutenções, abastecimentos, multas/conferências, aprovação/recusa ADM (incluindo própria dentro da competência, `SCRUM-321`), agendamento, reprogramação A6 (associado à unidade), histórico/exportação ADM, motoristas/CNH `FROTA`. | `403` em `/usuarios`, `/auditorias` e em qualquer operação/veículo/ordem/motorista/documento/histórico `SVO` (e `404` em detalhe/CNH `SVO`); portal público permitido apenas se sem acesso interno SVO. |
| **GESTOR_SVO** | Operação `SVO` **somente se associado à unidade SVO** (`exigirAssociacaoSvo`): solicitações/triagem/revelação auditada SVO, ordens/alocação/reprogramação SVO, veículos/motoristas/CNH `SVO`, histórico/exportação SVO, próprias solicitações ADM (`minhas`). | Sem associação à unidade SVO recebe `403`; `403` em `/usuarios`, `/abastecimentos`, `/manutencoes`, `/multas`, `/documentos/vencimentos`, `/auditorias`, aprovação ADM e operações `ADM`; bloqueado no portal público SVO se associado (`403 USAR_FLUXO_INTERNO_SVO`). |
| **MOTORISTA_FROTA** | Apenas veículos vinculados a suas viagens `AGENDADA`/`EM_ANDAMENTO` (`FROTA`), iniciar/finalizar/odômetro/histórico geográfico próprio (sem exportação), `GET /motoristas/me`, central In-App e portal público como cidadão. | `403` em gestão de usuários/veículos/solicitações/manutenções/multas/documentos/dashboard/exportação geográfica e `404`/`403` em viagens alheias ou SVO; não decide própria dispensa de foto. |
| **MOTORISTA_SVO** | Apenas veículos vinculados a suas ordens `ALOCADA`/`EM_DESLOCAMENTO` (`SVO`), iniciar/`chegar-local`/finalizar/odômetro/histórico geográfico próprio (sem exportação), `GET /motoristas/me`, central In-App e portal público como cidadão. | `403` em gestão, operações `ADM`, exportação geográfica e acesso a registros/ordens de terceiros. |
| **INTEGRANTE_SVO** | Apenas `GET /viagens/coletas-svo/minhas` (designação individual vigente ou histórico autorizado), central In-App própria e portal público como cidadão. | `403` em `/unidades`, `/veiculos`, `/viagens`, `/motoristas`, `/solicitacoes-svo`, `/abastecimentos`, `/manutencoes`, `/multas`, `/dashboard`, `/auditorias` e coletas sem designação individual. |

---

## 9. RBAC Dinâmico (`PR #304` — `SCRUM-414` a `SCRUM-420`)

- **Situação efetiva em 06/12/2026:** **NÃO INTEGRADO na `develop` (`b6847666`).**
- **Andamento verificado:** no Jira, `SCRUM-415` (`D01–D67`), `SCRUM-416` e `SCRUM-417` constam como `Feito`; `SCRUM-418` (avaliador central e migração de rotas) está `Sendo feito`; `SCRUM-419` (FE dinâmico) e `SCRUM-420` (QA integrado) estão `Falta fazer`. O PR `#304` (`51a37d79`) está aberto com CI verde (`Verificar Frontend` e `Verificar Backend`), fora do candidato atual.
- **Critérios dependentes da integração e da `SCRUM-420` (status atual: `Não executado` na `develop`):** 7 classes legadas equivalentes, classes personalizadas ADM/SVO/combinadas, proteção da classe Administrador original, 1 classe ativa/conta, negação por padrão, delegação sem subdelegação, prevenção de escalada de privilégios, proteção concorrente do último administrador, reatribuição/desativação/arquivamento de classes, auditoria nominal, `versao_autorizacao` vs `versao_sessao` (`D49/D50`), limpeza de cache/revalidação offline, compatibilidade FE/BE e integridade da migração das contas existentes.

---

## 10. Evidências PostgreSQL (Banco Novo, Populado e Privilégios Mínimos)

- **Migrations na `develop` (`b6847666`):** **65 migrations** no total, sendo **5 novas** desde `main` (`2cf98411`): `20261206000000` (SCRUM-411), `20261206120000` (SCRUM-317), `20261206160000` e `20261206170000` (SCRUM-408) e `20261206190000` (SCRUM-407).
- **Execução em banco novo e populado (CI `47718959733` + rodadas locais):**
  - Todas as 65 migrations foram aplicadas do zero em PostgreSQL 18 descartável (`frotas_teste`) com `db:provisionar-app-user` antes e depois, validando `POSTGRES_APP_USER` (`frotas_app_*`) sem DDL nem privilégios indevidos.
  - Suítes incrementais e de carga em banco populado executadas na CI: `historicosPaginadosPostgres.test.ts` (>27.500 registros), `documentosVencimentosPostgres.test.ts` (262 documentos), `abastecimentoConcorrenciaPostgres.test.ts` (15 rodadas concorrentes), `veiculoEdicaoPostgres.test.ts`, `situacaoVeiculoPostgres.test.ts`, `remocaoSeguraUsuariosPostgres.test.ts` (banco separado `frotas_remocao_usuarios_teste`), `agendaSvoPostgres.test.ts` + `chegadaColetaSvoPostgres.test.ts` (38 testes), `motoristaCnhPostgres.test.ts` (26), `situacaoCnhPostgres.test.ts` (7), `conferenciaCnhPostgres.test.ts` (11), `solicitacaoSvoExternaPostgres.test.ts` (34), `portalSvoProtecao.test.ts` (14), `exclusaoLogicaSolicitacoesPostgres.test.ts` (4), `dashboardPostgres.test.ts` (4), `documentosVeiculoPostgres.test.ts` (11), `localizacaoUnidadePostgres.test.ts` (9), `multaPostgres.test.ts` (6), `multaVinculoPostgres.test.ts` (12), `multaConferenciaPostgres.test.ts` (15) e `historicoGeograficoPostgres.test.ts` (5).
  - **Proteção contra rollback destrutivo:** migrations `317`, `408` e `407` bloqueiam `down` quando há dados novos em uso (exigindo estratégia de roll-forward descrita na `SCRUM-399`).
  - **Neon compartilhado:** **Não executado / não acessado** nesta consolidação (operação exclusiva da frente DB — Gabriel Arruda).

---

## 11. Resultados de CI e Rastreabilidade

| Workflow / Job | SHA | Run | Resultado e contagens efetivas | Observação |
| --- | --- | --- | --- | --- |
| `CI - Verificacao do Projeto` (`Verificar Frontend`) | `b6847666` | [`47718959733`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47718959733) | **Passou** — `audit-ci` (4/4), `142` arquivos / `1.593` testes passando, `npm run build` OK | Sem testes skipped |
| `CI - Verificacao do Projeto` (`Verificar Backend`) | `b6847666` | [`47718959733`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47718959733) | **Passou** — `audit-ci` (4/4), `diario-retencao` (4/4), suíte geral `143` arquivos / `3.094` testes (`27` arquivos / `266` testes PG omitidos na etapa geral e **executados nas 21 etapas PostgreSQL dedicadas acima**, todos passando) + `tsc --noEmit` OK | Nenhuma etapa skipped ficou sem execução dedicada |
| Histórico `SCRUM-317` (PR `#306` / merge `f5dc8b7c`) | `2088424f` / `f5dc8b7c` | [`47697527221`](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47697527221) | **Tentativa 1 Falhou / Tentativa 2 Passou** — `exclusaoLogicaSolicitacoesPostgres.test.ts:735` (badge contou `2` em vez de `1`); histórico prévio no PR `#306` também registrou falha de concorrência entre exclusão lógica e atualização/vínculo de solicitação | **Causa raiz ainda não determinada definitivamente** (não se descarta condição de corrida assíncrona em notificações/badge); permanece como pendência de investigação para a responsável pela SCRUM-317 |

---

## 12. Evidências de Navegador (Desktop), Mobile/PWA, Acessibilidade e Segurança

### 12.1 Navegador desktop (API real + seed sintético, sem PII)
- **Portal público e acompanhamento SVO (`scrum-267`):** Chrome/Edge headless, 1280 px e 320 px, zoom nativo 200%, 7 estados, credencial expirada/revogada, `429 Retry-After`, reflow sem overflow horizontal.
- **Mapas e acessibilidade (`scrum-276`, `scrum-305-306-307`):** Chrome 158 (320 px, 390 px, 1280 px), fallback sem WebGL, teclado completo em cartografia, 56 combinações de daltonismo/alto contraste em 320 px e 0 violações `axe-core` com contraste real.
- **DEV 8 (rodadas locais nos PRs integrados):** validação em navegador documentada nos PRs `#323` (documentos/409/F5), `#324` (inativação/409/F5/reativação), `#314` (autoaprovação), `#315`/`#316` (CNH), `#317` (usuários/filtros) e `#318` (cancelamento). **Nota:** a revisão visual desktop da `SCRUM-327` permanece no PR `#320` (não integrado).

### 12.2 Mobile, PWA e dispositivos físicos
- **Emulação / Desktop:** atualização do Service Worker (`injectManifest`, `/api/*` `NetworkOnly`) validada em Edge headless loopback (`scrum-243`); preferências offline preservadas no Chrome desktop (`scrum-305-306-307`).
- **Dispositivos físicos (Android físico, iOS físico, PWA instalado no SO):** **Não executado** em todos os cenários dependentes de hardware/SO (GPS real em campo, permissão negada/precisão baixa real, captura em 2º plano, consumo de bateria, Web Push com app fechado, badge do SO, abertura de Waze/Google Maps, rede instável/offline 24h e troca de conta física).

### 12.3 Acessibilidade real
- **Automatizada e navegador:** `axe-core` (jsdom e Edge/Chrome com cálculo de contraste), foco em diálogos, `paletas.test.ts`, reflow 320 px, zoom 200% e amostra do **Narrador do Windows** no portal/seletor (`Passou` na amostra).
- **Tecnologias assistivas reais pendentes (`Não executado`):** **NVDA**, **VoiceOver** (iOS/macOS), **TalkBack** (Android) e **Alto Contraste nativo do Windows** (cores forçadas além de emulação CSS).

### 12.4 Segurança, privacidade e retenção
- **Autenticação/Sessão:** JWT em memória + refresh em cookie `HttpOnly; SameSite=Strict; Path=/api/auth`, validação de `Origin`/`Referer`/`Sec-Fetch-Site`, revogação via `versao_sessao` e limpeza na troca de conta.
- **Autorização e banco:** checagem no servidor por perfil/classe/unidade/frota/vínculo, `POSTGRES_APP_USER` restrito, sem `UPDATE`/`DELETE` em tabelas imutáveis (`conferencias_cnh`, `multas_conferencias`, colunas protegidas do portal).
- **Dados sensíveis e retenção:** CPF/CNPJ mascarados e `informacoes_medicas` ocultas com revelação auditada (`SCRUM-411`); zero PII em logs/Push/URLs; políticas de retenção (12 meses checkpoints/externo, 90 dias pontos intermediários, 30 dias acompanhamento) testadas apenas em `dry-run` e **mantidas desligadas (`false`)** por segurança.

---

## 13. Ambiente Publicado (Render, Vercel e Neon)

- **Situação atual:** **Não executado** para a release candidata `b6847666` (nenhum acesso destrutivo ou de mutação foi feito contra Render, Vercel ou Neon nesta consolidação).
- **Alinhamento com a `SCRUM-399` (PR `#325`):** antes de publicar `develop → main`, o time deve confirmar: (1) CI verde no SHA candidato; (2) aplicação das 5 migrations pendentes no Neon por **Gabriel Arruda** com ponto de recuperação; (3) conferência das variáveis Render/Vercel (remoção de `FASE3_*` legados, `CREDENCIAL_EXTERNA_SVO_SECRET`, `AVISO_PRIVACIDADE_SVO_VERSOES`, `VAPID_*`, `EMERGENCIA_GPS_*=false`, `RETENCAO_*=false`).

---

## 14. Pendências Institucionais e Governança

| Pendência institucional | Situação | Fonte / Referência | Impacto na disponibilização |
| --- | --- | --- | --- |
| Base legal LGPD (arts. 7º e 11), texto final do aviso de privacidade e ativação pública do portal `/solicitar-svo` | **Aguardando aprovação formal (Douglas / FSPH)** | `SCRUM-296`, `SCRUM-298`, `SCRUM-411` | Não expor portal público à população sem registro institucional |
| Emergência GPS (`EMERGENCIA_GPS_ATIVA` / `_AUTORIZADA`) | **Aguardando aprovação formal** | `C01`, `configuracao-recursos-operacionais.md` | Mantida `false` por padrão |
| Retenção destrutiva e expurgo em produção (`RETENCAO_*`) | **Aguardando aprovação formal** | `SCRUM-295`, `configuracao-recursos-operacionais.md` | Mantida `false` por padrão; `dry-run` não autoriza expurgo |
| Políticas de CNH (bloqueio por conferência/categoria, intervalos 90/60/30/15/7d) e canais oficiais de multas | **Aguardando definição (`SCRUM-298`)** | `SCRUM-298`, `scrum-308–310` | Mantida regra atual sem bloqueio novo |
| Recuperação assistida de acesso externo (`SCRUM-322` / `#307`) e coordenadas oficiais HEMOSE/SVO/LACEN | **Pendente técnica/institucional** | PR `#307`, `PENDENCIAS-DE-CONTEXTO.md` | `#307` em conflito e fora da `develop` |

---

## 15. Roteiros Complementares Reproduzíveis (Para Execução Posterior)

### 15.1 Roteiro A — Dispositivos físicos (Android, iOS e PWA instalada)
- **Pré-condições:** build HTTPS da release candidata publicado em ambiente isolado com dados sintéticos e `VAPID_*` configurados.
- **Perfis/Classes:** `MOTORISTA_FROTA`, `MOTORISTA_SVO`, `GESTOR_FROTA`, `GESTOR_SVO` associado e `Visitante`.
- **Ambiente:** Android Chrome + PWA instalado; iOS Safari + PWA instalado na Tela de Início.
- **Passos:** (1) Instalar PWA e aceitar notificações; (2) iniciar viagem ADM com GPS obrigatório em rede estável, depois simular perda de GPS/precisão >150 m e bloqueio de tela por 3 min; (3) abrir navegação externa (Waze/Maps) e retornar; (4) desligar rede, registrar checkpoint/odômetro na fila offline, reativar rede e aguardar sincronização; (5) trocar de conta com fila pendente; (6) fechar o PWA e disparar evento Push (`A5`/`S3`).
- **Resultado esperado:** GPS registra ou alerta precisão >150 m; fila offline sincroniza em ordem sem vazar para a conta seguinte; Push acorda no SO e abre apenas destino autorizado após checagem de sessão.
- **Evidência a registrar:** capturas/vídeo sem PII, versão do SO/navegador, SHA e horário.
- **Critério de aprovação:** 100% dos fluxos concluídos sem perda de checkpoint, sem vazamento entre contas e com entrega Push verificada.

### 15.2 Roteiro B — Tecnologias assistivas reais e Alto Contraste Windows
- **Pré-condições:** frontend compilado da release candidata conectado à API sintética.
- **Perfis/Classes:** `Visitante` (portal/acompanhamento), `SOLICITANTE`, `GESTOR_FROTA`, `MOTORISTA_FROTA`.
- **Ambiente:** Windows 11 com **NVDA** e **Alto Contraste do Windows** ativo; Android com **TalkBack**; iOS com **VoiceOver**.
- **Passos:** percorrer exclusivamente via teclado/gesto assistivo: login, salto ao conteúdo, seletor de local/endereço manual, modais empilhados (`Escape` fecha só o topo), formulário público `/solicitar-svo` com erro de validação e `/acompanhar`.
- **Resultado esperado:** todos os controles, erros (`aria-invalid` / `role="alert"`), foco restaurado e indicadores permanecem anunciáveis e legíveis em Alto Contraste.
- **Evidência a registrar:** log de fala/transcrição sanitizado e capturas de Alto Contraste sem PII.
- **Critério de aprovação:** zero bloqueios de operação por teclado ou leitor de tela.

### 15.3 Roteiro C — Homologação não destrutiva no ambiente publicado (`develop → main`)
- **Pré-condições:** PR `develop → main` publicado no Render e Vercel após migrations no Neon por Gabriel Arruda.
- **Perfis/Classes:** conta sintética de homologação para os 7 perfis (sem criar dados operacionais reais).
- **Ambiente:** `https://fsph-web.vercel.app` (Vercel) → `https://fsph-api.onrender.com` (Render) → Neon.
- **Passos:** (1) conferir `GET /api/status` via `/api/status` no Vercel e comparar SHA publicado no FE/BE; (2) validar login e `GET /auth/me` nos perfis; (3) testar `403` entre frotas (ex.: `GESTOR_FROTA` em recurso SVO) e `401` sem token; (4) validar abertura de `/solicitar-svo` e proxy `/api/mapas` sem erro de CORS/CSP.
- **Resultado esperado:** `200` no health check, SHAs compatíveis, acessos negados íntegros e zero segredos em logs/respostas.
- **Evidência a registrar:** cabeçalhos/respostas sanitizados, SHA publicado e data/hora.
- **Critério de aprovação:** zero falhas `5xx`, zero vazamentos de autorização e compatibilidade integral FE/BE/DB.

---

## 16. Responsáveis pelas Pendências

| Pendência | Responsável / Frente | Critério de desbloqueio |
| --- | --- | --- |
| Estabilização definitiva do teste de badge da `SCRUM-317` | Responsável pela `SCRUM-317` (Backend/QA) | Identificar causa raiz da condição de corrida em `exclusaoLogicaSolicitacoesPostgres.test.ts` |
| Conclusão e integração do RBAC dinâmico (`SCRUM-414` / `#304`) | Frente RBAC (`SCRUM-418`, `419`, `420`) | Concluir `418–420`, CI verde e revisão independente |
| Resolução de conflitos e decisão sobre `#307` (`322`), `#320` (`327`), `#321` (`398`) | Autores dos PRs + Liderança | Rebase/merge com `develop`, CI verde e aprovação QA |
| Migrations no Neon e conferência Render/Vercel (`SCRUM-399` / `#325`) | **Gabriel Arruda** (DB) + DevOps + Liderança | Snapshot Neon, `migrate:status`/`latest`, variáveis conferidas |
| Testes físicos (Android/iOS/PWA), leitores de tela reais e ambiente publicado | QA + Equipe de Homologação | Execução dos Roteiros A, B e C com evidência registrada |
| Aprovações institucionais (Portal, LGPD, CNH, Emergência GPS, Retenção) | Liderança + **FSPH (Douglas)** | Registro formal no Jira ou canal institucional (`SCRUM-296/298`) |

---

## 17. Parecer Técnico Consolidado

### 17.1 Distribuição exata dos 39 critérios nominais QA3 (`QA3-01` a `QA3-36` + `01A`, `01B`, `09A`)
> **Nota metodológica:** o denominador é exatamente **39 critérios nominais oficiais QA3** (nunca quantidade de PRs mesclados), apurado diretamente das colunas **C1**, **C2** e **C3** da matriz na Seção 4:
- **Camada 1 (Automação — CI `b6847666`):** **32/39 Passou** · **3/39 Parcial** (`QA3-01B`, `QA3-30`, `QA3-32` — cobertura `axe.test.tsx` em jsdom/diálogos sem medir contraste real nem leitores de tela) · **4/39 Não executado** (`QA3-01A` e `QA3-31` por ausência de `SCRUM-303` tema escuro na `develop`; `QA3-21` por exigir aparelho físico/SO; `QA3-28` por conter apenas estimativa documental sem execução de teste de carga/cota).
- **Camada 2 (Navegador local com API real):** **12/39 Passou** · **11/39 Parcial** (`QA3-01A`, `QA3-01B`, `QA3-12`, `QA3-16`, `QA3-17`, `QA3-18`, `QA3-22`, `QA3-30`, `QA3-31`, `QA3-32`, `QA3-36`) · **16/39 Não executado**.
- **Camada 3 (Dispositivo físico / Assistiva real / Ambiente publicado):** **0/39 Passou** · **39/39 Não executado** (aguardando aparelhos físicos Android/iOS, leitores de tela completos NVDA/VoiceOver/TalkBack, Alto Contraste Windows e publicação coordenada via `SCRUM-399`).

### 17.2 Distinção formal de marcos
1. **Documentação da homologação (`PR #326` / `SCRUM-262`):** **CONCLUÍDA e pronta para revisão**, sincronizada com `origin/develop` (`b6847666`) e alinhada ao `PR #325` (`SCRUM-399`).
2. **Homologação técnica automatizada (Camada 1 — `develop` `b6847666`):** **APROVADA COM RESSALVAS** — CI `47718959733` verde (Frontend `142`/`1.593`, Backend `143`/`3.094` + `21` etapas PostgreSQL dedicadas com role restrita), restando pendentes a estabilização definitiva do teste de badge da `SCRUM-317`, a integração de `SCRUM-414` (`#304`), `SCRUM-303` (tema escuro) e os PRs abertos (`#307`, `#320`, `#321`, `#325`).
3. **Homologação física e assistiva real (Camada 3 — Android/iOS/PWA/NVDA/VoiceOver/TalkBack):** **NÃO EXECUTADA** (Roteiros A e B prontos).
4. **Homologação em ambiente publicado (Render/Vercel/Neon):** **NÃO EXECUTADA** (depende da `SCRUM-399` e execução do Roteiro C pós-deploy).
5. **Aprovação institucional da FSPH:** **PENDENTE** — não há homologação institucional fechada nem autorização para ativar portal público, emergência GPS ou retenção destrutiva em produção.
