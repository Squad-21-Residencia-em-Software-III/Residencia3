# SCRUM-238: contrato dos alertas no aparelho (front → back, banco e service worker)

O front está pronto atrás de `VITE_WEB_PUSH_ATIVO` (`webPush` em `recursosBackend.ts`), desligado por padrão. Desligado, nenhuma rota abaixo é chamada e as preferências do aplicativo ficam como antes.

As rotas `vapid-public-key`, `subscribe` e `unsubscribe` vêm da SCRUM-222. As demais eram proposta do front e foram **confirmadas pela SCRUM-237**: formato dos corpos, rota de situação e rotas de preferências. Os códigos de resposta, as categorias por perfil e as regras de envio estão em `docs/scrum-237-envio-push.md`.

Todas as rotas ficam em `/api/notificacoes`, exigem sessão e usam o usuário **da sessão**, nunca um id enviado pelo cliente.

## Rotas

| Método e rota | Corpo | Resposta esperada |
|---|---|---|
| `GET /vapid-public-key` | — | `200 { "publicKey": "BEl6…" }` (base64url), como na seção 6.2 do plano |
| `POST /subscribe` | `{ "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" } }` | `201` ou `204` |
| `POST /subscribe/status` | `{ "endpoint": "https://…", "keys"?: { "p256dh": "…", "auth": "…" } }` | `ativa`, vínculo opaco e `chavesCorrespondem` quando consulta as chaves de uma inscrição própria ativa |
| `DELETE /unsubscribe` | `{ "endpoint": "https://…" }` | `204` |
| `GET /preferencias` | — | `200 { "categorias": [ … ] }` |
| `PATCH /preferencias/:codigo` | `{ "push": true }` | `200` com a categoria salva |

Categoria:

```json
{ "codigo": "VIAGENS", "titulo": "Viagens", "descricao": "Agendamento, mudança e cancelamento.", "push": true }
```

O código e os textos acima são **só exemplo**. O front não tem lista fixa: mostra as categorias, na ordem e com os textos que a API devolver. `descricao` é opcional.

### Regras que o front espera

- **`subscribe`:** idempotente para o mesmo usuário e `endpoint`. Se o `endpoint` já for de outra pessoa, recusar (`409`), sem transferir. No limite de aparelhos, `409` com o motivo em `erro`, que é mostrado na tela.
- **`subscribe/status`:** `ativa: true` só se a assinatura existir e for do usuário da sessão. Nos demais casos, `ativa: false`, sem dizer de quem é. É `POST` para o `endpoint` não aparecer em URL nem em log.
- **`unsubscribe`:** só a assinatura do próprio usuário. Repetir a chamada também responde `204`.
- **`preferencias`:** só as categorias que o perfil pode receber. Categoria fora do perfil responde `403` ou `404`.
- **Independência:** preferência desligada ou push recusado não afeta os avisos dentro do sistema.

Nos erros, o front mostra o `erro` da resposta, no formato que a API já usa.

## O que o front faz

| Situação | Comportamento |
|---|---|
| Permissão ainda não pedida | Só pede quando a pessoa toca em **Ligar alertas** |
| Permissão negada | Explica como liberar e não pede de novo |
| Pedido fechado sem resposta | Avisa e permite tentar outra vez |
| iPhone/iPad fora do aplicativo instalado | Orienta a instalar |
| Navegador sem suporte | Explica; as categorias continuam disponíveis |
| Sem conexão | Bloqueia as mudanças e confere sozinho quando a conexão voltar |
| `subscribe` falhou | Desfaz a assinatura no navegador e mostra o motivo |
| Já existe assinatura no navegador ao ligar | Se já vale para a conta, mantém. Senão, encerra a antiga e cria outra, sem reaproveitar o `endpoint` |
| Desligar | Persiste a recusa e bloqueia a apresentação antes da limpeza. Tenta encerrar a assinatura correspondente no navegador e, online com vínculo confirmado, cancelar no servidor. A interface informa quando não há confirmação de cancelamento remoto |
| **Sair da conta** | Tenta o `unsubscribe` com o token da sessão que está acabando e encerra no navegador. Não espera a resposta para sair |
| Navegador falha ao encerrar na saída | Fica uma marca no aparelho (sem dado da conta). Tenta de novo, mesmo sem login, ao abrir, ao reconectar, ao reaparecer e com espera de 5 s a 5 min. Nada é ligado nem mostrado como ligado antes disso |
| Fechar o aplicativo, bloquear a tela ou deixar em segundo plano | Mantém a assinatura |
| Sessão expirada | Mantém a assinatura |
| Entrar de novo na mesma conta | Com consentimento vigente, a reconciliação verifica a assinatura. Após logout explícito, toque em **Ligar alertas** para autorizar de novo. As categorias continuam como estavam |
| Sessão acaba durante a ativação (inclusive por outra aba) | Remove a inscrição local correspondente. Só tenta cancelar a geração confirmada, mesmo com a tela já fechada |
| Duas abas ao mesmo tempo | Uma operação por vez no aparelho (Web Locks). Cada uma só encerra o `endpoint` que ela mesma leu |
| Navegador sem Web Locks (antigo) | Não oferece ligar, porque duas abas não teriam proteção. A limpeza continua funcionando |
| Servidor sem resposta | Desiste em 10 segundos, para não prender as outras abas |
| Outra conta entra no mesmo aparelho | Consulta `subscribe/status` e, se não for dela, encerra a assinatura no navegador. Se a consulta ou o encerramento falhar, tenta de novo do mesmo jeito, até resolver |

Quando o `unsubscribe` falha (ex.: sem conexão ao sair, ou token já vencido), a linha fica no banco até o próximo envio, que responde `404` ou `410`. **O back precisa descartar a assinatura nesses casos** (já previsto na SCRUM-237) e não contar as descartadas no limite de aparelhos.

Entre a sessão expirar e outra pessoa entrar, o aparelho ainda recebe os alertas da conta anterior. Por isso o texto do push não pode ter dado pessoal, como já pede a SCRUM-222.

### Regra de saída (definida pela liderança no PR #200)

Vale para as SCRUM-236, 237, 238 e 239. Do back, o front precisa que:

- o `unsubscribe` seja uma rota autenticada comum. O enviado no logout usa o access token da sessão, que hoje continua válido até vencer, porque o logout só remove o cookie. **Nenhuma exceção é pedida:** nada de rota pública, token vencido ou identificação pelo `endpoint`. Se o token já tiver vencido, ou se um dia o logout passar a revogá-lo, a resposta é `401`, o front ignora e a linha é descartada no próximo envio (`404`/`410`);
- o logout **não** apague as preferências de categoria nem as assinaturas de outros aparelhos.

## Para ligar o interruptor

1. SCRUM-236 (banco) e SCRUM-237 (back) entregues e conferidas com este contrato.
2. SCRUM-239 (service worker com `push` e `notificationclick`) publicada. Sem ela, a assinatura funciona, mas o alerta não aparece corretamente.
3. Chaves VAPID configuradas **só no back**; o front recebe apenas a pública.
4. Gerar o front com `VITE_WEB_PUSH_ATIVO=true`.
5. Testar em HTTPS: Android/Chrome, computador (Chrome e Edge) e iPhone com o aplicativo instalado; ligar, desligar, negar, sair da conta e trocar de conta.

### Vínculo no Service Worker da SCRUM-239

O transporte acrescenta `vinculo`, um identificador opaco de 43 caracteres calculado para a assinatura efetivamente usada no envio. A consulta autenticada de status retorna o mesmo valor somente para a assinatura ativa da sessão. O registro de publicação e a outbox continuam usando o contrato anterior. O Service Worker aceita apenas o vínculo confirmado para o dispositivo e exige as flags do frontend e da API.

A migration `20261126143000_scrum_239_geracao_push.js` adiciona a geração do vínculo. Reassinatura idempotente preserva o vínculo. Reativação, mudança das chaves e recriação após cancelamento produzem um vínculo novo. Um resultado atrasado do transporte só altera a assinatura se a geração ainda for a mesma. Para implantar, aplicar a migration aditiva antes de atualizar o backend e confirmar o vínculo no PWA atualizado. Para reverter o aplicativo, reimplantar a versão anterior com a coluna aditiva ainda presente.

Validação de 26/11/2026 em PostgreSQL 17 descartável. A instalação limpa aplicou as 31 migrations. O upgrade de 30 para 31 preservou os 12 registros de assinatura sintéticos, com hash `2e1a77f3ec9d9e097137b78b398d3b95` antes e depois para os campos originais. A nova geração iniciou em `1` nas 12 assinaturas.

## Persistência e recuperação no aparelho

O IndexedDB local guarda uma marca mínima de consentimento: id da conta que autorizou e se os alertas estão ativos. Não guarda token, endpoint nem chaves. Essa marca só permite tentar recuperar a assinatura; ela nunca prova titularidade. Para apresentar alertas, o front continua exigindo `subscribe/status` autenticado e o vínculo opaco confirmado pelo servidor.

- Ao tocar em **Ligar alertas**, a marca ativa só é gravada depois que `subscribe` e a consulta autenticada de situação confirmam a assinatura da conta atual.
- Cada ação explícita recebe uma revisão compartilhada no IndexedDB, aceita em transação `readwrite`. A ativação guarda a revisão iniciada antes do pedido de permissão e a revalida após esperas; vínculo, consentimento e recuperação só aceitam a revisão ainda vigente. O opt-out avança a revisão e grava a recusa junto com a invalidação do vínculo, então uma resposta antiga não pode restaurar a autorização.
- Vínculo e consentimento ativo são confirmados na mesma transação local, depois da prova autenticada do servidor. Registros anteriores sem revisão são compatibilizados a partir de consentimento ativo já existente; vínculo sem consentimento não vira opt-in. A revisão é metadado local e não exige limpeza do IndexedDB nem migration.
- Ao desligar, a recusa desta conta é gravada antes de cancelar a assinatura. No logout, uma recusa global do aparelho é persistida para impedir que a conta seguinte herde o opt-in. É necessário ligar de novo manualmente após sair.
- Se o navegador perder a assinatura, a aplicação tenta criar outra somente se a mesma conta tiver consentimento ativo e a permissão do navegador continuar concedida. Consulta a chave pública, cria ou reutiliza a assinatura local, registra-a com a sessão atual, consulta a situação novamente e só então grava o vínculo local. Uma assinatura existente que não pertença à conta é encerrada, nunca transferida.
- A reconciliação roda ao entrar e diante de troca de controlador/service worker, mudança de permissão, sinal `pushsubscriptionchange` ou alteração vinda de outra aba. Foco, visibilidade e reconexão também revalidam, com intervalo mínimo de 60 segundos; eventos explícitos de mudança ignoram esse intervalo. Eventos simultâneos são agrupados, e a última reconciliação é compartilhada pelo IndexedDB entre abas.
- Cada operação acompanha a versão da sessão. Logout, expiração, troca de conta ou atualização das credenciais aborta o trabalho anterior; uma resposta atrasada não grava vínculo/consentimento nem desfaz a assinatura da sessão atual. O endpoint é conferido novamente após chamadas assíncronas, antes de aceitar o resultado.
- O IndexedDB guarda o estado consultável por conta (`verificando`, `recuperando`, `aguardando-retry`, `falha`, `requer-interacao`, `bloqueada`, `incompativel`, `ativa` ou `inativa`), com horários e prazo da próxima tentativa quando aplicável. Não guarda token, endpoint, chaves nem conteúdo da notificação. Falhas temporárias repetem após 5 segundos, com espera crescente até 5 minutos; rejeição de autenticação, conflito, permissão revogada e falhas que exigem ação não entram em repetição automática. A interface deixa de mostrar “verificando” após 30 segundos sem progresso e oferece uma tentativa manual.
- O evento `pushsubscriptionchange` apenas acelera a conferência. Foco, visibilidade, reconexão e abertura continuam como caminhos de recuperação se o navegador não emitir o evento.
- O service worker diferencia API ativa, API explicitamente desativada e estado desconhecido. Para estado desconhecido, faz no máximo duas consultas dentro de 25 segundos, com até 12 segundos por consulta e espera padrão de 500 ms; um `Retry-After` válido é respeitado apenas se couber no prazo. Resposta válida `{ "ativo": false }` ou build com Push desligado limpa alertas existentes. Timeout, falha de rede/servidor ou resposta inválida não apaga o que já está visível nem autoriza mostrar o novo evento.

Quando o Service Worker não confirma a disponibilidade após as duas consultas e o limite de 25 segundos, preserva os alertas anteriores e não apresenta o evento novo; aquele evento pode ser perdido. A entrega também depende de rede, navegador, sistema operacional, permissões e configurações de economia de energia, por isso não é garantida.

O `subscribe/status` compara as chaves atuais quando o cliente as envia e devolve apenas o resultado da comparação, além do vínculo opaco. Ao renovar, o cliente envia `vinculoEsperado`: o vínculo anterior ou `null` para se inscrever quando não existe vínculo ativo. O backend rejeita a escrita se a geração tiver mudado. No `unsubscribe` com `vinculo`, a exclusão usa a conta, o endpoint, a identidade da linha, a geração e as chaves já verificadas, em uma única operação de banco. Os campos adicionados são opcionais para os clientes anteriores. A API deve receber esta atualização antes de servir este frontend.

O frontend novo só aceita uma assinatura ativa quando a resposta de `subscribe/status`, consultada com as chaves atuais, devolve `chavesCorrespondem: true`. Uma resposta ativa sem esse campo é tratada como API antiga ou incompatível: o vínculo local deixa de ser apresentado, e o cliente não tenta renovar nem cancelar no servidor sem a garantia correspondente. Clientes anteriores podem continuar omitindo os campos opcionais do backend novo. Na implantação, atualizar backend primeiro e frontend depois. Para rollback, manter o backend atualizado enquanto o frontend novo ainda puder estar aberto ou em cache; reverter primeiro o frontend e só considerar o backend anterior depois que clientes novos não forem mais servidos. Se o backend for revertido antes disso, o frontend novo falha fechado e os alertas permanecem suspensos até restaurar a API compatível. Não há migration nem rotação VAPID nesta alteração.

A compensação usa o token capturado na operação e aguarda a tentativa de cancelamento dentro da fila, com o limite de rede existente. Se a resposta se perder antes de confirmar o vínculo, não há autorização para apagar por endpoint: a aplicação suspende a apresentação e, na ativação manual, remove somente a inscrição local ainda correspondente. O registro remoto pode ficar até uma reconciliação ou uma falha definitiva do serviço de entrega. O logout libera a sessão imediatamente e deixa o encerramento a cargo da fila do dispositivo.

As telas consultam a recuperação por conta, mas só exibem ativação após conferir permissão, assinatura corrente e prova autenticada. Um temporizador único usa o horário da última atualização de progresso e é descartado ao trocar de sessão ou fechar a tela. Fechar o sino, o modal ou a aba Dispositivo e Permissões do #345 não encerra a recuperação global. Com consentimento ainda ativo, é possível desligar o aparelho durante recuperação ou espera, mesmo sem rede. A recusa impede novas tentativas automáticas e preserva as categorias.

As alterações não exigem migrations ou rotação VAPID. A validação automatizada cobre armazenamento, recuperação, titularidade, consentimento e falhas de disponibilidade. Homologação física em Android, computador e iPhone/iPad instalado ainda precisa ser executada em dispositivos reais; emulador e mock não substituem essa etapa.
