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

## Contrato

O formato da resposta é o `detalheHistoricoSchema` da SCRUM-293 (#243), já com as transformações do servidor: lacuna sem coordenada, geometria só com OSRM e evidências vazias fora de `DISPONIVEL`.

**Caminhos propostos** (a 293 ainda não publicou as rotas; ajustar aqui e em `historicoGeograficoApi.ts` se mudarem):

| Uso | Caminho |
|---|---|
| Consulta paginada | `GET /api/viagens/administrativas/:id/historico-geografico?cursor=&limite=100` e `GET /api/viagens/svo/:id/historico-geografico` |
| Exportação CSV | `GET /api/viagens/{administrativas\|svo}/:id/historico-geografico/exportacao` |

Respostas esperadas com `Cache-Control: no-store`. 403 sem dados e 404 quando o registro não existe ou não é visível.

## Limites

- **Pontos de origem e destino em texto:** as coordenadas da viagem dependem da SCRUM-274. O mapa enquadra pelos pontos registrados.
- **Trecho estimado:** o contrato da 293 não envia, então nenhum aparece.
- **Não executado:** integração com a API real (as rotas não existem), aparelho físico e leitor de tela real.
