# SCRUM-416 | Persistência do RBAC dinâmico

A migration `20261206010000_scrum_416_persistencia_rbac.js` prepara classes, concessões iniciais e a transição da autorização baseada em perfis. A referência é o registro D01–D67 da [SCRUM-415](https://squad21.atlassian.net/browse/SCRUM-415#comment-10257), com a base `7bc239f20492bc912b6d8c0b372f776052f87bfe` e a [matriz de acesso](matriz-de-acesso.md).

## Modelo e garantias

| Estrutura | Contrato |
| --- | --- |
| `perfis_acesso` | ID inteiro gerado, código legado opcional e único, nome de apresentação único sem distinção de maiúsculas conforme a collation do banco, descrição, estado, versão de permissões e datas. Os nomes rejeitam vazio, espaços nas extremidades e caracteres de controle. Sete códigos técnicos são imutáveis. Use arquivamento para preservar a classe. |
| `permissoes` | ID inteiro gerado, código estável e único `modulo.acao`, módulo, nome, descrição e marcadores de sensibilidade, reserva e bloqueio. O catálogo é mantido por migrations. |
| `permissao_escopos` | Pares permitidos de operação e alcance por capacidade. É o alvo da FK composta de cada concessão. |
| `perfil_permissoes` | FK de classe e FK de capacidade/escopo. A PK admite uma concessão por capacidade e operação dentro de uma classe. Um índice pela FK de escopo apoia checagens no catálogo. Classe nova começa vazia. |
| `usuarios` | `perfil_acesso_id` obrigatório, `estado_perfil_acesso` gerado como `ATIVO` e `versao_autorizacao` inicialmente 1. FKs compostas exigem classe ativa e correspondência ao perfil legado durante a transição. Índice pelo ID da classe e índice parcial para usuários ativos. |
| `auditorias` | `detalhes_rbac` opcional, limitado a objeto JSON. Eventos históricos mantêm IDs, atores e conteúdo. |

A operação é `ADM`, `SVO` ou `GLOBAL`. Ambas as frotas são representadas por dois registros, com alcance explícito em cada um. Os alcances são `OPERACAO` (frota autorizada), `PROPRIO` (titularidade), `VINCULADO` (designação ou outro vínculo próprio da ação), `UNIDADES` (unidades autorizadas) e `GLOBAL` (ação sem divisão por frota). `GLOBAL/PROPRIO` representa ações pessoais sem escopo operacional, como preferências push. Cada par precisa existir no catálogo. A operação continua exigindo as regras vigentes de titularidade, designação, unidade, estado, proteção de dados e projeção. A escolha de um escopo geral só é válida para uma ação que o catálogo reconhece.

A FK que exige estado ativo impede arquivamento ou desativação enquanto houver qualquer conta vinculada, inclusive inativa. Ela também arbitra corridas com atribuições. O Administrador original é identificado por `codigo_legado = 'ADMINISTRADOR'`, independentemente do nome. O banco impede alteração de seus dados exceto o nome, remoção da classe, alteração de suas concessões e cópia de concessões reservadas. Uma retirada de administrador ativo serializa na linha da classe e falha se o resultado remover o último. Uma instalação vazia pode criar o primeiro administrador pelo fluxo de provisionamento vigente. O serviço continua responsável pelas restrições sobre a própria conta e pela autorização do ator.

## Catálogo e identidade operacional

O [snapshot da migration](../src/backend/database/catalogos/20261206010000_rbac.cjs) é a matriz executável de código, operação, alcance e concessões dos sete perfis. Novas ações entram por migration posterior. Preserve códigos e IDs já publicados. Se uma migration do proprietário precisar acrescentar uma concessão ao Administrador original, substitua a política de proteção na mesma transação, restaure o trigger e valide o catálogo antes do commit. A role da aplicação tem leitura nas quatro tabelas e acesso revogado às sequências do catálogo, inclusive depois do reprovisionamento.

| Código legado | Classe inicial | Exemplos de acesso sem alterar as regras vigentes |
| --- | --- | --- |
| `ADMINISTRADOR` | Administrador | Gestão geral, com as duas operações onde a capacidade se aplica. |
| `GESTOR_FROTA` | Gestor de Frota | Gestão ADM, com unidade autorizada quando a operação exige. |
| `GESTOR_SVO` | Gestor SVO | Gestão SVO limitada pelas associações. Solicitações ADM próprias. |
| `SOLICITANTE` | Solicitante | Cadastro e consulta de solicitações ADM próprias. |
| `MOTORISTA_FROTA` | Motorista Frota | Viagens ADM e veículos vinculados. |
| `MOTORISTA_SVO` | Motorista SVO | Ordens, viagens e veículos vinculados da operação SVO. |
| `INTEGRANTE_SVO` | Integrante SVO | Coletas com designação individual. |

O catálogo inicial agrupa capacidades reais e os contratos de gestão de classes da SCRUM-417. Ações de roteiros, dispensas e emergências GPS, e confirmação de paradas com equivalência por registro ainda pendente estão bloqueadas e sem concessões. O gate da SCRUM-418 deve revisar o mapeamento inclusive das entradas já semeadas. Em particular, deve verificar consultas e projeções de veículo para Gestor SVO no contexto ADM, filtros e totais da Central de Operações e dos vencimentos, tipos de relatório, associação SVO, solicitações próprias após reclassificação, retenção de notificações e respostas de triagem SCRUM-411. Deve confirmar também os fluxos de CNH e as flags existentes por ação. O backend atual segue decidindo pelo perfil legado durante essa revisão. Portal público SVO, credenciais externas, autenticação e renovação seguem seus controles próprios. Operações de PWA devem revalidar a ação real no replay.

O backfill atualiza somente a nova referência da conta. `perfil`, `tipo_usuario`, ID, hash, estado, versão de sessão, motoristas e CNH, `gestores_unidades`, equipes e designações, viagens e solicitações permanecem vinculados aos IDs atuais. Permissões não criam identidade operacional. As SCRUM-417 e 418 devem migrar as dependências de identidade separadamente antes de aposentar o vínculo temporário com o perfil legado.

## Contratos para SCRUM-417 e SCRUM-418

- Faça atribuições e edições em transação. Trave e revalide ator, alvo e concessões efetivas em ordem consistente. Uma classe destinada ao delegado e cada concessão nova devem caber na autoridade efetiva do ator, incluindo limites por unidade e designação. Somente o Administrador original pode atribuir capacidades administrativas de delegação. `classes.delegar` é reservada. Audite os limites, as cópias e as realocações. Na desativação ou arquivamento, consulte os usuários associados pelo índice e retorne a lista nominal paginada ao ator autorizado.
- Grave `auditorias.detalhes_rbac` na transação da mudança usando o módulo `USUARIOS`, o `usuario_id` e a data já existentes. Inclua nomes e IDs do ator, classe e conta afetada, quando houver, além de ação e concessões/escopos antes e depois. Projete somente esses campos permitidos. O preenchimento técnico inicial não cria eventos atribuídos a pessoas.
- D49. Em reatribuição, o trigger incrementa `usuarios.versao_autorizacao`; o avaliador deve rejeitar access tokens com versão anterior e emitir novas permissões no refresh ainda válido. Preserve o prazo absoluto, a revogação persistida e `versao_sessao` nessa operação.
- D50. Em alteração efetiva de concessões, a transação da SCRUM-417 deve incrementar `perfis_acesso.versao_permissoes` e a `versao_sessao` dos membros afetados, usando a invalidação de access e refresh que já existe. Sincronize a mutação com reatribuições concorrentes. Mudanças cosméticas conservam as versões. A SCRUM-418 integra verificação no servidor, limpeza de caches e revalidação offline.
- A role da aplicação nesta etapa lê a estrutura RBAC. Autorize somente o DML estritamente necessário em migration futura, junto da API e das políticas verificadas. A integração precisa tratar negativas e concorrência, inclusive retry transacional em `40001` ou `40P01`.

## Aplicação e verificação para Gabriel Arruda

1. Confirme instância e credenciais autorizadas, backup recuperável conforme a [política de backup](politica-backup-e-recuperacao-db.md) e janela de baixo tráfego. A migration é transacional e combina DDL com backfill da tabela `usuarios`; avalie volume, bloqueios e sessões longas. O executor precisa ser proprietário dos objetos alterados ou usar a role proprietária e poder aplicar grants à role indicada por `POSTGRES_APP_USER`. O runtime usa a role restrita existente.
2. Em `src/backend`, execute `npm run migrate:status`. Aplique `npm run migrate`, que executa as pendências em ordem cronológica, incluindo `20261206010000_scrum_416_persistencia_rbac.js` nesta etapa. Verifique o histórico novamente com `npm run migrate:status` e as consultas abaixo.
3. Confirme os sete códigos, zero divergências, as FKs validadas e a leitura sem escrita nas quatro tabelas RBAC. Valide login e criação/reclassificação de uma conta sintética em ambiente autorizado. Os dados operacionais da base compartilhada devem permanecer sob as políticas institucionais existentes.
4. Para ativar o RBAC, conclua a auditoria de equivalência da SCRUM-418, a API da SCRUM-417, a interface da SCRUM-419 e o QA da SCRUM-420. Retire todas as versões antigas e jobs ou consumidores com autorização por perfil fixo antes de remover `fk_usuarios_perfil_acesso_legado` e substituir o trigger de sincronização. A FK de classe ativa e a proteção do último administrador continuam necessárias. Só então habilite atribuições a classes personalizadas e use a classe como fonte de autorização.

~~~sql
SELECT name, batch, migration_time FROM knex_migrations
WHERE name = '20261206010000_scrum_416_persistencia_rbac.js';

SELECT id, codigo_legado, nome, estado FROM perfis_acesso
WHERE codigo_legado IS NOT NULL ORDER BY codigo_legado;

SELECT count(*) AS divergencias
FROM usuarios u LEFT JOIN perfis_acesso p ON p.id = u.perfil_acesso_id
WHERE p.codigo_legado IS DISTINCT FROM u.perfil OR p.estado IS DISTINCT FROM 'ATIVO';

SELECT conname, convalidated FROM pg_constraint
WHERE conname IN ('fk_usuarios_perfil_acesso_ativo', 'fk_usuarios_perfil_acesso_legado');

SELECT tabela, has_table_privilege(current_user, tabela, 'SELECT') AS leitura,
       has_table_privilege(current_user, tabela, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS escrita
FROM unnest(ARRAY['perfis_acesso', 'permissoes', 'permissao_escopos', 'perfil_permissoes']) AS t(tabela);
~~~

A última consulta deve ser executada com a identidade da aplicação. Durante a transição, é possível voltar ao binário legado mantendo o schema expandido. A reversão da migration é bloqueada: ela descartaria classes, concessões e auditorias estruturadas. Se a aplicação falhar durante a migration, confirme o rollback da transação e corrija a causa antes de reaplicar. Após commit, use migration de correção aditiva e preserve IDs e registros; restauração de backup é recuperação de desastre conforme a política do projeto. Depois da ativação, versões que só entendem o perfil legado permanecem incompatíveis.

## Validação reproduzível

`node --test scripts/scrum416-rbac-postgres.test.cjs` usa PostgreSQL local e duas bases descartáveis de nome único. Configure a role de aplicação separada e a conexão local de testes usada pela CI. O teste roda a cadeia inteira em uma base vazia e semeia a cadeia anterior na outra. Compara impressões digitais de contas, hashes e tabelas relacionadas, checa a matriz inicial de perfis, escopos, privilégios após reprovisionamento, atribuição legada, negativas, atomicidade, concorrência do último administrador e bloqueio de rollback preservando os dados. O histórico Knex registra a migration uma única vez. Os testes de políticas delegadas, sessão dinâmica, projeção e replay são gates das subtarefas correspondentes.
