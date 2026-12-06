# SCRUM-417 — API administrativa de classes RBAC

A API mantém a autorização atual baseada em perfil_acesso_id e nas concessões efetivas da classe. Ela não ativa a autorização global por capacidade. A SCRUM-418 continua responsável por consumir versao_autorizacao na validação/renovação de tokens e remover a barreira de compatibilidade de atribuição.

Base: /api/classes-acesso. Todas as rotas exigem autenticação. A autorização administrativa é verificada no banco usando a classe e as concessões atuais do ator; o rótulo legado do perfil não concede acesso a estas rotas.

## Rotas

| Método e caminho | Uso |
| --- | --- |
| GET /catalogo | Catálogo de permissões, escopos, marcações de risco e elegibilidade do ator. Capacidades classes.* indicam delegação explícita; classes.delegar é reservada ao Administrador original. |
| GET / | Lista paginada de classes. Aceita pagina, limite (1–100), busca e estado. Retorna metadados, contagem de usuários e ações possíveis; não inclui concessões de classes fora da autoridade do ator. |
| GET /:id | Detalhe da classe e suas concessões quando o conjunto está dentro da autoridade do ator. |
| GET /:id/impacto | Usuários associados, paginados; retorna somente id, nome e ativo. |
| POST / | Cria classe com nome, descricao opcional e concessoes opcionais. Cada concessão usa { "codigo", "operacao", "alcance" }. |
| POST /:id/duplicar | Cria cópia editável a partir de classe ativa. Não copia delegações administrativas, capacidades reservadas ou bloqueadas e informa as omissões. |
| PATCH /:id | Renomeia/edita descrição e, opcionalmente, substitui concessões. Para enviar concessoes, informe versaoEsperada. |
| PATCH /:id/estado | Define DESATIVADO ou ARQUIVADO. A classe precisa estar sem usuários associados; arquivamento não pode ser revertido. |
| PUT /:id/delegacao | Substitui as capacidades administrativas delegadas. Corpo: { "capacidades": ["classes.consultar"], "versaoEsperada": 1 }. Disponível somente ao Administrador original. |
| PATCH /usuarios/:usuarioId/classe | Atribui { "perfil_acesso_id": 2 } a usuário. Só aceita classe ativa e dentro da autoridade do ator. |

Listagens e detalhes usam paginacao com página, limite, total e total de páginas. Payloads são estritos; campos desconhecidos são rejeitados.

## Autoridade e compatibilidade

A autoridade é um conjunto exato de tuplas codigo + operacao + alcance; a API não interpreta os escopos como níveis ordenados. Uma concessão acima da autoridade do ator é recusada. Capacidades bloqueadas e reservadas não podem ser concedidas por classes novas ou editadas.

Somente o Administrador original pode conceder/revogar classes.*. Delegados não podem criar classes, duplicá-las, atribuir usuários a classes com poderes administrativos, nem conceder ou retransmitir delegação. A capacidade classes.delegar nunca é delegável.

A classe ADMINISTRADOR original permite somente alterar nome. A operação não atualiza data/versão da classe nem invalida sessões. Classes personalizadas continuam sem atribuição enquanto fk_usuarios_perfil_acesso_legado estiver ativa; a API retorna 409 COMPATIBILIDADE_LEGADA_ATIVA até que a SCRUM-418 coordene a remoção dessa barreira.

## Concorrência, versões e auditoria

Operações de escrita revalidam o ator dentro da transação, bloqueiam classes em ordem crescente de ID e depois usuários em ordem crescente. Criação e reatribuição pelos endpoints legados de usuário usam a mesma ordem para que não concorram com alterações de permissões nem com a verificação de classe ativa.

Uma mudança efetiva no conjunto de permissões/delegações incrementa versao_permissoes uma vez e incrementa usuarios.versao_sessao para todos os membros na mesma transação. Renomear, editar descrição, reordenar concessões, enviar o mesmo conjunto ou repetir o mesmo estado não invalida sessões nem muda a versão de permissões.

Na troca de classe, o trigger D49 atualiza o perfil legado e incrementa versao_autorizacao uma vez; a operação preserva versao_sessao. O efeito de versao_autorizacao em tokens e refresh fica para a SCRUM-418. A auditoria detalhes_rbac registra ator, IDs/nomes, estado e concessões antes/depois, além de IDs e nomes dos usuários cujas sessões foram invalidadas, sem armazenar segredos. Falhas de integridade e concorrência são convertidas em conflitos seguros, sem expor SQL.

## Migração e privilégios

20261206020000_scrum_417_grants_api_classes_rbac.js libera somente SELECT nas quatro tabelas RBAC, INSERT(nome, descricao) e UPDATE(nome, descricao, estado, versao_permissoes, atualizado_em) em perfis_acesso, INSERT/DELETE em perfil_permissoes, e USAGE na sequência de perfis_acesso. A role da aplicação não recebe escrita em permissoes ou permissao_escopos, nem acesso às sequências de catálogo. O provisionador reaplica esses grants somente quando a migração 417 consta no histórico.

## Validação

- npm run typecheck
- npm test -- src/tests/classesAcessoSchemas.test.ts src/tests/classesAcessoRoutes.test.ts src/tests/classesAcessoPrivileges.test.ts
- npm run db:validar-scrum417-rbac — integração PostgreSQL local; exige POSTGRES_HOST em loopback, POSTGRES_SSL=false e credenciais locais. O script se recusa a executar em host externo.