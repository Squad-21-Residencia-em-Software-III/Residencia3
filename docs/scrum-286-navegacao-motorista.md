# SCRUM-286: navegação externa na área do motorista

## Entregue neste PR

- **"Google Maps" e "Waze"** no cartão da viagem do motorista (`CartaoViagem`), acima dos botões de ação, para a ação principal continuar mais perto do polegar.
- **Quando:**
  - viagem administrativa agendada ou em andamento: até o destino;
  - coleta SVO agendada ou a caminho: até o local da coleta.
- **Quando não aparece:** com a coleta já no local (o próximo destino, a entrega, ainda não vem na viagem), sem endereço, viagem encerrada ou chave da operação desligada (`mapasInternos` ou `mapasSvo`).
- **Link seguro** (`utils/navegacaoExterna.ts`):
  - HTTPS, abre fora do PWA (`target="_blank"`, `rel="noopener noreferrer"`), e o aplicativo continua aberto ao voltar;
  - na URL vai só o local: coordenadas quando houver (SCRUM-274), senão o endereço codificado. Nunca nome, identificador ou histórico.
- **Ação manual:** nada abre sozinho nem pede toque durante a condução. O nome acessível avisa que abre outro aplicativo.
- **Roteiro completo** (`roteiroCompletoGoogleMaps`): pronto para as paradas da SCRUM-280/281. Paradas na ordem definida (Q14) e destino final.
  - **Waze:** aceita só um destino, então ali o roteiro é sempre o próximo destino.
  - **Google Maps:** acima de 9 paradas, ou com alguma parada sem local, o roteiro completo não é oferecido, em vez de cortar paradas sem avisar (Q21). O próximo destino continua disponível.

## Pendente: depende do back e do banco

- **Passagem pelas paradas** (confirmação manual, "não realizada" com motivo, origem manual ou automática, envio pendente sem aparecer confirmado): depende das paradas e da versão do roteiro da SCRUM-280/281 e das rotas da SCRUM-285. Hoje os PRs #240 e #242 têm só as regras, sem rota HTTP, e a 280 não começou.
- **Confirmação automática** (5 min + 1 min em 100 m, C03): depende da 291 e da homologação dos parâmetros.
- **Integrante SVO:** "Minhas coletas" não recebe o local da coleta (`GET /viagens/coletas-svo/minhas`). A navegação dele depende da SCRUM-284 e de o back enviar só o local da designação dele (Q29).

## Não executado

- Abrir os aplicativos num celular físico e voltar ao PWA (Android e iOS).
- Roteiro com 8 paradas e retorno: não há paradas na develop.
