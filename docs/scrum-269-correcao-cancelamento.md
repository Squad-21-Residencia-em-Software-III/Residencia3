# SCRUM-269: correção e pedido de cancelamento no portal (front)

## O que existe

Na tela pública de acompanhamento, logo abaixo do resultado da consulta, há dois blocos separados.

- **Corrigir contato ou local**
  - Campos: telefone, e-mail, endereço, número ou "sem número", complemento e ponto de referência.
  - Os dados atuais não aparecem, porque são pessoais: a pessoa digita só o que quer trocar, e só os campos preenchidos são enviados.
- **Pedir cancelamento**
  - Pede motivo e a confirmação "o chamado só é cancelado se a equipe aceitar".
  - Depois de enviar, a tela diz que o chamado continua ativo até a decisão. Nunca diz "cancelado" antes disso.
  - O pedido aparece como pendente, aceito ou negado, com a resposta pública da equipe. A resposta interna nunca aparece.

Comportamento comum aos dois:

- **O servidor decide o que pode:** `pode_corrigir` e `pode_pedir_cancelamento`. A tela só esconde o que ele disse que não pode, e fecha o formulário se a permissão sumir.
- **Repetir não duplica:** uma chave de idempotência por tentativa. Reenviar depois de falha de rede usa a mesma chave; mudar os dados cria outra.
- **Conflito (409):** a consulta é recarregada sem tirar o resultado da tela. O formulário continua preenchido e nada é reenviado sozinho.
- **Credencial recusada** (401, 403, 404, 410): apaga o resultado e mostra a mensagem genérica de sempre.
- **Sigilo:** a credencial fica só na memória da tela e vai no corpo, nunca na URL nem em storage. A chamada é pública: sem token, sem cookies, sem cache.
- **Acessibilidade:** as ações ficam fora da região viva do resultado, para o leitor de tela não repetir o cartão a cada mudança.

Chave: `VITE_CORRECAO_EXTERNA_SVO_ATIVA` (`correcaoExternaSvo`), que só vale com o acompanhamento externo ligado. Desligada, a tela continua só consultando, igual a antes.

## Contrato da SCRUM-268 (back, PR #271)

O back da 268 entrou na develop pelo PR #271 e segue este contrato. Se mudar, o ajuste fica em `services/api/correcaoExternaApi.ts` e `services/api/solicitacaoExternaApi.ts`.

### Consulta (`POST /api/solicitacoes-svo/externas/acompanhamento`): campos novos na resposta

```json
{
  "versao": 3,
  "pode_corrigir": true,
  "pode_pedir_cancelamento": true,
  "pedido_cancelamento": null
}
```

`pedido_cancelamento`, quando existir:

```json
{ "estado": "PENDENTE", "solicitado_em": "2026-11-28T10:00:00-03:00", "resposta_publica": null }
```

- **`estado`:** `PENDENTE`, `ACEITO` ou `NEGADO`.
- **Os quatro campos vêm juntos ou não vêm:** se faltar só um, é resposta inválida. Sem nenhum deles, é o back antigo, e a tela não oferece ações.
- **Pedido pendente com chamado encerrado:** é válido. A equipe pode cancelar, concluir ou recusar o chamado por outro caminho antes de decidir o pedido; a tela mostra o pedido sem dizer que o chamado continua ativo.

### `POST /api/solicitacoes-svo/externas/correcao`

- **Cabeçalho:** `Idempotency-Key`.
- **Corpo:** `{ protocolo, credencial, versao, ...campos }`. Os campos possíveis são `telefone_solicitante`, `email_solicitante`, `local_ocorrencia`, `numero_imovel`, `sem_numero_imovel`, `complemento_ocorrencia` e `ponto_referencia`, com os mesmos limites do cadastro externo.
- **Resposta 200:** a consulta atualizada, com a `versao` nova.

### `POST /api/solicitacoes-svo/externas/pedido-cancelamento`

- **Cabeçalho:** `Idempotency-Key`.
- **Corpo:** `{ protocolo, credencial, versao, motivo }`, com o motivo entre 5 e 500 caracteres.
- **Resposta 200:** a consulta atualizada, com `pedido_cancelamento.estado = "PENDENTE"`. O estado do chamado não muda.

### Erros

- **409 `VERSAO_DESATUALIZADA`:** outra alteração aconteceu antes.
- **409 `CORRECAO_NAO_PERMITIDA` ou `CANCELAMENTO_NAO_PERMITIDO`:** o estado atual não permite.
- **400/422:** dado inválido, com mensagem para o público.
- **401:** credencial ou protocolo inválido. É a mesma resposta genérica da consulta.
- **429:** limite do portal.

## O que falta

1. ~~Rotas da SCRUM-268~~: entregues no PR #271, com autorização, versão e idempotência no servidor.
2. **Endereço pelo mapa** (SCRUM-277, opcional): hoje o endereço é digitado.
3. **Homologação com HTTP real:** conflito, queda de rede depois de gravar e credencial expirada.

## Salvaguardas do frontend

A tela bloqueia consulta concorrente durante a escrita e aguarda a revalidação após conflito. Em caso de resultado incerto, a repetição manual usa o payload, a versão e a chave originais em memória. A atualização manual pode recuperar a leitura quando a revalidação falha. Trocar o protocolo ou a credencial descarta a tentativa e invalida respostas tardias.

Campos em branco são omitidos. A semântica de remoção explícita e a transição persistida entre imóvel numerado e sem número precisam ser confirmadas pela SCRUM-268. A resposta de escrita precisa identificar o mesmo protocolo e trazer ações completas, versão avançada e, para cancelamento, o pedido registrado. A flag permanece desligada até validar as rotas, a política de replay e a projeção pública por HTTP real.

## Conferência com o back da 268 (PR #271)

- Rotas, corpo, `Idempotency-Key` (o UUID do front passa no formato `^[A-Za-z0-9._:-]{8,120}$`) e campos permitidos batem.
- Os limites de cada campo batem com `LIMITES_SOLICITACAO_EXTERNA`; o motivo passou a ter mínimo de 5 caracteres.
- Repetir a mesma chave devolve a consulta atual, com versão maior que a enviada, então a tela reconhece como repetição.
- Códigos novos tratados: `CORRECAO_SEM_ALTERACOES`, `LIMITE_VERSAO_DADOS` e `CONFLITO_IDEMPOTENCIA` (este último cai no 409 genérico, com revalidação).
- O back aceita `null` em complemento e ponto de referência para apagar o valor. A tela ainda não oferece essa remoção.
