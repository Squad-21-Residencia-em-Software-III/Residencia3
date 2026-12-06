# SCRUM-417 — API administrativa de classes RBAC

A API mantém a autorização atual baseada em perfil_acesso_id e nas concessões efetivas da classe. Ela não ativa a autorização global por capacidade. A SCRUM-418 continua responsável por consumir versao_autorizacao na validação/renovação de tokens e remover a barreira de compatibilidade de atribuição.

Base: /api/classes-acesso. Todas as rotas exigem autenticação. A autorização administrativa é verificada no banco usando a classe e as concessões atuais do ator; o rótulo legado do perfil não concede acesso a estas rotas.

## Rotas

| Método e caminho | Uso |
| --- | --- |
| GET /catalogo | Catálogo de permissões, escopos, marcações de risco e elegibilidade do ator. Capacidades classes.* indicam delegação explícita; classes.delegar é reservada ao Administrador original. |
| GET / | Lista paginada de classes. Aceita pagina, limite (1–100), busca e estado. Retorna ID, código legado, nome, estado e ações. Omite contagens, configurações e datas das classes fora da autoridade do ator. |
| GET /:id | Detalhe da classe e suas concessões quando o conjunto está dentro da autoridade do ator. |
| GET /:id/impacto | Usuários associados, paginados; retorna somente id, nome e ativo. |
| POST / | Cria classe com nome, descricao opcional e concessoes opcionais. Cada concessão usa { "codigo", "operacao", "alcance" }. |
| POST /:id/duplicar | Cria cópia editável a partir de classe ativa. Não copia delegações administrativas, capacidades reservadas ou bloqueadas e informa as omissões. |
| PATCH /:id | Renomeia/edita descrição e, opcionalmente, substitui concessões. Para enviar concessoes, informe versaoEsperada. |
| PATCH /:id/estado | Aceita ATIVO, DESATIVADO ou ARQUIVADO. Desativação é reversível. Arquivamento é terminal na API e no banco. A mudança exige classe sem contas vinculadas. |
| PUT /:id/delegacao | Substitui as capacidades administrativas delegadas. Corpo: { "capacidades": ["classes.consultar"], "versaoEsperada": 1 }. Disponível somente ao Administrador original. |
| PATCH /usuarios/:usuarioId/classe | Atribui { "perfil_acesso_id": 2 } a conta ativa ou desativada, preservando a atividade. Durante a compatibilidade, somente o Administrador original pode mudar o vínculo, e o destino precisa ser uma classe legada ativa. Uma solicitação autorizada sem mudança retorna a mesma identidade e versão, sem gerar auditoria nem invalidar sessões. |

Listagem e impacto usam `paginacao` com página, limite, total e total de páginas. Payloads são estritos. Uma classe admite somente um alcance por capacidade e operação. Uma concessão ADM e outra SVO para a mesma capacidade são válidas quando ambas existem no catálogo. O limite de 100 KB do corpo HTTP restringe o tamanho da entrada.

## Autoridade e compatibilidade

A autoridade é um conjunto exato de tuplas codigo + operacao + alcance; a API não interpreta os escopos como níveis ordenados. Uma concessão acima da autoridade do ator é recusada. Capacidades bloqueadas e reservadas não podem ser concedidas por classes novas ou editadas.

Somente o Administrador original concede ou revoga `classes.*`. Delegados podem criar ou duplicar se receberem a capacidade correspondente e a configuração couber em sua autoridade. A comparação de tuplas não comprova equivalência de vínculos operacionais, então o delegado só administra configurações de alcance GLOBAL na operação GLOBAL até a revisão da SCRUM-418. O delegado não altera concessões da própria classe nem transfere poderes administrativos por atribuição, cópia ou edição comum. Os endpoints legados de usuário revalidam o Administrador original dentro da transação. O catálogo informa elegibilidade e motivos de bloqueio, sem instalar capacidades dependentes.

Concessões operacionais vazias não retiram os poderes que as rotas legadas ainda associam ao perfil. Por isso, mesmo um delegado com `classes.atribuir` recebe 403 `ATRIBUICAO_DELEGADA_INDISPONIVEL` ao tentar uma mudança efetiva. O catálogo sinaliza a indisponibilidade e a listagem retorna `acoes.atribuir: false`. Retire essa proteção somente na SCRUM-418, após provar que a autorização em todos os caminhos afetados usa a classe efetiva, com escopos e vínculos equivalentes, e após a retirada coordenada da compatibilidade legada.

Criação, atualização e redefinição de senha nos endpoints legados exigem contexto autenticado no serviço. A rota existente de equipes conserva um caminho específico para criar apenas integrantes SVO, com revalidação de sessão, perfil do gestor e associação à unidade SVO.

A classe ADMINISTRADOR original permite somente alterar nome. A operação não atualiza data/versão da classe nem invalida sessões. Classes personalizadas continuam sem atribuição enquanto fk_usuarios_perfil_acesso_legado estiver ativa; a API retorna 409 COMPATIBILIDADE_LEGADA_ATIVA até que a SCRUM-418 coordene a remoção dessa barreira.

## Concorrência, versões e auditoria

Escritas bloqueiam classes do ator, origem e destino em ordem crescente de ID e depois as contas em ordem crescente. Edição de concessões e delegação incluem os membros da classe nessa segunda etapa. As mutações legadas seguem a mesma ordem, inclusive alterações que enviam apenas `ativo`. O trigger do último administrador opera sobre a classe original já bloqueada quando a operação envolve essa classe. Se um vínculo mudar enquanto a operação espera, o serviço revalida o conjunto de locks e responde com conflito antes de gravar.

A API revalida o access token assinado e o prazo absoluto da sessão, além da atividade, versão de sessão e concessões atuais, depois dos locks de escrita. Uma sessão invalidada antes desse ponto não pode concluir a mutação. As consultas usam `REPEATABLE READ READ ONLY`. O primeiro acesso da transação estabelece o snapshot usado para sessão, autoridade e resposta. Uma leitura iniciada antes da revogação pode concluir com aquele snapshot. Leituras novas consultam a autoridade vigente. A SCRUM-419 deve descartar respostas antigas ao mudar a sessão.

Uma mudança efetiva no conjunto de permissões/delegações incrementa versao_permissoes uma vez e incrementa usuarios.versao_sessao para todos os membros na mesma transação. Renomear, editar descrição, reordenar concessões, enviar o mesmo conjunto ou repetir o mesmo estado não invalida sessões nem muda a versão de permissões.

Na troca de classe, o serviço grava `perfil`, `perfil_acesso_id` e `tipo_usuario` juntos. O trigger D49 incrementa `versao_autorizacao` uma vez. A operação preserva senha, atividade, identidade e `versao_sessao`. O validador de tokens e refresh consumirá a versão de autorização na SCRUM-418. Os fluxos de mudança removem associações de unidade incompatíveis e preservam cadastros operacionais e histórico.

As escritas administrativas bloqueiam contas com `FOR NO KEY UPDATE` depois das classes. Agendamento e reprogramação ADM, alocação e reprogramação SVO e publicação de roteiro que validam o motorista bloqueiam a conta vinculada com `FOR SHARE` depois dos recursos operacionais. A agenda SVO mantém a ordem existente, revalida os integrantes e bloqueia suas contas em ordem de ID. A transição lê os compromissos sob o lock da conta, sem adquirir locks de motorista, ordem ou agenda. Se a operação reservar primeiro, a troca recebe `VINCULO_OPERACIONAL_ATIVO`. Se a troca vencer, a operação revalida o perfil e recusa a reserva incompatível. A revalidação do motorista usa `MOTORISTA_INELEGIVEL`.

A transição consulta viagens ADM reservadas, ordens SVO vigentes e deslocamentos planejados ou em curso. Uma designação não revogada continua protegida enquanto sua ordem estiver vinculada a deslocamento físico vigente, mesmo depois de a ordem sair dos estados de reserva. O fim do compromisso permite a troca e preserva motorista, designação e vínculo histórico. Uma associação alterada na espera retorna `ASSOCIACAO_DESATUALIZADA`. PostgreSQL `40001` retorna `CONFLITO_SERIALIZACAO`. Deadlocks e falhas inesperadas vão ao tratamento sanitizado de erro interno, sem parecer uma negativa de negócio.

A auditoria `detalhes_rbac` registra ator, IDs e nomes, estado e concessões antes/depois na mesma transação. `sessoes_revogadas` conta contas com versão incrementada, inclusive inativas. Esse número independe de quantos tokens estavam em uso. Uma falha de auditoria reverte dados e versões. Conflitos retornam códigos de aplicação como `VERSAO_DESATUALIZADA`, `CLASSE_EM_USO` ou `COMPATIBILIDADE_LEGADA_ATIVA`.

## Migração e privilégios

20261206020000_scrum_417_grants_api_classes_rbac.js libera somente SELECT nas quatro tabelas RBAC, INSERT(nome, descricao) e UPDATE(nome, descricao, estado, versao_permissoes, atualizado_em) em perfis_acesso, INSERT/DELETE em perfil_permissoes, e USAGE na sequência de perfis_acesso. A role da aplicação não recebe escrita em permissoes ou permissao_escopos, nem acesso às sequências de catálogo. O provisionador reaplica esses grants somente quando a migração 417 consta no histórico.

A migration aditiva `20261206021000_scrum_417_arquivamento_irreversivel.js` impede mudar o estado de uma classe arquivada também via SQL. O rollback dessa migration retira o trigger sem migrar registros. O rollback dos grants retira as escritas e mantém os dados. Para uma instalação com classes em uso, prefira corrigir por migration aditiva e preserve a trilha de auditoria.

## Validação

- npm run typecheck
- npm test -- src/tests/classesAcessoSchemas.test.ts src/tests/classesAcessoRoutes.test.ts src/tests/classesAcessoPrivileges.test.ts
- npm run db:validar-scrum417-rbac — integração PostgreSQL local; exige POSTGRES_HOST em loopback, POSTGRES_SSL=false e credenciais locais. O script se recusa a executar em host externo.
- `SCRUM417_POSTGRES_TESTS=1 DB_ROLE=app npx vitest run src/tests/classesAcessoPostgres.test.ts --no-file-parallelism` usa `scrum417_qa_teste` vazio, migrado e descartável em 127.0.0.1 com role restrita. A CI provisiona o banco dedicado.

A suíte HTTP verifica o bloqueio de atribuição delegada em classes com concessões vazias, as duas ordens de disputa de estado, agendamento ADM e alocação SVO, a continuidade da proteção durante deslocamento compartilhado, a revogação durante uma leitura e o rollback de cada mutação administrativa por falha de auditoria. Em cenários concorrentes, `pg_blocking_pids` confirma a espera real antes de liberar a barreira.

## Continuidade

Durante a compatibilidade, classes legadas aparecem para delegados apenas com os metadados mínimos da lista. Detalhe, impacto nominal, edição, duplicação e mudança de estado exigem o Administrador original, mesmo quando as concessões registradas estão vazias. Ações sobre classes personalizadas continuam sujeitas à autoridade efetiva.

A troca de perfil pelo endpoint legado e a atribuição pela API de classes gravam o mesmo evento estruturado `REATRIBUIR_CLASSE_USUARIO`, com ator, conta, classes, tuplas antes/depois e versão de autorização. Uma falha nesse registro reverte a mudança e os vínculos na mesma transação.

Os testes de reprogramação disputam o lock da conta nas duas ordens. No ADM a reserva já existente impede a troca de perfil em ambas. No SVO a inclusão de um novo integrante só vence quando a reprogramação obtém o lock primeiro. Uma ordem concluída mantém a proteção enquanto o deslocamento físico compartilhado estiver vigente.

A SCRUM-418 deve validar equivalência do catálogo por rota, campo, operação, vínculo e replay, apresentar os pré-requisitos funcionais comprovados de cada capacidade e coordenar a remoção da FK legada. Nessa etapa também será preciso conciliar as capacidades de exclusão de solicitações (SCRUM-317), recuperação assistida SVO (SCRUM-322) e indicadores do painel (SCRUM-318) após as respectivas integrações.

Na integração com a SCRUM-408, distinga contas inativas de contas definitivamente removidas. A política de troca de classe de contas removidas precisa ser definida na integração, preservando IDs e histórico, impedindo reativação e alterações indevidas de senha e mantendo versões independentes, ordem de locks e a proteção do último administrador. A SCRUM-326 deve preservar unicidade e os vínculos operacionais no cadastro por classes.
