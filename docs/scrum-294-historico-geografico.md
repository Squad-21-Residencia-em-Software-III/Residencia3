# SCRUM-294: histórico geográfico nos detalhes da viagem

Seção "Histórico geográfico" na gaveta de detalhes (`DrawerDetalhesViagem`), usada em Viagens, na Agenda e na área do motorista.

## Quando aparece

- **Viagem encerrada:** concluída, ou cancelada depois de sair (Q59).
- **Perfis:** Administrador, gestor da operação e o motorista da própria viagem (Q55). Nunca na visão de quem só pediu a viagem (`somentePropria`), nem para Solicitante, Integrante SVO ou o público.
- **Chave:** `mapasInternos` (administrativa) ou `mapasSvo` (SVO), as mesmas dos mapas. Desligada, a seção não existe e nada é consultado.
- **Sob demanda:** só busca ao tocar em "Ver histórico geográfico". Nunca em listas. Sem acompanhamento ao vivo (D08).

## O que mostra

- **Mapa** (`VisualizadorRotaMapa`, SCRUM-292):
  - rota da versão usada na execução, salva, sem nova consulta ao provedor;
  - checkpoints com o marco (saída, parada, chegada, entrega, finalização), horário e círculo de precisão acima de 150 m;
  - trechos observados só com pontos reais em sequência;
  - lacuna, que interrompe o traçado e nunca é ligada.
- **Ligação aproximada:** quando a rota não é OSRM, aparece tracejada e identificada como aproximação.
- **Versões do roteiro:** original e alterações, com método e distância, marcando a usada na execução (Q57).
- **Odômetro:** comparação só informativa, sem alerta (Q22). No SVO não aparece na coleta, porque a quilometragem é do deslocamento físico compartilhado por várias ordens.
- **Estados do servidor:** sem dados (viagem antiga), indisponível e descartado pela retenção (12 meses), cada um com explicação. Nos três, a exportação não é oferecida.
- **Mais pontos:** "Carregar mais pontos" segue o cursor, sem repetir evidência.
- **Exportar CSV:** só Administrador e gestor da operação (Q56). O servidor audita.

## Segurança na tela

- **403**, inclusive no meio da paginação (acesso revogado): tudo o que estava na tela some, e aparece só a explicação.
- **Troca de viagem ou de conta:** a seção recomeça do zero, com a chave por usuário e viagem.
- **Fechar a gaveta durante a busca:** cancela a requisição.

## Contrato da SCRUM-293 (#243)

As rotas publicadas no #243 batem com as que o front usa:

| Uso | Caminho |
|---|---|
| Consulta paginada | `GET /api/viagens/{administrativas|svo}/:id/historico-geografico?cursor=&limite=100` |
| Exportação | `GET /api/viagens/{administrativas|svo}/:id/historico-geografico/exportacao` (Administrador e gestor da operação) |

O cliente (`historicoGeograficoApi.ts`) confere a resposta do `detalheHistoricoSchema`: algo fora do contrato vira erro, em vez de um mapa errado. Do contrato real, o front usa também:

- **Pontos planejados da versão usada:** origem, paradas ou coletas e entregas, e destino, com o estado de cada parada. O mapa marca esses pontos. Um local removido pela retenção aparece como "Local removido pela retenção", sem coordenada.
- **Lacuna com início, fim e motivo do servidor** (sinal perdido, aplicativo em segundo plano etc.), além dos segmentos de lacuna que o servidor calcula (intervalo longo, continuidade não confirmada), sem repetir.
- **Trecho ESTIMADO:** aparece como estimado, nunca como percorrido. A ligação visual do servidor não vira trecho observado.
- **Marco registrado sem GPS** (dispensa, registro administrativo, emergência): não vira ponto no mapa. Aparece em "Registros sem localização", com o horário em que ocorreu.
- **Baixa precisão:** o checkpoint recebe "(baixa precisão)" no rótulo.
- **Retenção:** quando só os pontos intermediários foram removidos, a tela explica que os marcos continuam.
- **Paginação:** evidências juntadas pelo `id` e segmentos sem repetir entre páginas.

## Validação com HTTP real

Rodada contra o back do #243 (`b300e41`, 01/12), com PostgreSQL 18 descartável e as migrations da develop:

1. Solicitação criada, aprovada e agendada.
2. Viagem ainda aberta: o histórico é recusado (Q59).
3. Viagem iniciada e finalizada pelo motorista.
4. Administrador e motorista da viagem: o cliente do front leu a resposta real (`SEM_DADOS`, viagem sem GPS) sem erro de contrato.
5. Solicitante: 403 (Q55).
6. Exportação:
   - motorista: 403 (Q56);
   - administrador sem evidências: 409 `HISTORICO_SEM_EVIDENCIAS`. A tela já não oferece exportar fora de `DISPONIVEL`.

**Não executado:** viagem com captura real de GPS (estado `DISPONIVEL` com pontos e lacunas). Isso depende da captura obrigatória e periódica (SCRUM-288/289) ligada no ambiente. Também não executados: aparelho físico e leitor de tela real.

## Limites

- **Pontos de origem e destino em texto** quando a versão não tem pontos: as coordenadas da viagem dependem da SCRUM-274.
- **Merge:** depende do #243 (SCRUM-293) entrar na develop.
