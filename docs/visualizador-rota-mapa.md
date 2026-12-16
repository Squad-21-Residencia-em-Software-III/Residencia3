# VisualizadorRotaMapa (SCRUM-292)

Componente puro, reutilizável e acessível de visualização de rotas planejadas e histórico geográfico GPS da frota FSPH, construído sobre `MapaBase` (`SCRUM-276`) e integrado às paletas de daltonismo (`SCRUM-307`).

## Arquivos Principais

- `src/frontend/src/types/mapa.ts` — contratos públicos de planejamento e histórico (`PontoRotaMapa`, `RotaPlanejadaMapa`, `CheckpointGpsMapa`, `TrechoHistoricoMapa`, `LacunaGpsMapa`, `HistoricoGeograficoMapa`, `OdometroRotaMapa`).
- `src/frontend/src/utils/geometriaRota.ts` — utilitários puros (`decodificarPolyline5`, `calcularLimitesCoordenadas`, `gerarCirculoGeoJson`, `criarFeatureCollectionLinhas`, `formatarDistanciaKm`, `calcularDistanciaOdometroKm`, `formatarHorarioCheckpoint`, `formatarDataHoraCheckpoint`).
- `src/frontend/src/components/mapas/MapaBaseCanvas.tsx` — suporte retrocompatível a `limitesControlados` (`fitBounds` com `prefers-reduced-motion`) e `ResizeObserver` (`mapa.resize()`).
- `src/frontend/src/components/mapas/CamadasRotaMapa.tsx` — camadas MapLibre carregadas via `React.lazy` (preservando o code-splitting da `SCRUM-276`).
- `src/frontend/src/components/mapas/VisualizadorRotaMapa.tsx` — componente principal acessível e responsivo.

---

## Contrato de Props (`VisualizadorRotaMapa`)

| Prop | Tipo | Padrão | Descrição |
| :--- | :--- | :--- | :--- |
| `pontos` | `PontoRotaMapa[]` | *(obrigatório)* | Origem, paradas numeradas (`1..N`), destino e retorno opcional. |
| `rotaPlanejada` | `RotaPlanejadaMapa \| null` | `null` | `geometria` (`polyline5`), `distanciaMetros`, `metodo` (`OSRM`, `HAVERSINE_APROXIMADO`, `INDISPONIVEL`) já salvos. |
| `historico` | `HistoricoGeograficoMapa \| null` | `null` | Evidências originais, lacunas, estado de reconstrução e geometrias rodoviárias retornadas pelo backend. |
| `odometro` | `OdometroRotaMapa \| null` | `null` | `kmInicial` e `kmFinal` exibidos como comparativo estritamente informativo (sem alerta por divergência). |
| `exibicaoMapa` | `'aberto' \| 'expansivel'` | `'aberto'` | Controla se o mapa abre de imediato ou recolhido sob botão `"Ver mapa da rota"`. |
| `alturaMapa` | `string` | `'290px'` | Altura do contêiner cartográfico. |

---

## Convenção Visual, Acessibilidade e Garantias

- **Zero chamadas OSRM ou GPS internas:** o componente nunca dispara `fetch`, `mapasApi.calcularRota` nem `navigator.geolocation`. Rotas salvas e históricos renderizam integralmente a partir das props.
- **Identidade visual FSPH (`FSPH_PIN.png`):** todos os pontos do roteiro usam o pin oficial com badge discreto. Cada checkpoint tem marcador próprio, inclusive quando coincide com um pin planejado; a posição é deslocada somente em pixels para leitura, preservando a coordenada registrada. Amostras periódicas também permanecem como marcadores próprios.
- **Controles independentes:** pontos do roteiro, rota planejada salva, percurso reconstruído, trechos estimados, checkpoints e pontos periódicos podem ser ligados ou desligados individualmente em um disclosure compacto. Círculos de precisão seguem a camada do registro a que pertencem. A linha do tempo mantém todos os eventos e centraliza o mapa no ponto escolhido.
- **Separação inequívoca entre camadas (padrão de traço + cor + legenda):**
  - **Rota planejada salva:** linha sólida com halo branco e setas de direção sobre a geometria versionada. Sem polyline5 válida, exibe pontos e sequência sem linha substituta; falha não recalcula silenciosamente o histórico.
  - **Percurso reconstruído:** geometria rodoviária do OSRM Match para amostras periódicas densas, com linha tracejada e setas de direção. Rótulo informa que é uma estimativa, não prova o trajeto completo.
  - **Trecho estimado:** geometria Route entre evidências esparsas ou através de lacuna permitida, com padrão pontilhado e rótulo explícito; nunca indica deslocamento comprovado.
  - **Modo seguro:** o histórico não é roteado por padrão. `LIGACAO_VISUAL` e segmentos geométricos legados não viram linhas. Sem provedor autorizado ou correspondência válida, evidências e lacunas continuam acessíveis, sem coordenadas deslocadas.
  - **Lacunas registradas e inferidas:** ficam separadas na linha do tempo, com a origem indicada. Nenhuma lacuna é apresentada como deslocamento confirmado.
  - **Círculo de incerteza:** desenhado acima de 150 m e controlado junto com seu checkpoint ou ponto periódico.
- **Casos de borda:** `0 pontos` oculta o mapa preservando a lista textual; `1 ponto` centraliza no pin único sem `fitBounds`; geometria `polyline5` inválida (inclusive falha do decodificador) é descartada sem quebrar; sem WebGL, toda a informação permanece acessível no resumo textual abaixo. Datas e horas são exibidas na linha do tempo e nos popups; quando autorizados pelo histórico, vínculos de parada/ordem são apresentados sem buscar dados de outras ordens.

---

## Matriz Oficial de Exibição por Tela

| Tela / Fluxo | Tarefa | `exibicaoMapa` | Camadas |
| :--- | :---: | :---: | :--- |
| Solicitações ADM (`ModalNovaSolicitacao`) | `SCRUM-282` | `expansivel` | Planejado |
| Análise / Agendamento / Reprogramação ADM | `SCRUM-282` | `expansivel` | Planejado |
| Triagem e Agendamento SVO | `SCRUM-284` | `expansivel` | Planejado |
| Detalhes da Viagem / Coleta (agendada ou em curso) | `SCRUM-282`/`284` | `aberto` | Planejado salvo |
| Detalhes da Viagem / Coleta Concluída (histórico) | `SCRUM-294` | `aberto` | Planejado + Histórico + Odômetro |
| Área do Motorista (`CartaoViagem`) e `MinhasColetasSvoPage` | `SCRUM-284`/`294` | `expansivel` | Planejado / Histórico próprio |

Quando faltar coordenada em um ponto do roteiro, o visualizador preserva a sequência e os pins válidos e indica roteiro incompleto. A geometria e a distância planejadas ficam indisponíveis nesse caso. No histórico, cada trecho do backend permanece separado e uma coordenada inválida interrompe a linha.

O histórico não chama o serviço público de mapas diretamente. O backend só processa evidências quando `HISTORICO_GPS_ROTEAMENTO_AUTORIZADO=true` e `HISTORICO_GPS_ROTEAMENTO_URL` aponta para uma instância institucional HTTPS. A permissão de uso do provedor no planejamento não autoriza o envio de localização histórica.
