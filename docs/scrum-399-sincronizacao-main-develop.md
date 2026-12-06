# SCRUM-399 · Sincronização entre main e develop

Conferência feita em 06/12/2026, por volta das 17h40 (horário de Brasília), para a [SCRUM-399](https://squad21.atlassian.net/browse/SCRUM-399). O trabalho foi feito no repositório e na CI. **Nenhum ambiente publicado (Render, Vercel ou Neon) foi acessado ou alterado.** As verificações que dependem desses ambientes ficam como **Não executado**, com o motivo.

## Situação das branches

| Item | Valor |
| --- | --- |
| `main` | `2cf9841`: merge do #298 (develop → main) em 03/12/2026 |
| `develop` | `f5dc8b7`: merge do #306 (SCRUM-317) em 06/12/2026 |
| Só na `main` | 1 commit, o próprio merge `2cf9841`. O diff entre ele e o commit da develop que ele mesclou (`d3fe36c`) é **vazio**, e `d3fe36c` já é ancestral da develop. |
| Só na `develop` | 75 commits, 199 arquivos (+12.092 / −1.128) |

**Conclusão:** a `main` não tem nenhuma mudança fora da develop, então **não há nada a integrar da main para a develop**. A divergência de "1 commit atrás" vista na auditoria de 05/12 é só o commit de merge da release anterior. Ela desaparece no próximo merge develop → main e não justifica merge reverso nem force push.

## O que a próxima release leva

PRs mesclados na develop depois da release #298, com o SHA do merge:

| PR | SHA | Entrega |
| --- | --- | --- |
| #296 | `83c1464` | terser 5.51.4 (dependabot) |
| #299 | `b4edd92` | Flags funcionais ativas por padrão e **remoção dos aliases legados** `FASE3_*` |
| #300 | `ccdfae9` | SCRUM-401: manutenção não começa com viagem ou coleta ativa |
| #301 | `3d3924f` | Ordenação por coluna em solicitações |
| #302 | `d2242f8` | Ordenação por coluna em viagens |
| #303 | `7bc239f` | SCRUM-411: CPF ou CNPJ no portal SVO (migration) |
| #306 | `f5dc8b7` | SCRUM-317: exclusão lógica de solicitações (migration) |
| #308 | `f2d6612` | SCRUM-324: clique no fundo não fecha modal |
| #309 | `101c662` | SCRUM-325: botões de rodapé duplicados |
| #310 | `f10f06f` | SCRUM-318: aprovadas aguardando agendamento |
| #311 | `a5b7da2` | SCRUM-408: remoção segura de usuários (2 migrations) |
| #313 | `2145459` | SCRUM-403: alertas de documentos por frota e paginados |
| #315 | `d19d1bc` | SCRUM-314: motoristas sem CNH na lista |
| #316 | `98d3f28` | SCRUM-316: troca de categoria da CNH |
| #318 | `a2c5f20` | SCRUM-315: cancelar viagem sempre visível |

### Migrations pendentes no banco publicado

Na ordem de aplicação:

1. `20261206000000_scrum_411_cnpj_portal_svo.js`
2. `20261206120000_scrum_317_exclusao_logica_solicitacoes.js`
3. `20261206160000_scrum_408_remocao_segura_usuarios.js`
4. `20261206170000_scrum_408_integridade_operacional.js`

Se o #324 (SCRUM-407) for mesclado antes da release, entra também `20261206190000_scrum_407_veiculo_inativo.js`, que só amplia um CHECK.

A aplicação no Neon fica com a frente DB, mediante autorização. Siga o roteiro de [implantação da Fase 3](scrum-296-rollout-fase3.md#migrations-e-implantação): ponto de recuperação, `migrate:status`, `migrate`, `migrate:status` e conferência de grants. Os rollbacks da 317 e da 408 recusam reversão quando já existem dados novos; nesse caso, use roll-forward.

## Mudanças de configuração que exigem ação antes do deploy

| Mudança (PR) | Risco no ambiente publicado | Ação |
| --- | --- | --- |
| Aliases `FASE3_*` e `VITE_FASE3_*` removidos (#299) | Uma variável ainda cadastrada com o nome antigo passa a ser **ignorada** e o recurso assume o padrão novo. | Conferir no Render e no Vercel se todas as chaves usam os [nomes atuais](configuracao-recursos-operacionais.md). Kill switch explícito: `false` no nome novo. |
| GPS obrigatório, captura periódica e confirmação automática ativos por padrão (#299) | Viagens novas passam a exigir checkpoints GPS se nenhuma variável for definida. | Confirmar que é a decisão vigente da liderança (DEV 7, 27/11). Se não for, definir `false` antes do deploy. |
| `VITE_WEB_PUSH_ATIVO` e `VITE_FILA_OFFLINE_ATIVA` ativos por padrão no build | Push só entrega com `VAPID_*` no backend. Sem as chaves, a interface aparece mas o envio não acontece. | Confirmar `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` no Render, ou desligar a interface. |
| Portal e acompanhamento SVO ativos em `NODE_ENV=production` | Exigem `CREDENCIAL_EXTERNA_SVO_SECRET` dedicado e `AVISO_PRIVACIDADE_SVO_VERSOES` compatível. | Conferir no Render, sem registrar valores. |
| Emergência GPS e retenções destrutivas | Continuam desligadas por padrão. | Nenhuma ação. Não ligar sem autorização específica. |

## CI

| SHA | Resultado |
| --- | --- |
| `a5b7da2` (develop, merge #311) | **Passou** |
| `f5dc8b7` (develop atual, merge #306) | **Falhou**: só o passo "Validar exclusão lógica de solicitações em PostgreSQL com a role restrita (SCRUM-317)". Em `exclusaoLogicaSolicitacoesPostgres.test.ts:735`, o badge do solicitante contou **2** avisos onde se esperava **1**. Frontend e os demais passos do backend passaram. |

O head do #306 (`2aa6851`) já continha o #311 e tem **o mesmo tree** do merge `f5dc8b7` (diff vazio), e lá a CI passou ([run 47696657349](https://github.com/Squad-21-Residencia-em-Software-III/Residencia3/actions/runs/47696657349)). Com o mesmo código, um run passou e outro falhou, então o teste de badge da SCRUM-317 é **instável** (dependência de dados ou de tempo), e não há conflito entre as entregas. O job com falha foi reexecutado em 06/12. Mesmo que passe, a instabilidade fica registrada para a responsável pela SCRUM-317 estabilizar o teste. **Bloqueia a release enquanto vermelha:** nenhum SHA candidato vai para a `main` sem CI verde.

## PRs abertos para a develop (DEV 8)

#304 (SCRUM-414/416), #305 (SCRUM-405), #307 (SCRUM-322), #312 (SCRUM-400), #314 (SCRUM-321), #317 (SCRUM-326), #319 (SCRUM-406), #320 (SCRUM-327), #321 (SCRUM-398), #322 (SCRUM-404), #323 (SCRUM-402) e #324 (SCRUM-407).

A liderança decide quais desses entram na release. A tarefa pede para **não publicar versão incompleta**.

## Por que o PR de release ainda não foi aberto

Abrir o PR develop → main agora levaria à `main` um SHA com CI vermelha e sem as correções DEV 8 que ainda estão em revisão. O merge na `main` publica no Render e no Vercel. Os critérios para abrir o PR estão no checklist abaixo, e o texto do PR já está pronto no fim deste documento.

## Checklist da release

- [ ] CI verde no SHA candidato da develop (em 06/12 o run de `f5dc8b7` falhou pelo teste instável da SCRUM-317 descrito acima).
- [ ] Liderança define os PRs DEV 8 que entram; os escolhidos são mesclados e a CI fica verde de novo.
- [ ] Frente DB aplica as migrations da lista acima no Neon, com ponto de recuperação, e registra o `migrate:status`.
- [ ] Variáveis do Render e do Vercel conferidas contra a tabela de configuração (nomes novos, VAPID, segredo do portal).
- [ ] PR develop → main revisado, sem force push nem bypass de proteção.
- [ ] Depois do deploy: `GET /api/status` pelo caminho do Vercel; login dos sete perfis; smoke de mapas, GPS, portal externo, conferência de CNH, push e fila offline; acesso negado entre frotas (Gestor de Frota em veículo SVO = 403).
- [ ] Registrar SHA publicado, deployments e resultado do smoke na SCRUM-262.

## Verificações não executadas

| Verificação | Status | Motivo |
| --- | --- | --- |
| Versão publicada no Render e no Vercel | **Não executado** | Sem acesso aos painéis nesta tarefa; decisão de não tocar em produção. |
| Configuração efetiva (variáveis) do Render e do Vercel | **Não executado** | Idem. A tabela acima lista o que conferir. |
| Migrations aplicadas no Neon | **Não executado** | Exige autorização da frente DB. |
| Health check, login e smoke no ambiente publicado | **Não executado** | Depende da release. |

## Texto pronto do PR de release

```markdown
## Release develop → main (SHA <sha-candidato>)

Inclui: <lista de PRs da tabela acima + DEV 8 aprovados>.

### Antes do merge
- CI verde em <sha-candidato>: <link do run>
- Migrations aplicadas no Neon pela frente DB: <migrate:status>
- Variáveis do Render e do Vercel conferidas (docs/scrum-399-sincronizacao-main-develop.md)

### Depois do deploy
- /api/status, login dos 7 perfis e smoke: <resultado>
- Rollback: redeploy do SHA anterior (2cf9841) no Render e no Vercel; schema com roll-forward
```
