# SCRUM-284 · Roteiro compartilhado SVO

A gestão pode planejar um novo roteiro no agendamento ou vincular a ordem a um deslocamento existente com o mesmo veículo e motorista. A API confirma a alocação e o roteiro na mesma operação. A sede é consultada no backend e usada como referência para saída, encerramento e entregas sem destino específico. Quando a sede não tem endereço cadastrado, o preenchimento é manual.

O editor envia a sequência definida pela gestão, com coleta antes da entrega de cada ordem, destinos independentes, coordenadas opcionais, justificativa e versão de origem. Etapas realizadas e a origem registrada na saída ficam bloqueadas. Nos detalhes, a gestão consulta versões persistidas e decide pedidos de correção. Em caso de 409, a interface preserva a edição e consulta a versão publicada antes de permitir outra tentativa.

O motorista consulta o roteiro, solicita correção com motivo e registra a entrega de cada ordem. Depois da última entrega, registra separadamente o encerramento físico, com o destino final ou retorno à origem, odômetro e eventual evidência vinculada à última ordem entregue. Integrantes consultam as etapas devolvidas pela API para sua designação individual.

O mapa reutiliza o `VisualizadorRotaMapa`. As distâncias do roteiro são estimativas. O fluxo funciona com os endereços digitados manualmente e confirma as etapas por ações explícitas. Com a flag de mapas desligada, agendamentos novos usam o fluxo legado e deslocamentos já roteirizados continuam acessíveis para encerramento.

## Dependências

- A publicação, o histórico, os pedidos de correção, a leitura por designação e o encerramento físico dependem da SCRUM-283 (#259). A validação usa uma composição local com o backend desse PR.
- `POST /api/solicitacoes-svo` aceita o endereço da ocorrência em texto e mantém o destino em `dados_solicitante`. O backend ainda precisa autorizar e expor campos para persistência estruturada na própria solicitação. As coordenadas selecionadas nesse formulário ficam disponíveis durante o preenchimento. Coordenadas e destinos registrados no agendamento ou em uma revisão são persistidos no roteiro.
