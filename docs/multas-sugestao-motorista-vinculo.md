# Multas: sugestão de motorista e auditoria do vínculo (BL25/RN17)

SCRUM-312, subtarefa `[BE/FE] Sugerir motoristas a partir das viagens e auditar a decisão de vínculo`, da HU
"Garantir integridade e validação de multas e infrações".

O sistema **sugere** quem pode ter conduzido o veículo e **registra** a decisão humana. Não atribui
responsabilidade legal, pontuação, desconto salarial nem penalização.

## Endpoints

Perfis: `ADMINISTRADOR` e `GESTOR_FROTA` (este só em veículo da frota administrativa). O Gestor SVO
continua sem acesso, conforme a matriz de acesso. O escopo é verificado no servidor em cada rota
(`restringirFrotaAdministrativa`) e de novo no serviço, dentro de cada transação de consulta ou gravação de vínculo.

| Método e rota | Função |
| :--- | :--- |
| `GET /api/multas/candidatos-motorista?veiculo_id=&data_infracao=` | Sugestão somente leitura. |
| `PUT /api/multas/:id/vinculo-motorista` | Única via para vincular, corrigir ou remover o motorista. |
| `GET /api/multas/:id/historico-vinculo` | Histórico saneado (autor, data, anterior → novo, motivo). |

`POST /api/multas` aceita `motorista_id` apenas com `vinculo: { origem_evidencia, evidencia_id?, motivo? }`
(mesma validação, na mesma transação). Decidir explicitamente manter sem vínculo usa origem `MANUAL` e motivo. `PUT /api/multas/:id` **não altera mais o motorista**: tentar
mudá-lo devolve `409 VINCULO_EXIGE_DECISAO`. Multa com histórico não pode ser excluída
(`409 MULTA_COM_HISTORICO`). Alterar veículo ou instante de multa vinculada ou com decisão registrada
devolve `409 CONTEXTO_VINCULO_PROTEGIDO`. Em multa sem vínculo nem decisão, alterar o contexto invalida a versão anterior.

## Como os candidatos são buscados

- Por veículo e instante. `data_infracao` sem fuso é horário civil de `America/Sao_Paulo` (como o campo
  `datetime-local`). Com `Z` ou offset, o instante é absoluto. A conversão no PostgreSQL preserva
  o instante em `multas.data_infracao` (`timestamptz`).
- A frota administrativa consulta `viagens_frota`. Para SVO, consulta-se o deslocamento físico, incluindo retorno. Ordens sem deslocamento físico vinculado usam seus próprios registros efetivos.
- Só deslocamentos **efetivamente realizados**: saída efetiva registrada e motorista da frota. Cancelamento com saída registrada conserva a janela efetiva disponível. Limites da janela **inclusivos**; coincidência exata é sinalizada.
- Sem chegada/conclusão: candidato ambíguo (`JANELA_INCOMPLETA`), considerado só até
  `JANELA_ABERTA_MAXIMA_HORAS` (24 h, a confirmar com a FSPH) após a saída.
- Só planejamento: não vira candidato; apenas o aviso `SOMENTE_PLANEJAMENTO` (sem dados do registro).
- O mesmo motorista com várias ordens do mesmo deslocamento é um único candidato.
- Resposta mínima: motorista (id e nome), janela, origem, justificativa e registros de evidência. Sem
  solicitante, destino, quilometragem ou dados de solicitação SVO.
- Avisos: `NENHUM_CANDIDATO`, `CANDIDATO_UNICO`, `MULTIPLOS_CANDIDATOS`, `JANELA_INCOMPLETA`,
  `SOMENTE_PLANEJAMENTO` e `RESULTADO_LIMITADO` (mais de 50 registros efetivos). Mesmo o candidato único é só sugestão.

## Decisão e auditoria

Corpo do `PUT`: `{ motorista_id | null, versao_vinculo, origem_evidencia, evidencia_id?, motivo? }`.

1. A transação revalida o autor ativo e seu perfil, bloqueia a multa e protege veículo e motoristas anteriores e resultantes. Versão diferente retorna `409 VINCULO_DESATUALIZADO`.
2. Confere o registro de evidência escolhido sob lock, usando o veículo, motorista e instante persistidos. Evidência incompatível retorna `422 EVIDENCIA_NAO_CONFIRMA`.
3. Tipo da decisão pelo estado anterior: `VINCULO`, `CORRECAO`, `REMOCAO` ou `SEM_VINCULO`.
4. Motivo obrigatório em correção, remoção, decisão manual e candidato com janela incompleta
   (`422 MOTIVO_OBRIGATORIO`). Procedimento e alçadas ainda dependem de confirmação com a FSPH.
5. Grava o vínculo com `UPDATE ... WHERE versao_vinculo = ?` e insere o registro em
   `multas_vinculos_historico` (autor, data, anterior, novo, motivo, origem, versões, veículo, instante e janela da evidência) e na auditoria geral. A migration protege o histórico contra alterações e exige avanço quando já existem decisões gravadas.

## Interface

`ModalMulta` mostra a seleção de condutor com radios nativos (setas do teclado), justificativa ligada por
`aria-describedby`, avisos e contagem em regiões `status`, motivo e caixa de confirmação explícita. Nada é
gravado ao escolher. Na edição há "Registrar decisão de vínculo" e o histórico; em conflito de versão a
tela bloqueia novas operações até recarregar os dados e revisar de novo. A sugestão para multa existente usa os campos persistidos. Após editar veículo ou horário, é necessário salvar e reabrir o formulário para decidir.

Para vencimentos e conferência por órgão, veja [Acompanhamento e conferência por órgão](multas-conferencia-orgao.md).

## Pendências

A janela de 24 horas para deslocamentos efetivos sem encerramento e o procedimento de decisão continuam sujeitos ao aceite institucional.
