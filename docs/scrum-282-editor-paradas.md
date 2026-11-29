# SCRUM-282: editor de roteiro com várias paradas (front)

## O que existe

- `src/frontend/src/utils/roteiroAdministrativo.ts`: estado do roteiro na tela, no mesmo formato do `roteiroAdministrativoSchema` da SCRUM-281 (#240). Tem:
  - `moverParada`: troca a parada com a vizinha; recusa se uma das duas já tem decisão registrada (Q17);
  - `validarRoteiro`: as mesmas regras de entrada da 281, para avisar antes de enviar;
  - `pontosDoRoteiro`: pontos na ordem do percurso, com `null` onde falta coordenada;
  - `roteiroParaEnvio`: corpo da 281, sem as chaves da tela e com o `id` das paradas já salvas.
- `src/frontend/src/components/roteiro/EditorRoteiro.tsx`: componente controlado (`roteiro` + `onChange`).
  - **Origem, paradas e destino** com o `SeletorLocalMapa`.
  - **Até 8 paradas** (Q13), em ordem manual com Subir e Descer (Q14).
  - **Retorno à origem** opcional (Q15).
  - **Paradas decididas** (realizadas ou não realizadas) preservam identidade, posição e local. Remover uma parada anterior também fica indisponível se mudar a posição histórica (Q17).
  - **Horário:** não fica no editor; é o da viagem inteira, nos campos que o formulário já tem (Q18).
  - **Prévia da distância:** recalcula 600 ms depois da última mudança e cancela a consulta anterior.
    - Rota calculada: mostra a distância.
    - Serviço de rotas fora: mostra a estimativa pela soma das distâncias Haversine entre os pontos multiplicada por 1,3.
    - Falta coordenada: explica que não dá para calcular o roteiro completo, sem cortar a rota (Q21, Q49).
    - Erro: deixa continuar e salvar (Q47).
  - **Acessibilidade:**
    - lista ordenada;
    - botões com o número da parada no nome acessível;
    - aviso em região viva a cada mudança;
    - o foco fica no botão da parada movida (ou no que ainda funciona, quando ela chega na ponta) e vai para a vizinha ao remover.

## O que falta (depende de outras tarefas)

1. **Salvar:** depende da tabela de paradas da **SCRUM-280** (banco) e das rotas HTTP da **281**. O #240 tem só as regras.
   - Quando existirem, o formulário de viagem administrativa passa a usar o `EditorRoteiro` com a chave `multiplasParadas` ligada (`editorParadasDisponivel()`).
   - O envio usa `validarRoteiro` e `roteiroParaEnvio`.
   - Com a chave desligada, o formulário continua como está.
2. **Revisão de roteiro** (versão e justificativa): mesmo editor, com `paradasDecididas` e uma `chaveRegistro` por registro/versão, quando a rota de revisão existir.
3. **Desenho da rota no mapa:** usa o `VisualizadorRotaMapa` do #249 (SCRUM-292) quando ele entrar. O ponto de composição `renderizarMapa` recebe os pontos e o resultado já calculado. O consumidor converte origem, paradas, destino e retorno opcional em `PontoRotaMapa[]` e encaminha a geometria e o método existentes. Enquanto a consulta estiver pendente ou não houver resultado para a edição atual, o segundo argumento é nulo.
