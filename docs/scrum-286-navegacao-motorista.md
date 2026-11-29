# SCRUM-286: navegação externa na área do motorista

## Entregue neste PR

- **"Google Maps" e "Waze"** no cartão da viagem do motorista (`CartaoViagem`), acima dos botões de ação, para a ação principal continuar mais perto do polegar.
- **Quando:**
  - viagem administrativa agendada ou em andamento: até o destino;
  - coleta SVO agendada ou a caminho: até o local da coleta.
  - integrante do SVO: pelos detalhes de Minhas coletas, quando alocada ou em deslocamento. A API existente devolve `origem` apenas para o integrante com designação vigente. O link utiliza somente esse local (Q29).
- **Quando não aparece:** com a coleta já no local (o próximo destino, a entrega, ainda não vem na viagem), sem endereço, viagem encerrada ou chave da operação desligada (`mapasInternos` ou `mapasSvo`).
- **Link seguro** (`utils/navegacaoExterna.ts`):
  - HTTPS, abre fora do PWA (`target="_blank"`, `rel="noopener noreferrer"`), e o aplicativo continua aberto ao voltar;
  - na URL vai só o local: coordenadas quando houver (SCRUM-274), senão o endereço codificado. Nunca nome, identificador ou histórico.
- **Ação manual:** nada abre sozinho nem pede toque durante a condução. O nome acessível avisa que abre outro aplicativo.
- **Roteiro completo** (`roteiroCompletoGoogleMaps`): pronto para as paradas da SCRUM-280/281. Paradas na ordem definida (Q14) e destino final.
  - **Waze:** aceita só um destino, então ali o roteiro é sempre o próximo destino.
  - **Google Maps:** a plataforma de destino precisa ter suporte confirmado. O navegador móvel aceita até 3 intermediárias e os produtos com suporte ampliado aceitam até 9. O retorno é o destino final. O link completo também exige todos os locais e URL codificada de até 2.048 caracteres. Em caso de dúvida, ofereça o próximo destino (Q21). [Documentação do Google Maps](https://developers.google.com/maps/documentation/urls/get-started#directions-action).

## Pendente: depende do back e do banco

- **Passagem pelas paradas** (confirmação manual, "não realizada" com motivo, origem manual ou automática, envio pendente sem aparecer confirmado): depende das paradas e da versão do roteiro da SCRUM-280/281 e das rotas da SCRUM-285. Hoje os PRs #240 e #242 têm só as regras, sem rota HTTP, e a 280 não começou.
- **Confirmação automática** (5 min + 1 min em 100 m, C03): depende da 291 e da homologação dos parâmetros. GPS e retomada/sincronização dependem também das SCRUM-288/290. Os destinos separados do SVO dependem de SCRUM-283/284.

## Não executado

- Em Android e iOS, com o veículo parado, abrir Google Maps e Waze pelo cartão de uma viagem elegível, conferir o destino e retornar à PWA pelo alternador de aplicativos. Conferir que o cartão permanece disponível e que nenhuma passagem foi registrada pela abertura do link.
- Roteiro com 8 paradas e retorno: não há paradas na develop.
