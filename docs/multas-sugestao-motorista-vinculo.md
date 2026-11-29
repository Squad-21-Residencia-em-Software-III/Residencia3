# Multas: sugestão de motorista e auditoria do vínculo (BL25/RN17)

Subtarefa `[BE/FE] Sugerir motoristas a partir das viagens e auditar a decisão de vínculo`, da HU
"Garantir integridade e validação de multas e infrações".

O sistema **sugere** quem pode ter conduzido o veículo e **registra** a decisão humana. Não atribui
responsabilidade legal, pontuação, desconto salarial nem penalização.

## Endpoints

Perfis: `ADMINISTRADOR` e `GESTOR_FROTA` (este só em veículo da frota administrativa). O Gestor SVO
continua sem acesso, conforme a matriz de acesso. O escopo é verificado no servidor em cada rota
(`restringirFrotaAdministrativa`) e de novo no serviço, dentro da transação de gravação.

| Método e rota | Função |
| :--- | :--- |
| `GET /api/multas/candidatos-motorista?veiculo_id=&data_infracao=` | Sugestão somente leitura. |
| `PUT /api/multas/:id/vinculo-motorista` | Única via para vincular, corrigir ou remover o motorista. |
| `GET /api/multas/:id/historico-vinculo` | Histórico saneado (autor, data, anterior → novo, motivo). |

`POST /api/multas` aceita `motorista_id` apenas com `vinculo: { origem_evidencia, evidencia_id?, motivo? }`
(mesma validação, na mesma transação). `PUT /api/multas/:id` **não altera mais o motorista**: tentar
mudá-lo devolve `409 VINCULO_EXIGE_DECISAO`. Multa com histórico não pode ser excluída
(`409 MULTA_COM_HISTORICO`).

## Como os candidatos são buscados

- Por veículo e instante. `data_infracao` sem fuso é horário civil de `America/Sao_Paulo` (como o campo
  `datetime-local` e a coluna `multas.data_infracao`, `timestamp` sem fuso); com `Z` ou offset é absoluto.
  A conversão é feita no PostgreSQL.
- Modo pela frota do veículo: `ADMINISTRATIVA` → `viagens_frota`; `SVO` → `ordens_svo` (só Administrador).
- Só deslocamentos **efetivamente realizados**: saída efetiva registrada, motorista definido e status
  diferente de cancelado. Limites da janela **inclusivos**; coincidência exata é sinalizada.
- Sem chegada/conclusão: candidato ambíguo (`JANELA_INCOMPLETA`), considerado só até
  `JANELA_ABERTA_MAXIMA_HORAS` (24 h, a confirmar com a FSPH) após a saída.
- Só planejamento: não vira candidato; apenas o aviso `SOMENTE_PLANEJAMENTO` (sem dados do registro).
- O mesmo motorista com várias ordens do mesmo deslocamento é um único candidato.
- Resposta mínima: motorista (id e nome), janela, origem, justificativa e registros de evidência. Sem
  solicitante, destino, quilometragem ou dados de solicitação SVO.
- Avisos: `NENHUM_CANDIDATO`, `CANDIDATO_UNICO`, `MULTIPLOS_CANDIDATOS`, `JANELA_INCOMPLETA`,
  `SOMENTE_PLANEJAMENTO`. Mesmo o candidato único é só sugestão.

## Decisão e auditoria

Corpo do `PUT`: `{ motorista_id | null, versao_vinculo, origem_evidencia, evidencia_id?, motivo? }`.

1. A transação bloqueia a multa (`FOR UPDATE`) e confere `versao_vinculo`. Versão diferente →
   `409 VINCULO_DESATUALIZADO` com `{ versao_atual, motorista_id_atual }`; nada é sobrescrito.
2. Revalida escopo e a evidência (recalcula os candidatos): evidência que não confirma o motorista →
   `422 EVIDENCIA_NAO_CONFIRMA`.
3. Tipo da decisão pelo estado anterior: `VINCULO`, `CORRECAO`, `REMOCAO` ou `SEM_VINCULO`.
4. Motivo obrigatório em correção, remoção, decisão manual e candidato com janela incompleta
   (`422 MOTIVO_OBRIGATORIO`). Procedimento e alçadas ainda dependem de confirmação com a FSPH.
5. Grava o vínculo com `UPDATE ... WHERE versao_vinculo = ?` e insere o registro em
   `multas_vinculos_historico` (autor, data, anterior, novo, motivo, origem, versões) e na auditoria geral.

## Interface

`ModalMulta` mostra a seleção de condutor com radios nativos (setas do teclado), justificativa ligada por
`aria-describedby`, avisos e contagem em regiões `status`, motivo e caixa de confirmação explícita. Nada é
gravado ao escolher. Na edição há "Registrar decisão de vínculo" e o histórico; em conflito de versão a
tela mostra a decisão atual e exige nova revisão.

## Pendências e premissas

- Tempos efetivos de ordens SVO vêm de `ordens_svo.data_hora_saida/data_hora_conclusao` (fluxos
  temporais da SCRUM-166); confirmar que cobrem todos os deslocamentos.
- O dicionário de dados descreve `multas.data_infracao` como `timestamptz`, mas as migrations mantêm
  `timestamp` sem fuso; esta entrega segue o comportamento real das migrations.
- Alterar veículo ou data de uma multa já vinculada não revalida o vínculo (a tela avisa para revisar).
