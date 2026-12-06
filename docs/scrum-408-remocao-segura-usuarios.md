# SCRUM-408 — Remoção Segura de Usuários com Preservação de Vínculos e Auditoria

## 1. Diferenciação entre operações sobre contas
O módulo de usuários (`GET/POST/PATCH/DELETE /api/usuarios`, restrito ao perfil `ADMINISTRADOR`) diferencia claramente três estados e operações:
1. **Desativação reversível (`PATCH /api/usuarios/:id { ativo: false }`):** suspende temporariamente o acesso mantendo e-mail e cadastro; pode ser revertida (`ativo: true`). Protege própria conta, último administrador ativo e compromissos em aberto. A desativação revoga as sessões e a reativação exige um novo login.
2. **Exclusão física (`DELETE /api/usuarios/:id`, estratégia efetiva `EXCLUSAO_FISICA`):** permitida **exclusivamente** para contas comprovadamente sem vínculos operacionais, histórico, notificações ou registros de auditoria (por exemplo, conta criada por engano e nunca utilizada). Nunca usa `ON DELETE CASCADE` sobre histórico/auditoria.
3. **Arquivamento definitivo seguro (`DELETE /api/usuarios/:id`, estratégia efetiva `ARQUIVAMENTO_DEFINITIVO`):** aplicado quando a conta não possui compromissos operacionais em aberto, mas possui histórico, vínculos ou trilha de auditoria que precisam permanecer íntegros.

## 2. Inventário de dependências e bloqueios
Antes da remoção (pré-diagnóstico em `GET /api/usuarios/:id/elegibilidade-remocao` e revalidação transacional com lock `FOR UPDATE` em `DELETE /api/usuarios/:id`):

### Bloqueios absolutos (impedem remoção até resolução)
- **Própria conta do administrador** (`422 AUTO_REMOCAO_PROIBIDA`).
- **Último administrador ativo** (`409 ULTIMO_ADMINISTRADOR_ATIVO`, validado sob trava transacional de administração e protegido por trigger em atualização ou exclusão).
- **Compromissos operacionais ativos (`409 COMPROMISSO_OPERACIONAL_ATIVO`):**
  - associação ativa em `gestores_unidades`;
  - vínculo ativo em `equipes_svo_integrantes` (`desvinculado_em IS NULL`);
  - designação ativa em `ordens_svo_integrantes` (`revogado_em IS NULL`) para ordem não terminal ou vinculada a deslocamento físico ainda vigente, inclusive quando a ordem individual estiver concluída ou cancelada;
  - viagens administrativas (`AGENDADA`/`EM_ANDAMENTO`), deslocamentos SVO vigentes e ordens com reserva (`ALOCADA`/`EM_DESLOCAMENTO`/`NO_LOCAL`) vinculados ao cadastro real do motorista. Na develop, o deslocamento físico nasce em `EM_CURSO` e o planejamento é representado pela ordem alocada;
  - solicitações de viagem abertas (`PENDENTE_APROVACAO`/`APROVADA`/`AGENDADA`) ou solicitações SVO abertas (`EM_TRIAGEM`/`CONFIRMADA`/`EM_ANDAMENTO`);
  - pedidos pendentes de exceção de odômetro (`excecoes_odometro` `PENDENTE` não encerrados).

### Dependências históricas/auditoria (bloqueiam exclusão física → direcionam para arquivamento definitivo)
`auditorias`, `motoristas`, `solicitacoes_viagem`, `solicitacoes_svo`, `solicitacoes_svo_dados_externos`, `equipes_svo_integrantes`, `ordens_svo_integrantes`, `deslocamentos_svo`, `deslocamentos_svo_ordens`, `evidencias_odometro`, `excecoes_odometro`, `notificacoes`, `notificacao_outbox`, `preferencias_notificacao`, `multas_vinculos_historico`, `multas_conferencias`, `conferencias_cnh`, tabelas de roteiros ADM/SVO e GPS operacional, e remoções auditadas (`usuarios.removido_por`).

A inspeção por categoria é complementada pelo catálogo de FKs de `usuarios(id)`, inclusive referências com `SET NULL` ou `CASCADE`. Toda referência encontrada exige preservação, com exceção das assinaturas push, revogadas explicitamente. Uma FK restritiva que impeça o DELETE reverte o savepoint. A opção automática pode arquivar na mesma transação. A escolha explícita de exclusão física responde com conflito e preserva a conta e as inscrições.

As colunas `excluida_em` e `excluida_por` da SCRUM-317 são compatíveis com a inspeção. Uma solicitação logicamente excluída sai do conjunto operacional e continua no histórico. A autoria da exclusão entra pela FK quando a migration do PR #306 for integrada.

## 3. Efeitos de segurança e tratamento de reuso de e-mail
- **Sessões e refresh tokens:** `versao_sessao` é incrementada atomicamente e `authService` recusa tanto login quanto validação de access/refresh token para qualquer conta removida (`401`).
- **Notificações push:** inscrições em `push_subscriptions` são removidas na mesma transação.
- **Imutabilidade:** contas arquivadas têm `ativo = false`, `removido_em`, `removido_por`, `motivo_remocao` e `email_removido_sha256` gravados e ficam protegidas por constraint `chk_usuarios_remocao_segura` e trigger `trg_proteger_usuario_removido` contra qualquer edição ou reativação (`409 USUARIO_REMOVIDO` na API / `23514` no banco).
- **Reuso de e-mail sem misturar identidades históricas:** no arquivamento definitivo, `usuarios.email` é substituído pelo identificador não roteável `removido+<id>@arquivado.fsph.invalid` e o hash SHA-256 do e-mail original é preservado em `email_removido_sha256`. Um novo cadastro com o mesmo e-mail recebe um novo `usuarios.id`, mantendo intactos todos os vínculos históricos da conta antiga.
- **Listagem e rastreabilidade:** a listagem padrão (`GET /api/usuarios`) oculta contas arquivadas (`removido_em IS NULL`); o filtro `somente_removidos=true` ("Arquivados / Removidos" na interface) exibe as contas arquivadas em modo somente leitura.
- **Auditoria sem PII desnecessária:** registra na mesma transação `REMOVEU_USUARIO_FISICAMENTE id=<id> motivo=<justificativa>` ou `ARQUIVOU_USUARIO_DEFINITIVAMENTE id=<id> motivo=<justificativa>` no módulo `USUARIOS`, sem gravar e-mail ou nome pessoal na descrição da auditoria.
- **Roll-forward:** a migration `20261206160000_scrum_408_remocao_segura_usuarios.js` bloqueia `down()` se existirem contas arquivadas definitivamente.

## 4. Ordem de bloqueio e integração

Remoção e alterações de perfil ou desativações que afetam compromissos adquirem a trava existente da agenda SVO antes da trava administrativa PostgreSQL `(166, 408)`. Em seguida, a operação revalida o administrador e bloqueia a conta-alvo. O DELETE também revalida o token na transação. A redefinição administrativa de senha usa a trava administrativa e valida ator e alvo antes de gravar. Alocações e novos vínculos bloqueiam a conta vinculada e conferem sua elegibilidade antes de gravar. O bloqueio de linha da conta-alvo protege a inspeção, a decisão, a revogação de push e a auditoria na mesma transação. A migration corretiva acrescenta as proteções aos caminhos SQL de administração e vinculação. A retirada de um administrador ativo atualiza uma linha de controle protegida, o que também invalida snapshots antigos em `REPEATABLE READ`.

O PR #304 e a SCRUM-418 devem associar as rotas de elegibilidade e remoção às capacidades reservadas pela SCRUM-415. Na integração, a classe Administrador original assume a proteção implementada para o perfil legado e as travas equivalentes devem convergir para uma única ordem. A autoridade delegada não autoriza remoção automaticamente. A identidade operacional e o estado de arquivamento permanecem independentes da classe. Preservar a revogação de sessão e a versão de autorização como invariantes próprias na integração e na validação independente da SCRUM-420.

## 5. Implantação

A migration corretiva `20261206170000_scrum_408_integridade_operacional.js` segue a migration original sem editar seu conteúdo. A frente de banco deve confirmar a sequência com `npm run migrate:status` e, após aprovação da entrega, aplicar as migrations pendentes com a role de migração pelo processo do projeto. Conferir o status novamente antes de implantar as rotas. A validação usa PostgreSQL descartável com role restrita. O hash legado do e-mail permanece restrito ao banco. Sua retenção é uma decisão institucional pendente e o hash permite correlação.
