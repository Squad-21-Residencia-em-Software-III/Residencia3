# SCRUM-271 · Proteção do portal SVO

O portal SVO coordena cotas compartilhadas no PostgreSQL (`limites_portal_svo`) com orçamento reservado para o cadastro de óbitos e isolamento das rotas auxiliares, além de limite por IP ou prefixo IPv6 (`/56`) em todas as operações:

- **Cadastro (`cadastrar`, orçamento reservado):** 12/min por IP/prefixo, 12 por janela de 10 s (`cadastrar:rajada`), 40/min global (`cadastrar`) e 4 requisições simultâneas por processo. Saturação em acompanhamento, recuperação ou geocodificação nunca consome o orçamento do cadastro.
- **Rotas auxiliares (`geocodificar`, `acompanhar`, `recuperar`):** dividem o teto auxiliar de 16 por janela de 10 s (`portal:auxiliar:rajada`) e 40/min (`portal:auxiliar:minuto`), somado às cotas próprias:
  - `geocodificar`: 12/min por IP/prefixo, 18/min global e 2 simultâneas por processo (limita chamadas ao ViaCEP e Photon).
  - `acompanhar` (inclui consulta POST/GET, correção e pedido de cancelamento): 20/min por IP/prefixo, 40/min global e 4 simultâneas por processo.
  - `recuperar`: 15/min por IP/prefixo, 30/min global e 4 simultâneas por processo.

Esses valores iniciais devem ser medidos com tráfego de homologação, incluindo múltiplos usuários no mesmo NAT hospitalar. Respostas 429 informam quando repetir usando o cabeçalho `Retry-After`.

O contador usa o IP identificado pelo caminho Vercel ou Render descrito em [Segurança HTTP](seguranca-http.md). O armazenamento transitório guarda somente chave derivada por HMAC, escopo, janela e contagem. A limpeza de registros vencidos (até 50 linhas por lote com `FOR UPDATE SKIP LOCKED`) ocorre em transação curta separada, fora da transação quente das cotas, evitando prolongar locks sob carga.

O portal aceita apenas CEP ou coordenadas para geocodificação. Busca de texto livre, unidades e trajetos seguem no proxy interno autenticado. O mapa público exige as flags de portal e mapa SVO. O fluxo de cadastro exige a flag de portal, corpo JSON de até 100 KB e honeypot (`website_hp`) vazio ou ausente — o honeypot é verificado dentro da cota de cadastro para que automações abusivas consumam a cota por IP antes de receber 400.

A SCRUM-264 fornece a transação de criação, publicação de S1 e replay persistente. O detalhe de triagem retorna o booleano derivado `possivel_duplicidade` para registros externos com igualdade textual exata em `documento_falecido` (não nulo, não anonimizado/expurgado) e `data_hora_ocorrencia` com diferença de até cinco minutos, apoiado pelo índice parcial `idx_svo_dados_externos_duplicidade`. Trata-se de um indicador conservador para apoio à triagem — não prova duplicidade nem normaliza variações livres não padronizadas, preserva ambas as ocorrências na fila e nunca expõe CPF/documento fora do escopo autorizado.

O acompanhamento da SCRUM-266 e as alterações públicas da SCRUM-268 mantêm flag independente (`acompanhamentoExterno`). O limitador contra enumeração e força bruta (`limitarTentativasAcompanhamentoExterno`, 15 falhas em 15 minutos por IP) contabiliza exclusivamente falhas reais de entrada/credencial (`400`, `401`, `404`), ignorando `429` (`PORTAL_LIMITE`), `5xx` (infraestrutura/timeout) e `409` (conflito com credencial válida) para evitar falso bloqueio de hospitais sob NAT.

Cadastro, consulta, correção, pedido de cancelamento, recuperação e geocodificação liberam a vaga de concorrência somente quando o controlador conclui, falha ou termina o cancelamento (mesmo que um timeout ou queda de conexão encerre a resposta antes).

## Desafio antirrobô

O núcleo autohospedado do ALTCHA é gratuito, roda sem cookies ou rastreamento de terceiros e declara acessibilidade WCAG 2.2 AA. É candidato a um piloto com desafio acionado pela política do portal em caso de abuso. A FSPH precisa validar acessibilidade no fluxo completo, latência e uso de bateria em aparelhos modestos e um canal assistido para quem não conseguir responder. [Documentação do ALTCHA](https://altcha.org/docs/open-source-vs-paid/).

O Turnstile oferece plano gratuito, mas encaminha a verificação a um terceiro e exige análise do adendo de privacidade. A decisão institucional cobre a escolha, os dados tratados e a ativação. O fluxo manual continua independente do mapa. [Planos Turnstile](https://developers.cloudflare.com/turnstile/plans/) · [Adendo de privacidade](https://www.cloudflare.com/turnstile-privacy-policy/).
