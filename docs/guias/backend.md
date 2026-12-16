# Documentação do Back-end

Documento único e canônico do back-end da plataforma de Gestão de Frotas e Transportes da Fundação de Saúde Parreiras Horta (FSPH). Atualize-o a cada novo módulo, rota, migration ou alteração arquitetural.

---

## 1. Stack Tecnológica
- **Node.js + Express 5 + TypeScript** (`tsx watch` em desenvolvimento, `tsc` para build de produção).
- **PostgreSQL + `pg` + Knex**: acesso relacional ao banco, pool de conexões, migrations versionadas e seeds.
- **Validação de Contratos**: `zod` para validação estrita de payloads, parâmetros e variáveis de ambiente.
- **Autenticação & Segurança**: `jsonwebtoken` (access/refresh tokens), `bcryptjs`, `cookie-parser`, `helmet`, `cors` e `express-rate-limit`.
- **Arquivos, Imagens & Notificações**: `multer` + `sharp` (processamento de evidências) e `web-push` (notificações Push).
- **Testes Automatizados**: **Vitest + Supertest** para testes unitários, de integração e validação de regras no PostgreSQL.

---

## 2. Como Rodar & Comandos Principais

```bash
cd src/backend
npm install
npm run dev          # Inicia a API em modo watch (http://localhost:3000)
npm run typecheck    # Valida tipos TypeScript (tsc --noEmit)
npm run build        # Compila para dist/
npm test             # Executa a suíte de testes (vitest run src/tests)
npm run migrate      # Aplica migrations pendentes no PostgreSQL
npm run seed         # Popula dados iniciais no banco
```

> [!IMPORTANT]
> **Atenção aos desenvolvedores**:
> 1. Configure `src/backend/.env` (ou `.env` na raiz) com base no `.env.example` antes de iniciar.
> 2. Migrations já aplicadas não devem ser editadas; alterações estruturais exigem uma nova migration.

---

## 3. Estrutura de Pastas

```
src/backend/
├─ migrations/           migrations Knex versionadas (PostgreSQL)
├─ seeds/                dados iniciais para ambiente local/homologação
├─ scripts/              utilitários de provisionamento, backup e validação de banco
└─ src/
   ├─ config/            conexão PostgreSQL, variáveis de ambiente e políticas
   ├─ constants/         constantes de domínio, status e permissões
   ├─ controllers/       recepção de requisições HTTP e respostas padronizadas
   ├─ errors/            classes de erro de domínio e mapeamento HTTP
   ├─ exportadores/      geração de relatórios (PDF, CSV, XLSX)
   ├─ middlewares/       autenticação JWT, RBAC dinâmico, rate limit e tratamento de erros
   ├─ models/            acesso direto ao banco e queries parametrizadas
   ├─ routes/            definição de rotas REST por domínio (/api/*)
   ├─ scripts/           rotinas agendáveis compiladas (expiração, retenção)
   ├─ services/          regras de negócio (viagens, SVO, GPS, odômetro, push, auditoria)
   ├─ tests/             suíte Vitest + Supertest + testes PostgreSQL
   ├─ types/             interfaces TypeScript de domínio e sessão
   ├─ utils/             helpers de data/fuso, criptografia e sanitização
   └─ validators/        schemas Zod para validação de entrada
```

---

## 4. Arquitetura, Segurança e Banco de Dados

1. **Fluxo em Camadas**:
   - `routes` → `middlewares` (autenticação + autorização) → `validators` (Zod) → `controllers` → `services` → `models`.
2. **Controle de Acesso (RBAC Dinâmico)**:
   - Permissões e escopos (Frota Administrativa vs. SVO) são validados no servidor a cada requisição, independentemente do que o front-end exibe.
3. **Separação de Credenciais no Banco**:
   - A aplicação utiliza `POSTGRES_APP_USER` (role restrita) em runtime, enquanto migrations utilizam `POSTGRES_MIGRATION_USER`.
4. **Auditoria & Imutabilidade**:
   - Registros de auditoria e vínculos críticos possuem proteção contra alteração/exclusão indevida no banco.

---

## 5. Rotinas Operacionais (`package.json`)

- `npm run solicitacoes:expirar` — expira solicitações administrativas vencidas.
- `npm run evidencias:retencao` — aplica política de retenção de evidências de odômetro.
- `npm run notificacoes:retencao` — limpa notificações antigas conforme política.
- `npm run db:backup` / `npm run db:restore:validar` — backup lógico e validação de restauração.
