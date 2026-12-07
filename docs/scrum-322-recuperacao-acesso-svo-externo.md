# SCRUM-322 — Recuperação Segura de Acesso à Solicitação Externa SVO

## 1. Contexto e decisão de canal
A consulta pública de acompanhamento da solicitação externa SVO exige o par **protocolo + credencial secreta (256 bits)**, cujo segredo nunca é armazenado em texto puro (somente digest `HMAC-SHA-256`).

Na arquitetura atual do repositório **não existe provedor institucional de envio automatizado de e-mail transacional (SMTP/API) ou SMS homologado**. Por diretriz de segurança e transparência:
- **Não** simulamos envio de e-mail/SMS nem prometemos canal automático inexistente;
- **Não** recuperamos nem exibimos o segredo anterior em texto puro;
- **Não** liberamos acesso baseado apenas em dados fáceis de adivinhar (como nome, data ou e-mail isolado).

Foi adotado o fluxo de **recuperação assistida por atendente autorizado com verificação de identidade registrada + código temporário de uso único + confirmação do contato cadastrado**, com rotação atômica da credencial secreta.

## 2. Fluxo completo

### Etapa 1 — Verificação de identidade e emissão assistida (Triagem SVO)
1. O solicitante que perdeu o protocolo ou o segredo entra em contato pelos canais oficiais da FSPH/SVO.
2. Um atendente autorizado (`ADMINISTRADOR` ou `GESTOR_SVO` associado à unidade SVO) confirma a identidade e o vínculo do titular e aciona **Recuperação assistida de acesso → Emitir código de recuperação** no painel de triagem (`POST /api/solicitacoes-svo/:id/recuperacao-acesso/emitir`).
3. O servidor valida:
   - autorização (perfil + associação à unidade SVO), com revalidação transacional de conta ativa, sessão e vínculo (`SCRUM-408`: contas removidas ou inativas são rejeitadas);
   - que a solicitação é `EXTERNA`, não foi excluída logicamente (`excluida_em IS NULL`, defesa em profundidade com `SCRUM-317`), não foi anonimizada nem expurgada pelo ciclo de retenção (`anonimizado_em IS NULL AND expurgado_em IS NULL`) e ainda está dentro da janela pública de 30 dias após encerramento operacional;
   - limite persistente antiabuso de **no máximo 5 emissões em 60 minutos por solicitação** (`429 LIMITE_EMISSOES_RECUPERACAO_ATINGIDO`);
   - declaração explícita `identidade_verificada: true`, canal de verificação (`TELEFONE_CADASTRADO`, `EMAIL_CADASTRADO` ou `PRESENCIAL_DOCUMENTAL`) e motivo operacional (5–200 caracteres, sem caracteres de controle). **Política de privacidade do campo `motivo`:** registrar apenas justificativa operacional sucinta (ex.: perda do comprovante); **não registrar CPF, CNPJ, telefone, e-mail, endereço ou dados pessoais sensíveis**.
   - configuração obrigatória do segredo HMAC vigente (`CREDENCIAL_EXTERNA_SVO_SEGREDO` / `env.credencialExternaSvo`): sem fallback criptográfico inseguro em caso de ausência.
4. Na mesma transação:
   - cancela eventual código anterior ainda aberto (`SUBSTITUIDO_POR_NOVA_EMISSAO`);
   - gera código temporário aleatório de alta entropia (100 bits, alfabeto sem ambiguidade, formato `XXXX-XXXX-XXXX-XXXX-XXXX`), gravando apenas o digest `HMAC-SHA-256` em `solicitacoes_svo_recuperacoes_acesso` com validade de **30 minutos**, **uso único** e limite de **5 tentativas falhas**;
   - registra auditoria `EMITIU_CODIGO_RECUPERACAO_SVO_EXTERNO solicitacao_id=<id> canal=<canal>` (sem código, sem segredo e sem PII);
   - devolve protocolo e código **uma única vez** com cabeçalho `Cache-Control: no-store, no-cache, must-revalidate, private, max-age=0`.

### Etapa 2 — Resgate público e rotação da credencial ("Recuperar acesso")
1. Em `AcompanharSolicitacaoPage`, o titular abre **Recuperar acesso** e informa:
   - o **código temporário de recuperação** recebido do atendimento (corpo ou cabeçalho `X-Codigo-Recuperacao`, nunca em URL);
   - o **e-mail ou telefone cadastrado** na solicitação (`contato_confirmacao`).
2. `POST /api/solicitacoes-svo/externas/recuperar-acesso` (atrás da flag `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO`, cota `recuperar` em `limites_portal_svo` e rate limit dedicado de 10 falhas/15 min por IP):
   - bloqueia qualquer parâmetro de query string (`400 CREDENCIAIS_NA_URL_PROIBIDAS`);
   - compara digest do código e contato em tempo constante (`timingSafeEqual`);
   - devolve erro `401 RECUPERACAO_ACESSO_INVALIDA` **idêntico e genérico** para código inexistente, expirado, usado, cancelado, contato divergente, solicitação retida ou fora do prazo (anti-enumeração);
   - em contato divergente com código ativo, incrementa `tentativas_falhas` em transação confirmada e cancela o código ao atingir 5 falhas (`LIMITE_TENTATIVAS_EXCEDIDO`);
   - sob lock `FOR UPDATE` em transação única: marca `usado_em`, **revoga imediatamente a credencial anterior** (inicial e/ou rotacionada anterior com motivo `ROTACIONADA_POR_RECUPERACAO`), descarta eventual envelope pendente de criação, grava o digest `HMAC-SHA-256` da **nova credencial secreta de 256 bits** em `solicitacoes_svo_credenciais_rotacionadas`, audita `CONCLUIU_RECUPERACAO_ACESSO_SVO_EXTERNO solicitacao_id=<id> sequencia=<n>` (sem segredo e sem contato) e devolve `{ protocolo, credencial, emitida_em, versao_credencial, sequencia }` **uma única vez** com `no-store`.
3. O novo segredo passa a autorizar imediatamente acompanhamento (`POST`/`GET`), correção (`POST /correcao`) e pedido de cancelamento (`POST /pedido-cancelamento`); o segredo anterior deixa de autorizar imediatamente.

## 3. Concorrência, ordem canônica de locks, revogação administrativa e autoridade

- **Ordem canônica de locks (elimina inversão de locks / `40P01`):**
  1. *(Operações internas)* `usuarios (FOR SHARE)` → `gestores_unidades (FOR SHARE)` — revalida na mesma transação conta ativa, perfil vigente, sessão (`usuarioDoToken`) e associação à unidade SVO (`estaAssociadoPorNome(..., true)`), impedindo emissão/revogação por atendente que perdeu autoridade concorrentemente;
  2. `solicitacoes_svo (FOR SHARE / FOR UPDATE)`;
  3. `solicitacoes_svo_dados_externos (FOR SHARE / FOR UPDATE)`;
  4. `solicitacoes_svo_credenciais_externas (FOR UPDATE)` — trava **incondicional** por `solicitacao_id`, mesmo quando a credencial raiz já foi rotacionada (`revogada_em IS NOT NULL`);
  5. `solicitacoes_svo_recuperacoes_acesso (FOR UPDATE)`;
  6. `solicitacoes_svo_credenciais_rotacionadas (FOR UPDATE)`.
  - No resgate público (`POST /api/solicitacoes-svo/externas/recuperar-acesso`), o código é localizado inicialmente por digest **sem lock** apenas para descobrir `solicitacao_id`; essa leitura inicial nunca autoriza a operação. Em seguida, a transação adquire os locks na ordem canônica (`2 → 3 → 4 → 5 → 6`) e relê sob lock o código, contato atual cadastrado (`email_solicitante` / `telefone_solicitante`), estado de retenção, janela pública de 30 dias e status de revogação antes de rotacionar.
  - A ordem é totalmente compatível com `retencao_fase3.aplicar('externa')` (que trava `solicitacoes_svo` e `solicitacoes_svo_dados_externos` em `FOR UPDATE` antes de apagar `solicitacoes_svo_credenciais_externas` em cascata), `triagemExternaSvoService`, `correcaoExternaSvoService` e `cancelamentoExternoSvoService`, sem lock global (operações em solicitações distintas correm em paralelo).
- **Distinção entre rotação técnica e revogação administrativa deliberada:**
  - A rotação durante recuperação grava `revogada_motivo = 'ROTACIONADA_POR_RECUPERACAO'` (motivo técnico reservado, bloqueado para uso manual via endpoint de revogação).
  - Qualquer revogação administrativa explícita (`POST /api/solicitacoes-svo/:id/credencial-externa/revogar`) cancela códigos de recuperação pendentes (`CREDENCIAL_REVOGADA`), revoga a credencial ativa (raiz ou rotacionada) com o motivo administrativo e **impede emissão e resgate ordinários** (`409 CREDENCIAL_EXTERNA_REVOGADA` para o atendente, `401 RECUPERACAO_ACESSO_INVALIDA` genérico para o público, e reforço nos triggers `validar_emissao_recuperacao_acesso_svo` e `validar_credencial_rotacionada_svo`).
  - Recuperações subsequentes de uma credencial ativa já rotacionada continuam permitidas (a credencial mais recente está ativa).
  - **Decisão institucional pendente documentada:** por padrão seguro, acesso revogado administrativamente não é restabelecido por recuperação ordinária. Caso a instituição aprove futuramente um fluxo de restabelecimento pós-revogação administrativa, deverá existir ação explícita, autorizada e auditada separadamente.
- **Conferência institucional de identidade:** a declaração `identidade_verificada: true` registra responsabilidade operacional do atendente autorizado pelos canais oficiais; o sistema não realiza verificação biométrica/documental automatizada nem envia SMS/e-mail inexistente.

## 4. Segurança, menor privilégio e retenção (LGPD)
- **Menor privilégio (`frotas_app`):** nas novas tabelas `solicitacoes_svo_recuperacoes_acesso` e `solicitacoes_svo_credenciais_rotacionadas`, a role da aplicação possui apenas `SELECT`, `INSERT` e `UPDATE` restrito por coluna, **sem `UPDATE` em `codigo_digest`/`segredo_digest`**, sem `DELETE` e sem `TRUNCATE`.
- **Retenção Fase 3 (`SCRUM-295`):** ambas as tabelas referenciam `solicitacoes_svo_credenciais_externas(solicitacao_id) ON DELETE CASCADE`, garantindo que o expurgo autorizado da rotina de retenção elimine automaticamente códigos de recuperação e credenciais rotacionadas, sem reaparecimento posterior e sem estender a janela pública de 30 dias.
- **Armazenamento no cliente:** código, contato e novo segredo existem apenas em memória da página (descartados ao fechar, trocar registro/sessão ou perder acesso), nunca em URL, `localStorage` ou `sessionStorage`.
- **Roll-forward e implantação em bancos já migrados (nota para DBA / Gabriel Arruda):**
  - A migration `20261206140000_scrum_322_recuperacao_acesso_svo_externo.js` é estritamente aditiva e bloqueia `down()` caso existam registros de recuperação ou credenciais rotacionadas persistidos (estratégia obrigatória de **roll-forward**).
  - Seu timestamp (`20261206140000`) é posterior à `20261206120000_scrum_317_exclusao_logica_solicitacoes.js` (garantindo a coluna `solicitacoes_svo.excluida_em`) e anterior às migrations `20261206160000` / `20261206170000` (`SCRUM-408`) e `20261206190000` (`SCRUM-407`) já aplicadas na `develop`.
  - Em bancos que já aplicaram a `develop` atual, `npm run migrate` (`knex migrate:latest`) detecta e aplica automaticamente a migration pendente `20261206140000` sem reexecutar nem reverter migrations posteriores, seguida de `npm run db:provisionar-app-user` para garantir os privilégios granulares da role de aplicação (`frotas_app`).
- **Privacidade e integração com entregas recentes (`SCRUM-317`, `SCRUM-408`, `SCRUM-411`):**
  - A emissão e o resgate não ampliam permissões de triagem, mantêm CPF/CNPJ mascarados nas consultas comuns e preservam a revelação auditada da `SCRUM-411`.
  - Nenhum dado pessoal de terceiros é utilizado como mecanismo de acesso; códigos, segredos, digests reutilizáveis, CPF/CNPJ, telefones e e-mails não são gravados em logs ou auditoria.

## 5. Inventário de capacidade para RBAC dinâmico (`SCRUM-414` / `SCRUM-418`)

| Capacidade funcional | Rota backend | Perfis atualmente autorizados | Escopo / sensibilidade |
| :--- | :--- | :--- | :--- |
| Emissão assistida de código de recuperação de acesso externo SVO | `POST /api/solicitacoes-svo/:id/recuperacao-acesso/emitir` | `ADMINISTRADOR`, `GESTOR_SVO` (associado à unidade SVO, com revalidação transacional de conta, sessão e vínculo) | Alta sensibilidade: inicia rotação de acesso a solicitação externa. Exige `identidade_verificada: true`, canal institucional e motivo (5–200 chars); não amplia acesso a documentos/dados médicos protegidos. |

## 6. Evolução futura com provedor institucional de entrega
Caso a FSPH venha a homologar infraestrutura institucional de e-mail transacional (com SPF/DKIM/DMARC, TLS obrigatório e controle de entrega) ou SMS corporativo:
1. Aprovar institucionalmente o canal, atualização do aviso de privacidade e retenção de logs do provedor;
2. Conectar um adaptador de entrega à emissão do código de uso único preservando expiração curta, limite de tentativas, anti-enumeração, revogação da credencial anterior e auditoria sem conteúdo sensível.
