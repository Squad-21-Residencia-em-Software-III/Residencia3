# Rastreabilidade e evolução dos prompts

A tabela apresenta a evolução observada nos registros recuperados. P01 a P05 identificam instruções de atividades distintas, não versões sucessivas de um único prompt. O registro P05 contém uma instrução inicial e um complemento posterior recuperado na conversa.

| Registro | Data de referência | Ajuste ou avanço observado | Entrega associada |
| --- | --- | --- | --- |
| P01 | 10/11/2026 | Revisão contextualizada, dependências entre PRs, critérios de aceite e evidências. | PRs #88, #93, #91 e #90 |
| P02 | 16/11/2026 | Instruções específicas de implementação, testes e distinção entre simulação e navegador real. | PR #137 |
| P03 | 30/11/2026 | Integração de módulos, consistência de evidências e confirmação pelo servidor. | PR #241 |
| P04 | 06/12/2026 | Preservação de registros, limites de intervenção e validação independente. | PR #311 |
| P05 | 09/12/2026 | Revisão factual do README, verificação de scripts, links e escopo documental. | PR #339 |
| P05, complemento | 09/12/2026 | Esclarecimento da autorização de execução e da finalidade dos arquivos anexos. | PR #339 |

Os trechos e links correspondentes estão no [registro detalhado](registros.md). As datas correspondem aos registros recuperados. Não se atribui ao acervo uma existência anterior à sua consolidação.

## Controle de alterações

A manutenção deve ocorrer por commits normais, preservando o histórico do repositório. Quando um prompt for refinado, a alteração deve identificar o objetivo, o trecho ajustado, a justificativa e as verificações correspondentes. O registro de um resultado precisa indicar a revisão de código ou a execução de teste que o sustenta. Não é necessário armazenar conversas completas ou informações restritas.

As duas ocorrências de interface relatadas pela equipe estão descritas em [Exemplos de falhas](Exemplos_de_prompts_que_falharam.pdf). Os prompts iniciais não foram recuperados integralmente, por isso as reformulações são apresentadas como sínteses documentais, sem atribuição de palavras exatas a uma conversa anterior.

