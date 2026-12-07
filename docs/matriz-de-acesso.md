# Matriz de acesso

Este documento registra quem pode fazer o quê na API. As permissões são aplicadas **no backend**, e o frontend apenas reflete o que a API permite. Esconder um botão não substitui a checagem do servidor.

A autorização acontece em três camadas centralizadas no servidor (**RBAC dinâmico — SCRUM-414 / SCRUM-418**):

1. **Autenticação** (`middlewares/autenticar.ts`): sem token válido, a resposta é **401**. Usuário inativo recebe **403**. Valida `versao_sessao` (D50) e `versao_autorizacao` (D49) sempre no banco, nunca confiando exclusivamente no JWT.
2. **Capacidade e escopo** (`middlewares/exigirCapacidade.ts` + `services/autorizacaoService.ts`): consulta a classe ativa (`usuarios.perfil_acesso_id`) e suas concessões (`codigo`, `operacao` `ADM|SVO|GLOBAL`, `alcance` `OPERACAO|UNIDADES|PROPRIO|VINCULADO|GLOBAL`), com negação por padrão (*deny-by-default*).
3. **Contexto do registro e invariantes** (serviços transacionais): mesmo com a capacidade concedida, o servidor valida frota, associação ativa à unidade (`gestores_unidades`), titularidade, vínculo operacional (`motoristas`, `equipes_svo_integrantes`, `ordens_svo_integrantes`) e filtros antes de paginação, indicadores e exportações.

A matriz abaixo documenta a **equivalência legada preservada** para as sete classes padrão (verificada rota a rota por `src/backend/src/tests/matrizAcesso.test.ts`). **Classes personalizadas** (combinadas ADM+SVO, somente leitura, vazias ou derivadas) são avaliadas dinamicamente pelo mesmo motor central e validadas em `src/backend/src/tests/rbacClassesPersonalizadasPostgres.test.ts`.

## Legenda

| Sigla | Perfil |
|---|---|
| ADM | Administrador |
| SOL | Solicitante (Usuário Institucional) |
| GF | Gestor de Frota |
| GS | Gestor SVO |
| MF | Motorista da frota administrativa |
| MS | Motorista SVO |
| IS | Integrante SVO |

✅ permitido · ❌ 403 · 🔗 permitido, com checagem por registro (veja as regras abaixo)

## Rotas

| Rota | ADM | SOL | GF | GS | MF | MS | IS |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `GET /auth/me`, `GET /auth/autorizacao`, `PATCH /auth/senha` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `/classes-acesso` (API administrativa RBAC — delegação explícita controlada pelo Administrador original) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `/usuarios` (todas, incluindo `GET /:id/elegibilidade-remocao` e `DELETE /:id` para remoção segura, SCRUM-408) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `GET /veiculos` | ✅ | ❌ | ✅ | 🔗² | 🔗¹ | 🔗¹ | ❌ |
| `GET /veiculos/svo/disponiveis`, `/svo/ocupacao` | ✅ | ❌ | ❌ | 🔗² | ❌ | ❌ | ❌ |
| `POST /veiculos`, `PUT /veiculos/:id` | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | ❌ | ❌ | ❌ |
| `PATCH /veiculos/:id/inativar`, `/reativar` (SCRUM-407) | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | ❌ | ❌ | ❌ |
| `POST /abastecimentos`, `GET /abastecimentos` (consolidado, filtrado, agregado, ordenado por coluna e paginado no servidor, SCRUM-404), `GET /abastecimentos/veiculo/:id` | ✅ | ❌ | 🔗⁶ | ❌ | 🔗¹ | 🔗¹ | ❌ |
| `PATCH /abastecimentos/:id` (edição sem troca de veículo), `DELETE /abastecimentos/:id` (exclusão lógica com motivo) | ✅ | ❌ | 🔗⁶ | ❌ | 🔗¹ ¹⁰ | 🔗¹ ¹⁰ | ❌ |
| `GET /solicitacoes-viagem` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `GET /solicitacoes-viagem/minhas` | 🔗⁴ | 🔗⁴ | 🔗⁴ | 🔗⁴ | 🔗⁴ | 🔗⁴ | 🔗⁴ |
| `POST /solicitacoes-viagem` | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| `GET /solicitacoes-viagem/:id/disponibilidade` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `PATCH /solicitacoes-viagem/:id/aprovar`, `/recusar` | 🔗⁵ | ❌ | 🔗⁵ | ❌ | ❌ | ❌ | ❌ |
| `DELETE /solicitacoes-viagem/:id` (exclusão lógica elegível sem viagem vinculada, SCRUM-317) | ✅ | 🔗⁴ | ✅ | 🔗⁴ | ❌ | ❌ | ❌ |
| `/manutencoes` (todas, incluindo `GET /manutencoes` consolidado, filtrado, agregado e paginado no servidor, SCRUM-404) | ✅ | ❌ | 🔗⁶ | ❌ | ❌ | ❌ | ❌ |
| `GET /documentos/vencimentos` | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `GET` / `POST /documentos/veiculos/:veiculoId`, `PUT /documentos/veiculos/:veiculoId/:id` (SCRUM-402) | ✅ | ❌ | 🔗⁶ | ❌ | ❌ | ❌ | ❌ |
| `/multas` (todas) | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `GET /multas/resumo`, `GET /multas/conferencias/fontes`, `GET`/`POST /multas/:id/conferencias` | ✅ | ❌ | 🔗⁶ | ❌ | ❌ | ❌ | ❌ |
| `GET /viagens/minhas` | ❌ | ❌ | ❌ | 🔗⁴ | ❌ | ❌ | ❌ |
| `GET /viagens/coletas-svo/minhas` | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | 🔗⁹ |
| `GET /viagens/ordens-svo/pendentes`, `GET /viagens/ordens-svo/:id/designacoes`, `POST /viagens/ordens-svo/:id/reprogramar` | ✅ | ❌ | ❌ | 🔗² | ❌ | ❌ | ❌ |
| `PATCH /viagens/ordens-svo/:id/chegar-local` | ❌ | ❌ | ❌ | ❌ | ❌ | 🔗⁷ | ❌ |
| `PATCH /viagens/administrativas/:id/reprogramar` | ✅ | ❌ | 🔗³ | ❌ | ❌ | ❌ | ❌ |
| `GET /viagens/administrativas/:id/historico-geografico` | ✅ | ❌ | 🔗³ | ❌ | 🔗⁷ | ❌ | ❌ |
| `GET /viagens/administrativas/:id/historico-geografico/exportacao` | ✅ | ❌ | 🔗³ | ❌ | ❌ | ❌ | ❌ |
| `GET /viagens/svo/:id/historico-geografico` | ✅ | ❌ | ❌ | 🔗² | ❌ | 🔗⁷ | ❌ |
| `GET /viagens/svo/:id/historico-geografico/exportacao` | ✅ | ❌ | ❌ | 🔗² | ❌ | ❌ | ❌ |
| `GET /viagens` | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | 🔗⁷ | 🔗⁷ | ❌ |
| `POST /viagens`, `PATCH /viagens/:id/cancelar` | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | ❌ | ❌ | ❌ |
| `PATCH /viagens/:id/iniciar`, `/finalizar` | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | 🔗⁷ | 🔗⁷ | ❌ |
| `POST /evidencias-odometro`, `GET /evidencias-odometro` | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | 🔗⁷ | 🔗⁷ | ❌ |
| `GET /evidencias-odometro/:id/arquivo` | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | ❌ | ❌ | ❌ |
| `GET /motoristas/me` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /motoristas` (CNH só com os 4 dígitos finais) | ✅ | ❌ | ✅ | 🔗² | ❌ | ❌ | ❌ |
| `GET /motoristas/usuarios-elegiveis`, `GET /motoristas/:id`, `POST /motoristas`, `PATCH /motoristas/:id` (SCRUM-308, atrás de `MOTORISTAS_ESCRITA_ATIVA`) | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | ❌ | ❌ | ❌ |
| `GET /motoristas/:id/conferencias`, `POST /motoristas/:id/conferencias` (SCRUM-310, atrás de `CONFERENCIA_CNH_ATIVA`) | ✅ | ❌ | 🔗⁶ | 🔗²⁶ | ❌ | ❌ | ❌ |
| `GET /unidades` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |
| `/notificacoes`: `GET vapid-public-key`, `POST subscribe`, `POST subscribe/status`, `DELETE unsubscribe`, `GET preferencias`, `PATCH preferencias/:codigo` (SCRUM-237) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /notificacoes/metricas`: totais da fila e dos aparelhos, sem dado pessoal (SCRUM-241) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `/unidades/gestores` (consulta e associação) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `GET /dashboard` | ✅ | ❌ | ✅ | 🔗² | ❌ | ❌ | ❌ |
| `/solicitacoes-svo` (todas, incluindo `DELETE /:id` exclusão lógica de internas elegíveis SCRUM-317, `GET /:id/detalhes-externos` mascarado, `POST /:id/detalhes-externos/revelar` auditado com `Cache-Control: private, no-store`, SCRUM-411, e `POST /:id/recuperacao-acesso/emitir` para recuperação assistida, SCRUM-322) | ✅ | ❌ | ❌ | 🔗² | ❌ | ❌ | ❌ |
| `GET /auditorias` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `/notificacoes` (central In-App) | 🔗⁸ | 🔗⁸ | 🔗⁸ | 🔗⁸ | 🔗⁸ | 🔗⁸ | 🔗⁸ |

Rotas públicas: `GET /status`, `POST /auth/login`, `POST /auth/refresh` e `POST /auth/logout`. As três rotas de autenticação validam a origem. Login e refresh também têm limites próprios de tentativas.

Rotas públicas do Portal SVO (atrás de flags independentes `PORTAL_SVO_ATIVO` e `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO`, detalhadas em `docs/scrum-272-acesso-publico-interno.md`):
- `POST /solicitacoes-svo/externas`: aberta a visitantes anônimos e a usuários autenticados sem permissão efetiva de solicitação SVO interna (grava `EXTERNA` com `registrante_id = null`, sem ampliar RBAC). `ADMINISTRADOR` e `GESTOR_SVO` associados à unidade SVO recebem `403` (`USAR_FLUXO_INTERNO_SVO`). Token inválido/expirado recebe `401` explícito e conta desativada recebe `403` (`USUARIO_INATIVO`). A mesma capacidade efetiva é exposta em `GET /auth/me` (`pode_registrar_svo_interno`) para orientar a guarda `RotaPortalSvo` no frontend.
- `POST /solicitacoes-svo/externas/acompanhamento`, `GET /solicitacoes-svo/externas/acompanhamento/:protocolo`, `POST /solicitacoes-svo/externas/recuperar-comprovante` e `POST /solicitacoes-svo/externas/recuperar-acesso` (SCRUM-322): operam por credencial/código próprio (sempre no corpo ou cabeçalho, nunca na URL), independentes de sessão, e nunca liberam acesso às rotas internas `/solicitacoes-svo/*`.

## Regras por registro

1. **Motorista e veículos vinculados.** O motorista só lista, abastece e consulta abastecimentos de veículos **vinculados a ele**: os das suas viagens (`AGENDADA` ou `EM_ANDAMENTO`) ou ordens SVO (`ALOCADA` ou `EM_DESLOCAMENTO`). Além disso, o veículo precisa ser do seu tipo de frota. Ao registrar um abastecimento, o `motorista_id` do corpo é ignorado e vale o motorista do token. Implementação: `veiculoModel.idsVinculadosAoUsuarioMotorista`, `abastecimentoService` e `veiculoService.listar`.
2. **Gestor SVO e a unidade SVO.** O perfil não basta. O Gestor SVO precisa estar **associado à unidade SVO** (`gestores_unidades`) para operar solicitações SVO, viagens e ordens SVO, veículos e motoristas. Sem a associação, recebe 403 "Você não está associado à unidade SVO". Implementação: `exigirAssociacaoSvo`.
3. **Competência administrativa.** Administrador e Gestor de Frota analisam solicitações administrativas. Para reprogramação A6, o Gestor de Frota precisa estar associado à unidade da solicitação. O Gestor SVO acompanha os próprios pedidos administrativos.
4. **Solicitações próprias.** `/minhas` devolve apenas as solicitações do usuário autenticado (`solicitante_id` do token).
5. **Autoaprovação por competência (SCRUM-321).** Administrador e Gestor de Frota podem aprovar ou recusar solicitações administrativas criadas por si mesmos, dentro de sua competência, mantendo a solicitação em `APROVADA` até o agendamento e registrando o autor real na auditoria. Solicitante e Gestor SVO continuam impedidos de aprovar ou recusar solicitações administrativas (próprias ou de terceiros), recebendo 403 "Você não tem permissão para analisar solicitações de viagem administrativas".
6. **Tipo de operação.** O Gestor de Frota gerencia veículos e viagens da frota administrativa. O Gestor SVO gerencia os veículos e ordens SVO. O Administrador gerencia ambos. Na CNH de motoristas (SCRUM-308), vale o mesmo: o Gestor de Frota cadastra, lê o número integral e corrige só motoristas `FROTA`, o Gestor SVO associado só `SVO`, e o Administrador os dois. O tipo vem do perfil do usuário no servidor, nunca do corpo. O detalhe e a edição exigem vínculo cadastral compatível e respondem com 404 para registros fora da operação ou inexistentes. As rotas respondem 404 enquanto a escrita não for ativada, o que depende da confirmação institucional (`docs/scrum-308-cadastro-cnh.md`). As conferências da CNH (SCRUM-310) seguem a mesma competência; motorista fora da operação responde 404 sem dados, e as rotas respondem 404 enquanto `CONFERENCIA_CNH_ATIVA` estiver desligada (`docs/scrum-310-conferencia-cnh.md`). Na lista geral `GET /motoristas`, que continua operacional para os três gestores, o resumo `conferencia_cnh` é autorizado linha a linha com essa mesma política e omitido fora dela, mesmo quando o cliente filtra por outro tipo. Implementação: `motoristaService.tiposGerenciaveis`.
7. **Viagens do motorista.** O motorista só lista, inicia e finaliza as próprias viagens ou ordens, e só do seu tipo de frota. O condutor designado pode solicitar dispensa de foto por fase. A decisão exige justificativa e é restrita a Administrador (ambas as operações), Gestor de Frota (Administrativo) ou Gestor SVO associado (SVO). O condutor que solicitou a dispensa fica impedido de decidi-la. A consulta de situação do motorista se limita ao seu registro e o arquivo fica disponível apenas aos gestores competentes.
8. **Notificações.** Cada usuário, inclusive o Integrante SVO, só lista, conta e marca os próprios avisos, e só os da operação que o perfil alcança. O Gestor SVO precisa da associação para os avisos SVO. Aviso de outra pessoa responde 404. O conteúdo exige acesso atual ao registro de origem; sem ele, só aparece que houve um aviso (`docs/scrum-226-api-notificacoes.md`). Implementação: `notificacaoService`.

9. **Designação individual SVO.** O Integrante SVO usa a consulta pessoal para designações vigentes e histórico autorizado. A associação à equipe ajuda a organizar a escala. O acesso à coleta depende da designação individual.
10. **Edição e exclusão de abastecimentos.** O motorista só edita ou exclui abastecimentos com autoria comprovada para o próprio usuário, e só enquanto o veículo estiver vinculado a ele (regra 1); não troca o condutor. Registros legados sem evidência única permanecem sem autor e são somente leitura para motoristas; o vínculo em `motorista_id` nunca comprova autoria. O Gestor de Frota altera os da frota administrativa e o Administrador, todos. O veículo e o lançador são imutáveis. Na edição, a quilometragem precisa ficar entre a do lançamento anterior e a do seguinte do mesmo veículo. A exclusão é lógica: exige motivo (5 a 200 caracteres), grava autor e data, e o registro sai das listagens, totais, consumo (km/L) e relatórios, sem poder ser alterado ou reativado. Alterações e exclusões são auditadas na mesma transação. No PR #304, mapear criação, edição própria, gestão por frota e exclusão para capacidades RBAC distintas; manter autoria, vínculo operacional e frota como verificações do servidor, sem permitir trocar autor ou veículo. Implementação atual: `abastecimentoService.atualizar` e `abastecimentoService.excluir`.

Outras proteções que já existiam:

- o Administrador não remove o próprio perfil de administrador nem inativa a própria conta;
- ao trocar o perfil de um gestor, as associações a unidades que ele não pode mais gerir são removidas;
- só perfis compatíveis podem ser associados a cada unidade.

## Decisões da equipe

| Tema | Decisão | Base |
|---|---|---|
| Quem cria solicitação de viagem | Solicitante, Gestor de Frota, Gestor SVO e Administrador. Motoristas não. | O DVP (RF11) atribui o registro ao Usuário Institucional. Os gestores também pedem viagens para a própria unidade, e o motorista executa viagens, não as solicita. |
| Autoaprovação | Permitida para Administrador e Gestor de Frota em solicitações administrativas; bloqueada para Solicitante e Gestor SVO | SCRUM-321: decisão por competência administrativa, mantendo auditoria nominal e separação entre aprovação e agendamento |
| Vínculo motorista–veículo | Pelas viagens e ordens ativas | DVP: "consulta dos veículos a ele vinculados". Não há tabela de vínculo fixo. |
| Gestor SVO | Exige associação à unidade SVO em todas as operações SVO | Consistência com o encaminhamento por unidade (BL15) |
| Disponibilidade | Gestor de Frota e Administrador | RF16 |
| Cadastro e correção de CNH (SCRUM-308) | Administrador nos dois tipos, Gestor de Frota no FROTA, Gestor SVO associado no SVO. **Pendente de confirmação institucional por ação e unidade.** | Regra 6 e descrição do perfil Gestor de Frota ("cadastros de motoristas") |
| Conferência manual da CNH (SCRUM-310) | Mesma competência do cadastro de CNH. **Pendente de aceite da FSPH sobre responsáveis, finalidade, fontes, frequência e retenção.** | Regra 6; procedimento em `docs/scrum-310-conferencia-cnh.md` |
| Veículos para Solicitante (SCRUM-326) | O perfil Solicitante não possui acesso a `GET /veiculos` nem às rotas `/veiculos/*` (recebe 403 no servidor; menu oculto e rota bloqueada por URL no frontend). | Matriz de acesso (`GET /veiculos` = ❌ para `SOL`), `veiculoRoutes.ts` e `matrizAcesso.test.ts` |
| Conta de motorista vs cadastro operacional (SCRUM-314 / SCRUM-326) | Criar usuário com perfil `MOTORISTA_FROTA` ou `MOTORISTA_SVO` cria apenas a conta; a habilitação operacional (listagem em Motoristas e elegibilidade para escalação em viagens/ordens) exige cadastro válido de CNH pelo gestor competente. | Separação entre `usuarios` e `motoristas`, sem registros fictícios nem alocação sem CNH válida |

### Navegação da SCRUM-166

O seletor não concede acesso à API. Em Solicitações, Administrador vê Administrativo e SVO; Gestor SVO vê SVO e Administrativo, nesta ordem; Gestor de Frota e Solicitante veem Administrativo. A triagem e o cadastro SVO exigem Administrador ou Gestor SVO, com a associação SVO exigida pelo servidor. O Gestor SVO acompanha suas solicitações administrativas por `/minhas`, sem ações de aprovação ou agendamento; as viagens que ele próprio solicitou ficam disponíveis em `/api/viagens/minhas`, com dados operacionais reduzidos. A consulta administrativa de veículos para Gestor SVO deve limitar os campos a modelo, placa, status/disponibilidade e capacidade de ocupantes. A validação por perfil, registro e campo é responsabilidade do servidor.

O proxy cartográfico ADM permite busca, reverso e cálculo de rota aos perfis de criação de solicitações ADM. No contexto SVO, exige Administrador ou Gestor SVO associado à unidade SVO. As regras de registros e ações operacionais continuam nas respectivas rotas.
