# SCRUM-310: conferência manual da CNH

O responsável registra como a habilitação foi conferida. O gestor vê a data, a fonte, o autor e o resultado, inclusive quando a conferência fica inconclusiva.

A entrega é **manual**. Não há consulta automática a órgão de trânsito.

A funcionalidade fica desligada (`CONFERENCIA_CNH_ATIVA=false` e `VITE_CONFERENCIA_CNH_ATIVA=false`) até o aceite da FSPH sobre os pontos da seção [Pendências institucionais](#pendências-institucionais).

Depende de:
- SCRUM-308, para o contrato da CNH, a competência e `X-Versao-CNH`;
- SCRUM-309, para a situação cadastral `situacao_cnh`.

## Fontes e viabilidade

| Fonte | Situação | Motivo |
|---|---|---|
| Portal de Serviços SENATRAN (validação de CNH) | **Aceita como fonte manual** (`PORTAL_SENATRAN`) | A validação é feita no portal, com login e campos do documento. O sistema só registra que a consulta foi feita e o resultado; não guarda o que foi digitado nem a resposta do portal. |
| CNH Digital apresentada pelo titular | **Aceita como fonte manual** (`CNH_DIGITAL_APRESENTADA`) | Conferência visual no aparelho do titular, sem cópia. |
| Documento físico apresentado | **Aceita como fonte manual** (`DOCUMENTO_FISICO_APRESENTADO`) | Conferência visual do documento impresso, sem cópia. |
| API Consulta Online (Serpro), catálogo e preços | **Não ativada** | A oferta pública pesquisada exige autorização, contratação, preço por faixa de consultas e certificado digital. Isso excede o limite de custo atual. |

O banco aceita só `modo = 'MANUAL'`. O valor `INTEGRACAO_OFICIAL` não passa na validação da API nem na restrição do banco.

Para propor uma integração, uma nova issue precisa comprovar:
- autorização formal da FSPH e do órgão competente para a finalidade;
- campos autorizados, que devem ser só os necessários;
- forma de autenticação e guarda de credenciais fora do código e do banco da aplicação;
- limites de uso e tratamento de indisponibilidade, que deve resultar em `FONTE_INDISPONIVEL` e nunca em estado positivo;
- trilha de auditoria;
- **ausência de cartão, cobrança ou franquia paga**, com evidência documental;
- homologação em ambiente de teste.

Só depois disso entra uma migration que amplie o `CHECK` de `modo`.

## Procedimento de conferência

O responsável é quem tem competência sobre o motorista:
- Administrador, para FROTA e SVO;
- Gestor de Frota, para FROTA;
- Gestor SVO associado à unidade SVO, para SVO.

1. Abra **Equipe › Motoristas** e escolha **Conferências** na linha do motorista. O diálogo mostra:
   - a situação cadastral (SCRUM-309);
   - o estado da última conferência;
   - o histórico.
2. Consulte a fonte por um canal autorizado.
   - **Portal SENATRAN:** só pela conta e pelo canal definidos pela FSPH. Pode ser uma conta institucional ou uma confirmação apresentada pelo titular. **Nunca** peça ao motorista senha, código de segurança ou código de verificação, e não os digite no sistema.
   - **CNH Digital ou documento físico:** confira na presença do titular, sem fotografar nem copiar.
3. Compare o número, a categoria e a validade com o cadastro mostrado no sistema.
4. Registre o resultado:
   - **Confere com o cadastro:** número, categoria e validade coincidem e a fonte não indica impedimento.
   - **Divergente do cadastro:** algum dado difere, ou a fonte indica impedimento. Descreva o tipo da divergência, por exemplo "categoria impressa diferente", sem copiar números.
   - **Inconclusiva:** não foi possível concluir, por exemplo por foto ilegível ou dados não exibidos.
   - **Fonte indisponível:** a fonte não respondeu ou estava fora do ar.
5. Informe a data em que a fonte foi consultada. Ela pode ser anterior à data do registro.
6. A justificativa é obrigatória quando o resultado não é "Confere". Ela é curta (até 280 caracteres) e **sem** CPF, número da CNH, códigos ou senhas: o sistema recusa textos com 6 ou mais dígitos seguidos.
7. Se a CNH for corrigida depois, a conferência anterior passa a aparecer como "não aplicável" e a situação volta a pedir nova conferência.

**Nunca registrar:**
- credenciais pessoais;
- código de segurança;
- CPF;
- cópia integral do documento;
- resposta bruta do portal ou de API.

Nada disso é armazenado, registrado em log ou enviado por Push.

## Estados

O estado é calculado pela última conferência e pela revisão atual da CNH (`estadoConferencia`):

| Estado | Quando | Positivo? |
|---|---|---|
| `NAO_VERIFICADA` | nenhuma conferência | não |
| `CONFERIDA_MANUALMENTE` | última conferência com `CONFERE`, na revisão atual | **sim, como resultado declarado**; não é condição oficial |
| `DIVERGENTE` | última com `DIVERGENTE` | não |
| `INCONCLUSIVA` | última com `INCONCLUSIVA` | não |
| `FONTE_INDISPONIVEL` | última com `FONTE_INDISPONIVEL` | não |
| `NAO_APLICAVEL_APOS_ALTERACAO` | a CNH foi editada depois da última conferência | não |

A conferência **não bloqueia** escala, agendamento nem liberação. Bloquear por conferência divergente ou ausente seria uma política nova e fica pendente de aprovação (SCRUM-298).

O campo `situacao_cnh.conferencia` da SCRUM-309 continua `NAO_REALIZADA`, que significa "sem conferência oficial ou integração". A conferência manual fica em `conferencia_cnh`.

## Modelo de dados

A migration é `20261130120000_scrum_310_conferencias_cnh.js`.

- **`motoristas.revisao_cnh`**
  - É `integer NOT NULL DEFAULT 1`.
  - Sobe a cada edição que muda número, categoria ou validade (`motoristaModel.atualizarCnh`).
  - Por ela a conferência sabe a qual versão se refere sem guardar o número nem um hash dele, que seria fácil de reverter.
- **`conferencias_cnh`**, só de acréscimo:

  | Coluna | Conteúdo |
  |---|---|
  | `id` | identificador |
  | `motorista_id` | motorista conferido |
  | `revisao_cnh` | revisão da CNH a que a conferência se refere |
  | `modo` | só `MANUAL` |
  | `fonte` | fonte consultada |
  | `resultado` | resultado declarado |
  | `data_conferencia` | data observada |
  | `registrado_em` | instante da gravação |
  | `autor_id` | autor autenticado |
  | `justificativa` | até 280 caracteres; obrigatória fora de `CONFERE` por `CHECK` |
  | `chave_idempotencia` | `uuid UNIQUE` |

  - O trigger `trg_conferencias_cnh_imutavel` recusa UPDATE.
  - `scripts/provisionar-usuario-app.cjs` revoga `UPDATE`, `DELETE` e `TRUNCATE` da role da aplicação e falha a validação se o privilégio voltar (`podeAlterarConferenciasCnh`).
  - A FK é `RESTRICT`: um motorista com conferências não pode ser apagado.
- **Auditoria:** cada gravação gera `CONFERIU_CNH motorista=X conferencia=Y fonte=F resultado=R` no módulo `MOTORISTAS`, na mesma transação. A justificativa não entra na auditoria.

## API

As duas rotas passam por `autenticar`, `autorizar(ADM, GF, GS)`, `exigirAssociacaoSvo` e `exigirConferenciaCnh`. A última responde 404 com a flag desligada, depois da autorização: perfis sem permissão recebem 403 em qualquer estado da flag.

### `GET /motoristas/:id/conferencias`

```ts
{
  motorista: { id, nome, tipo_motorista, situacao_cnh, versao_cnh },
  estado: EstadoConferenciaCnh,
  historico: Array<{
    id, motorista_id, revisao_cnh, modo: 'MANUAL', fonte, resultado,
    data_conferencia: 'AAAA-MM-DD', registrado_em: 'AAAA-MM-DDTHH:MM:SSZ',
    autor_id, autor_nome, justificativa: string | null, aplicavel: boolean
  }>  // mais recente primeiro, até 100
}
```

A resposta não traz o número da CNH nem a chave de idempotência.

### `POST /motoristas/:id/conferencias`

- **Headers:**
  - `Idempotency-Key: <uuid>`, obrigatório;
  - `X-Versao-CNH: <versao_cnh do GET>`.
- **Corpo:** `{ fonte, resultado, data_conferencia, justificativa? }`, validado com `.strict()`.
  - `modo`, `autor_id`, `revisao_cnh`, `cpf` ou qualquer outro campo dão 400.
  - `data_conferencia` deve existir no calendário, ser a partir de 2000-01-01 e não estar no futuro (dia civil de Brasília).

| Resposta | Quando |
|---|---|
| `201` | gravada |
| `200` | mesma chave e mesmo conteúdo já gravados (retry); devolve o registro original sem gravar de novo |
| `400` | validação (`detalhes[]`), `IDEMPOTENCIA_INVALIDA` ou `VERSAO_CNH_INVALIDA` |
| `403` | perfil sem competência, autor inativo, ou Gestor SVO sem associação |
| `404` | motorista inexistente **ou fora da operação do autor** (mesma resposta, sem dados), ou flag desligada |
| `409 CNH_DESATUALIZADA` | a CNH mudou depois do GET; recarregue e confira de novo |
| `409 IDEMPOTENCIA_CONFLITO` | a chave já foi usada com outro conteúdo |

### Idempotência e falhas

- O motorista fica travado (`FOR UPDATE`) durante a gravação, o que serializa conferências e edições da CNH.
- Inserção e auditoria estão na mesma transação. Se qualquer passo falhar, nada fica gravado.
- A busca pela chave vem antes da checagem de versão, para que um retry depois de uma edição devolva o registro original.
- Na corrida entre envios simultâneos com a mesma chave, o índice único decide e quem perde relê o registro vencedor.
- O frontend gera a chave ao abrir o formulário e **reaproveita a chave** depois de falha de rede ou erro 5xx. Ela é renovada depois de um sucesso, de `CNH_DESATUALIZADA` e de `IDEMPOTENCIA_CONFLITO`.

## Retenção

**Pendente de definição da FSPH.** Não há rotina de expurgo, e os prazos da SCRUM-295 (dados geográficos e SVO externo) **não** se aplicam por analogia.

Até a definição:
- o histórico é preservado;
- a role da aplicação não consegue apagá-lo;
- um expurgo futuro exigirá uma rotina própria, com role dedicada, no padrão da SCRUM-295.

## Rollback

1. **Operacional:** desligue `CONFERENCIA_CNH_ATIVA` e `VITE_CONFERENCIA_CNH_ATIVA`.
   - As rotas passam a responder 404.
   - A lista deixa de consultar e expor conferências.
   - O histórico fica preservado.
2. **Código:** reverter o commit não exige mudança no banco.
   - A coluna `revisao_cnh` tem default e não afeta as consultas antigas.
   - A tabela fica sem uso.
3. **Migration:** o `down` **apaga o histórico** (tabela, trigger e coluna). Use só em QA ou com o aceite explícito de quem responde pela retenção.

## Pendências institucionais

| Ponto | Situação |
|---|---|
| Responsáveis pela conferência por unidade | pendente; hoje vale a competência da 308 |
| Finalidade e base legal | pendente |
| Fontes permitidas e canal: conta institucional ou confirmação do titular | pendente; as três fontes manuais estão modeladas |
| Frequência (por admissão, renovação ou periódica) | pendente; não há lembrete nem prazo |
| Retenção do histórico | pendente |
| Órgão competente para consultas oficiais | pendente |
| Efeito de conferência divergente ou ausente na escala | pendente (SCRUM-298); hoje não bloqueia |

## Evidências

As evidências executadas e as não executadas estão no PR da SCRUM-310.
