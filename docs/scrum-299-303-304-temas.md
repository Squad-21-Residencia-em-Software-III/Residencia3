# Temas e acessibilidade na Fase 3

Critérios de [SCRUM-299](https://squad21.atlassian.net/browse/SCRUM-299), [SCRUM-303](https://squad21.atlassian.net/browse/SCRUM-303) e [SCRUM-304](https://squad21.atlassian.net/browse/SCRUM-304). Correção do [PR #327](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/327) sobre o SHA revisado `674e721810a72ad2b3030acf284089839c5d9414`. Esta matriz complementa a [homologação consolidada da SCRUM-262](scrum-262-homologacao-fase3.md), o [design system](frontend.md) e o [contrato de acessibilidade](scrum-305-306-307-acessibilidade.md).

## ADR de persistência

A preferência é local ao perfil do navegador. A interface oferece claro, escuro e automático, com registros versionados `{ v: 1, modo }` em `fsph.tema.visitante` e `fsph.tema.conta.<id>`. Usar o identificador estável da conta permite que dois usuários com o mesmo perfil tenham preferências independentes. A escolha pertence ao aparelho por ser uma preferência de apresentação, funcionar offline e refletir condições de uso e configuração do SO que podem variar. Sincronização entre aparelhos exigiria um contrato próprio e uma decisão de produto sobre a precedência entre dispositivos.

| Contexto | Preferência aplicada |
| --- | --- |
| Login e `/acompanhar` | Visitante. O login mantém a marca institucional e aplica o tema ao formulário. Acompanhamento permanece independente de sessão. |
| `/solicitar-svo` | Conta quando a sessão é confirmada. Visitante no fluxo anônimo. Segue o contexto da [SCRUM-272](scrum-272-acesso-publico-interno.md). |
| Área autenticada | Conta confirmada. Logout, substituição ou perda da sessão devolvem a interface ao contexto anônimo. |
| Preferência ausente | Claro, o padrão do PR original. |
| Valor inválido, JSON corrompido ou versão desconhecida | Automático. |
| Armazenamento bloqueado | Claro na inicialização. A escolha segue disponível em memória durante a montagem. |
| Outra aba | Evento `storage` atualiza a preferência relevante. Em automático, a consulta `matchMedia` acompanha o SO. Uma escolha explícita prevalece. |

A autenticação, após confirmar usuário e geração, grava `fsph.tema.sessao` com versão, ID de conta e geração opaca. A inicialização usa a referência somente se a geração coincidir com a sessão conhecida. A invalidação limpa a referência da geração correspondente. A chave de tema da conta continua disponível no próximo login. Nenhum token, senha ou credencial é incluído na preferência. No React, o `TemaProvider` é a fonte de estado visual e aplica o tema à raiz antes de pintar a transição. A referência inicial não concede acesso e nunca recebe gravações de uma sessão ainda não confirmada.

## Primeira pintura e PWA

O Vite publica um script clássico de aproximadamente 1,25 kB no `head`, na mesma origem, com bloqueio de renderização. O script e o provider compilam o mesmo código de resolução, leitura e aplicação. O script ajusta o fundo inicial, `data-theme`, `color-scheme` e `theme-color` antes da montagem do React. É compatível com `script-src 'self'` e incluído no precache do Workbox. Com sessão ativa, a restauração antecipada depende da referência da geração. Uma sessão expirada volta à preferência do visitante após confirmação. O shell instalado e as preferências funcionam offline. Rotas que precisam confirmar a sessão ou enviar dados continuam sujeitas à rede.

O manifesto tem `theme_color` e `background_color` fixos, usados pelo navegador no splash e em outras superfícies gerenciadas pelo SO. O metadado dinâmico se aplica à página após o navegador processar seu HTML. Por isso, a captura da primeira pintura do documento não é uma medição do splash nativo.

## Tokens, contraste e cartografia

A ordem efetiva da cascata é **tema → paleta → alto contraste**. Os seletores de paleta escura usam `:where()` para não adicionar especificidade. Os tokens `action-primary`, `action-danger`, seus hovers e `on-action` descrevem preenchimentos e texto sobre ações. `primary` atende texto interativo e foco. Os campos usam `control-border`, reforçado em alto contraste. Os tokens de feedback são medidos sobre fundos reais, incluindo composição sobre a superfície escura. Tamanho do texto e redução de movimento continuam sob as preferências de acessibilidade.

As razões abaixo usam luminância relativa sRGB. O Chrome 158 mediu as cores resolvidas da CSS do build em canvas sRGB, com fundos de status compostos. Para as amostras sobre `#1e2633`, a razão também foi calculada diretamente para a referência do QA.

| Par no tema escuro | Antes | Depois |
| --- | ---: | ---: |
| Branco em ação primária | 4,56 | 4,56 |
| Branco em hover da ação primária | 3,80 | 5,59 |
| Branco em ação destrutiva | 3,82 | 6,13 |
| Branco em hover destrutivo | 2,80 | 7,53 |
| Texto interativo sobre `#1e2633` | 3,33 | 7,40 |
| Texto auxiliar sobre `#1e2633` | 3,49 | 6,84 |

Em 16 combinações de base clara/escura, paleta padrão/protanopia/deuteranopia/tritanopia e alto contraste ligado/desligado, as 11 amostras de texto por combinação atingiram 4,5:1. O menor resultado entre os estados de feedback foi 4,69:1. A borda de controle sobre a superfície atingiu no mínimo 3,59:1. Essas amostras cobrem os pares medidos, incluindo hover da superfície, e não constituem auditoria WCAG integral de todas as rotas.

O `MapaBase` recebe o tema resolvido do contexto. O estilo claro continua configurável na origem autorizada, com Liberty como padrão. O escuro usa o estilo Dark gratuito do OpenFreeMap. O MapLibre troca o estilo na mesma instância. As fontes e camadas declarativas de rota são reaplicadas pelo React Map GL em `styledata`. Marcadores, seleção do visualizador, câmera e formulário ficam fora do estilo cartográfico. Em falha, o fallback oferece entrada manual e nova tentativa. Trocar de estilo ou repetir o carregamento recupera o canvas quando o serviço volta. O cache e a atribuição seguem o [contrato cartográfico](https://squad21.atlassian.net/browse/SCRUM-276) e o [guia do OpenFreeMap](https://openfreemap.org/quick_start/).

## Matriz de homologação

Chrome 158 no Windows, build local com CSP do projeto e API sintética, sem bases institucionais. Desktop a 1440 × 900 CSS px. Mobile com perfil Pixel 7 emulado. A amostra de zoom de página a 200% usou 1100 px efetivos reduzidos a 550 CSS px e manteve a largura rolável em 550 px.

| Superfície | Validação executada | Evidência |
| --- | --- | --- |
| Login e acompanhamento público | Claro e escuro, automático reagindo ao SO, persistência após F5, sincronização entre abas, shell offline. | [Login claro](evidencias/scrum-299/login-claro.jpg), [login escuro](evidencias/scrum-299/login-escuro.jpg) |
| Portal `/solicitar-svo` | Formulário real com rascunho sintético, zoom a 200%, Liberty e Dark com HTTP 200, atribuição legível e endereço preservado. Emulação mobile com o provedor bloqueado e preenchimento alternativo. | [Claro](evidencias/scrum-299/mapa-portal-claro.jpg), [escuro](evidencias/scrum-299/mapa-portal-escuro.jpg), [falha mobile](evidencias/scrum-299/mapa-mobile-falha-alternativa-manual.jpg), [zoom](evidencias/scrum-299/portal-zoom-200.jpg) |
| Administrativo `/inicio`, `/agenda` e `/veiculos` | Sessão sintética, navegação, métricas, estados vazios, nome longo, modal de preferências, persistência da conta e logout. | [Central](evidencias/scrum-299/administrativo-central-escuro.jpg), [preferências](evidencias/scrum-299/administrativo-preferencias-escuro.jpg) |
| Motorista `/inicio` e erro `/403` | Layout responsivo, seletor em Conta → Preferências, claro e automático seguindo a emulação do SO, erro renderizado. | [Claro](evidencias/scrum-299/motorista-mobile-claro.jpg), [escuro](evidencias/scrum-299/motorista-mobile-escuro.jpg) |
| Primeira pintura e PWA | Cache HTTP desabilitado, latência de 500 ms e download de 70 kB/s. Fundo `#161c26`, esquema escuro e metadado `#1a2230` aplicados com a raiz React vazia. PWA instalado via DevTools em perfil temporário. Abertura e reabertura em standalone preservaram o tema escuro e usaram o service worker. | [Primeira pintura](evidencias/scrum-299/primeira-pintura-rede-limitada.jpg), [instalado](evidencias/scrum-299/pwa-reabertura-escuro.jpg) |
| Componentes compartilhados | Button, Alert, Badge, Form, Input, Select, FilterBar, Table, Drawer, Modal, ConfirmDialog, MetricCard, EmptyState e PageHeader usam tokens da raiz. A automação checou foco e valor em portal, troca de estilo sem desmontar marcador e filho, carregamento, recuperação e alternativa manual. | Testes `SeletorTema`, `MapaBase`, `SeletorLocalMapa`, `VisualizadorRotaMapa`, `paletas`, sessão e PWA. |
| Rotas operacionais revisadas por tokens e componentes | Solicitações ADM, triagem SVO, viagens e coletas, abastecimento, manutenções, multas, equipes, motoristas e usuários, relatórios, auditoria, GPS e fluxos de 404 herdam a raiz. Notificações e toasts usam os tokens de ação e feedback. | Revisão de código nesta rodada inicial. A amostra visual com registros preenchidos consta na rodada complementar. |

Para a SCRUM-262, anexar esta matriz e a rodada complementar aos cenários de preferência, acessibilidade e PWA, usando o SHA e a CI do PR como referência de revisão.

## Rodada complementar após revisão independente

Base aprovada pelo QA em `fd9ef7d684717100c2a62bc074df8ae79190a901`. Rodada no Chrome 158 para Windows, a 1440 × 900 CSS px, com o build de produção, a CSP do projeto e respostas locais sintéticas nos formatos das APIs existentes. A cartografia usou WebGL e o OpenFreeMap reais. Foram exercitados os temas claro e escuro, foco, hover, seleção e componentes compartilhados conforme a amostra de cada rota.

### Barra lateral

O botão de saída ativo passou a usar o mesmo branco a 75% dos links inativos, com branco integral em hover e foco. O avatar passou a usar os preenchimentos semânticos de ação nos dois extremos do gradiente. O ícone da rota ativa usa o azul de ação sobre o fundo branco. O navegador resolveu os tokens em 16 combinações de base, paleta e alto contraste. As medidas abaixo usam sRGB e incluem a composição do fundo mais claro da barra lateral.

| Amostra | Claro | Escuro |
| --- | ---: | ---: |
| Texto “Sair da conta” em repouso | 8,93:1 | 9,52:1 |
| Iniciais do avatar no extremo mais claro do gradiente | 6,70:1 | 4,56:1 |
| Ícone da rota ativa sobre branco | 7,02:1 | 4,56:1 |

A referência anterior do QA para “Sair da conta” era 3,18:1 no escuro. Os links inativos e controles de abrir, fechar e recolher a barra mantiveram as cores existentes.

### Rota e recuperação cartográfica no navegador

A viagem sintética ADM #7, na tela real de histórico geográfico, exibiu a fonte `rota-planejada`, a camada `rota-planejada-linha` e três marcadores. Na troca Liberty → Dark com a parada selecionada, o ensaio verificou a mesma instância do MapLibre, a fonte recriada com a camada consultável no canvas, os três marcadores, o mesmo centro (latitude −10,931 e longitude −37,065), zoom 12,7, rumo 0° e inclinação 0°. Os dois estilos responderam HTTP 200. O controle de tema foi acionado em outra aba para manter o drawer e a seleção abertos.

Com a requisição do segundo Liberty bloqueada, o mapa mostrou o fallback. A nova tentativa, após liberar a rede, recompôs o mapa com o mesmo viewport, rota e seleção. O estilo passa por recarga completa dentro da mesma instância para que a disponibilidade se refira ao estilo atual. As atribuições ficam à frente dos marcadores. No portal, a opção manual continuou disponível durante a falha. A nova tentativa e a mudança de tema foram exercitadas em cenários separados. A orientação de ajuste no mapa voltou após estilo e tile carregarem. O ensaio de mudança de tema preservou endereço e coordenadas confirmadas manualmente.

[Liberty com parada selecionada](evidencias/scrum-299-qa-final/rota-liberty.jpg), [Dark com a mesma seleção](evidencias/scrum-299-qa-final/rota-dark.jpg), [Liberty após falha e nova tentativa](evidencias/scrum-299-qa-final/rota-retomada.jpg), [portal recuperado com endereço e ponto](evidencias/scrum-299-qa-final/portal-mapa-retomado-tema.jpg).

### Matriz operacional preenchida

| Área | Amostra observada nos dois temas |
| --- | --- |
| Solicitações ADM e triagem SVO | Solicitação #9 com destino sintético e status pendente. Triagem #13 com endereço, badge, seleção da aba e controles da tabela. [Triagem clara](evidencias/scrum-299-qa-final/operacional-triagem-claro.jpg), [triagem escura](evidencias/scrum-299-qa-final/operacional-triagem-escuro.jpg) |
| Viagens e coletas | Viagem concluída com horários e odômetro, coleta agendada na aba SVO e drawer de histórico com seleção de parada. |
| Abastecimentos, manutenções e multas | Abastecimento com posto, placa, métricas e gráfico de consumo, manutenção preventiva agendada e infração pendente com veículo associado. [Indicadores de abastecimento](evidencias/scrum-299-qa-final/operacional-abastecimentos-escuro.jpg) |
| Equipes e usuários | Equipe SVO #41 e usuário com nome longo, incluindo navegação pelas abas e dados nas listagens. [Usuários](evidencias/scrum-299-qa-final/operacional-usuarios-escuro.jpg) |
| Relatórios | Modal de exportação de abastecimentos com registro por baixo, período preenchido e CSV selecionado. [Relatório claro](evidencias/scrum-299-qa-final/operacional-relatorio-claro.jpg), [relatório escuro](evidencias/scrum-299-qa-final/operacional-relatorio-escuro.jpg) |
| Auditoria e notificações | Registro de alteração da viagem e sino com notificação não lida, contagem e destino. [Notificações](evidencias/scrum-299-qa-final/operacional-notificacoes-escuro.jpg) |

**Verificação local** — 70 testes direcionados de `AppLayout`, `MapaBase` e `SeletorLocalMapa`, typecheck, build e `git diff --check`.

Esta rodada cobre a amostra visual em desktop com dados sintéticos. Permanecem fora da execução os dispositivos físicos Android/iOS, leitor de tela, splash nativo, zoom em todas as rotas, execução de mutações operacionais e geração de relatórios pelo backend. A amostra de zoom e a reabertura do PWA instalado constam da rodada anterior.
