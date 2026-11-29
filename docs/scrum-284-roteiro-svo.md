# SCRUM-284: mapas e roteiro compartilhado nas telas SVO (front)

## O que existe

- **Nova solicitação SVO** (`ModalNovaSolicitacaoSvo.tsx`): com a chave `mapasSvo` ligada, os locais de origem e de destino usam o `SeletorLocalMapa` (operação SVO).
  - O envio continua o de hoje: `local_ocorrencia` e o destino dentro de `dados_solicitante`.
  - O trecho `Destino:` só sai do texto quando a SCRUM-283 receber o destino estruturado e as coordenadas.
  - Chave desligada: os campos de texto de sempre.
- **Regras do roteiro** (`utils/roteiroSvo.ts`):
  - cada ordem tem uma coleta (local da ocorrência) e uma entrega (destino próprio, que pode ser diferente entre ordens);
  - o gestor define a sequência à mão, mas a entrega nunca vem antes da coleta da mesma ordem;
  - etapa já realizada não muda de lugar;
  - saída e destino final começam na sede do SVO e podem ser trocados.
- **Editor** (`components/roteiro/EditorRoteiroSvo.tsx`): componente controlado com:
  - saída e destino final;
  - etapas numeradas com Subir e Descer, que ficam desabilitados quando a troca quebraria a regra;
  - aviso em região viva a cada mudança e foco mantido;
  - prévia da distância.
  - O editor não marca coleta nem entrega pelo GPS.
- **Prévia da rota** (`hooks/usePreviaRota.ts`): espera 600 ms depois da última mudança e cancela a consulta anterior.
  - Falta coordenada: não calcula.
  - Serviço de rotas fora: mostra a distância aproximada.
  - Erro: deixa continuar.
  - O mesmo hook serve para a SCRUM-282 depois que os dois PRs entrarem.

## O que falta (depende do back)

1. **Salvar o roteiro do deslocamento** no agendamento (`ModalAgendarColetaSvo`): depende do contrato da **SCRUM-283** (banco e back, Gabriel, não começada).
2. **Integrante SVO:** ver só os locais da própria designação. O back tem que enviar só isso; esconder na tela não basta (regra da 284).
3. **Motorista pede correção do roteiro:** depende da rota da 283.
4. **Desenho da rota no mapa:** com o `VisualizadorRotaMapa` do #249 (SCRUM-292).
