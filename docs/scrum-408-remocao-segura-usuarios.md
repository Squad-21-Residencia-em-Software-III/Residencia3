# SCRUM-408 — Remoção Segura de Usuários com Preservação de Vínculos e Auditoria

## 1. Diferenciação entre operações sobre contas
O módulo de usuários (`GET/POST/PATCH/DELETE /api/usuarios`, restrito ao perfil `ADMINISTRADOR`) diferencia claramente três estados e operações:
1. **Desativação reversível (`PATCH /api/usuarios/:id { ativo: false }`):** suspende temporariamente o acesso mantendo e-mail e cadastro; pode ser revertida (`ativo: true`). Protege própria conta e o último administrador ativo.
2. **Exclusão física (`DELETE /api/usuarios/:id`, estratégia efetiva `EXCLUSAO_FISICA`):** permitida **exclusivamente** para contas comprovadamente sem vínculos operacionais, histórico, notificações ou registros de auditoria (por exemplo, conta criada por engano e nunca utilizada). Nunca usa `ON DELETE CASCADE` sobre histórico/auditoria.
3. **Arquivamento definitivo seguro (`DELETE /api/usuarios/:id`, estratégia efetiva `ARQUIVAMENTO_DEFINITIVO`):** aplicado quando a conta não possui compromissos operacionais em aberto, mas possui histórico, vínculos ou trilha de auditoria que precisam permanecer íntegros.

## 2. Inventário de dependências e bloqueios
Antes da remoção (pré-diagnóstico em `GET /api/usuarios/:id/elegibilidade-remocao` e revalidação transacional com lock `FOR UPDATE` em `DELETE /api/usuarios/:id`):

### Bloqueios absolutos (impedem remoção até resolução)
- **Própria conta do administrador** (`422 AUTO_REMOCAO_PROIBIDA`).
- **Último administrador ativo** (`409 ULTIMO_ADMINISTRADOR_ATIVO`, validado com lock `FOR UPDATE` sobre administradores ativos e protegido por trigger no banco).
- **Compromissos operacionais ativos (`409 COMPROMISSO_OPERACIONAL_ATIVO`):**
  - associação ativa em `gestores_unidades`;
  - vínculo ativo em `equipes_svo_integrantes` (`desvinculado_em IS NULL`);
  - designação ativa em `ordens_svo_integrantes` (`revogado_em IS NULL`) para ordem não concluída/cancelada;
  - viagens administrativas (`AGENDADA`/`EM_ANDAMENTO`), deslocamentos SVO (`EM_CURSO`) ou ordens SVO (`ALOCADA`/`EM_DESLOCAMENTO`/`NO_LOCAL`) vinculadas ao motorista;
  - solicitações de viagem abertas (`PENDENTE_APROVACAO`/`APROVADA`/`AGENDADA`) ou solicitações SVO abertas (`EM_TRIAGEM`/`CONFIRMADA`/`EM_ANDAMENTO`);
  - pedidos pendentes de exceção de odômetro (`excecoes_odometro` `PENDENTE` não encerrados).

### Dependências históricas/auditoria (bloqueiam exclusão física → direcionam para arquivamento definitivo)
`auditorias`, `motoristas`, `solicitacoes_viagem`, `solicitacoes_svo`, `solicitacoes_svo_dados_externos`, `equipes_svo_integrantes`, `ordens_svo_integrantes`, `deslocamentos_svo`, `deslocamentos_svo_ordens`, `evidencias_odometro`, `excecoes_odometro`, `notificacoes`, `notificacao_outbox`, `preferencias_notificacao`, `multas_vinculos_historico`, `multas_conferencias`, `conferencias_cnh`, tabelas de roteiros ADM/SVO e GPS operacional, e remoções auditadas (`usuarios.removido_por`).

Como defesa adicional contra corridas com qualquer tabela referenciando `usuarios(id)`, a exclusão física executa sob `SAVEPOINT`: eventual violação `23503`/`23001` concorrente reverte o savepoint e responde `409 DEPENDENCIA_CONCORRENTE` sem alterações parciais.

## 3. Efeitos de segurança e tratamento de reuso de e-mail
- **Sessões e refresh tokens:** `versao_sessao` é incrementada atomicamente e `authService` recusa tanto login quanto validação de access/refresh token para qualquer conta removida (`401`).
- **Notificações push:** inscrições em `push_subscriptions` são removidas na mesma transação.
- **Imutabilidade:** contas arquivadas têm `ativo = false`, `removido_em`, `removido_por`, `motivo_remocao` e `email_removido_sha256` gravados e ficam protegidas por constraint `chk_usuarios_remocao_segura` e trigger `trg_proteger_usuario_removido` contra qualquer edição ou reativação (`409 USUARIO_REMOVIDO` na API / `23514` no banco).
- **Reuso de e-mail sem misturar identidades históricas:** no arquivamento definitivo, `usuarios.email` é substituído pelo identificador não roteável `removido+<id>@arquivado.fsph.invalid` e o hash SHA-256 do e-mail original é preservado em `email_removido_sha256`. Um novo cadastro com o mesmo e-mail recebe um novo `usuarios.id`, mantendo intactos todos os vínculos históricos da conta antiga.
- **Listagem e rastreabilidade:** a listagem padrão (`GET /api/usuarios`) oculta contas arquivadas (`removido_em IS NULL`); o filtro `somente_removidos=true` ("Arquivados / Removidos" na interface) exibe as contas arquivadas em modo somente leitura.
- **Auditoria sem PII desnecessária:** registra na mesma transação `REMOVEU_USUARIO_FISICAMENTE id=<id> perfil=<perfil>` ou `ARQUIVOU_USUARIO_DEFINITIVAMENTE id=<id> perfil=<perfil>` no módulo `USUARIOS`, sem gravar e-mail ou nome pessoal na descrição da auditoria.
- **Roll-forward:** a migration `20261206160000_scrum_408_remocao_segura_usuarios.js` bloqueia `down()` se existirem contas arquivadas definitivamente.
