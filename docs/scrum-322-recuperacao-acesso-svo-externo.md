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
   - autorização (perfil + associação à unidade SVO);
   - que a solicitação é `EXTERNA`, não foi anonimizada nem expurgada pelo ciclo de retenção (`anonimizado_em IS NULL AND expurgado_em IS NULL`) e ainda está dentro da janela pública de 30 dias após encerramento operacional;
   - declaração explícita `identidade_verificada: true`, canal de verificação (`TELEFONE_CADASTRADO`, `EMAIL_CADASTRADO` ou `PRESENCIAL_DOCUMENTAL`) e motivo (5–200 caracteres, sem caracteres de controle).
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

## 3. Segurança, menor privilégio e retenção (LGPD)
- **Menor privilégio (`frotas_app`):** nas novas tabelas `solicitacoes_svo_recuperacoes_acesso` e `solicitacoes_svo_credenciais_rotacionadas`, a role da aplicação possui apenas `SELECT`, `INSERT` e `UPDATE` restrito por coluna, **sem `UPDATE` em `codigo_digest`/`segredo_digest`**, sem `DELETE` e sem `TRUNCATE`.
- **Retenção Fase 3 (`SCRUM-295`):** ambas as tabelas referenciam `solicitacoes_svo_credenciais_externas(solicitacao_id) ON DELETE CASCADE`, garantindo que o expurgo autorizado da rotina de retenção elimine automaticamente códigos de recuperação e credenciais rotacionadas, sem reaparecimento posterior.
- **Armazenamento no cliente:** código, contato e novo segredo existem apenas em memória da página, nunca em URL, `localStorage` ou `sessionStorage`, e são limpos ao fechar, iniciar nova consulta ou sair da tela.
- **Roll-forward:** a migration `20261206140000_scrum_322_recuperacao_acesso_svo_externo.js` bloqueia `down()` caso existam registros de recuperação ou credenciais rotacionadas persistidos.

## 4. Evolução futura com provedor institucional de entrega
Caso a FSPH venha a homologar infraestrutura institucional de e-mail transacional (com SPF/DKIM/DMARC, TLS obrigatório e controle de entrega) ou SMS corporativo:
1. Aprovar institucionalmente o canal, atualização do aviso de privacidade e retenção de logs do provedor;
2. Conectar um adaptador de entrega à emissão do código de uso único preservando expiração curta, limite de tentativas, anti-enumeração, revogação da credencial anterior e auditoria sem conteúdo sensível.
