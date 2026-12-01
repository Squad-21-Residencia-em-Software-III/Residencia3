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
   - o estado da conferência que prevalece (ver [Estados](#estados));
   - o histórico;
   - os **dados do cadastro a comparar** (número, categoria, validade e revisão), lidos do detalhe protegido da SCRUM-308 (`GET /motoristas/:id`), com a mesma versão (`versao_cnh`) que vai no registro. Se as duas leituras vierem de revisões diferentes, o diálogo pede nova carga em vez de misturá-las.
2. Consulte a fonte por um canal autorizado.
   - **Portal SENATRAN:** só pela conta e pelo canal definidos pela FSPH. Pode ser uma conta institucional ou uma confirmação apresentada pelo titular. **Nunca** peça ao motorista senha, código de segurança ou código de verificação, e não os digite no sistema.
   - **CNH Digital ou documento físico:** confira na presença do titular, sem fotografar nem copiar.
3. Compare o número, a categoria e a validade com o cadastro mostrado no diálogo.
   - O número integral só aparece para quem já pode lê-lo no detalhe da 308, pela mesma competência; não há nova rota com o número, cópia, hash nem registro dele em log.
   - Sem o detalhe da 308 disponível (`MOTORISTAS_ESCRITA_ATIVA=false`, 404 ou falha), **não há confirmação positiva às cegas**: a opção "Confere" fica indisponível no diálogo e o servidor recusa `CONFERE` com `422 CONFERENCIA_SEM_DADOS_CADASTRAIS`. Resultados não positivos continuam possíveis. As flags continuam independentes; só o resultado positivo depende da leitura cadastral.
4. Registre o resultado:
   - **Confere com o cadastro:** número, categoria e validade coincidem e a fonte não indica impedimento. O diálogo exige marcar "Comparei número, categoria e validade mostrados acima".
   - **Divergente do cadastro:** algum dado difere, ou a fonte indica impedimento. Descreva o tipo da divergência, por exemplo "categoria impressa diferente", sem copiar números.
   - **Inconclusiva:** não foi possível concluir, por exemplo por foto ilegível ou dados não exibidos.
   - **Fonte indisponível:** a fonte não respondeu ou estava fora do ar.
5. Informe a data em que a fonte foi consultada (data observada). Ela pode ser anterior à data do registro (registro posterior legítimo), mas **não anterior ao início da revisão atual da CNH** (`cnh_revisada_em`): uma observação feita antes da última alteração é de outra revisão e o servidor responde `422 CONFERENCIA_ANTERIOR_A_REVISAO`. Faça uma nova conferência sobre os dados atuais. Na revisão 1 o início não é conhecido para cadastros anteriores à SCRUM-310 e não é inventado; por isso não há esse limite.
6. A justificativa é obrigatória quando o resultado não é "Confere". Ela é curta (até 280 caracteres) e **sem** CPF, número da CNH, códigos ou senhas. O sistema recusa textos com 6 ou mais dígitos seguidos, mas essa regra é só uma **mitigação**: não garante a ausência de dados pessoais ou senhas escritos por extenso. Prefira descrever o tipo da divergência ("categoria impressa diferente").
7. Se a CNH for corrigida depois, a conferência anterior passa a aparecer como "não aplicável" e a situação volta a pedir nova conferência.
8. Se a CNH mudar enquanto o diálogo está aberto, o registro recebe `409 CNH_DESATUALIZADA`. O diálogo **descarta a declaração inteira** (fonte, data, resultado, confirmação de comparação e justificativa), recarrega os dados e exige nova comparação e nova escolha. O resultado antigo nunca é reenviado com a versão nova.

**Nunca registrar:**
- credenciais pessoais;
- código de segurança;
- CPF;
- cópia integral do documento;
- resposta bruta do portal ou de API.

O sistema não tem campo para nada disso e não envia a justificativa para log, auditoria ou Push. A recusa de sequências de dígitos na justificativa reduz o risco, mas não garante que texto livre não contenha dados pessoais: a responsabilidade de não escrevê-los continua com quem registra.

## Estados

O estado é calculado pela **conferência que prevalece** e pela revisão atual da CNH (`estadoConferencia`). A ordem de registro não decide sozinha. A regra (`conferenciaCnhModel.ultimasPorMotoristas`) é:

1. só conferências da **revisão atual** valem para os dados atuais;
2. entre elas, prevalece a **observação mais recente** (`data_conferencia`). Assim, uma observação antiga registrada depois não oculta uma divergência observada mais tarde;
3. no **mesmo dia observado**, prevalece o registro mais recente (correção do próprio dia);
4. sem conferência da revisão atual, mas com conferências de revisões anteriores, o estado é `NAO_APLICAVEL_APOS_ALTERACAO`.

O histórico continua ordenado pelo registro (mais recente primeiro) e é preservado por inteiro. Cada item traz `prevalente: true|false`, e o diálogo marca o que "define a situação atual". O registro mais recente e a informação atual de conferência são, portanto, coisas distintas.

| Estado | Quando | Positivo? |
|---|---|---|
| `NAO_VERIFICADA` | nenhuma conferência | não |
| `CONFERIDA_MANUALMENTE` | a que prevalece tem `CONFERE` | **sim, como resultado declarado**; não é condição oficial |
| `DIVERGENTE` | a que prevalece tem `DIVERGENTE` | não |
| `INCONCLUSIVA` | a que prevalece tem `INCONCLUSIVA` | não |
| `FONTE_INDISPONIVEL` | a que prevalece tem `FONTE_INDISPONIVEL` | não |
| `NAO_APLICAVEL_APOS_ALTERACAO` | a CNH foi editada depois de todas as conferências | não |

A conferência **não bloqueia** escala, agendamento nem liberação. Bloquear por conferência divergente ou ausente seria uma política nova e fica pendente de aprovação (SCRUM-298).

O campo `situacao_cnh.conferencia` da SCRUM-309 continua `NAO_REALIZADA`, que significa "sem conferência oficial ou integração". A conferência manual fica em `conferencia_cnh`.

## Modelo de dados

A migration é `20261130120000_scrum_310_conferencias_cnh.js`.

- **`motoristas.revisao_cnh`**
  - É `integer NOT NULL DEFAULT 1`.
  - Sobe a cada edição que muda número, categoria ou validade (`motoristaModel.atualizarCnh`).
  - Por ela a conferência sabe a qual versão se refere sem guardar o número nem um hash dele, que seria fácil de reverter.
  - Entra na versão opaca `versao_cnh` (HMAC, `motoristas.cnh.v2`), que mantém o formato de 43 caracteres base64url. Como o contador só cresce, voltar aos mesmos valores (A→B→A) gera outra versão, e a versão lida em A recebe `409`. O `PATCH` da 308 e o `POST` de conferências usam a mesma função; o frontend só repassa o valor recebido.
- **`motoristas.cnh_revisada_em`**
  - É `timestamptz`, nula nos registros existentes: **não há data inventada** para alterações passadas.
  - É gravada com `now()` a cada edição que sobe `revisao_cnh`. O `CHECK chk_motoristas_cnh_revisada_em` exige que toda revisão acima de 1 tenha a data.
  - A API a expõe como dia civil de Brasília (`AAAA-MM-DD`) e a usa para recusar observações anteriores à revisão atual.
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
  motorista: { id, nome, tipo_motorista, situacao_cnh, versao_cnh, revisao_cnh, cnh_revisada_em: 'AAAA-MM-DD' | null },
  estado: EstadoConferenciaCnh,       // da conferência que prevalece
  historico: Array<{
    id, motorista_id, revisao_cnh, modo: 'MANUAL', fonte, resultado,
    data_conferencia: 'AAAA-MM-DD', registrado_em: 'AAAA-MM-DDTHH:MM:SSZ',
    autor_id, autor_nome, justificativa: string | null, aplicavel: boolean, prevalente: boolean
  }>,                                 // ordem de registro, mais recente primeiro, até limite_historico
  total_registros: number,            // total gravado; o diálogo avisa quando há recorte
  limite_historico: 100
}
```

A resposta não traz o número da CNH nem a chave de idempotência. O número para comparação vem só do detalhe da 308.

O limite de 100 registros é só de exibição: nada é descartado, e o estado é calculado sobre todo o histórico. Paginação fica para quando houver volume que a justifique.

### Resumo na lista geral (`GET /motoristas`)

A lista é operacional (disponibilidade e agendamento) e continua a mesma para quem já a recebia. O campo adicional `conferencia_cnh` é autorizado **linha a linha no servidor**, com a mesma política do histórico:
- autor ativo com perfil gerenciador (`conferirAutor`);
- Gestor SVO associado à unidade SVO;
- tipo do motorista entre os gerenciáveis do perfil (GF: `FROTA`; GS: `SVO`; ADM: ambos);
- vínculo cadastral compatível (`motoristaModel.idsNoEscopo`, mesmo critério do detalhe).

As conferências são consultadas só para os ids autorizados. Fora do escopo o campo é **omitido**, inclusive quando o cliente pede outro tipo em `tipo_motorista`, e nunca vira `NAO_VERIFICADA`. Se o resumo falhar no servidor, a lista sai sem o campo (com log `RESUMO_CONFERENCIA_CNH_FALHOU`) em vez de falhar inteira. A tela distingue:
- linha fora da operação do usuário: "—", sem ação;
- linha da operação sem `conferencia_cnh`: "Conferência indisponível", sem ação;
- `NAO_VERIFICADA`: nenhuma conferência registrada, com ação.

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
| `409 CNH_DESATUALIZADA` | a CNH mudou depois do GET (inclusive A→B→A); recarregue e confira de novo |
| `422 CONFERENCIA_SEM_DADOS_CADASTRAIS` | `CONFERE` sem a leitura cadastral da 308 disponível |
| `422 CONFERENCIA_ANTERIOR_A_REVISAO` | `data_conferencia` anterior ao início da revisão atual da CNH |
| `409 IDEMPOTENCIA_CONFLITO` | a chave já foi usada com outro conteúdo |

### Idempotência e falhas

- O motorista fica travado (`FOR UPDATE`) durante a gravação, o que serializa conferências e edições da CNH.
- Inserção e auditoria estão na mesma transação. Se qualquer passo falhar, nada fica gravado.
- A busca pela chave vem antes das checagens de versão, de leitura cadastral e de data, para que um retry genuíno (mesma chave e mesmo conteúdo) depois de uma edição devolva o registro original, com sua revisão e `aplicavel=false`, sem nova auditoria.
- Na corrida entre envios simultâneos com a mesma chave, o índice único decide e quem perde relê o registro vencedor.
- O frontend gera a chave ao abrir o formulário e **reaproveita a chave** depois de falha de rede ou erro 5xx. Ela é renovada depois de um sucesso, de `CNH_DESATUALIZADA` e de `IDEMPOTENCIA_CONFLITO`. Em `CNH_DESATUALIZADA` a declaração também é descartada (passo 8 do procedimento).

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
2. **Código:** reverter o commit (ou um roll-forward compatível) não exige mudança no banco.
   - As colunas `revisao_cnh` (com default) e `cnh_revisada_em` (nula) não afetam as consultas antigas.
   - A tabela fica sem uso, preservada com a trilha de auditoria.
3. **Migration:** o `down` é só **rollback técnico de banco sem conferências** (QA, ambiente descartável, banco sintético).
   - Ele trava `conferencias_cnh` com `LOCK TABLE ... IN ACCESS EXCLUSIVE MODE` na mesma transação do DDL e, se houver **qualquer** registro, falha com `SCRUM-310: rollback bloqueado para preservar o histórico das conferências da CNH` sem alterar nada.
   - Não há caminho de rollback destrutivo: com histórico, use os passos 1 e 2. **Não** execute `down` no Neon nem em produção.
   - A validação de migrations da CI (`scripts/validar-schema-solicitacoes-externas-svo.cjs`) prova o rollback limpo e a recusa com uma conferência gravada pela role da aplicação.

### Instruções ao DBA

- Aplicar com `npm run migrate` e reprovisionar a role da aplicação (`npm run db:provisionar-app-user`), que revoga `UPDATE`, `DELETE` e `TRUNCATE` de `conferencias_cnh` e falha se o privilégio voltar. Os privilégios de `motoristas` são por tabela; a nova coluna não exige grant próprio.
- A migration não altera linhas: `revisao_cnh` nasce 1 e `cnh_revisada_em` nasce nula.
- A coordenação da execução segue o procedimento existente com o responsável pelas migrations (Gabriel Arruda).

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
