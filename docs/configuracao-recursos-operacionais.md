# Configuração dos recursos operacionais

O backend carrega as flags no início do processo. O frontend usa as chaves `VITE_*` de visibilidade no momento do build. As autorizações e as chaves de retenção ficam no servidor. Os antigos aliases `FASE3_*` e `VITE_FASE3_*` foram removidos do código para evitar conflitos ou bloqueios residuais por configuração legada.

| Recurso | Backend | Frontend | Padrão |
| --- | --- | --- | --- |
| Mapas internos | `MAPAS_INTERNOS_ATIVOS` | `VITE_MAPAS_INTERNOS_ATIVOS` | `true` |
| Múltiplas paradas | `MULTIPLAS_PARADAS_ATIVAS` | `VITE_MULTIPLAS_PARADAS_ATIVAS` | `true` |
| Mapas SVO | `MAPAS_SVO_ATIVOS` | `VITE_MAPAS_SVO_ATIVOS` | `true` |
| Portal público SVO | `PORTAL_SVO_ATIVO` | `VITE_PORTAL_SVO_ATIVO` | `true` |
| Acompanhamento externo SVO | `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO` | `VITE_ACOMPANHAMENTO_EXTERNO_SVO_ATIVO` | `true` |
| Checkpoints GPS obrigatórios | `GPS_OBRIGATORIO_ATIVO` | `VITE_GPS_OBRIGATORIO_ATIVO` | `true` |
| Captura periódica de percurso | `CAPTURA_PERIODICA_GPS_ATIVA` | `VITE_CAPTURA_PERIODICA_GPS_ATIVA` | `true` |
| Confirmação automática de paradas | `CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA` (`PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS`) | `VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA` | `true` |
| Fila offline PWA | — | `VITE_FILA_OFFLINE_ATIVA` | `true` |
| Escrita/edição de CNH | `MOTORISTAS_ESCRITA_ATIVA` | `VITE_MOTORISTAS_ESCRITA_ATIVA` | `true` |
| Conferência manual de CNH | `CONFERENCIA_CNH_ATIVA` | `VITE_CONFERENCIA_CNH_ATIVA` | `true` |
| Publicação de notificações | `NOTIFICACOES_ATIVAS` | — | `true` |
| Web Push (UI/SW) | Ativado por `VAPID_*` + `NOTIFICACOES_ATIVAS` | `VITE_WEB_PUSH_ATIVO` | `true` (UI/SW) |
| Fotos e exceções de odômetro | `EVIDENCIAS_STORAGE=postgres`, `EXCECOES_ODOMETRO_ATIVAS=true`, `FOTOS_ODOMETRO_OBRIGATORIAS=false` | Consultado na API | Fotos opcionais + exceções ativas |
| Emergência GPS | `EMERGENCIA_GPS_ATIVA` + `EMERGENCIA_GPS_AUTORIZADA` | `VITE_EMERGENCIA_GPS_ATIVA` | `false` |
| Retenção GPS checkpoints | `RETENCAO_GPS_CHECKPOINTS_ATIVA` (+ `_INVENTARIO_VALIDADO`, `_SIMULACAO_VALIDADA`, `_AUTORIZADA`) | — | `false` |
| Retenção GPS intermediários | `RETENCAO_GPS_INTERMEDIARIOS_ATIVA` (+ `_INVENTARIO_VALIDADO`, `_SIMULACAO_VALIDADA`, `_AUTORIZADA`) | — | `false` |
| Retenção solicitações externas SVO | `RETENCAO_SOLICITACOES_EXTERNAS_SVO_ATIVA` (+ `_INVENTARIO_VALIDADO`, `_SIMULACAO_VALIDADA`, `_AUTORIZADA`) | — | `false` |

## Precedência e bloqueios

- Apenas os nomes atuais são lidos; chaves legadas `FASE3_*` e `VITE_FASE3_*` são ignoradas.
- Os recursos funcionais prontos ficam ativos por padrão quando ausentes/vazios e aceitam `false` como kill switch explícito. Valores inválidos (diferentes de `true`/`false`) falham fechado (`false`) e registram `RECURSOS_OPERACIONAIS_CONFIG_BLOQUEADA`, sem registrar seus valores.
- **Requisitos técnicos obrigatórios em produção:** manter o portal/acompanhamento ativos em `NODE_ENV=production` exige configurar `CREDENCIAL_EXTERNA_SVO_SECRET` dedicado e `AVISO_PRIVACIDADE_SVO_VERSOES` compatível com o frontend (padrão `2026-11-v1`). A entrega real de Web Push exige `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` no backend.
- **Parâmetros seguros sobrescrevíveis de GPS:** captura periódica usa `30 s`, `50 m` e `120 s` por padrão (`CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS`, `CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS`, `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS`) e confirmação automática usa `30000 ms`, `50 m`, frescor `30000 ms` e tolerância `5000 ms` (`CONFIRMACAO_PARADAS_*`). Valores inválidos ou fora de faixa continuam falhando fechado. Para o histórico geográfico, a continuidade visual continua exigindo `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS` explícita para não inferir ligação visual sem parâmetro.
- **Travas de segurança mantidas desligadas por padrão:** emergência GPS (`EMERGENCIA_GPS_ATIVA` + `EMERGENCIA_GPS_AUTORIZADA`) e as três políticas destrutivas de retenção permanecem `false` até autorização específica. A emergência exige GPS obrigatório e autorização; a confirmação automática exige múltiplas paradas, captura periódica e `PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS=true`.
- O servidor aplica as permissões e valida a disponibilidade por operação. Rotas bloqueadas mantêm o retorno `404 RECURSO_DESATIVADO`. Viagens em andamento continuam utilizando a política registrada na saída.

## Recursos disponíveis por padrão

- A agenda temporal e as operações de coleta SVO usam a API autenticada. Valide a versão do schema e da API antes de publicar o frontend.
- Fotos de odômetro e exceções seguem a disponibilidade informada pela API. No Render, configure o armazenamento privado, a cota e as políticas de obrigatoriedade e exceção conforme o [guia de odômetro](operacao-odometro-e-agenda-svo.md).
- A central de notificações fica disponível para usuários autenticados. No Render, defina `NOTIFICACOES_ATIVAS=true` após validar as migrations e a role de publicação. Use `false` para suspender novas publicações. Web Push tem seu próprio controle no Vercel e depende das chaves VAPID e do consentimento.
- As ações de correção e pedido de cancelamento seguem a disponibilidade do acompanhamento externo e o estado e a credencial da solicitação. As duas chaves de exposição pública continuam independentes e exigem aceite institucional.
- Mapas e geocodificação dependem da aprovação de privacidade e dos provedores. Os controles de GPS, retenção e confirmação automática mantêm as pré-condições operacionais.

## Demonstração isolada da fila offline

Use HTTPS no ambiente hospedado, ou localhost, com frontend e API da mesma revisão e PostgreSQL exclusivo com dados sintéticos. Aponte o proxy de `/api` para essa API e valide o destino antes de abrir a demonstração. O rewrite do projeto principal na Vercel aponta para a API de produção.

| Fluxo | Frontend no ambiente de demonstração | API de demonstração |
| --- | --- | --- |
| Fila offline | `VITE_FILA_OFFLINE_ATIVA=true` durante o build, navegador com IndexedDB e sessão autenticada já carregada | Sem chave da fila. Usa as rotas e os recibos idempotentes existentes. |
| Checkpoints GPS | `VITE_GPS_OBRIGATORIO_ATIVO=true` e permissão de localização no navegador | `GPS_OBRIGATORIO_ATIVO=true`. A regra efetiva vem da viagem. |
| Captura de percurso | `VITE_CAPTURA_PERIODICA_GPS_ATIVA=true`; mantenha a tela da operação aberta | `CAPTURA_PERIODICA_GPS_ATIVA=true`, `CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS=true` e valores explícitos para `CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS`, `CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS` e `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS`. |
| Paradas e confirmação automática | `VITE_MULTIPLAS_PARADAS_ATIVAS=true` e `VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA=true` com captura periódica | `MULTIPLAS_PARADAS_ATIVAS=true`, `CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA=true` e `PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS=true`. Exige uma viagem com roteiro e evidências de permanência aceitas pelo servidor. |
| Fotos do odômetro e exceções | Disponibilidade consultada na API | `EVIDENCIAS_STORAGE=postgres` no banco sintético, `EVIDENCIAS_POSTGRES_LIMITE_MIB` e, conforme o roteiro demonstrado, `FOTOS_ODOMETRO_OBRIGATORIAS=true` e `EXCECOES_ODOMETRO_ATIVAS=true`. |
| Mapas, geocodificação e roteiro SVO | `VITE_MAPAS_INTERNOS_ATIVOS=true` e `VITE_MAPAS_SVO_ATIVOS=true` | `MAPAS_INTERNOS_ATIVOS=true` e `MAPAS_SVO_ATIVOS=true`; use somente endereços e coordenadas de demonstração. |
| Agenda e triagem SVO | Disponíveis conforme o perfil e o vínculo | Schema atualizado, unidade SVO e recursos sintéticos elegíveis. |
| Notificações | Central disponível por padrão. Web Push requer `VITE_WEB_PUSH_ATIVO=true` e opt-in. | `NOTIFICACOES_ATIVAS=true` para gerar avisos. Web Push ainda exige `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT`. |
| Portal e acompanhamento SVO | `VITE_PORTAL_SVO_ATIVO=true`, `VITE_ACOMPANHAMENTO_EXTERNO_SVO_ATIVO=true` e `VITE_AVISO_PRIVACIDADE_SVO_VERSAO` compatível | `PORTAL_SVO_ATIVO=true`, `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO=true`, `CREDENCIAL_EXTERNA_SVO_SECRET` dedicado e `AVISO_PRIVACIDADE_SVO_VERSOES` compatível. Habilite somente no ambiente isolado ou após aceite institucional para exposição. |
| Cadastro e conferência de CNH | `VITE_MOTORISTAS_ESCRITA_ATIVA=true` e `VITE_CONFERENCIA_CNH_ATIVA=true` | `MOTORISTAS_ESCRITA_ATIVA=true` e `CONFERENCIA_CNH_ATIVA=true`; use somente identidades sintéticas na demonstração. |

Para a captura sintética, 30 s, 50 m e 120 s são parâmetros de demonstração. A operação real segue a homologação institucional. Emergência GPS exige também `EMERGENCIA_GPS_ATIVA` no servidor, `VITE_EMERGENCIA_GPS_ATIVA` no frontend, `EMERGENCIA_GPS_AUTORIZADA` e autorização persistida no banco. Retenção mantém seus controles próprios.

Na Vercel, aplique as chaves `VITE_` no escopo exclusivo de demonstração e gere um novo build, com proteção de acesso. No Render, use serviço e banco próprios para a demonstração, com role de aplicação de mínimo privilégio. No proxy Vercel → Render, alinhe `PROXY_SECRET`, origens autorizadas e HTTPS. O [contrato da fila](scrum-290-fila-offline-sincronizacao.md) detalha os limites de sincronização.

## Transição por ambiente

1. **Política atual (recursos ativos por padrão + kill switches de contingência):** no desenvolvimento, no Docker Compose e nos ambientes hospedados (Render/Vercel), os recursos funcionais concluídos já iniciam ativos quando as variáveis estão ausentes ou vazias. Defina explicitamente `false` (ou `EVIDENCIAS_STORAGE=desativado`) apenas como kill switch de contingência. Aliases legados `FASE3_*` e `VITE_FASE3_*` já foram removidos do código e são ignorados.
2. **Alinhamento entre Render e Vercel:** no Render, confirme que nenhuma flag funcional necessária ficou travada em `false` e mantenha as dependências técnicas reais configuradas (`CREDENCIAL_EXTERNA_SVO_SECRET`, `AVISO_PRIVACIDADE_SVO_VERSOES` compatível com o frontend, `EVIDENCIAS_STORAGE=postgres` com schema/privilégios prontos, `VAPID_*` para entrega real de Web Push e `CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS` alinhada à captura periódica para classificação visual do histórico geográfico). No Vercel, alinhe as chaves `VITE_*` em cada escopo (Production, Preview e Development) e gere um novo build sempre que alterar qualquer variável Vite.
3. **Demonstração isolada vs. operação institucional:** os parâmetros padrão de captura periódica (`30 s`, `50 m`, `120 s`) e de confirmação automática (`30000 ms`, `50 m`) permitem operar e demonstrar os fluxos sem bloqueio de rollout, mas **não substituem a homologação institucional** — na operação real, sobrescreva-os pelos parâmetros homologados pela FSPH. Testes de demonstração devem usar ambiente e banco isolados com dados sintéticos, sem apontar previews de demonstração para a API/banco de produção.
4. **Travas mantidas desligadas por padrão:** `EMERGENCIA_GPS_ATIVA` / `EMERGENCIA_GPS_AUTORIZADA` (`VITE_EMERGENCIA_GPS_ATIVA`) e as três políticas destrutivas de retenção da Fase 3 permanecem `false` até autorização específica. No cron `expiracao-administrativa.yml`, mantenha `FSPH_EXPIRACAO_AVISOS_ATIVOS` desligada até confirmar as permissões mínimas da role de cron na tabela de notificações.

O workflow do GitHub Actions configura no próprio repositório as chaves semânticas das suítes PostgreSQL, incluindo `SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL` para a validação do portal. Reproduções locais devem usar os nomes do workflow e um banco descartável.

O módulo `database/scrum263-privilegios.cjs` preserva o caminho e o export exigidos pela migration histórica. A implementação e os consumidores atuais usam `database/privilegiosSolicitacoesExternasSvo.cjs`. Esse caminho histórico precisa permanecer enquanto a migration fizer parte da cadeia executada pelo Knex.
