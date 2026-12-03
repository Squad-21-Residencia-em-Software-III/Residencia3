# SeletorLocalMapa e Cliente `mapasApi`

Componente reutilizável de seleção de endereço/coordenadas e cliente REST de mapas do frontend FSPH, construídos sobre o proxy `/api/mapas/*` (`SCRUM-275`) e a fundação `MapaBase` (`SCRUM-276`).

## Arquivos Principais

- `src/frontend/src/types/mapa.ts` — tipos compartilhados (`OperacaoMapa`, `UnidadeInstitucional`, `EnderecoMapa`, `RespostaBuscaMapa`, `RespostaRotaMapa`, `LocalSelecionado`).
- `src/frontend/src/utils/localizacaoMapa.ts` — detecção/formatação de CEP, proteção contra termos sensíveis na busca textual, cerca aproximada `LIMITES_SERGIPE` e formatação legível de `EnderecoMapa`.
- `src/frontend/src/services/api/mapasApi.ts` — cliente único para `/api/mapas/buscar`, `/api/mapas/reverso`, `/api/mapas/rota` e rotas públicas `/api/portal-svo/mapas/buscar` e `/reverso`.
- `src/frontend/src/components/mapas/SeletorLocalMapa.tsx` — componente controlado, acessível e responsivo.
- `src/frontend/src/components/mapas/MapaBaseCanvas.tsx` — suporte retrocompatível a `centroControlado`, `onClickMapa`, `marcadorArrastavel` e `onDragEndMarcador`.

---

## Contrato de Props (`SeletorLocalMapa`)

| Prop | Tipo | Padrão | Descrição |
| :--- | :--- | :--- | :--- |
| `valor` | `string` | *(obrigatório)* | Texto controlado do endereço. |
| `coordenadas` | `CoordenadaMapa \| null` | `null` | Coordenadas selecionadas (limpas automaticamente se o usuário editar o texto manualmente). |
| `onChange` | `(valor, coordenadas) => void` | *(obrigatório)* | Disparado em qualquer alteração do texto ou das coordenadas. |
| `onSelecaoConfirmada` | `(local: LocalSelecionado) => void` | `undefined` | Disparado apenas em seleções confirmadas (sugestão, CEP, atalho, clique/`dragend` no mapa ou GPS). |
| `operacao` | `'ADM' \| 'SVO'` | `'ADM'` | Escopo operacional enviado ao backend (`/api/mapas/*`). |
| `modoPublico` | `boolean` | `false` | Usa `/api/portal-svo/mapas/*` sem cookies/Bearer (`credentials: 'omit'`, `cache: 'no-store'`), aceitando CEP e reverso, com degradação silenciosa quando desativado. |
| `exibicaoMapa` | `'expansivel' \| 'aberto'` | `'expansivel'` | Define se o mapa abre imediatamente ou sob demanda pelo botão `"Abrir mapa"`. |
| `exibicaoCoordenadas` | `'recolhidas' \| 'abertas'` | `'recolhidas'` (`'abertas'` com `preservarLocalizacaoInstitucional`) | Define se latitude e longitude aparecem logo ou ficam sob o botão `"Informar coordenadas manualmente"`. Abrem sozinhas quando o mapa não carrega. |
| `exibirAtalhosUnidades` | `boolean` | `true` (interno) / `false` (público) | Exibe chips rápidos `HEMOSE`, `SVO` e `LACEN`. |
| `exibirBotaoGps` | `boolean` | `true` | Exibe o botão `"Usar minha localização"`. |
| `alturaMapa` | `string` | `'260px'` | Altura do contêiner do mapa. |

---

## Matriz Oficial de Exibição por Tela

| Tela / Fluxo | `exibicaoMapa` | `modoPublico` | `exibirAtalhosUnidades` | Motivo |
| :--- | :---: | :---: | :---: | :--- |
| **Portal Público SVO** (`/solicitar-svo`) | `aberto` | `true` | `false` | Formulário dedicado de 1 único endereço com necessidade de precisão do pin pelo cidadão. |
| **Correção de Local no Portal** (`/acompanhar`) | `aberto` | `true` | `false` | Ação focada especificamente em corrigir o ponto/endereço já informado. |
| **Gestão de Unidades** (`/equipe?aba=usuarios`) | `aberto` | `false` | `false` | Cadastro/edição de sede ou unidade institucional, onde a coordenada oficial precisa ser conferida visualmente. |
| **Triagem SVO** (`DrawerTriagemSvo`) | `expansivel` | `false` | `true` | Drawer lateral com vários campos; abre o mapa sob demanda para validar/corrigir ponto. |
| **Nova Solicitação SVO interna** | `expansivel` | `false` | `true` | Modal com múltiplos campos; evita desperdício de WebGL quando o endereço já é conhecido. |
| **Agendamento de Coleta SVO** | `expansivel` | `false` | `true` | Fluxo operacional rápido; mapa sob demanda. |
| **Solicitação / Viagem Administrativa** | `expansivel` | `false` | `true` | Pode ter origem, destino e paradas no mesmo modal; evita múltiplos contextos WebGL abertos simultaneamente. |

---

## Garantias de Segurança, Resiliência e Acessibilidade

- **Zero chamadas diretas do navegador a ViaCEP/Photon/OSRM:** todas as consultas passam pelo proxy `/api/mapas/*` ou `/api/portal-svo/mapas/*`.
- **Proteção contra vazamento e race conditions:** `consultaTextoValidaParaBusca` bloqueia termos sensíveis (CPF, telefone, paciente, etc.) antes do envio; `AbortController` + contador de sequência descartam respostas obsoletas fora de ordem.
- **Reverso controlado:** a geocodificação reversa dispara no clique, no `dragend` do marcador, quando o GPS entrega um ponto ou ao confirmar as coordenadas digitadas.
- **Fallback completo:** `404 RECURSO_DESATIVADO`, `429`, `503`, timeout, WebGL indisponível ou `degradado: true` (ViaCEP sem coordenadas) nunca bloqueiam o preenchimento manual do formulário.
- **Fora de Sergipe:** exibe aviso `role="alert"` com confirmação consciente via checkbox, sem impedir o envio.
- **Acessibilidade:** `role="combobox"` / `listbox` / `option` navegável por teclado (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`), ajuste de coordenadas por teclado e suporte a `prefers-reduced-motion`.

## Coordenadas recolhidas e ponto pelo texto (SCRUM-277, revisão de 02/12 e parecer do QA de 03/12)

Ajuste pedido na revisão do Yarllei depois do PR #246: latitude e longitude não precisam ficar sempre à vista, e a rota deve sair do endereço, como no Google Maps.

- **Campos recolhidos por padrão.** Latitude e longitude ficam sob o botão `"Informar coordenadas manualmente"` (`aria-expanded`/`aria-controls`). Com o painel fechado e um ponto confirmado, aparece só o par `(lat, lon)` em texto discreto. Fechar o painel com digitação pela metade descarta só o rascunho; o ponto confirmado fica como estava. Os campos continuam existindo: são a alternativa por teclado e leitor de tela ao clique no mapa. Abrem sozinhos quando o mapa não carrega (sem WebGL) e ficam abertos na Gestão de Unidades (`preservarLocalizacaoInstitucional`), onde a coordenada oficial precisa ser conferida.
- **Lugares propostos pelo texto (nunca gravados sozinhos).** Ao sair do campo de endereço depois de editar, se ainda não há ponto, o seletor mostra os lugares que a busca de sugestões achou para aquele texto (até 3, sem repetir o mesmo ponto). **Nada é gravado** até a pessoa escolher: `"Usar este ponto e manter meu texto"` grava só as coordenadas; `"Usar este endereço"` troca o texto pelo endereço escolhido; `"Nenhum destes, seguir sem ponto"` fecha a proposta e o formulário segue só com o texto. Não há consulta extra: se a busca de sugestões ainda está no debounce ou em andamento, o seletor espera a resposta dela. Voltar ao campo antes da resposta mostra a lista normal; editar o texto descarta a resposta antiga. Não roda no portal público, para CEP (que já tem busca própria), com texto bloqueado por `consultaTextoValidaParaBusca` ou quando a pessoa só passou pelo campo. Se não achar nada, avisa sem bloquear.
- **Nome digitado não é trocado.** Confirmar coordenadas com um texto já escrito ("LACEN - portão dos fundos") mantém o texto e mostra um resumo: `"Ponto usado na rota: lat, lon"`, o endereço que o mapa achou nesse ponto (ou `"Não foi possível conferir o endereço deste ponto"`) e os botões `"Usar este endereço"`, `"Ajustar coordenadas"` e `"Remover ponto"` (remove só o ponto; o texto fica). Com o campo vazio ou só com um rótulo de coordenadas, o comportamento anterior continua: o endereço do reverso entra no campo. Clique no mapa, arraste do marcador e GPS também continuam substituindo o texto.
- **Indicador.** Com texto e sem ponto, aparece a etiqueta `"Sem ponto no mapa"`. Não bloqueia o envio.

## Ajuste de coordenadas por teclado

Com a cartografia ativa, o seletor oferece campos opcionais para latitude e longitude mesmo com o mapa recolhido ou sem WebGL; por padrão eles ficam sob `"Informar coordenadas manualmente"` (ver seção acima). Aceita ponto ou vírgula decimal, exige o par e valida latitude de −90 a 90 e longitude de −180 a 180. A confirmação inicia o mesmo fluxo de geocodificação reversa usado pelo mapa e pelo GPS. O ajuste prevalece sobre consultas antigas. A primeira edição da latitude ou da longitude invalida consultas anteriores e preserva o rascunho até a próxima confirmação. A edição do endereço e a limpeza também cancelam o reverso pendente. Se o provedor não encontrar um endereço e o campo estiver vazio, o ponto recebe um rótulo de coordenadas; havendo texto digitado, ele é mantido. Em ambos os casos fica preservada a possibilidade de informar o endereço textualmente. Se o único rótulo for de coordenadas, limpar o ponto limpa também esse rótulo.


## Referências cartográficas das unidades

| Unidade | Endereço confirmado pela liderança | Latitude | Longitude | Fonte e confiança |
| --- | --- | ---: | ---: | --- |
| HEMOSE | Rua Quinze, 127, Capucho | -10.9137051 | -37.0916354 | Média para a unidade e baixa para o portão. [Mapa da unidade](https://www.benditoguia.com.br/empresa/hemose-hematology-center-of-sergipe-jabotiana-aracaju-se) · [Portal de Serviços de Sergipe](https://www.se.gov.br/servicos/302). |
| LACEN | Rua Campo do Brito, 551, São José | -10.9257059 | -37.0495937 | Média para a unidade e baixa para o portão. [Mapa da unidade](https://www.benditoguia.com.br/empresa/instituto-parreiras-horta-lacen-salgado-filho-aracaju-se) · [Contrato da SES](https://saude.se.gov.br/wp-content/uploads/2025/03/CTR-101.2024.pdf). |
| SVO | Rua Campo do Brito, 551, São José | -10.9255029 | -37.0493169 | Média para a unidade e baixa para o portão. [Mapa da unidade](https://www.benditoguia.com.br/empresa/svo-servico-de-verificacao-obito-sergipe-salgado-filho-aracaju-se). |

Os pontos são candidatos de mapa para as três unidades em Aracaju/SE. A liderança confirmou que LACEN e SVO usam entradas distintas no complexo e que o SVO continua na Rua Campo do Brito. Os pontos precisam de confirmação institucional antes de serem usados para navegação até o acesso veicular. O seletor continua a consultar somente a configuração institucional no proxy.

## Regressão do seletor na revisão final

A lista abre somente com foco no campo de busca. Tab fecha a lista, as setas permitem reabri-la e Escape fecha as sugestões mantendo o foco no campo. A limpeza do ponto devolve o foco ao botão de confirmar coordenadas. Uma região de status anuncia o resultado, inclusive quando o endereço vem sem coordenadas.

- **Vitest** — 41 testes do seletor e do cliente de mapas. Inclui resposta que chega após cancelamento por edição das coordenadas, rascunho preservado, troca de registro com valor idêntico, foco da lista, GPS indisponível/timeout e fallback. A suíte completa do frontend passou em 768 testes, com typecheck e build PWA.
- **Integração PostgreSQL local** — 37 migrations e zero pendentes na composição de `develop` com #239 e #238. A suíte HTTP do #239 passou em 11 testes com role restrita, incluindo 429, Retry-After, timeout, recuperação e distinção das rotas internas. A composição passou em 2.310 testes gerais do backend, com 78 cenários condicionais ignorados nessa rodada.
- **Homologação pendente** — confirmação de cada portão e GPS físico. A adoção nos formulários de produção pertence às respectivas tarefas consumidoras. Os testes do seletor verificam o contrato com valor existente, coordenadas ausentes e controle pelo formulário.
