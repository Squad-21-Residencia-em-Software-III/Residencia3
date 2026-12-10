# SCRUM-294: histórico geográfico nos detalhes da viagem

Seção "Histórico geográfico" na gaveta de detalhes (`DrawerDetalhesViagem`), usada em Viagens, na Agenda e na área do motorista.

## Quando aparece

- **Viagem encerrada:** concluída, ou cancelada depois de sair (Q59). Quem decide é o servidor: com o deslocamento SVO ainda aberto, ele responde 409 `HISTORICO_OPERACAO_NAO_ENCERRADA`, e a tela explica sem mostrar dados.
- **Perfis:** Administrador, gestor da operação e o motorista da própria viagem (Q55). Nunca na visão de quem só pediu a viagem (`somentePropria`), nem para Solicitante, Integrante SVO ou o público.
- **Chave:** `mapasInternos` (administrativa) ou `mapasSvo` (SVO), as mesmas dos mapas. Desligada, a seção não existe e nada é consultado.
- **Sob demanda:** só busca ao tocar em "Ver histórico geográfico". Nunca em listas. Sem acompanhamento ao vivo (D08).

## O que mostra

- **Mapa** (`VisualizadorRotaMapa`, SCRUM-292):
  - rota da versão usada na execução, salva, sem nova consulta ao provedor;
  - checkpoints com o marco (saída, parada, chegada, entrega, finalização), horário e círculo de precisão acima de 150 m;
  - marcadores próprios para cada checkpoint e ponto periódico, mesmo quando coincidem com pins planejados ou participam de uma linha; a linha do tempo permite selecionar cada ponto e centralizar o mapa;
  - linhas observadas classificadas pelo servidor e reconstrução geométrica local somente quando `estadoRetencao.permiteEstimativaDeLacuna` permite;
  - lacunas registradas e inferidas exibidas separadamente; nunca são apresentadas como deslocamentos confirmados.
- **Versão desconhecida:** sem `versaoUtilizada` (ou com uma versão que não está na lista), o mapa mostra o último planejamento como "planejamento disponível", sem o estado das paradas e sem o selo "Usada na execução".
- **Execução das etapas:** cada parada (ADM) ou coleta e entrega (SVO), com estado, horário e versão em que foi executada. A versão e o endereço só aparecem com vínculo comprovado pelo servidor (`CHECKPOINT` ou `SNAPSHOT`); sem isso, "versão da execução não identificada". Assim, uma parada feita na v1 e revisada na v2 mostra o endereço da v1. Uma parada pendente que saiu do roteiro numa revisão (está numa versão e não está na última) aparece como "Parada removida do roteiro", com a versão em que saiu, sem número: o número é a posição no roteiro executado. Pendente que continuou no roteiro segue numerada, como "pendente · sem execução".
- **Versões do roteiro:** original e alterações, com método e distância, marcando a usada na execução (Q57).
- **Odômetro:** comparação só informativa, sem alerta (Q22). No SVO não aparece na coleta, porque a quilometragem é do deslocamento físico compartilhado por várias ordens.
- **Estados do servidor:** sem dados (viagem antiga), indisponível e descartado pela retenção (12 meses), cada um com explicação. Nos três, a exportação não é oferecida.
- **Exportar CSV:** só Administrador e gestor da operação (Q56). O servidor audita.

## Linhas do mapa (contrato da 293)

- **Ligação observada:** só `LIGACAO_VISUAL` classificada pelo servidor vira linha verde tracejada; ligações contíguas são agrupadas. A legenda diz "Ligação entre pontos registrados (não comprova o trajeto)", pois `provaDePresenca` é falso.
- **`ESTIMADO` recebido do servidor:** continua rotulado como estimativa e nunca como percurso observado.
- **Reconstrução geométrica local:** quando o servidor permite, o cliente conecta posições GPS ainda disponíveis em segmentos retos locais. Não consulta OSRM nem outro provedor, não tenta recuperar coordenadas descartadas, não altera o banco e não representa o traçado rodoviário. A legenda e o aviso identificam a linha como aproximada e não probatória.
- **Lacunas:** evidência `LACUNA`, `LACUNA` classificada pelo servidor, `INTERVALO_EXCEDIDO` e `CONTINUIDADE_INDETERMINADA` permanecem na linha do tempo com origem registrada/inferida. A reconstrução visual não apaga esses períodos. Sem início ou fim, o horário permanece ausente; nada é calculado a partir dos vizinhos.
- **Amostras:** todos os pontos periódicos permanecem como marcadores com horário e precisão, mesmo quando usados em linhas observadas ou estimadas. Checkpoints GPS também são marcadores próprios. A separação visual de pontos próximos é apenas um deslocamento em pixels; as coordenadas originais continuam no popup.
- **Controles de camada:** o mapa permite ocultar/mostrar de forma independente pins do roteiro, linha planejada, ligações observadas, estimativas, checkpoints e pontos periódicos. A linha do tempo continua completa.

## Paginação e retenção

- **Juntar páginas:** evidências pelo `id` persistido (inclusive repetidas na mesma página) e segmentos pelo conteúdo completo (classificação, intervalo, coordenadas e motivo).
- **Página fora de `DISPONIVEL`:** substitui tudo; nada da página anterior fica guardado.
- **Retenção mudou entre páginas** (`checkpoints`, `pontosIntermediarios`, `permiteEstimativaDeLacuna` ou `descartadoEm`): o acumulado é descartado, a consulta recomeça do início e a tela avisa. Só aparece o que o servidor devolve no estado atual.
- **Avisos de retenção:** um para pontos intermediários removidos e outro para marcos removidos.

## Segurança na tela

- **Gerações:** consulta, página e exportação pertencem a uma geração. Fechar a gaveta, recomeçar, perder o acesso ou trocar de conta abre outra; resposta atrasada da geração antiga é descartada.
- **Trava síncrona:** paginação e exportação não rodam juntas, e duplo clique não pede duas vezes.
- **401/403/404**, na consulta, na paginação ou na exportação: tudo o que estava na tela some, e aparece só a explicação.
- **Troca de conta com o painel aberto:** o histórico sai da tela e qualquer pedido pendente é cancelado.
- **Exportação:** o download recebe `AbortSignal` (novo parâmetro opcional em `downloadBlob`, compatível com os relatórios) e só baixa. A tela salva o arquivo depois de conferir que a geração, a conta e a sessão (`tokenStorage.revisao()`) ainda são as do pedido; se a sessão mudou, o arquivo é descartado e a tela pede para exportar de novo.
- **409 `HISTORICO_SEM_EVIDENCIAS` na exportação** (evidências removidas depois da consulta): a tela recarrega o histórico do início.

## Contrato da SCRUM-293 (#243, já na develop)

| Uso | Caminho |
|---|---|
| Consulta paginada | `GET /api/viagens/{administrativas|svo}/:id/historico-geografico?cursor=&limite=100` |
| Exportação | `GET /api/viagens/{administrativas|svo}/:id/historico-geografico/exportacao` (Administrador e gestor da operação) |

O cliente (`historicoGeograficoApi.ts`) confere a resposta do `detalheHistoricoSchema`: algo fora do contrato vira erro, em vez de um mapa errado. Campos lidos, além dos básicos:

- pontos planejados com `paradaId`, `ordemSvoId` e `estadoLocal`;
- evidências com `versaoRoteiro`, `paradaId` e `ordemSvoId`;
- `execucaoEtapas` (`estadoOperacional`, `realizadaEm`, `versaoExecucao`, `vinculoExecucao`, `estadoLocal`); versão com vínculo `INDETERMINADO` ou `NAO_APLICAVEL` é descartada;
- `estadoRetencao.permiteEstimativaDeLacuna`.

## Validação com HTTP real

Rodada em 02/12 com o back da develop (`255f49c`, que já tem o #243, o #240 e o #242), PostgreSQL 18 descartável e as migrations da develop.

**Fixture sem desligar triggers:** o seed da develop ainda falha no `TRUNCATE ... CASCADE` (trigger de imutabilidade da 280). Os dois arquivos de seed rodaram sem a linha do `TRUNCATE`, num banco vazio, com todos os triggers ativos.

Cenário criado pela API, com a captura periódica ligada (intervalo de 2 s, continuidade de 5 s, parâmetros homologados só no ambiente local):

1. Solicitação com 2 paradas, aprovada e agendada. Com a viagem agendada, o histórico responde 409.
2. Viagem iniciada. Um lote de GPS com 7 pontos, uma lacuna `SINAL_PERDIDO` e um intervalo de 10 s entre dois pontos.
3. Parada 1 realizada com GPS e parada 2 não realizada. Viagem finalizada.

Resultado no front, com a resposta real:

- 3 linhas, a partir das 4 ligações visuais do servidor. Nenhuma atravessa a lacuna nem o `INTERVALO_EXCEDIDO`.
- 2 lacunas com motivo ("sinal perdido" e "intervalo longo entre registros").
- O checkpoint da parada aparece como marcador; os pontos periódicos ficam na linha.
- Execução: "Parada 1: LACEN, realizada, executada na versão 1" (vínculo `CHECKPOINT`) e "Parada 2: HEMOSE, não realizada, executada na versão 1" (vínculo `SNAPSHOT`).
- Paginação real com limite 3: 3 páginas juntadas dão as mesmas 9 evidências, os mesmos 6 segmentos e as mesmas camadas da consulta única.
- Exportação: administrador recebe o CSV (11 linhas); motorista recebe 403 e ainda consulta o histórico; solicitante recebe 403 na consulta.

**Não executado:** retenção real mudando entre páginas (depende do job de retenção) e SVO com várias ordens; os dois estão cobertos nos testes de unidade. Também não executados: aparelho físico, leitor de tela real e mapa sem WebGL fora do jsdom.

## Limites

- **Pontos de origem e destino em texto** quando a versão não tem pontos: as coordenadas da viagem dependem da SCRUM-274.
