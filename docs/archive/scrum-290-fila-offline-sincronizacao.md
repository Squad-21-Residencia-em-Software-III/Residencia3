# SCRUM-290 — Fila de operações no PWA

## Ordem causal e percurso

Com `VITE_FILA_OFFLINE_ATIVA=true`, saída, chegada SVO, decisão manual de parada, lotes GPS, entrega de ordem e encerramento passam pela mesma fila, inclusive com conexão. O servidor continua sendo a autoridade sobre confirmação, estado e ocupação do veículo. A flag permanece desligada por padrão e o modo legado mantém o caminho direto. Pendências de uma ativação anterior continuam sujeitas a TTL e limpeza.

O IndexedDB atribui sequência à inserção. Os grupos são `ADMINISTRATIVA:<viagemId>`, `SVO:ORDEM:<ordemId>` e `SVO:DESLOCAMENTO:<deslocamentoId>`. Uma ação de ordem pode declarar dependência do deslocamento. Antecedentes pendentes, em backoff, em atenção ou expirados bloqueiam seus dependentes. Uma falha posterior permite executar os antecedentes válidos. Quando o usuário descarta um item, as ações dependentes já armazenadas passam a exigir revisão explícita.

Cada amostra GPS real é gravada progressivamente. O produtor pode acrescentar amostras do mesmo alvo, sessão e geração a um lote aberto até atingir seu prazo ou limite. Ao receber uma amostra, a aba solicita imediatamente uma transação que reserva sua sequência no IndexedDB, com metadados mínimos, antes de aguardar a gravação do lote. Todas as abas veem essa reserva como antecedente. A efetivação conserva a sequência reservada. Uma ação operacional sela os lotes já gravados na mesma transação de inserção. Uma amostra cuja reserva já antecedia a ação é gravada na posição original, mesmo se o lote anterior tiver sido selado. Reservas posteriores permanecem atrás da ação. O motor é o único remetente dos lotes persistidos, que conservam a chave, a geração e o conteúdo após a selagem.

A reserva tem 30 segundos para ser efetivada. Se a aba for abandonada ou a gravação não terminar, a pendência passa a indicar uma lacuna que exige revisão explícita. Uma gravação tardia não reabre essa reserva. O mesmo antecedente impede a avaliação automática de parada durante a gravação. Quando a captura periódica está ativa, operações da fila exigem armazenamento compartilhado; o modo apenas em memória interrompe o envio.

## Revalidação e recibos

Antes de uploads, renovação de foto, transições, paradas e lotes, o motor revalida a conta e o perfil, o estado e o vínculo canônicos, além da versão disponível, do TTL e da posse da trava. O PATCH após o upload passa por nova revalidação. A solicitação mantém a identidade, a versão, o horário e o conteúdo originais. A renovação de fotografia persiste a chave nova antes da transmissão e reutiliza essa chave se a resposta se perder.

O estado atual sozinho não comprova uma intenção. O servidor comprova a operação pela resposta à mutação ou pelo recibo do reenvio idempotente do mesmo conteúdo. Uma ordem SVO concluída é tratada separadamente do encerramento físico. Uma resposta incerta sem possibilidade de confirmação segura exige revisão e mantém a evidência local até a limpeza aplicável. O backoff respeita `Retry-After`. Conflitos ficam visíveis. Uma renovação válida do token volta à revalidação da fila antes do reenvio. Autorização negada pausa a sincronização.

## Sessão, múltiplas abas e privacidade

A fila exige sessão autenticada e hidratação concluída para a mesma conta, perfil e geração compartilhada. Logout invalida a geração e cancela operações locais. A reautenticação da mesma conta pode recuperar pendências elegíveis após nova validação. Recibos vinculados pelo backend à sessão original podem exigir revisão manual. O token fica em memória. Após recarregar offline, dados protegidos dependem de reconexão e validação da sessão. Ações durante uma interrupção dependem do contexto já disponível. A entrega SVO exige o roteiro para identificar o tipo de transição.

O motor usa Web Locks quando disponível. Com IndexedDB, cada execução também usa uma lease própria de 30 s, renovada a cada 10 s. A perda de posse invalida a execução, cancela a requisição quando possível e impede gravação tardia. Requisições que já chegaram ao servidor continuam sujeitas à autorização transacional e à idempotência. Sem coordenação compartilhada, o envio automático para.

O descarte manual confirma a posse, o cancelamento, a época e a geração da sessão na transação que remove o item e sua fotografia e invalida dependentes. A limpeza manual usa a mesma transação por registro e exige que ele já esteja expirado. A varredura automática de privacidade permanece independente da sessão e da trava de sincronização.

O banco dedicado `fsph-fila-operacional` mantém itens, fotos separadas, políticas de sessão e controle da sincronização. Limites: 50 ações, 50 lotes, 5 MB de metadados, 5 fotos com até 25 MB no total e 100 políticas. Uma falha de armazenamento sinaliza a lacuna e tenta persistir um aviso mínimo, sem fabricar evidência. Se nem esse aviso couber, o bloqueio depende da aba em execução. O modo temporário avisa sobre perda em reload. O prazo de 24 h parte da ocorrência ou da criação, conforme o item. A varredura sanitiza o registro e remove a foto em transação. Cópias anteriores não restauram o conteúdo. A limpeza ocorre na retomada quando o PWA esteve suspenso.

A avaliação automática exige recibo GPS, amostra atual da geração de captura e fila relevante drenada, sem perda local ou decisão manual concorrente. O servidor mantém cinco minutos sem resposta, um minuto de permanência comprovada e raio de até 100 metros. Uma perda de rede pode coexistir com GPS real. A captura depende da tela operacional ativa. Suspensão, bloqueio de tela e encerramento do PWA podem interrompê-la. Rotas estimadas não comprovam percurso. O service worker mantém a política de rede anterior.

## Validação

- Vitest em `src/frontend`. Os testes direcionados cobrem modo legado, causalidade, recibos, chave da foto após reload, alocação alterada durante upload, logout, quota, TTL e renovação do token sem repetir o PATCH.
- `npx --no-install tsc -b --pretty false`, `npm run build`, Prettier nos arquivos alterados e `git diff --check` concluídos.
- Chromium real com duas abas e IndexedDB: Web Locks, retomada após expiração da lease, cancelamento e rejeição do proprietário anterior, TTL irreversível e selagem de lote na outra aba antes da finalização. O teste de navegador simulou o HTTP.
- PostgreSQL 18 descartável: 23 testes HTTP de marcos e foto da SCRUM-288, paradas administrativas, roteiro SVO e ingestão GPS com dados sintéticos.
- Android e iOS físicos: **não executado**. Homologação física, autorização institucional e ativação controlada permanecem pendentes.
