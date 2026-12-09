# FSPH em Movimento

Sistema de Gestão de Frota e Transportes da Fundação de Saúde Parreiras Horta (FSPH), desenvolvido pelo Squad 21 no âmbito da Residência em Software III.

O projeto reúne em uma única plataforma os processos da frota administrativa e do Serviço de Verificação de Óbito (SVO). A proposta é substituir controles dispersos por registros centralizados, facilitar o planejamento das operações e manter a rastreabilidade de veículos, equipes, viagens e atendimentos.

**Documentação:** [Manual de operação](docs/manual-fluxos-operacionais.md) · [Guia de execução](docs/guia-de-execucao.md) · [Requisitos do projeto](docs/Documentacao_do_Squad_21.md) · [Jira](https://squad21.atlassian.net/browse/SCRUM)

## Sumário

- [Visão geral](#visão-geral)
- [Funcionalidades](#funcionalidades)
- [Usuários e permissões](#usuários-e-permissões)
- [Arquitetura e tecnologias](#arquitetura-e-tecnologias)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Execução local](#execução-local)
- [Variáveis de ambiente](#variáveis-de-ambiente)
- [Implantação](#implantação)
- [Testes e qualidade](#testes-e-qualidade)
- [Segurança, privacidade e dados](#segurança-privacidade-e-dados)
- [Uso de inteligência artificial](#uso-de-inteligência-artificial)
- [Limitações e cuidados operacionais](#limitações-e-cuidados-operacionais)
- [Documentação complementar](#documentação-complementar)
- [Desenvolvimento e manutenção](#desenvolvimento-e-manutenção)

## Visão geral

A FSPH atua na rede pública de saúde de Sergipe, com unidades como o HEMOSE, o LACEN e o SVO. A gestão dos deslocamentos exige conciliar disponibilidade de veículos, motoristas, equipes, horários, documentação e necessidades distintas de atendimento.

Na frota administrativa, o sistema organiza o processo desde a solicitação de uma viagem até seu encerramento. No SVO, contempla a triagem dos atendimentos, a geração das ordens de coleta, a alocação de recursos e o acompanhamento da operação. Os dois fluxos compartilham a infraestrutura de gestão, mas preservam suas regras de negócio, permissões e históricos.

A plataforma foi desenvolvida para atender gestores, solicitantes institucionais, motoristas, integrantes das equipes SVO e cidadãos que necessitam solicitar atendimento externo. O acesso às informações depende da responsabilidade de cada usuário e do seu vínculo com a operação.

## Funcionalidades

| Área | Recursos disponíveis |
| --- | --- |
| Central de Operações | Indicadores, informações operacionais, atalhos e visão da frota conforme as permissões do usuário. |
| Solicitações administrativas | Registro, análise, aprovação, recusa justificada e acompanhamento de solicitações. |
| Viagens e agenda | Agendamento, reprogramação, controle de disponibilidade, múltiplas paradas, execução e encerramento de viagens. |
| Atendimento SVO | Registro interno e externo, triagem, ordens de coleta, alocação de veículos, motoristas e integrantes, agenda temporal e acompanhamento do atendimento. |
| Portal público SVO | Solicitação de coleta, acompanhamento por credencial, correção de dados e pedido de cancelamento nas condições permitidas, além de recuperação assistida de acesso. |
| Veículos e equipes | Cadastros, vínculos, documentos, vencimentos, situação da CNH, conferências, escalas e designações. |
| Manutenções | Registros preventivos e corretivos, acompanhamento de custos e bloqueio de operações incompatíveis com o estado do veículo. |
| Abastecimentos | Registro de quilometragem, litros, valores, consumo, autoria e histórico por veículo. |
| Infrações | Registro de multas, vínculo com o motorista responsável, conferências e acompanhamento das ocorrências. |
| Mapas e GPS | Planejamento de trajetos, geocodificação, checkpoints operacionais, captura periódica em primeiro plano e histórico geográfico de viagens encerradas. |
| Odômetro | Quilometragem inicial e final, evidências fotográficas conforme a política do ambiente e solicitações justificadas de exceção. |
| Notificações | Central de avisos e alertas no aparelho via Web Push, quando configurado e autorizado pelo usuário. |
| Relatórios e auditoria | Exportação de informações autorizadas em PDF, CSV e XLSX, histórico operacional e registro de ações relevantes. |
| Interface e mobilidade | Layout responsivo, área do motorista, PWA instalável, temas claro e escuro, preferências de acessibilidade e fila offline para operações compatíveis. |

### Fluxo administrativo

```mermaid
flowchart LR
    A[Solicitação] --> B[Análise do gestor]
    B -->|Aprovada| C[Agendamento]
    B -->|Recusada| D[Registro da justificativa]
    C --> E[Saída e execução]
    E --> F[Finalização]
    F --> G[Histórico e relatórios]
```

A disponibilidade dos recursos é verificada na programação e nas transições pertinentes. O servidor impede conflitos de agendamento e operações incompatíveis com a situação do veículo ou com a elegibilidade do motorista.

### Fluxo SVO

```mermaid
flowchart LR
    A[Solicitação interna ou externa] --> B[Triagem]
    B -->|Confirmada| C[Ordem de coleta]
    B -->|Recusada| D[Registro da decisão]
    C --> E[Alocação e agenda]
    E --> F[Deslocamento e coleta]
    F --> G[Entrega e encerramento]
    G --> H[Histórico]
```

O módulo considera a capacidade máxima de quatro óbitos por veículo SVO, a lotação da cabine e a disponibilidade dos recursos envolvidos. Ordens de coleta podem estar vinculadas ao mesmo deslocamento físico, sem duplicar indevidamente o registro de quilometragem ou das evidências compartilhadas.

## Usuários e permissões

O controle de acesso utiliza RBAC (Role-Based Access Control), com classes de usuário, permissões por capacidade e escopo de operação. As classes padrão representam os seguintes papéis:

| Classe padrão | Finalidade |
| --- | --- |
| Administrador | Administração de usuários, classes de acesso e demais funções autorizadas do sistema. |
| Gestor de Frota | Gestão das solicitações, viagens e recursos da frota administrativa. |
| Gestor SVO | Triagem, ordens de coleta, agenda e recursos da operação SVO. |
| Solicitante | Registro e acompanhamento das próprias solicitações institucionais. |
| Motorista Frota | Execução e acompanhamento das operações administrativas atribuídas, conforme suas permissões. |
| Motorista SVO | Execução e acompanhamento dos deslocamentos e coletas atribuídos. |
| Integrante SVO | Consulta das coletas para as quais foi designado, dentro do escopo autorizado. |

A gestão de classes permite configurar permissões adicionais ou restritas sem depender exclusivamente dos nomes dos perfis padrão. Cada conta está vinculada a uma classe; a identidade operacional, os vínculos e as regras de negócio continuam sendo verificados. O administrador original e a disponibilidade de administração do sistema possuem proteções próprias.

O frontend utiliza as permissões para apresentar as telas e ações disponíveis. O backend é responsável por validar o acesso efetivo a cada operação e registro. Ocultar um botão ou uma rota não substitui a autorização no servidor.

Referências: [matriz de acesso](docs/matriz-de-acesso.md) e [RBAC dinâmico](docs/scrum-417-api-classes-rbac.md).

## Arquitetura e tecnologias

O sistema é uma aplicação web com frontend React, API REST em Node.js e persistência em PostgreSQL. A separação entre interface, serviços e banco facilita a manutenção e permite que as regras críticas sejam aplicadas independentemente do dispositivo utilizado.

```mermaid
flowchart TB
    U[Navegador ou PWA] --> V[Frontend React / Vercel]
    V -->|HTTPS /api| R[API Express / Render]
    R -->|Conexão PostgreSQL com TLS| N[(PostgreSQL / Neon)]
    V --> M[OpenFreeMap]
    R --> G[Serviços de mapas e roteamento]
    R --> P[Serviços Web Push]
    C[GitHub Actions] -.->|Testes e build| V
    C -.->|Testes e build| R
```

| Camada | Tecnologias |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4 e React Router. |
| Componentes e interface | Lucide, class-variance-authority, clsx e tailwind-merge. |
| Backend | Node.js, Express 5, TypeScript, Zod e Knex. |
| Banco de dados | PostgreSQL, driver `pg`, migrations e seeds versionados. |
| Autenticação e segurança | JWT, bcryptjs, cookies HttpOnly, Helmet, CORS, proteção CSRF e limitação de requisições. |
| Mapas e localização | MapLibre GL, React Map GL, OpenFreeMap, geolocalização do navegador e serviços de roteamento. |
| PWA e offline | Vite PWA, service worker, Workbox e IndexedDB. |
| Arquivos e notificações | Multer, Sharp e Web Push com VAPID. |
| Qualidade | Vitest, Testing Library, jsdom, Supertest, axe-core e GitHub Actions. |
| Infraestrutura | Vercel, Render, Neon e Docker Compose para desenvolvimento local. |

As versões exatas das dependências estão nos arquivos `package.json` e `package-lock.json` de cada aplicação. O ambiente de referência para desenvolvimento utiliza Node.js 24, a mesma versão configurada nos workflows de CI. O repositório não fixa a versão de Node da Vercel.

## Estrutura do repositório

```text
Residencia3/
├── .github/workflows/         # CI e rotinas automatizadas
├── docs/                      # Requisitos, contratos, manuais e homologação
├── scripts/                   # Utilitários compartilhados de desenvolvimento e QA
├── src/
│   ├── backend/
│   │   ├── database/          # Migrations, seeds e inicialização do banco
│   │   ├── scripts/           # Provisionamento, validações e manutenção
│   │   ├── src/
│   │   │   ├── config/        # Configuração e conexão com o banco
│   │   │   ├── controllers/   # Tratamento das requisições HTTP
│   │   │   ├── middlewares/   # Autenticação, autorização e segurança
│   │   │   ├── models/        # Acesso aos dados
│   │   │   ├── routes/        # Rotas da API
│   │   │   ├── services/      # Regras de negócio
│   │   │   ├── validators/    # Validação de entradas
│   │   │   └── tests/         # Testes automatizados
│   │   ├── knexfile.js
│   │   └── package.json
│   └── frontend/
│       ├── public/            # Recursos estáticos
│       ├── src/
│       │   ├── components/    # Componentes reutilizáveis
│       │   ├── contexts/      # Sessão e contextos da aplicação
│       │   ├── hooks/         # Lógicas reutilizáveis de interface
│       │   ├── pages/         # Telas e fluxos operacionais
│       │   ├── routes/        # Navegação e proteção de rotas
│       │   ├── services/      # Integrações com API e serviços do PWA
│       │   ├── types/         # Tipos do domínio
│       │   └── utils/         # Funções auxiliares
│       ├── .env.example
│       ├── vercel.json
│       ├── vite.config.ts
│       └── package.json
├── .env.example               # Modelo de configuração do backend e banco local
├── docker-compose.yml
└── README.md
```

## Execução local

### 1. Pré-requisitos

- [Git](https://git-scm.com/)
- [Node.js 24](https://nodejs.org/) com npm (preferencialmente a versão de correção mais recente da linha 24).
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) ou Docker Engine com o plugin Compose.

O Docker Compose do projeto utiliza PostgreSQL 15 para desenvolvimento local. A CI utiliza PostgreSQL 18 em um ambiente descartável. Para investigações específicas, reproduza a versão e as condições do ambiente que pretende validar.

Os comandos abaixo utilizam `npm`. No Windows, se o PowerShell bloquear a execução de `npm.ps1`, utilize `npm.cmd` no lugar de `npm`, sem precisar reduzir a política de segurança do computador.

### 2. Clonar e configurar o ambiente

```bash
git clone https://github.com/Squad-21-Residencia-em-Software-III/Residencia3.git
cd Residencia3
```

Copie o arquivo de configuração da raiz:

**Windows (PowerShell)**

```powershell
Copy-Item .env.example .env
```

**Linux ou macOS**

```bash
cp .env.example .env
```

Se o arquivo `.env` já existir, preserve a configuração atual e compare-a com o modelo, em vez de sobrescrevê-la.

Abra o `.env` e preencha as credenciais exclusivas do seu banco local. Substitua também o `JWT_SECRET` de exemplo por um segredo aleatório com pelo menos 32 caracteres. Para gerar um valor adequado, execute:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

A configuração local deve utilizar `POSTGRES_HOST=localhost`, `POSTGRES_PORT=5433`, `CORS_ORIGIN=http://localhost:5173`, `TRUST_PROXY=0`, `POSTGRES_SSL=false` e `COOKIE_SECURE=false`. Defina senhas diferentes para a aplicação e para a role de migrations. Confira os valores no [modelo de ambiente](.env.example).

### 3. Iniciar o PostgreSQL

Na raiz do repositório, com o Docker em execução:

```bash
docker compose up -d db
docker compose ps
```

Aguarde o banco estar pronto para receber conexões. A porta publicada no computador é `5433`. Os dados ficam no volume `pgdata`.

### 4. Preparar e iniciar o backend

Ainda na raiz do repositório:

```bash
cd src/backend
npm ci
npm run migrate:status
npm run migrate
# Opcional, somente em banco local descartável, para preparar dados sintéticos
npm run seed
npm run db:provisionar-app-user
npm run dev
```

As migrations criam ou atualizam a estrutura do banco. O provisionamento configura e valida os privilégios da role de execução da aplicação. O processo normal do servidor deve usar essa role restrita, e não as credenciais administrativas de migrations.

Em ambientes compartilhados, siga a ordem de backup, verificação e aplicação descrita em [implantação do schema de solicitações administrativas](docs/solicitacoes-administrativas-migration.md). O `npm start` inicia a API e não aplica migrations.

Os seeds adicionam dados sintéticos em sequência e não são idempotentes; eles não limpam previamente o banco. Execute `npm run seed` somente em um banco local descartável, após as migrations e antes de iniciar a API. Se for preciso preparar novamente a demonstração, descarte ou recrie apenas esse banco local: essa operação apaga todo o conteúdo armazenado nele. Nunca execute seeds no Neon de produção, em um banco compartilhado ou em um ambiente com registros que precisam ser preservados.

Os usuários e dados de teste são definidos nos [seeds versionados](src/backend/database/seeds/). Utilize apenas as contas criadas para o seu ambiente de demonstração.

A API estará disponível em `http://localhost:3000/api`. Confira a conexão com o banco em [http://localhost:3000/api/status](http://localhost:3000/api/status). O campo `banco_conectado` deve retornar `true`.

### 5. Preparar e iniciar o frontend

Abra outro terminal na raiz do repositório:

```bash
cd src/frontend
npm ci
```

Crie um arquivo `.env` dentro de `src/frontend`, a partir do [modelo do frontend](src/frontend/.env.example), e configure:

```dotenv
VITE_API_URL=http://localhost:3000/api
```

O cliente utiliza `/api` como endereço padrão. A configuração explícita acima conecta o Vite local à API na porta 3000, sem depender de um proxy de desenvolvimento não configurado.

Em seguida:

```bash
npm run dev
```

Acesse [http://localhost:5173](http://localhost:5173). Use o mesmo hostname (`localhost`) nas configurações do frontend e do backend, evitando alternar entre `localhost` e `127.0.0.1` durante a sessão.

### 6. Encerrar e retomar o ambiente

Encerre os processos do frontend e do backend com `Ctrl+C`. Na raiz do repositório, execute:

```bash
docker compose down
```

Esse comando preserva o volume do banco. Não utilize `docker compose down --volumes` em um ambiente cujos dados devem ser mantidos.

Para retomar, suba novamente o Docker Compose e inicie os dois servidores. Repita as migrations e o provisionamento quando houver alterações no schema ou nos privilégios.

## Variáveis de ambiente

Os arquivos [`.env.example`](.env.example) e [`src/frontend/.env.example`](src/frontend/.env.example) são as referências de configuração. Os valores reais devem ser definidos no ambiente de execução e jamais publicados no repositório.

### Backend e banco de dados

| Variável ou grupo | Finalidade |
| --- | --- |
| `NODE_ENV`, `PORT` | Ambiente e porta do servidor. A porta padrão da API local é 3000. |
| `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB` | Endereço e identificação do banco. |
| `POSTGRES_APP_USER`, `POSTGRES_APP_PASSWORD` | Credenciais restritas utilizadas pela aplicação. |
| `POSTGRES_MIGRATION_USER`, `POSTGRES_MIGRATION_PASSWORD` | Credenciais administrativas destinadas a migrations e tarefas autorizadas de banco. |
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | Variáveis de inicialização do banco local e fallback previsto na configuração. |
| `POSTGRES_SSL`, `POSTGRES_SSL_CA` | TLS e certificado, quando necessário. Mantenha a validação de certificado em conexões remotas. |
| `JWT_SECRET`, `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` | Assinatura dos tokens e política de duração da sessão. |
| `CORS_ORIGIN`, `COOKIE_SECURE` | Origens explicitamente autorizadas e segurança dos cookies. |
| `TRUST_PROXY`, `PROXY_SECRET` | Identificação confiável do cliente através dos proxies. |
| `CREDENCIAL_EXTERNA_SVO_SECRET`, `CREDENCIAL_EXTERNA_SVO_KEY_VERSION`, `AVISO_PRIVACIDADE_SVO_VERSOES` | Proteção das credenciais externas SVO e controle das versões do aviso de privacidade. |
| `EVIDENCIAS_STORAGE`, `FOTOS_ODOMETRO_OBRIGATORIAS`, `EXCECOES_ODOMETRO_ATIVAS`, `EVIDENCIAS_POSTGRES_LIMITE_MIB` | Armazenamento e política das evidências de odômetro. |
| `NOTIFICACOES_ATIVAS`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Publicação de notificações e entrega opcional por Web Push. |
| `POSTGRES_POOL_*`, `RATE_LIMIT_*`, `REQUEST_TIMEOUT_MS` | Dimensionamento de conexões e proteção contra uso excessivo. |
| `BACKUP_ENCRYPTION_KEY`, `BACKUP_DIR`, `BACKUP_RETENTION_DAYS` | Configuração das rotinas autorizadas de backup lógico. |

### Frontend

| Variável ou grupo | Finalidade |
| --- | --- |
| `VITE_API_URL` | URL base da API. Em produção, mantenha o caminho relativo `/api` para o proxy da Vercel, salvo configuração equivalente validada. |
| `VITE_MAPA_ESTILO_URL` | Estilo cartográfico opcional dentro das origens aceitas pelo projeto. |
| `VITE_FILA_OFFLINE_ATIVA` | Controle da fila de operações compatíveis com uso offline. |
| `VITE_WEB_PUSH_ATIVO` | Disponibilidade da interface de notificações no aparelho. A entrega também depende do backend. |
| Chaves `VITE_*_ATIVO` e `VITE_*_ATIVAS` do modelo | Visibilidade dos recursos operacionais, em alinhamento com o backend. |

Variáveis `VITE_*` são incorporadas ao build e podem ser lidas no navegador. Nunca armazene senhas, chaves privadas ou segredos nessas variáveis.

### Recursos operacionais

Os defaults variam por recurso e por ambiente. Consulte os arquivos de configuração e a matriz de recursos antes de habilitar uma função; as autorizações de emergência GPS e as rotinas destrutivas de retenção possuem condições próprias e não devem ser ativadas sem autorização institucional.

Mapas, múltiplas paradas, portal SVO, acompanhamento externo, checkpoints e captura periódica dependem da coerência das configurações de frontend e backend. A política de uma viagem em andamento também deve ser respeitada.

Para demonstrar o histórico geográfico, defina explicitamente os parâmetros de GPS aprovados para o ambiente. Os valores de referência são:

```dotenv
CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS=30
CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS=50
CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS=120
```

O limite explícito de continuidade é importante para a classificação dos segmentos do histórico. Os valores acima não garantem uma posição a cada 30 segundos e não devem ser tratados como homologação de captura física em segundo plano.

Consulte a [matriz completa de configuração](docs/configuracao-recursos-operacionais.md) antes de alterar flags, parâmetros ou políticas de retenção.

## Implantação

A infraestrutura hospedada utiliza Vercel para a interface, Render para a API e Neon para o PostgreSQL. A configuração deve ser realizada pela equipe responsável, mantendo as credenciais e os dados operacionais fora do código-fonte.

| Serviço | Configuração de referência |
| --- | --- |
| Vercel | Projeto Vite com diretório `src/frontend` e saída `dist/`. Build: `npm run build`. A versão do Node deve ser conferida no projeto hospedado; a CI usa Node.js 24. |
| Render | Serviço Node com diretório `src/backend`. Build: `npm ci --include=dev && npm run build`. Start: `npm start`. |
| Neon | PostgreSQL remoto com conexão TLS validada e roles separadas de execução, migrations e rotinas de manutenção. |

### Preparação do banco

1. Conferir a revisão que será publicada, as migrations pendentes e a compatibilidade com a aplicação em execução.
2. Garantir backup atualizado e procedimento de recuperação validado antes de alterações estruturais.
3. Aplicar as migrations por meio da role administrativa, em uma janela coordenada com o responsável pelo banco.
4. Executar `npm run db:provisionar-app-user` e verificar os privilégios da role da aplicação. Conferir as roles específicas das rotinas de retenção quando aplicável.
5. Validar os dados e os fluxos afetados, preservando usuários, vínculos, históricos e registros existentes.

As ações administrativas no Neon são responsabilidade da frente de banco de dados. Não executar seeds, rollbacks indiscriminados, expurgos ou mudanças de privilégio em produção como parte de uma instalação comum.

### Backend no Render

Configure as variáveis do servidor com `NODE_ENV=production`, credenciais restritas do banco, TLS, segredo JWT, cookies seguros, limites de requisição e as origens HTTPS autorizadas em `CORS_ORIGIN`.

O valor de `TRUST_PROXY` deve refletir a cadeia efetiva de proxies. Configure `PROXY_SECRET` com o mesmo segredo na Vercel e no Render, sem prefixo `VITE_`. Os segredos e permissões administrativos não devem ficar disponíveis para a execução cotidiana da API.

Quando o portal ou acompanhamento externo SVO estiver ativo, configure um segredo dedicado de credenciais externas, diferente do JWT, e a versão do aviso de privacidade aceita pela instituição. O Web Push exige as chaves VAPID e o contato responsável.

### Frontend na Vercel

Configure o projeto para utilizar o diretório `src/frontend`. O arquivo [`vercel.json`](src/frontend/vercel.json) contém as regras de roteamento, os cabeçalhos de segurança e o encaminhamento de `/api` para a API do Render.

O navegador acessa o frontend e a API pelo mesmo domínio público. Preserve essa arquitetura para que as regras de sessão e cookies funcionem. Inclua a origem exata do frontend em `CORS_ORIGIN`, mesmo quando houver proxy. Para previews de homologação, utilize um ambiente autorizado e, preferencialmente, uma API e um banco isolados com dados sintéticos.

Após alterações de variáveis `VITE_*`, gere um novo build do frontend. Mudanças nas variáveis lidas na inicialização do backend exigem reinicialização ou novo deploy.

### Verificações após a publicação

- Confirmar a revisão publicada no frontend e no backend, o estado do banco e o retorno de `/api/status`.
- Validar login, renovação de sessão, logout, permissões e navegação em computador e celular.
- Exercitar os fluxos administrativos e SVO afetados pela entrega, incluindo agenda, odômetro, GPS, notificações e relatórios pertinentes.
- Conferir logs de falha, sincronização offline, disponibilidade dos serviços externos e comportamento do PWA.

Uma publicação concluída não substitui a homologação funcional. Utilize a matriz de QA e registre os resultados por ambiente.

## Testes e qualidade

Cada aplicação possui sua própria instalação de dependências e seus comandos de verificação.

| Diretório | Comando | Finalidade |
| --- | --- | --- |
| `src/backend` | `npm test` | Executar a suíte automatizada do backend. |
| `src/backend` | `npm run typecheck` | Verificar os tipos TypeScript. |
| `src/backend` | `npm run build` | Compilar a API. |
| `src/backend` | `npm start` | Iniciar a API compilada. |
| `src/frontend` | `npm test` | Executar os testes de interface e lógica do frontend. |
| `src/frontend` | `npm run build` | Verificar tipos e gerar os arquivos de produção. |
| `src/frontend` | `npm run preview` | Servir o build local para conferência; a API precisa estar disponível e a origem autorizada. |

A [pipeline de CI](.github/workflows/ci-cd.yml) executa instalação com lockfile, auditoria de dependências, testes e builds. O backend também possui verificações em PostgreSQL descartável com role de mínimo privilégio, migrations, regras de autorização, integridade operacional, concorrência e retenção. As condições das suítes de integração estão definidas no workflow; um `npm test` local não necessariamente executa todos os mesmos cenários.

A equipe utiliza revisão de pull requests, análise das regras de negócio e validação independente de QA. Os testes automatizados são complementados por ensaios manuais de interface e, quando aplicável, por testes em dispositivos físicos. Os resultados e as limitações são registrados nas matrizes de homologação da [Fase 2](docs/scrum-243-homologacao-fase2.md) e da [Fase 3](docs/scrum-262-homologacao-fase3.md).

## Segurança, privacidade e dados

O sistema lida com registros institucionais, dados pessoais, informações de atendimento SVO e evidências de localização. Seu uso exige controle de acesso e tratamento adequado dessas informações.

A arquitetura aplica autenticação por JWT, renovação de sessão com cookie HttpOnly, validação de origem, proteção CSRF, autorização no backend e limitação de requisições. Alterações relevantes de autorização são tratadas conforme as regras de revalidação e revogação de sessão. Os privilégios da aplicação no PostgreSQL são separados dos privilégios administrativos.

O portal externo utiliza credenciais de acompanhamento e restringe os dados apresentados ao público. Os históricos geográficos e as evidências de odômetro possuem regras específicas de consulta, exportação e retenção. Operações de expurgo exigem inventário, simulação, autorização e controles próprios, conforme os procedimentos aplicáveis.

Nunca publique arquivos `.env`, credenciais de demonstração de ambientes hospedados, backups, imagens de documentos, coordenadas reais de atendimentos ou informações de usuários em issues, logs, prompts de IA ou pull requests.

Referências: [segurança HTTP](docs/seguranca-http.md), [política de sessões](docs/seguranca-sessoes.md), [backup e recuperação](docs/politica-backup-e-recuperacao-db.md) e [configuração operacional](docs/configuracao-recursos-operacionais.md).

## Uso de inteligência artificial

Assistentes de IA podem apoiar tarefas de desenvolvimento e documentação. Nesta revisão do README, o conteúdo foi confrontado com os arquivos e configurações da branch `develop`; a equipe mantém a responsabilidade pelas decisões de negócio, aprovação e validação do sistema.

A aplicação em execução utiliza regras de negócio implementadas no código. Nos componentes e dependências da solução, não há uma integração de modelos de linguagem necessária ao funcionamento do produto. O acesso ao sistema, as decisões de aprovação, o agendamento, as autorizações e o tratamento de dados não dependem de respostas de uma IA generativa. Por isso, não é necessário configurar uma chave OpenAI, Anthropic ou de outro provedor de LLM para executar o sistema.

Os serviços de mapas, roteamento e notificações são integrações técnicas da aplicação e não devem ser confundidos com integrações de IA generativa. Não envie dados reais de atendimento ou credenciais a assistentes de IA.

## Limitações e cuidados operacionais

- **GPS e mapas:** o PWA captura posições enquanto a tela operacional autorizada está visível. A captura é suspensa quando a página deixa de estar visível e retomada mediante revalidação. Não há garantia de localização contínua em segundo plano, com a tela bloqueada ou enquanto outro aplicativo está em primeiro plano. O histórico diferencia rota planejada, pontos registrados e lacunas; ligações visuais entre pontos não comprovam o trajeto exato percorrido. A representação dos checkpoints e a continuidade da captura exigem homologação física e configuração adequada.
- **Operações offline:** a fila local permite armazenar operações compatíveis quando o contexto e a sessão já estão disponíveis. O servidor continua responsável pela confirmação. Recarregar a aplicação offline, expirar a sessão ou perder o armazenamento local pode limitar a recuperação. Nem todos os módulos funcionam sem internet.
- **Serviços externos:** mapas, roteamento, notificações e hospedagem dependem da disponibilidade e das condições dos respectivos provedores. Para geolocalização, utilize um contexto seguro (HTTPS ou localhost) e conceda a permissão no navegador.
- **Configuração e homologação:** recursos habilitados no código podem exigir parâmetros, consentimento, privilégios de banco ou aprovação institucional. A validação automatizada não substitui testes físicos e de acessibilidade assistiva.

Para investigar o GPS, consulte o [contrato de captura periódica](docs/captura-periodica-percurso-gps.md), a [fila offline](docs/scrum-290-fila-offline-sincronizacao.md) e o [histórico geográfico](docs/scrum-294-historico-geografico.md). A eventual adoção de uma integração nativa para captura em segundo plano constitui evolução de escopo, não uma capacidade garantida do PWA atual.

## Documentação complementar

| Documento | Conteúdo |
| --- | --- |
| [Documentação do Squad 21](docs/Documentacao_do_Squad_21.md) | Contexto, objetivos, requisitos e regras de negócio. |
| [Guia de execução](docs/guia-de-execucao.md) | Configuração local e informações complementares de execução. |
| [Manual de operação](docs/manual-fluxos-operacionais.md) | Uso dos fluxos administrativos e SVO, com roteiro de demonstração. |
| [Configuração dos recursos operacionais](docs/configuracao-recursos-operacionais.md) | Flags, parâmetros, dependências e transição entre ambientes. |
| [Dicionário de dados](docs/dicionario-de-dados.md) | Estrutura e significado dos dados persistidos. |
| [Matriz de acesso](docs/matriz-de-acesso.md) e [RBAC dinâmico](docs/scrum-417-api-classes-rbac.md) | Permissões, escopos, classes e segurança das operações. |
| [Odômetro e agenda SVO](docs/operacao-odometro-e-agenda-svo.md) | Implantação dos fluxos, evidências e rotinas de retenção. |
| [Notificações](docs/notificacoes-fase2.md) | Eventos, preferências, Web Push e implantação. |
| [Relatórios](docs/relatorios-exportacao.md) | Formatos, filtros, regras de autorização e limites. |
| [Histórico geográfico](docs/scrum-294-historico-geografico.md) | Evidências GPS, visualização, segurança e exportação. |
| [Homologação da Fase 2](docs/scrum-243-homologacao-fase2.md) | Critérios e evidências de QA da segunda fase. |
| [Homologação da Fase 3](docs/scrum-262-homologacao-fase3.md) | Critérios, resultados e pendências de validação da terceira fase. |
| [Política de backup e recuperação](docs/politica-backup-e-recuperacao-db.md) | Proteção dos dados e procedimentos de recuperação. |

Os documentos de implementação e homologação registram o contexto da revisão em que foram produzidos. Para configurações atuais, confira também os arquivos de ambiente e o código correspondente à versão utilizada.

## Desenvolvimento e manutenção

As alterações são organizadas em tarefas no Jira, desenvolvidas em branches específicas e integradas por pull requests. A `develop` concentra a integração do trabalho da equipe; a `main` é a referência da publicação. Alterações devem passar pela CI e pela revisão pertinente antes da integração, e os releases precisam considerar a compatibilidade entre aplicação, banco e configuração.

Antes de abrir um pull request:

1. Atualize a branch de trabalho com a base correta e confira o escopo da tarefa.
2. Implemente a alteração respeitando os requisitos, as permissões e os contratos existentes.
3. Execute os testes pertinentes e registre as evidências, incluindo limitações de validação.
4. Atualize a documentação afetada e confira que não há segredos, arquivos temporários ou mudanças não relacionadas no diff.
5. Vincule a tarefa correspondente quando houver e descreva o impacto da entrega.

Migrations já aplicadas não devem ser editadas. Alterações estruturais devem ser feitas por novas migrations, com atenção à compatibilidade e à preservação de dados.

## Equipe

Projeto desenvolvido pelo **Squad 21 da Residência em Software III**, para a Fundação de Saúde Parreiras Horta. A organização do trabalho, os requisitos e os registros das entregas estão na [documentação do Squad](docs/Documentacao_do_Squad_21.md), no [Jira](https://squad21.atlassian.net/browse/SCRUM) e no histórico deste repositório.

