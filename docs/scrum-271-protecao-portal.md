# SCRUM-271 · Proteção do portal SVO

O portal SVO combina duas camadas integradas com orçamento reservado para o cadastro de óbitos e isolamento das rotas auxiliares e internas:

## 1. Camada geral de entrada (`limitarPorTipoDeOperacao`)

Aplicada em `/api` antes do parser JSON e das rotas (mantendo `Cache-Control: private, no-store`, limite de 100 KB, concorrência global e timeout), classifica explicitamente método e caminho efetivo (compatível com Express: insensível a maiúsculas/minúsculas, barra final simples opcional e `GET`/`HEAD` nas rotas de leitura), sem exclusão ampla por prefixo, header ou parâmetro:

- **Cadastro público (`limitarPortalSvoCadastro`, `POST /api/solicitacoes-svo/externas`):** contador próprio por IP/minuto (`RATE_LIMIT_ESCRITA_POR_MIN`), isolado das operações auxiliares públicas e das rotas internas. Limita inclusive flags desligadas, corpos malformados, tokens inválidos e abusos antes do parser JSON.
- **Auxiliares públicos de escrita (`limitarPortalSvoAuxiliarEscrita`, `POST` em `/acompanhamento`, `/recuperar-comprovante`, `/correcao` e `/pedido-cancelamento`):** contador próprio por IP/minuto (`RATE_LIMIT_ESCRITA_POR_MIN`), impedindo que rajadas auxiliares bloqueiem o cadastro ou contaminem as escritas internas no mesmo NAT institucional.
- **Auxiliares públicos de leitura (`limitarPortalSvoAuxiliarLeitura`, `GET`/`HEAD` em `/acompanhamento/:protocolo`, `/portal-svo/mapas/buscar` e `/portal-svo/mapas/reverso`):** contador próprio por IP/minuto (`RATE_LIMIT_LEITURA_POR_MIN`), isolado do cadastro e da leitura interna.
- **Rotas internas e caminhos não reconhecidos:** continuam sujeitos aos limitadores gerais `limitarLeitura` e `limitarEscrita`, preservando os contadores dedicados de `/auth/login` e `/auth/refresh`.

## 2. Cotas persistentes PostgreSQL (`limites_portal_svo`) e concorrência por operação

Coordenadas no PostgreSQL com relógio do banco (`transaction_timestamp()`) e atualização atômica por IP ou prefixo IPv6 (`/56`), com **rajada e cota por IP validadas antes dos tetos globais compartilhados** (para que nenhuma origem isolada consiga saturar o orçamento dos demais hospitais) e **checagem barata pré-cota global** (honeypot preenchido ou entrada estruturalmente inválida cobra apenas a cota por IP, sem tocar nos contadores globais):

- **Cadastro (`cadastrar`, orçamento reservado):** 6/10 s e 12/min por IP/prefixo, 36/10 s (`cadastrar:rajada`) e 120/min (`cadastrar`) globais e 4 requisições simultâneas por processo. Saturação em acompanhamento, recuperação ou geocodificação não consome o orçamento do cadastro em nenhuma das duas camadas; um único IP abusivo também não consegue drenar o orçamento global de cadastro de outros hospitais.
- **Rotas auxiliares (`geocodificar`, `acompanhar`, `recuperar`):** dividem o teto auxiliar global de 80/10 s (`portal:auxiliar:rajada`) e 240/min (`portal:auxiliar:minuto`), somado às cotas por IP e por operação:
  - `geocodificar`: 6/10 s e 12/min por IP/prefixo, 60/min global e 2 simultâneas por processo (limita chamadas ao ViaCEP e Photon).
  - `acompanhar` (inclui consulta POST/GET, correção e pedido de cancelamento): 16/10 s e 20/min por IP/prefixo, 120/min global e 4 simultâneas por processo.
  - `recuperar`: 8/10 s e 15/min por IP/prefixo, 90/min global e 4 simultâneas por processo.

Esses valores são parâmetros iniciais de proteção (não SLA nem garantia de atendimento) e devem ser medidos em homologação controlada antes da definição institucional, incluindo múltiplos usuários no mesmo NAT hospitalar. Respostas 429 informam quando repetir usando o cabeçalho `Retry-After` e mensagens neutras.

**Isolamento de cotas vs. capacidade de infraestrutura:** o isolamento garante que cotas de entrada e cotas PostgreSQL das operações auxiliares não derrubem o orçamento reservado de cadastro. O teto global de concorrência do processo (`MAX_REQUISICOES_SIMULTANEAS`, padrão 50, onde as auxiliares ocupam no máximo 2 + 4 + 4 = 10 vagas simultâneas), o pool do banco e os recursos da instância continuam protegendo o servidor contra exaustão (503) — não há promessa de disponibilidade absoluta perante saturação total de infraestrutura compartilhada.

O contador usa o IP identificado pelo caminho Vercel ou Render descrito em [Segurança HTTP](seguranca-http.md). O armazenamento transitório guarda somente chave derivada por HMAC, escopo, janela e contagem. A limpeza de registros vencidos (até 50 linhas por lote com `FOR UPDATE SKIP LOCKED`) ocorre em segundo plano, limitada a no máximo uma execução a cada 30 s e fora da transação quente e da vaga de concorrência das cotas.

O portal aceita apenas CEP ou coordenadas para geocodificação. Busca de texto livre, unidades e trajetos seguem no proxy interno autenticado. O mapa público exige as flags de portal e mapa SVO. O fluxo de cadastro integra a política de acesso da SCRUM-272 (`verificarAcessoPortalSvo`), exige a flag `portalSvo`, corpo JSON de até 100 KB e honeypot (`website_hp`) vazio ou ausente — honeypot preenchido e entradas inválidas consomem apenas a cota por IP antes de receber 400, preservando o orçamento global de cadastro.

A SCRUM-264 fornece a transação de criação, publicação de S1 e replay persistente. O detalhe de triagem retorna o booleano derivado `possivel_duplicidade` para registros externos com igualdade textual exata em `documento_falecido` (não nulo, não anonimizado/expurgado) e `data_hora_ocorrencia` com diferença de até cinco minutos, apoiado pelo índice parcial `idx_svo_dados_externos_duplicidade`. Trata-se de um indicador conservador para apoio à triagem — não prova duplicidade nem normaliza variações livres não padronizadas, preserva ambas as ocorrências na fila e nunca expõe CPF/documento fora do escopo autorizado.

O acompanhamento da SCRUM-266 e as alterações públicas da SCRUM-268 mantêm flag independente (`acompanhamentoExterno`). O limitador contra enumeração e força bruta (`limitarTentativasAcompanhamentoExterno`, 15 falhas em 15 minutos por IP) verifica imediatamente em memória se o IP já está bloqueado **antes** da cota PostgreSQL (recusando sem tocar no banco nem gastar cota compartilhada); para IPs ainda não bloqueados, contabiliza dentro da proteção do portal apenas falhas reais de entrada/credencial (`400`, `401`, `404`), ignorando `429` (inclusive em rajadas paralelas), `5xx` (infraestrutura/timeout) e `409` (conflito de negócio com credencial válida) para evitar falso bloqueio de hospitais sob NAT.

Cadastro, consulta, correção, pedido de cancelamento, recuperação e geocodificação liberam a vaga de concorrência somente quando o controlador conclui, falha ou termina o cancelamento (mesmo que um timeout ou queda de conexão encerre a resposta antes).

## 3. Pendências de homologação e liberação pública

- Validação em ambiente autorizado do caminho real Vercel–Render, NAT institucional e medição de capacidade hospedada antes de fixar limites definitivos (sem teste de carga não autorizado em produção).
- Integração visual e homologação ponta a ponta de triagem/duplicidade (SCRUM-270) e fluxos externos (SCRUM-273).
- Manter flags públicas desligadas até aprovação institucional.

## Desafio antirrobô

O núcleo autohospedado do ALTCHA é gratuito, roda sem cookies ou rastreamento de terceiros e declara acessibilidade WCAG 2.2 AA. É candidato a um piloto com desafio acionado pela política do portal em caso de abuso. A FSPH precisa validar acessibilidade no fluxo completo, latência e uso de bateria em aparelhos modestos e um canal assistido para quem não conseguir responder. [Documentação do ALTCHA](https://altcha.org/docs/open-source-vs-paid/).

O Turnstile oferece plano gratuito, mas encaminha a verificação a um terceiro e exige análise do adendo de privacidade. A decisão institucional (SCRUM-296/298) cobre a escolha, os dados tratados, acessibilidade, alternativa assistida e a ativação. O fluxo manual continua independente do mapa. [Planos Turnstile](https://developers.cloudflare.com/turnstile/plans/) · [Adendo de privacidade](https://www.cloudflare.com/turnstile-privacy-policy/).
