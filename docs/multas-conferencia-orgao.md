# Multas: acompanhamento e conferência por órgão (BL25/RF10/RN17)

Subtarefa `[FE/BE] Aprimorar acompanhamento e registrar conferência de multas por órgão`, da HU
"Garantir integridade e validação de multas e infrações". Depende do contrato da SCRUM-311 e da
decisão de vínculo da SCRUM-312.

O gestor acompanha vencimento e situação de cada multa e sabe **se**, **quando**, **por quem** e **em
qual fonte** o registro foi conferido. O sistema **não** paga, desconta, penaliza nem transfere pontos.

## Duas dimensões independentes

| Dimensão | Onde fica | Quem altera |
| :--- | :--- | :--- |
| Pagamento interno: `PENDENTE`, `PAGO`, `CANCELADO` | `multas.status_pagamento` | Edição da multa (inalterada por esta subtarefa) |
| Verificação externa | `multas_conferencias` (histórico imutável) | Registro de conferência |

Uma conferência nunca muda o pagamento interno, e nenhuma situação externa é inferida do pagamento
interno. Exemplo: a fonte exibe "quitada" e a multa continua `PENDENTE` até o gestor editar o pagamento.

## Estados

**Resultado da consulta** (o que o gestor encontrou na fonte):

| Código | Significado | Situação na fonte |
| :--- | :--- | :--- |
| `CORRESPONDENTE` | Registro localizado e os dados conferem | Obrigatória |
| `DIVERGENTE` | Registro localizado com divergência (valor, data, vencimento etc.) | Obrigatória, com observação |
| `SEM_CORRESPONDENCIA` | Nada correspondente encontrado. **Não prova ausência de multa** | Proibida |
| `FONTE_INDISPONIVEL` | Fonte fora do ar ou sem resposta. **Não prova ausência de multa** | Proibida |
| `FORA_DA_COMPETENCIA` | A fonte não cobre o órgão autuador; encaminhar ao órgão da notificação | Proibida |

**Situação exibida pela fonte:** `EM_ABERTO`, `QUITADA`, `SUSPENSA_OU_EM_RECURSO`, `BAIXADA_OU_CANCELADA`, `NAO_EXIBIDA`.

**Situação da verificação** (derivada no banco a partir da conferência com a consulta mais recente):

| Código | Rótulo na tela | Regra |
| :--- | :--- | :--- |
| `NAO_VERIFICADA` | Registro interno (não verificado) | Sem conferência |
| `CONFERIDA_MANUALMENTE` | Conferida manualmente | Última: `CORRESPONDENTE`, canal manual |
| `CONFERIDA_COM_DIVERGENCIA` | Conferida com divergência | Última: `DIVERGENTE` |
| `INCONCLUSIVA` | Conferência inconclusiva | Última: sem correspondência, indisponível ou fora da competência (o resultado continua distinto no histórico e na listagem) |
| `IDENTIFICACAO_ALTERADA` | Identificação alterada após conferência | A última conferência foi feita sobre uma versão anterior dos identificadores |
| `CONFIRMADA_INTEGRACAO` | Confirmada por integração oficial | Reservado. O banco aceita apenas o canal `MANUAL` |

**Origem da informação:** `REGISTRO_INTERNO`, `CONFERENCIA_MANUAL` e `INTEGRACAO`, com rótulos próprios.

**Vencimento** (dia civil de `America/Sao_Paulo`, calculado no banco):

| Código | Regra |
| :--- | :--- |
| `VENCIDA` | Pendente com vencimento antes de hoje |
| `VENCE_HOJE` | Pendente com vencimento hoje |
| `PROXIMA` | Pendente com vencimento entre amanhã e hoje + 7 dias, inclusive (janela provisória) |
| `NO_PRAZO` | Pendente com vencimento depois da janela |
| `SEM_VENCIMENTO` | Pendente legada sem data de vencimento |
| `ENCERRADA` | `PAGO` ou `CANCELADO` (controle interno; não diz nada sobre a fonte) |

## Versão dos identificadores

`multas.versao_identificacao` começa em 1. A trigger `trg_multas_versao_identificacao` (depois de
`trg_multas_placa_historica`) a incrementa quando órgão, auto (normalizados como na SCRUM-311), placa
histórica, veículo, data ou precisão da infração mudam, e ignora valores enviados pela aplicação. Cada conferência nova grava a versão e o snapshot de órgão, auto, placa histórica e veículo; registros anteriores à migration podem não possuir snapshot completo:

- `POST` com versão diferente da atual retorna `409 IDENTIFICACAO_DESATUALIZADA`;
- conferências antigas continuam no histórico com `identificacao_vigente: false`;
- a trigger diferida `multas_conferencias_estado` recusa (`23514`) inserção direta com versão, órgão ou
  período incoerentes, inclusive pela role da aplicação.

## Contrato da API

Perfis: `ADMINISTRADOR` e `GESTOR_FROTA` (só frota administrativa). O Gestor SVO continua sem acesso.

| Método e rota | Função |
| :--- | :--- |
| `GET /api/multas?status_pagamento=&situacao_vencimento=&situacao_verificacao=&origem_verificacao=&de=&ate=&ordenar=` | Listagem com filtros opcionais. Sem filtros, a resposta é a mesma de antes (array, mais recentes primeiro, até 200). Cada item ganha `versao_identificacao`, `situacao_vencimento` e `verificacao` |
| `GET /api/multas/resumo` (mesmos filtros) | Contagens no escopo: `total`, `total_filtrado`, pendentes, valor pendente, sem condutor e totais por vencimento, verificação e origem, com `data_referencia` |
| `GET /api/multas/conferencias/fontes` | Inventário das fontes, com competência, acesso, encaminhamento e pendências |
| `GET /api/multas/:id/conferencias` | Histórico de até 200 registros; `antes_em` e `antes_id` permitem buscar a página anterior em ordem de consulta e ID, revalidando o acesso |
| `POST /api/multas/:id/conferencias` | Registra conferência manual (`201`) e devolve `{ conferencia, verificacao }` |

`de` e `ate` são dias civis inclusivos (`[de 00:00, ate+1 00:00)` em Brasília). `ordenar` aceita
`<coluna>_asc` ou `<coluna>_desc` para as colunas da tabela: `codigo`, `infracao` (data/hora; `infracao_desc` é o
padrão), `veiculo` (placa histórica), `condutor`, `descricao` (auto de infração ou descrição), `valor`, `pontos`,
`status` (pendente, pago, cancelado) e `verificacao` (não verificada primeiro); além de `vencimento_asc`.
Valores ausentes vão por último e o desempate é a infração mais recente, depois o ID. Na frota administrativa,
condutor fora do quadro FROTA (vínculo restrito) é ordenado como sem condutor, para o nome não vazar pela ordem.
Filtro inválido ou desconhecido retorna `400`.

Corpo do `POST` (campos desconhecidos são recusados):

```json
{
  "chave_idempotencia": "5eb9596c-a09d-4ea2-89d2-6983a65e81bd",
  "fonte": "ORGAO_AUTUADOR",
  "resultado": "CORRESPONDENTE",
  "situacao_fonte": "EM_ABERTO",
  "consultado_em": "2026-11-21T09:30",
  "referencia": "Protocolo 2026/77",
  "observacao": null,
  "versao_identificacao": 1
}
```

| Erro | Quando |
| :--- | :--- |
| `400` | Fonte não habilitada, situação ausente ou indevida, divergência sem observação, data sem hora, CPF/CNH/Renavam na referência ou na observação, campo extra (ex.: `status_pagamento`) |
| `403` | Perfil sem acesso, autor inativo ou perfil divergente, veículo SVO ou vínculo fora do escopo do Gestor de Frota |
| `404` | Multa inexistente |
| `409 IDEMPOTENCIA_CONFLITANTE` | Mesma chave para multa ou conteúdo diferentes |
| `409 IDENTIFICACAO_DESATUALIZADA` | Identificadores mudaram depois da tela carregada |
| `409 MULTA_COM_CONFERENCIA` | Exclusão de multa com conferência (o histórico é preservado) |
| `422 CONSULTA_NO_FUTURO` / `CONSULTA_ANTERIOR_A_INFRACAO` | Data da consulta fora do período válido |

### Escopo, concorrência e auditoria

A transação revalida o autor ativo e seu perfil, bloqueia a multa (`FOR UPDATE`) e confere veículo e
vínculo com `FOR SHARE`, na mesma regra do histórico de vínculo. A rota repete o bloqueio de veículo
SVO para o Gestor de Frota antes do serviço. A frota é a unidade de competência do módulo de multas
(o Gestor de Frota responde pela frota administrativa). Troca de identificação e conferência
concorrentes ficam serializadas pelo bloqueio da multa: ou a conferência entra antes (e passa a
constar como `IDENTIFICACAO_ALTERADA`), ou recebe `409`.

A auditoria geral registra apenas `Multa {id}: conferência registrada ({fonte}, {resultado})`, sem
referência, observação, auto, placa ou dados pessoais. A tabela `multas_conferencias` é imutável:
triggers bloqueiam `UPDATE`, `DELETE` e `TRUNCATE`, e o provisionamento revoga esses privilégios da role
da aplicação.

## Fontes e procedimento manual por órgão

| Fonte | Canal | Competência | Encaminhamento | Situação |
| :--- | :--- | :--- | :--- | :--- |
| `ORGAO_AUTUADOR` | Manual | Autos do órgão indicado na notificação (ex.: DETRAN, DER, SMTT, PRF) | — | Habilitada; confirmar canal, acesso e custo por órgão |
| `DER_MG` | Manual | Somente autos de competência do DER/MG (consulta por placa/Renavam) | Auto de outro órgão: `FORA_DA_COMPETENCIA` e conferir no órgão autuador | Habilitada; confirmar acesso institucional e custo |
| `PORTAL_MG` | Manual | Situação do veículo para veículos elegíveis; orienta procurar o órgão da notificação para multas de outras autoridades | Multa de outra autoridade: `FORA_DA_COMPETENCIA` e conferir no órgão autuador | Habilitada; confirmar elegibilidade da frota |
| `SENATRAN_SERPRO` | Integração | Conforme a base e o órgão integrado | — | **Não habilitada**: oferta contratada e paga; gratuidade sem cartão, autorização e cobertura não comprovadas |

Protocolo (homologar com a FSPH na SCRUM-297):

1. Abrir a multa salva. Se veículo, órgão ou auto foram editados, salvar antes de conferir.
2. Escolher a fonte pela competência do órgão autuador. A tela mostra a competência e o encaminhamento.
3. Consultar no canal oficial com o próprio acesso institucional. Placa e Renavam são usados só na fonte;
   o sistema não guarda Renavam nem documento pessoal.
4. Registrar data e hora da consulta, resultado e, se o registro foi localizado, a situação exibida.
5. Referência mínima: protocolo ou código da consulta. Não anexar documento nem informar CPF, CNH ou Renavam.
6. Divergência: descrever o que diverge. Pagamento, desconto ou recurso seguem fora do sistema.
7. Fonte indisponível ou sem correspondência: registrar o resultado e repetir depois, ou consultar o órgão
   autuador. Nenhum desses resultados prova que não há multa.
8. Fora da competência: registrar `FORA_DA_COMPETENCIA` e conferir pelo `ORGAO_AUTUADOR`.

## Inventário por órgão

`npm --prefix src/backend run db:inventariar-orgaos-multas` executa uma consulta somente leitura com a
role da aplicação. Por órgão normalizado, devolve total, divisão por frota, pendentes, pendentes sem
vencimento, multas com conferência, última consulta e contagem por fonte e resultado. Não devolve auto,
placa, motorista, referência nem observação. Use a saída para preencher, por órgão, canal oficial, acesso
institucional, custo, dados mínimos e cobertura, e anexe-a à evidência da issue.

## Listagem, limite e contagem

A listagem mantém o contrato de array e o limite de 200 por página. `busca` (até 120 caracteres)
consulta auto, órgão, placas, ID, descrição e motorista autorizado no servidor; `pagina` (a partir de 1)
permite percorrer o resultado. O resumo informa o total filtrado; se falhar, a tela não apresenta
os valores da página como totais gerais.

## Propostas sujeitas à aprovação (não ativadas)

- **Estados de contestação e regularização** para o controle interno, por exemplo `EM_DEFESA_PREVIA`,
  `EM_RECURSO`, `REGULARIZACAO_SOLICITADA` e `REGULARIZADA`. Exigem migration que estenda
  `chk_multas_status_pagamento` e decisão sobre a transição a partir de `PENDENTE`. Até a aprovação na
  matriz complementar, os estados continuam `PENDENTE`, `PAGO` e `CANCELADO`.
- **Avisos de vencimento** para Administrador e Gestor de Frota em D-7, D-1 e D0, sobre multas
  `PENDENTE`, usando as situações já calculadas. Exigem inclusão na matriz de notificações (SCRUM-296).
  Por enquanto, há apenas indicadores e filtros na tela.
- **Integração oficial**: ativação só com autorização institucional, autenticação própria, gratuidade sem
  cartão, segurança e cobertura por órgão comprovadas. A ativação exige migration que relaxe
  `chk_multas_conferencias_canal_habilitado` e evidências de resultado, cobertura e indisponibilidade.

## Verificação em PostgreSQL descartável

Mesmo banco dedicado das suítes de multas (`frotas_pr263` em `127.0.0.1`), com role de migração e role
restrita da aplicação:

```bash
cd src/backend
npm run db:provisionar-app-user && npm run migrate && npm run db:provisionar-app-user
JWT_SECRET=... MULTAS_CONFERENCIAS_POSTGRES_TESTS=1 MULTAS_POSTGRES_TESTS=1 MULTAS_VINCULOS_POSTGRES_TESTS=1 \
  npx vitest run src/tests/multa src/tests/consultasLimitesPool.test.ts --no-file-parallelism
npm run db:inventariar-orgaos-multas
```

### Evidências locais

PostgreSQL 18 descartável, Node 24 e role restrita: migrations em banco vazio e upgrade em banco
sintético populado, seeds em banco vazio, provisionamento da role e inventário agregado. A suíte de
conferência executou 14 testes, incluindo HTTP, idempotência concorrente, rollback da transação de
auditoria, mais de 200 multas e conferências, datas e microssegundos. O rollback da migration com
histórico foi recusado para preservar os recibos. Os builds e os testes de interface devem ser
confirmados novamente para o SHA publicado.

A homologação visual e a confirmação institucional dos canais permanecem pendentes. O inventário
local usou exclusivamente dados sintéticos e nenhuma integração externa foi consultada.

## Reenvio, precisão e competência

Cada intenção de conferência exige `chave_idempotencia` UUID. A chave é única por autor; seu
conteúdo normalizado e a multa são conferidos em transação com a auditoria. O reenvio igual retorna
o recibo original e o estado consolidado atual; uma chave reutilizada com outro conteúdo retorna
`409 IDEMPOTENCIA_CONFLITANTE`. Após resposta incerta, a tela mantém a tentativa em memória e oferece
reenvio sem alterar os dados. Recarregar ou fechar a página perde a tentativa local: consulte o
histórico autorizado antes de iniciar outra intenção.

O banco compara `INSTANTE` pelo instante completo; `DATA` e `LEGADO_DESCONHECIDO` usam o dia civil em
`America/Sao_Paulo`. O legado não comprova horário. Ao alterar data ou precisão, a versão da
conferência muda sem alterar a definição de unicidade forte. A tolerância de futuro é de cinco minutos.

DER/MG e Portal MG são fontes manuais, sem homologação institucional implícita. Se o órgão informa
explicitamente outra UF por sufixo, a API recusa correspondência, divergência ou ausência nessas fontes e orienta o
canal oficial do autuador. O DER/MG também não é tratado como fonte competente para a PRF. Nos demais casos a cobertura precisa ser verificada; registrar manualmente
não equivale a confirmação automática. A integração SENATRAN/Serpro continua desabilitada. Para o
inventário institucional, registre para cada órgão o canal oficial candidato, competência conhecida,
dados necessários, forma de acesso, custo conhecido ou pendente, autorização, limitações e o
encaminhamento para o órgão quando a fonte não cobrir o auto. Não insira dados pessoais em textos
livres; a filtragem de formatos reconhecíveis não garante ausência absoluta de dados pessoais.
