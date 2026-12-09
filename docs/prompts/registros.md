# Registros selecionados de engenharia de prompt

**FSPH em Movimento | Squad 21**

Os registros abaixo reproduzem trechos de instruções recuperadas no histórico do projeto. Os excertos foram selecionados por sua pertinência técnica e não constituem transcrições integrais das conversas. A data indicada corresponde ao registro recuperado, não à data de um commit histórico deste acervo. As evidências vinculadas demonstram o contexto técnico das entregas, mas não provam, isoladamente, a execução de cada instrução por um agente específico.

## P01. Revisão técnica de integrações entre frontend e backend

**Registro:** 10/11/2026. **Finalidade:** revisão independente de PRs de auditoria e integração dos módulos operacionais.

Trechos originais:

> Sua missão é realizar uma revisão técnica e funcional completa dos quatro Pull Requests abaixo, utilizando o acesso autorizado ao repositório GitHub.
>
> O objetivo é determinar, com base em evidências, se cada PR está correto, atende aos requisitos documentados, respeita as regras de negócio, implementa adequadamente as permissões dos usuários e está realmente pronto para ser integrado à branch `develop`.

> Um PR dependente não deve ser considerado pronto para integração apenas porque seu próprio código parece correto. Sua dependência também precisa estar resolvida.

> Não presuma que algo foi implementado apenas porque está descrito na documentação do PR.

O registro estabelece uma revisão de caráter consultivo, sem alterações no repositório. A análise considera os contratos entre módulos e diferencia fatos confirmados de inferências e pendências.

**Evidências:** [PR #88](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/88), [#93](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/93), [#91](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/91) e [#90](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/90). Os quatro PRs estão integrados. O PR #93 registra testes da interface e a distinção entre o ambiente utilizado no navegador e o PostgreSQL do Docker.

## P02. Integração de relatórios gerenciais

**Registro:** 16/11/2026. **Finalidade:** refinar a integração da exportação de relatórios no frontend.

Trechos originais:

> Antes de começar, verifique os commits atuais, o diff do PR, a develop, as tarefas do Jira e o contrato dos endpoints.

> Implemente um ciclo de vida seguro para os Object URLs.

> Escolha uma estratégia tecnicamente adequada ao comportamento real dos navegadores. Não afirme que é possível detectar o término efetivo de um download apenas pelo evento de clique.

> Utilize mocks para testes unitários, mas não considere que eles comprovam o funcionamento real em navegador.

> Quando houver ambiente com navegador disponível, teste o download de arquivos reais em CSV, XLSX e PDF. Se algum navegador não puder ser utilizado, registre essa limitação em vez de inventar um resultado.

Em relação à revisão geral do registro P01, esta instrução delimita uma intervenção funcional, define comportamentos específicos e exige a distinção entre testes simulados e verificações reais.

**Evidências:** [PR #137](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/137), [CI aprovada](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/43973653674). O PR foi integrado e contempla a exportação nos formatos CSV, XLSX e PDF.

## P03. Integração dos marcos GPS

**Registro:** 30/11/2026. **Finalidade:** integrar evidências geográficas aos fluxos operacionais, preservando a consistência dos registros.

Trechos originais:

> A economia não pode comprometer segurança, integridade, regras de negócio, qualidade ou completude.

> Não entregue apenas funções auxiliares ou validações isoladas.
>
> Conecte os serviços às operações reais do backend.

> Não fabricar, arredondar indevidamente ou substituir coordenadas reais.

> Preserve a ordem causal das ações offline e não permita confirmar uma operação localmente sem resposta efetiva do servidor.

A instrução amplia a contextualização ao tratar de consistência transacional, integração entre fluxos e preservação de evidências. A confirmação das operações permanece vinculada ao servidor.

**Evidências:** [PR #241](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/241), [CI aprovada](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/46490150944). O PR foi integrado. Seu registro documenta validação em banco descartável e regras de tratamento de evidências GPS. Isso não equivale a homologação de GPS em segundo plano.

## P04. Preservação de registros e histórico de usuários

**Registro:** 06/12/2026. **Finalidade:** adequar a gestão de contas à preservação de vínculos operacionais e históricos.

Trechos originais:

> Não permita que nenhuma dessas operações comprometa viagens, coletas, designações, unidades, equipes, sessões, auditorias ou vínculos históricos.

> Utilize as constantes, modelos e relacionamentos existentes. Não invente estados nem altere a semântica operacional vigente.

> Preserve a auditoria de todas as remoções efetivadas.

> Não registre senhas, hashes de autenticação, tokens ou dados sensíveis desnecessários.

> Não declare aprovação independente, homologação ou aplicação de migrations no Neon sem evidências.

Nesta atividade, a instrução enfatiza a preservação da integridade dos dados, os limites das operações e a necessidade de validações independentes. As intervenções em ambientes compartilhados ficam fora do escopo da execução assistida.

**Evidências:** [PR #311](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/311), [CI aprovada](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47692158316). O PR foi integrado.

## P05. Revisão e publicação do guia de implantação

**Registro:** 09/12/2026. **Finalidade:** atualizar o README para a entrega final.

### Instrução inicial (trechos originais)

> Execute o trabalho de ponta a ponta, sem devolver apenas orientações. Leia o arquivo README proposto anexado ou disponibilizado pelo usuário e utilize-o como base editorial. Não copie informações sem verificá-las.

> Não acrescente dados, números de testes, versões ou integrações sem evidência.

> Não confunda revisão documental com homologação completa.

> Verifique que todos os links relativos apontam para arquivos ou diretórios existentes na revisão de destino, que todos os scripts npm citados existem, que os nomes de variáveis correspondem ao código e que a sequência local não depende de configuração ausente.

### Complemento de instrução (trecho da autorização posterior)

> O arquivo `Prompt_GPT6_Luna_README.md` contém as minhas instruções para esta tarefa. Autorizo expressamente sua execução integral. O arquivo `README.md` contém a proposta de documentação que deverá ser utilizada como base.

> Após a validação, atualize o README na raiz do repositório, faça o commit, o push e abra um Pull Request direcionado à `develop`, caso necessário.

O complemento foi elaborado depois que o agente solicitou instruções explícitas para trabalhar com os anexos. A mudança esclareceu a função de cada arquivo e a autorização para publicar a alteração por PR, mantendo o escopo documental. Trata-se de um complemento recuperado na conversa, não de uma segunda transcrição integral do arquivo inicial.

**Evidências:** [PR #339](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/339) e [commit do README](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/commit/396f44149c8ccd3e9a27e93b4729256517fa1af0). A CI do commit foi consultada e apresentou sucesso. A validação registrada foi documental e automatizada, sem execução local integral da aplicação.

