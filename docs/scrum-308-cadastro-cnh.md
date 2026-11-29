# SCRUM-308 — Cadastro e edição da CNH

Na aba Motoristas (`/equipe?aba=motoristas`), o perfil competente cadastra a CNH de um usuário-motorista existente e corrige os campos do cadastro. A operação preserva zeros à esquerda, impede duplicidade e grava o dado e a auditoria na mesma transação.

Dependências de contrato em SCRUM-15, SCRUM-63 e SCRUM-64, história SCRUM-301 e homologação SCRUM-297.

## Competência e ativação

A [regra 6 da matriz](matriz-de-acesso.md) prevê as seguintes competências, sujeitas à confirmação institucional por ação e unidade.

| Perfil | Frota Administrativa | SVO |
|---|---|---|
| Administrador | Cadastro, consulta para edição e correção | Cadastro, consulta para edição e correção |
| Gestor de Frota | Cadastro, consulta para edição e correção | Fora da competência |
| Gestor SVO com associação à unidade SVO | Fora da competência | Cadastro, consulta para edição e correção |
| Gestor SVO sem associação e demais perfis | Fora da competência | Fora da competência |

O servidor deriva o tipo do cadastro do perfil atual do usuário selecionado. Para acessar o detalhe de edição, o registro precisa estar vinculado a um usuário com perfil correspondente ao tipo do motorista. Um vínculo divergente exige revisão pelo responsável cadastral.

As flags `MOTORISTAS_ESCRITA_ATIVA` e `VITE_MOTORISTAS_ESCRITA_ATIVA` iniciam desligadas. A flag do frontend controla as ações da tela. O backend bloqueia as quatro rotas de gestão enquanto sua flag estiver desligada. A listagem e a identificação usada no abastecimento funcionam independentemente das flags.

Confirme a competência e as regras de categoria e validade antes de ativar as flags no ambiente institucional. As migrations têm um procedimento próprio e podem rodar com as flags desligadas.

## Contrato HTTP

| Rota | Resposta |
|---|---|
| GET /api/motoristas | Listagem com os quatro dígitos finais para números com 11 dígitos após normalização. Legados estruturalmente incompletos ficam sem final. |
| GET /api/motoristas/me | Identificação do motorista vinculado ao usuário autenticado (`id` e `nome`), consumida no abastecimento. |
| GET /api/motoristas/usuarios-elegiveis | `[{ id, nome, perfil }]` de usuários ativos, dentro da competência e sem motorista vinculado. |
| GET /api/motoristas/:id | Detalhe autorizado com `numero_cnh`, `versao_cnh` e os demais dados cadastrais. |
| POST /api/motoristas | 201, `Location` para o detalhe e dados do cadastro sem o número. |
| PATCH /api/motoristas/:id | 200 com os dados atualizados sem o número. O formulário envia a revisão do detalhe em `X-Versao-CNH`. |

O POST recebe `usuario_id`, `numero_cnh`, `categoria_cnh` e `validade_cnh`. O PATCH aceita um ou mais campos de CNH. Ambos rejeitam campos extras, incluindo perfil, tipo, unidade, status e identificadores fora do contrato. O cabeçalho X-Versao-CNH é obrigatório e recebe o valor de versao_cnh obtido no detalhe. O servidor verifica essa revisão na transação depois de autorizar e travar o registro.

| Status | Condição |
|---|---|
| 400 | Corpo, identificador ou revisão inválidos. Cabeçalho ausente, vazio ou malformado retorna VERSAO_CNH_INVALIDA. |
| 403 | Perfil sem competência de gestão ou Gestor SVO sem associação. |
| 404 | Identificador inexistente ou fora da operação autorizada no GET/PATCH. Aplica-se também às rotas de gestão com a flag desligada. |
| 409 | `CNH_DUPLICADA`, `MOTORISTA_JA_CADASTRADO` ou `CNH_DESATUALIZADA`. Em caso de revisão desatualizada, recarregue o detalhe. |
| 422 | `USUARIO_NAO_ELEGIVEL`. Abrange usuário inexistente, inativo, fora da competência, com perfil não elegível ou vínculo divergente. |

O servidor filtra pela operação antes de consultar ou travar o alvo. Durante a transação, confirma o perfil ativo, estabiliza a associação do Gestor SVO e protege o vínculo do alvo quando aplicável. O cadastro trava o usuário elegível. A gravação do número usa a chave canônica na trava transacional e na consulta de duplicidade. Os índices únicos também protegem gravações externas a esse fluxo.

## Validação e correção de legado

- O número é sempre texto, com 11 dígitos ASCII após normalização e sem repetição de um único dígito. Os separadores aceitos são ponto e hífen ASCII e os espaços da gramática ECMAScript, incluindo NBSP, figure space, narrow NBSP e BOM. Outros caracteres, como barra, hífen tipográfico e U+0085, permanecem disponíveis para revisão.
- A validação é estrutural. O art. 10, inciso I, da Resolução CONTRAN 1.020/2025 descreve a composição do Registro Nacional. A inclusão de cálculo dos dígitos verificadores depende de especificação oficial vigente e exemplos verificáveis.
- As categorias aceitas são A, B, C, D, E, AB, AC, AD e AE. O formulário reconhece diferenças de caixa e espaços externos. A pessoa pode confirmar a padronização separadamente. Caracteres desconhecidos, espaços internos e combinações incompatíveis exigem escolha explícita após conferir a habilitação.
- A validade é uma data civil `AAAA-MM-DD` de 2000-01-01 a 2099-12-31. A validação inclui ano bissexto e rejeita datas impossíveis. Uma CNH vencida dentro dessa regra pode ser salva. O aviso usa o fuso America/Sao_Paulo.
- Em edição, campos omitidos mantêm o valor original. Um número legado equivalente com separadores permanece como gravado. Um campo legado fora do padrão recebe aviso e pode ser corrigido independentemente dos demais.
- Uma falha na carga do detalhe bloqueia o formulário até a recuperação. Se a gravação for confirmada e a lista falhar, a tela mantém a confirmação de gravação e oferece nova tentativa para a lista.

## Vencimentos documentais

A consulta mantém o limite de 200 registros. Validades de CNH fora da faixa institucional, infinitas ou ausentes aparecem como REVISAO_CADASTRAL, com data e dias nulos. A ordenação é determinística, com vencidos e próximos do vencimento primeiro, seguidos pelos registros a revisar e depois pelos demais. Dentro das faixas com data, vale a ordem crescente de vencimento. A tela de Multas mostra um aviso cadastral separado do alerta de vencimento, para conferência humana.

## Proteção de dados

O número integral é retornado somente no GET do detalhe de edição. As rotas de motoristas e vencimentos usam `Cache-Control: no-store`. O cliente consulta motoristas com cache desabilitado. O service worker usa `NetworkOnly` nas rotas da API. A tela é reinicializada quando muda a conta, a revisão da sessão ou o perfil. A auditoria registra a ação, os identificadores e os campos efetivamente alterados. O log da requisição registra metadados técnicos, sem o corpo.

## Procedimento para o responsável pelo banco

1. Confirme o ambiente e a role de migração. Confira `current_database()`, `current_user` e o endereço da conexão. Consulte na tabela `knex_migrations` se a migration `20261128120000_scrum_308_unicidade_cnh_motoristas.js` já está registrada.
2. Em `src/backend`, rode `DB_ROLE=migration npm run db:inventariar-cnh`. O inventário é somente leitura. Agrupa colisões pela expressão SQL do índice corretivo e inclui o pré-requisito da expressão original caso ela ainda esteja pendente. A saída apresenta contagens, identificadores e classes de categoria.
3. Encaminhe os grupos de colisão ao responsável pelos dados. Corrija apenas o que ele aprovar com base na fonte cadastral. Repita o inventário até obter `podeAplicarRestricao: true`. Preserve os registros e vínculos de viagens, coletas, abastecimentos e demais fluxos.
4. Agende uma janela para a troca que bloqueia temporariamente a tabela `motoristas`. Se a aquisição do lock superar cinco segundos, a corretiva aborta e pode ser retomada em outra janela. Com a role de migração, rode `npm run migrate:status`, `npm run migrate` e `npm run migrate:status`.
5. Confirme as duas migrations e os índices `uq_motoristas_numero_cnh_canonico` e `uq_motoristas_usuario_id`. Repita o inventário. Use a role restrita no serviço. Mantenha as duas flags desligadas até a autorização institucional.

A migration original permanece íntegra. A corretiva `20261128120100_scrum_308_cnh_canonica_independente_locale.js` troca o índice canônico em uma transação, usando `translate` com separadores enumerados e comparação na collation C. A existência de colisão conserva a definição anterior. O rollback confere a canônica anterior antes de restaurar o índice. As operações preservam as linhas e as chaves estrangeiras.

## Integração e validação

O formulário funciona com o contrato atual e com o contrato proposto no [PR #247](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/247). Usa portal no `document.body` e os mecanismos de foco, isolamento e fechamento do modal compartilhado.

Na CI, `motoristaCnhPostgres.test.ts` usa o PostgreSQL de serviço e confirma a role restrita. A suíte verifica fluxo HTTP, equivalência Unicode sob duas collations, persistência parcial, concorrência, rollback da auditoria, inventário e migrations vazias, populadas e com colisões. As evidências anteriores à revisão constam na descrição original do [PR #250](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/pull/250).

### Evidência da revisão

- PostgreSQL 17.12 descartável em 127.0.0.1:55438, banco frotas_teste. A role postgres aplicou 38 migrations do zero. A role de aplicação frotas_app_scrum308 executou a suíte específica. Cenários de upgrade populado, rollback e colisões foram exercitados em esquemas temporários.
- Edge com API e PostgreSQL reais na composição local com o head 58e699f do PR #247. Validados cadastro, edição com PATCH parcial, conflito 409, falha de detalhe e falha de recarga da lista com recuperação, escopo do Gestor de Frota, navegação por teclado, retorno de foco e rolagem interna a 320 CSS px. As falhas de rede foram simuladas em duas consultas, com as gravações e a concorrência validadas no backend real.
- Capturas com dados sintéticos e o número de CNH ocultado. [Desktop](evidencias/scrum-308/desktop-edicao.png) e [320 CSS px](evidencias/scrum-308/mobile-320.png).

### Finalização da revisão independente

- 147 testes dirigidos no backend, com PostgreSQL descartável já migrado e role restrita. O PATCH com revisão ausente ou malformada não alterou dados nem gerou auditoria. Datas infinitas e fora da faixa permaneceram visíveis para revisão, diferenciadas de uma CNH vencida válida.
- Composição local com c8bad18 do PR #247, que permanece aberto. Build com typecheck e testes do modal, da pilha de diálogos e das notificações. No Edge, verificados abertura, foco contido, Escape, restauração de foco e rolagem interna a 320 CSS px.
