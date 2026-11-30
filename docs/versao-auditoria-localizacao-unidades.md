# Versão e auditoria de localização de unidades (SCRUM-278)

A migration `20261129070000_scrum_278_versao_auditoria_localizacao_unidades.js` adiciona a versão e o histórico estruturado. A migration corretiva `20261129080000_scrum_278_integridade_auditoria_localizacao_unidades.js` aplica as garantias de integridade às escritas posteriores e mantém o histórico existente. Os estados históricos gravados antes da corretiva não podem ser revalidados sem os valores originais de cada atualização. A SCRUM-274 fornece as colunas de localização.

## Contrato com o PR #266

1. Leia `unidades.versao_localizacao` e devolva seu valor como `versao`. A criação usa a versão 1 por padrão. Em cada edição, exija `versao_esperada` e compare sob `SELECT ... FOR UPDATE` na mesma transação. Se divergir, retorne HTTP 409. Uma atualização condicional pela versão esperada oferece a mesma garantia de concorrência.
2. Atualize apenas os campos de localização informados que mudaram efetivamente. O banco rejeita `versao_localizacao` no `SET`, mesmo quando o valor é igual ao atual, e incrementa a versão em 1 a cada alteração real de endereço, latitude ou longitude. Leia o estado persistido após a atualização. Uma operação sem mudança efetiva retorna a versão vigente e dispensa auditoria. Atualizações alheias à localização também dispensam esse detalhe.
3. Na mesma transação, use `registrarComId` com o `usuario_id` do administrador ativo validado pelo serviço, o módulo `UNIDADES` e a ação `ATUALIZOU_LOCALIZACAO_UNIDADE unidade=<nome anterior> v<versão anterior>->v<versão nova>`. O banco define `auditorias.data_hora`.
4. Use `registrarDetalheAuditoriaLocalizacao` na mesma transação, com o ID retornado pelo pai, `unidade_id`, `versao_anterior`, `versao_nova` e os dois estados JSONB. Cada estado deve conter exatamente `id`, `nome`, `tipo`, `endereco`, `latitude`, `longitude` e `versao`. Campos ausentes são inválidos. Endereço nulo e o par nulo de coordenadas são válidos. Coordenadas presentes devem ser números correspondentes aos valores `double precision` persistidos. O banco define `criado_em`.
5. Grave o detalhe enquanto a nova versão ainda for a vigente, antes de outra edição da mesma unidade na transação. No commit, o banco compara cada detalhe com seu próprio `OLD` e `NEW`, inclusive em ciclos A → B → A. A restrição de unicidade garante um detalhe por versão e a verificação diferida reverte toda a transação se faltar uma auditoria válida.

O fluxo e o payload do #266 no SHA `42f9616` já atendem a esse contrato.

## Integridade e privilégios

- O pai de cada alteração deve ter sido criado na mesma transação e corresponder à operação, unidade e versões. Pais de alteração de localização exigem detalhe no mesmo commit.
- Os metadados dos pais vinculados, inclusive os de registros históricos, ficam protegidos contra alterações. A chave estrangeira impede a exclusão desses pais e a trigger do detalhe bloqueia `UPDATE`, `DELETE` e `TRUNCATE`, inclusive truncamento em cascata. Os demais registros de `auditorias` seguem as regras existentes.
- A role provisionada da aplicação tem `SELECT` e `INSERT` na tabela de detalhes e acesso à sequência. O reprovisionamento mantém a revogação de `UPDATE`, `DELETE` e `TRUNCATE`. As triggers preservam as proteções mesmo quando a role pode editar outros registros de `auditorias`.
- As migrations funcionam em schemas isolados. O rollback das migrations de localização é permitido sem histórico ou versões superiores a 1. Com histórico ou versões superiores a 1, aplique uma nova migration para avançar.

## Validação em PostgreSQL descartável

Após migrar e reprovisionar a role de teste no PostgreSQL descartável, defina `POSTGRES_HOST=127.0.0.1` e as credenciais locais e execute:

```bash
npm --prefix src/backend run db:validar-localizacao-unidades
```
