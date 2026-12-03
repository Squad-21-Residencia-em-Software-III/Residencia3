# Configuração dos recursos operacionais

O backend carrega as flags no início do processo. O frontend usa as nove chaves de visibilidade marcadas na tabela, com prefixo `VITE_`, no momento do build. As autorizações e as chaves de retenção ficam no servidor.

| Backend legado | Backend atual | Frontend |
| --- | --- | --- |
| `FASE3_MAPAS_INTERNOS` | `MAPAS_INTERNOS_ATIVOS` | `VITE_FASE3_MAPAS_INTERNOS` → `VITE_MAPAS_INTERNOS_ATIVOS` |
| `FASE3_MULTIPLAS_PARADAS` | `MULTIPLAS_PARADAS_ATIVAS` | `VITE_FASE3_MULTIPLAS_PARADAS` → `VITE_MULTIPLAS_PARADAS_ATIVAS` |
| `FASE3_MAPAS_SVO` | `MAPAS_SVO_ATIVOS` | `VITE_FASE3_MAPAS_SVO` → `VITE_MAPAS_SVO_ATIVOS` |
| `FASE3_PORTAL_SVO` | `PORTAL_SVO_ATIVO` | `VITE_FASE3_PORTAL_SVO` → `VITE_PORTAL_SVO_ATIVO` |
| `FASE3_ACOMPANHAMENTO_EXTERNO` | `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO` | `VITE_FASE3_ACOMPANHAMENTO_EXTERNO` → `VITE_ACOMPANHAMENTO_EXTERNO_SVO_ATIVO` |
| `FASE3_GPS_OBRIGATORIO` | `GPS_OBRIGATORIO_ATIVO` | `VITE_FASE3_GPS_OBRIGATORIO` → `VITE_GPS_OBRIGATORIO_ATIVO` |
| `FASE3_EMERGENCIA_GPS` | `EMERGENCIA_GPS_ATIVA` | `VITE_FASE3_EMERGENCIA_GPS` → `VITE_EMERGENCIA_GPS_ATIVA` |
| `FASE3_CAPTURA_PERIODICA` | `CAPTURA_PERIODICA_GPS_ATIVA` | `VITE_FASE3_CAPTURA_PERIODICA` → `VITE_CAPTURA_PERIODICA_GPS_ATIVA` |
| `FASE3_CONFIRMACAO_AUTOMATICA` | `CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA` | `VITE_FASE3_CONFIRMACAO_AUTOMATICA` → `VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA` |
| — | — | `VITE_FILA_OFFLINE_ATIVA` (controle independente de rollout PWA, padrão `false`) |
| `FASE3_RETENCAO_GPS_CHECKPOINTS` | `RETENCAO_GPS_CHECKPOINTS_ATIVA` | — |
| `FASE3_RETENCAO_GPS_INTERMEDIARIOS` | `RETENCAO_GPS_INTERMEDIARIOS_ATIVA` | — |
| `FASE3_RETENCAO_EXTERNA` | `RETENCAO_SOLICITACOES_EXTERNAS_SVO_ATIVA` | — |
| `FASE3_EMERGENCIA_GPS_AUTORIZADA` | `EMERGENCIA_GPS_AUTORIZADA` | — |
| `FASE3_PARAMETROS_CONFIRMACAO_HOMOLOGADOS` | `PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS` | — |
| `FASE3_RETENCAO_GPS_CHECKPOINTS_INVENTARIO_VALIDADO` | `RETENCAO_GPS_CHECKPOINTS_INVENTARIO_VALIDADO` | — |
| `FASE3_RETENCAO_GPS_CHECKPOINTS_SIMULACAO_VALIDADA` | `RETENCAO_GPS_CHECKPOINTS_SIMULACAO_VALIDADA` | — |
| `FASE3_RETENCAO_GPS_CHECKPOINTS_AUTORIZADA` | `RETENCAO_GPS_CHECKPOINTS_AUTORIZADA` | — |
| `FASE3_RETENCAO_GPS_INTERMEDIARIOS_INVENTARIO_VALIDADO` | `RETENCAO_GPS_INTERMEDIARIOS_INVENTARIO_VALIDADO` | — |
| `FASE3_RETENCAO_GPS_INTERMEDIARIOS_SIMULACAO_VALIDADA` | `RETENCAO_GPS_INTERMEDIARIOS_SIMULACAO_VALIDADA` | — |
| `FASE3_RETENCAO_GPS_INTERMEDIARIOS_AUTORIZADA` | `RETENCAO_GPS_INTERMEDIARIOS_AUTORIZADA` | — |
| `FASE3_RETENCAO_EXTERNA_INVENTARIO_VALIDADO` | `RETENCAO_SOLICITACOES_EXTERNAS_SVO_INVENTARIO_VALIDADO` | — |
| `FASE3_RETENCAO_EXTERNA_SIMULACAO_VALIDADA` | `RETENCAO_SOLICITACOES_EXTERNAS_SVO_SIMULACAO_VALIDADA` | — |
| `FASE3_RETENCAO_EXTERNA_AUTORIZADA` | `RETENCAO_SOLICITACOES_EXTERNAS_SVO_AUTORIZADA` | — |

## Precedência e bloqueios

- A chave atual é a principal. Se estiver ausente, a chave antiga ainda é aceita. Se as duas estiverem definidas, precisam concordar. Qualquer divergência bloqueia a flag ou autorização, inclusive se um dos valores estiver vazio ou for inválido.
- Mapas internos, mapas SVO, múltiplas paradas, portal público SVO e acompanhamento externo (`MAPAS_INTERNOS_ATIVOS`, `MAPAS_SVO_ATIVOS`, `MULTIPLAS_PARADAS_ATIVAS`, `PORTAL_SVO_ATIVO`, `ACOMPANHAMENTO_EXTERNO_SVO_ATIVO` e seus pares `VITE_*`) ficam ativos por padrão quando ausentes/vazios e podem ser desligados com `false` (kill switch). Em produção, manter o portal/acompanhamento ativos exige configurar `CREDENCIAL_EXTERNA_SVO_SECRET` dedicado e `AVISO_PRIVACIDADE_SVO_VERSOES` compatível com o frontend (padrão `2026-11-v1`). Para todas as demais chaves, somente o valor literal `true` ativa. Valores inválidos ou conflitantes bloqueiam a chave (`false`) e registram o evento `RECURSOS_OPERACIONAIS_CONFIG_BLOQUEADA`, sem registrar seus valores. Atualize filtros de log que ainda busquem `FASE3_CONFIG_BLOQUEADA`.
- Portal manual, acompanhamento externo e mapas têm flags independentes. A emergência exige GPS obrigatório e autorização. A confirmação automática exige múltiplas paradas, captura periódica e parâmetros homologados. Cada categoria de retenção exige inventário, simulação e autorização próprios.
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

1. No desenvolvimento e no Docker Compose, aplique a tabela ao `.env` do backend e aos arquivos `.env*` usados pelo Vite. Para instalações novas, use as chaves atuais dos exemplos.
2. No Render, aplique os nomes de backend ao serviço e a seus grupos de variáveis, se usados. No Vercel, aplique os nomes `VITE_` em cada escopo que usa as flags, incluindo Preview, Development e Production. Preserve o valor efetivo de cada ambiente. Para variáveis ausentes, mantenha o recurso desligado.
3. Se versões anteriores ainda estiverem implantadas ou puderem voltar por rollback, mantenha os dois nomes com valores idênticos. Reinicie o backend e gere um novo build do frontend após a alteração. Verifique a disponibilidade e as negativas de acesso em homologação antes de solicitar a alteração em produção.
4. Remova as chaves antigas do código em um PR posterior, após confirmar a configuração atual em todos os ambientes, inclusive previews ativos, e encerrar a janela de rollback para versões que só leem as chaves antigas.

O workflow do GitHub Actions configura no próprio repositório as chaves semânticas das suítes PostgreSQL, incluindo `SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL` para a validação do portal. Reproduções locais devem usar os nomes do workflow e um banco descartável.

O módulo `database/scrum263-privilegios.cjs` preserva o caminho e o export exigidos pela migration histórica. A implementação e os consumidores atuais usam `database/privilegiosSolicitacoesExternasSvo.cjs`. Esse caminho histórico precisa permanecer enquanto a migration fizer parte da cadeia executada pelo Knex.
