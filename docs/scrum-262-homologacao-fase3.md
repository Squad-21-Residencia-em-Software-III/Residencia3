# SCRUM-262 · Homologação consolidada da Fase 3

Consolidação feita em 06/12/2026 para a [SCRUM-262](https://squad21.atlassian.net/browse/SCRUM-262), sobre a `develop` em `f5dc8b7`. Este documento **não cria resultados novos para a Fase 3**: ele reúne, em um só lugar, o que cada entrega já comprovou e o que continua pendente, com a evidência de origem. Aprovação técnica não significa homologação institucional nem ativação em produção. Esses marcos ficam com a [SCRUM-296](scrum-296-rollout-fase3.md) e a SCRUM-298.

## Como ler os status

| Status | Significado |
| --- | --- |
| **Passou** | Há execução registrada: CI verde em SHA identificado, suíte de PostgreSQL descartável ou roteiro de navegador documentado. |
| **Falhou** | Houve execução e o resultado esperado não apareceu. |
| **Não executado** | Exige dispositivo físico, ambiente publicado, leitor de tela real ou autorização que não existiu. A pendência fica explícita, não fechada artificialmente. |
| **Fora de escopo** | Desligado por decisão vigente ou não pertence à Fase 3. |

Cada área tem três camadas de evidência: **automação** (CI e PostgreSQL descartável), **navegador local** (roteiro com a API real) e **dispositivo/ambiente** (Android, iOS, PWA instalado, Render, Vercel e Neon).

## Ambiente e CI

- Último SHA da develop com CI verde: **`a5b7da2`** (merge do #311). Esse run executa as suítes de backend e frontend, inclusive os passos de PostgreSQL descartável do `.github/workflows/ci-cd.yml`.
- O run de `f5dc8b7` (merge do #306) falhou só no teste de badge da SCRUM-317. O head do #306 tem o mesmo tree e passou, então o teste é instável (detalhes em [SCRUM-399](scrum-399-sincronizacao-main-develop.md#ci)). Status registrado: **Falhou (instável)**, a ser estabilizado pela responsável.
- Rodada local DEV 8: Windows, Node 24, PostgreSQL 17 descartável em contêiner (`frotas_teste` para testes, `frotas_vis` para navegação), Chrome headless com a API real e o seed sintético (`*@exemplo.com`). Nenhum dado real.
- **Nenhum ambiente publicado foi usado.** Tudo o que depende do Render, do Vercel ou do Neon está como **Não executado**.

## Matriz por área da Fase 3

| Área | Entregas | Automação | Navegador local | Dispositivo / ambiente publicado | Evidência de origem |
| --- | --- | --- | --- | --- | --- |
| Proxy e infraestrutura de mapas | SCRUM-275, 276 | **Passou** (CI `a5b7da2`) | **Passou**: CEP, listbox, ajuste manual e endereço textual com WebGL indisponível | **Não executado**: disponibilidade de tiles e cota sob tráfego real | [proxy](scrum-275-proxy-mapas.md), [infra](infra-mapas-pwa.md), [acessibilidade](scrum-305-306-307-acessibilidade.md) |
| Múltiplas paradas (ADM) e versões do roteiro | SCRUM-281, 282 | **Passou** | Registrado no editor de paradas | **Não executado** | [editor](scrum-282-editor-paradas.md), [versões](paradas-versoes-roteiro-administrativo.md) |
| Roteiro e mapas SVO | SCRUM-283, 284 | **Passou** | Sem roteiro de navegador próprio | **Não executado** | [roteiro SVO](scrum-284-roteiro-svo.md), [roteiro compartilhado](roteiro-compartilhado-svo.md) |
| Portal público SVO (entrada) | SCRUM-263, 264, 265, 271, 411 | **Passou** | Formulário público coberto pelo roteiro da SCRUM-267 | **Não executado**: o portal só confirma depois de persistir, e cold start e cotas do caminho Vercel → Render → Neon não foram medidos | [263](scrum-263-solicitacoes-externas-svo.md), [264](scrum-264-endpoint-publico-svo.md), [271](scrum-271-protecao-portal.md), [411](scrum-411-cpf-cnpj-triagem-svo.md) |
| Acompanhamento externo SVO | SCRUM-266, 267 | **Passou** | **Passou**: sete estados, privacidade, credencial expirada/revogada, 429 com `Retry-After`, sessão e reflow em 320 px | **Não executado**: matriz física e assistiva | [266](scrum-266-credenciais-acompanhamento-externo.md), [267](scrum-267-homologacao.md) |
| Recuperação de acesso externo | SCRUM-322 (#307, aberto) | Ainda não está na develop | — | — | PR #307 |
| Acesso público × interno | SCRUM-272 | **Passou** | Regras por perfil (403 `USAR_FLUXO_INTERNO_SVO`) documentadas | **Não executado** | [272](scrum-272-acesso-publico-interno.md) |
| Checkpoints GPS obrigatórios e exceções | SCRUM-287, 288, 289 | **Passou** | Modais operacionais cobertos em jsdom | **Não executado**: GPS real, permissão negada e precisão baixa em aparelho | [checkpoints](checkpoints-excecoes-percurso-gps.md), [289](scrum-289-gps-modais-operacionais.md) |
| Captura periódica de percurso | SCRUM-291 | **Passou** | — | **Não executado**: segundo plano e bateria em Android/iOS | [captura](captura-periodica-percurso-gps.md) |
| Confirmação automática de paradas | Fase 3 (GPS) | **Passou** (parâmetros padrão de 30 s / 50 m) | — | **Não executado**: calibração em campo | [configuração](configuracao-recursos-operacionais.md) |
| Emergência GPS | SCRUM-288 | **Passou** (autorização e revisão) | — | **Fora de escopo**: desligada por padrão até autorização específica | [configuração](configuracao-recursos-operacionais.md) |
| Navegação externa do motorista | SCRUM-286 | **Passou** | Reenvio por parada e identidade da tentativa cobertos | **Não executado**: abertura de app de mapas em Android/iOS | [286](scrum-286-navegacao-motorista.md) |
| Histórico geográfico e visualizador de rota | SCRUM-292, 294 | **Passou** | Visualizador de rota | **Não executado** | [294](scrum-294-historico-geografico.md), [visualizador](visualizador-rota-mapa.md) |
| Fila offline do PWA | SCRUM-290 | **Passou** (IndexedDB, sequência, dependências, descarte) | — | **Não executado**: Android e iOS físicos, como o próprio documento registra | [290](scrum-290-fila-offline-sincronizacao.md) |
| Notificações e Web Push | Fase 2 + SCRUM-296 | **Passou** (NF da Fase 2 preservados) | Sino em 88 combinações de perfil × rota × largura (Fase 2) | **Não executado**: Push com o app fechado e badge do sistema operacional | [Fase 2](scrum-243-homologacao-fase2.md), [matriz complementar](scrum-296-matriz-notificacoes.md) |
| CNH: cadastro, situação e conferência | SCRUM-308, 309, 310, 316 | **Passou** | — | **Não executado**. A conferência não bloqueia a escala; bloquear seria política nova (SCRUM-298) | [308](scrum-308-cadastro-cnh.md), [309](scrum-309-situacao-cnh.md), [310](scrum-310-conferencia-cnh.md) |
| Acessibilidade | SCRUM-305, 306, 307 | **Passou** (axe nos componentes base) | Amostra com Narrador do Windows; paletas de daltonismo | **Não executado**: NVDA, VoiceOver, TalkBack e Alto Contraste do Windows, como o documento registra | [305–307](scrum-305-306-307-acessibilidade.md) |
| Retenção de GPS e dados externos | SCRUM-295 | **Passou** (rotinas com dry-run) | — | **Fora de escopo** até autorização: as três políticas destrutivas estão desligadas por padrão | [retenção](retencao-dados-geograficos-e-svo-externo.md) |
| Matriz de acesso (7 perfis) | RBAC | **Passou** (`matrizAcesso.test.ts`) | Rodadas DEV 8 com Gestor de Frota, Gestor SVO, Motorista e Solicitante | **Não executado** no ambiente publicado | [matriz](matriz-de-acesso.md) |
| Regras preservadas da Fase 2 | NF-01 a NF-28, 17 eventos, odômetro, regras SVO | **Passou** (suítes da Fase 2 na mesma CI) | — | Pendências físicas da Fase 2 **seguem como Não executado** na matriz dela, sem reabrir as issues antigas | [Fase 2](scrum-243-homologacao-fase2.md), [odômetro](evidencias-odometro.md) |

## Correções DEV 8

### Já na develop (CI verde no merge)

| PR | Tarefa | Status |
| --- | --- | --- |
| #300 | SCRUM-401: manutenção não começa com viagem ou coleta ativa | **Passou** |
| #303 | SCRUM-411: CPF ou CNPJ no portal SVO | **Passou** |
| #306 | SCRUM-317: exclusão lógica de solicitações | **Passou** no PR; **Falhou (instável)** no merge, ver acima |
| #308, #309 | SCRUM-324 e 325: modais | **Passou** |
| #310 | SCRUM-318: aprovadas aguardando agendamento | **Passou** |
| #311 | SCRUM-408: remoção segura de usuários | **Passou** |
| #313 | SCRUM-403: alertas de documentos por frota e paginados | **Passou** |
| #315, #316 | SCRUM-314 e 316: motoristas e CNH | **Passou** |
| #318 | SCRUM-315: cancelar viagem | **Passou** |

### Em revisão, com evidência local registrada no PR

| PR | Tarefa | Evidência executada |
| --- | --- | --- |
| #321 | SCRUM-398: ficha da viagem em PDF | Backend completo; escopo do motorista (404 em viagem alheia); auditoria `EXPORTOU_FICHA_VIAGEM` |
| #322 | SCRUM-404: históricos paginados | PostgreSQL com 55 veículos × 210 registros; mensagens de erro nas telas |
| #323 | SCRUM-402: documentos do veículo | PostgreSQL com concorrência (1 de 6 grava); navegador: cadastro, 409 por tipo repetido, renovação, F5 e alertas |
| #324 | SCRUM-407: inativar e reativar veículo | PostgreSQL com a migration, concorrência com viagem agendada e `down` protegido; navegador: pendências no 409, inativação, F5 e reativação |
| #312, #314, #317, #319, #320 | SCRUM-400, 321, 326, 406 e 327 | Descritas em cada PR |
| #304, #305, #307 | SCRUM-414/416, 405 e 322 (outras pessoas) | Em revisão; sem consolidação aqui |

Prints da rodada local: capturas com dados sintéticos, sem PII, anexadas aos PRs quando aplicável.

## Pendências que bloqueiam a homologação institucional

1. **Dispositivos físicos** (Android, iOS, PWA instalado): GPS, captura em segundo plano, Push com o app fechado, fila offline e navegação externa. Todos **Não executado**.
2. **Leitores de tela reais** (NVDA, VoiceOver, TalkBack) e Alto Contraste do Windows: **Não executado**.
3. **Ambiente publicado:** versão, variáveis, migrations no Neon, cold start e smoke ficam com a [SCRUM-399](scrum-399-sincronizacao-main-develop.md); hoje **Não executado**.
4. **Decisões institucionais:** ativação do portal público, retenção destrutiva, emergência GPS e bloqueio por conferência de CNH. Registrar no Jira ou no canal institucional antes de qualquer mudança de flag (SCRUM-296/298).
5. **CI:** estabilizar o teste de badge da SCRUM-317 e obter um SHA candidato com CI verde.

## Como atualizar este documento

Quando uma pendência for executada:
1. Troque o status na linha correspondente.
2. Informe SHA, ambiente, data e responsável.
3. Aponte a evidência (run da CI, documento da entrega ou PR).
4. Não mude para **Passou** só porque a CI está verde em um ponto que exige dispositivo ou ambiente publicado.
