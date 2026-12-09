# Documentação de utilização de IA e engenharia de prompt

**FSPH em Movimento | Squad 21 | Residência em Software III**

## 1. Contexto de utilização

O FSPH em Movimento foi desenvolvido para atender ao desafio de gestão de frota e transportes apresentado pela Fundação de Saúde Parreiras Horta. O projeto contempla a operação administrativa e os fluxos do Serviço de Verificação de Óbito (SVO). A inteligência artificial foi empregada como ferramenta de apoio à engenharia de software, desde a organização das atividades até a implementação, revisão e documentação da solução.

A aplicação não utiliza modelos de linguagem, agentes de IA ou serviços de inferência para executar seus fluxos operacionais. As regras de negócio são implementadas na aplicação, com validação no backend e mecanismos de integridade no PostgreSQL. Portanto, não há prompts de sistema, templates de geração ou chaves de APIs de IA necessários ao funcionamento do MVP. A documentação de instalação e implantação encontra-se no [README do projeto](../../README.md).

## 2. Ferramentas utilizadas

| Ferramenta | Contexto de aplicação |
| --- | --- |
| ChatGPT | Apoio à organização do trabalho, elaboração de documentação, preparação de prompts e revisão técnica das entregas. |
| OpenAI Codex | Desenvolvimento assistido, investigação de problemas, ajustes de código e execução de verificações. |
| Google Antigravity | Desenvolvimento com agentes, leitura do código, correções e validações de implementação. |
| Google Gemini | Apoio à elaboração de instruções e atividades de desenvolvimento. |
| Claude Code | Apoio à implementação e manutenção de código. |

A identificação das ferramentas decorre do relato da equipe. Não foi realizado um inventário individual de versões de modelos ou de consumo de APIs. A seleção de modelos variava conforme a complexidade das atividades e os recursos disponíveis. Todos os integrantes utilizaram ferramentas de IA durante o desenvolvimento.

## 3. Evolução da engenharia de prompt

No início, as instruções descreviam principalmente a funcionalidade desejada. Com a evolução do sistema, tornou-se necessário explicitar o contexto da aplicação, as regras de negócio, os padrões de interface e os critérios de validação. As instruções passaram a delimitar os arquivos e módulos envolvidos, a consultar a implementação vigente e a preservar os comportamentos já existentes.

A equipe também passou a utilizar modelos de maior capacidade para auxiliar na elaboração e no refinamento de prompts. Na frente de liderança e revisão, foram adotados contextos de projeto, instruções persistentes e agentes com responsabilidades distintas. A elaboração assistida de uma instrução não substituiu a definição humana do escopo e dos critérios de aceite.

Os registros selecionados no [acervo de prompts](registros.md) mostram essa evolução. Em uma revisão de novembro, por exemplo, a instrução já exigia a análise das dependências entre PRs e a comprovação dos resultados. Nas atividades posteriores de relatórios e checkpoints GPS, o contexto passou a incluir contratos da API, requisitos de integração e cenários de teste específicos. Em dezembro, a revisão do README também foi delimitada por escopo, fontes de verificação e critérios de consistência documental.

## 4. Estrutura das instruções

As instruções mais contextualizadas contemplavam, conforme a tarefa:

- Objetivo e limites da atividade, com referência à tarefa ou ao Pull Request correspondente.
- Documentação do produto, regras de negócio e arquitetura do sistema, considerando os contratos efetivamente implementados.
- Restrições para preservar padrões de código, interface, segurança e integridade dos registros.
- Critérios de aceite e verificações necessárias, incluindo testes de regressão quando pertinentes.
- Forma de entrega, com identificação das alterações, resultados verificáveis e limitações.

O DVP e a documentação do Squad 21 forneciam o contexto funcional. O código-fonte vigente era consultado para confirmar contratos e estruturas técnicas. Informações desatualizadas não eram adotadas automaticamente como requisitos de implementação.

## 5. Fluxo de desenvolvimento e controle de qualidade

A organização do trabalho ocorreu por meio do backlog no Jira e do controle de versões no GitHub. Após selecionar uma tarefa, o integrante realizava a implementação e encaminhava as alterações para revisão por meio de um Pull Request. O QA avaliava a aderência aos requisitos, os efeitos sobre outras funcionalidades e os resultados das verificações. Quando necessário, a implementação retornava para correção antes da aprovação.

Na atuação da liderança, a separação entre desenvolvimento e revisão independente também foi aplicada aos agentes de IA. A análise não se limitava à resposta fornecida pelo agente: os arquivos alterados, a revisão do código, os testes e a execução da CI serviam de base para a avaliação. A aprovação de uma pipeline, por si só, não substituía a análise funcional.

O projeto utiliza Vitest, testes de integração com PostgreSQL e GitHub Actions para verificar o código, a compilação e as dependências. A validação em navegador, dispositivo físico e ambiente publicado é distinta da verificação automatizada. Os resultados são registrados de acordo com a evidência disponível, sem atribuir a um teste automatizado uma homologação que ele não demonstra.

A aprovação de merges, a definição de regras de negócio, as intervenções em bancos compartilhados e as decisões de segurança permaneciam sob responsabilidade humana. O uso de IA não foi incorporado ao processamento de dados da operação institucional.

## 6. Evidências de aplicação

| Atividade | Referência verificável |
| --- | --- |
| Revisão de integrações de auditoria e módulos de frota | [PR #88](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/88), [#93](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/93), [#91](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/91) e [#90](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/90). |
| Integração e exportação de relatórios | [PR #137](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/137) e [CI](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/43973653674). |
| Integração dos marcos GPS | [PR #241](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/241) e [CI](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/46490150944). |
| Preservação de vínculos e histórico de usuários | [PR #311](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/311) e [CI](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47692158316). |
| Padronização visual dos controles de viagens | [PR #225](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/225) e [CI](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/45897588308). |
| Atualização do guia de implantação | [PR #339](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/339). |

Os links identificam as entregas técnicas associadas aos registros. Não representam uma medição isolada da produtividade da IA nem atribuem à ferramenta a autoria integral das implementações.

## 7. Limites e continuidade

A utilização de IA auxiliou na investigação, implementação e revisão das funcionalidades, mas a qualidade das respostas dependia das instruções fornecidas e da verificação posterior. A manutenção do produto não exige a disponibilidade dessas ferramentas. Em caso de indisponibilidade, a equipe pode consultar a documentação, executar os testes e investigar o código diretamente, recorrendo a outras ferramentas de apoio quando disponíveis.

A seleção de prompts e exemplos exclui dados pessoais, credenciais e informações desnecessárias à avaliação acadêmica. Os registros foram consolidados retrospectivamente e preservam a distinção entre trechos originais, descrições de contexto e reformulações documentais.

