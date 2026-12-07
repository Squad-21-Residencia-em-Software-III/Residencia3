const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const { provisionarUsuarioAplicacao } = require('./provisionar-usuario-app.cjs');

const MIGRATION = '20261206020000_scrum_417_grants_api_classes_rbac.js';
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];

async function grants(db, role, ativos) {
  for (const tabela of ['perfis_acesso', 'permissoes', 'permissao_escopos', 'perfil_permissoes']) {
    for (const privilegio of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
      const { rows: [{ permitido }] } = await db.raw(
        'SELECT has_table_privilege(?, ?, ?) AS permitido', [role, 'public.' + tabela, privilegio],
      );
      assert.equal(permitido, privilegio === 'SELECT' ||
        (ativos && tabela === 'perfil_permissoes' && ['INSERT', 'DELETE'].includes(privilegio)),
      `${tabela}: ${privilegio}`);
    }
  }

  const perfilSql = 'SELECT ' +
    "has_column_privilege(?, 'public.perfis_acesso', 'nome', 'INSERT') AS ins_nome, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'descricao', 'INSERT') AS ins_descricao, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'estado', 'INSERT') AS ins_estado, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'nome', 'UPDATE') AS upd_nome, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'descricao', 'UPDATE') AS upd_descricao, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'estado', 'UPDATE') AS upd_estado, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'versao_permissoes', 'UPDATE') AS upd_versao, " +
    "has_column_privilege(?, 'public.perfis_acesso', 'codigo_legado', 'UPDATE') AS upd_codigo";
  const { rows: [perfil] } = await db.raw(perfilSql, Array(8).fill(role));
  assert.deepEqual(perfil, {
    ins_nome: ativos, ins_descricao: ativos, ins_estado: false,
    upd_nome: ativos, upd_descricao: ativos, upd_estado: ativos,
    upd_versao: ativos, upd_codigo: false,
  });

  for (const [sequencia, usageEsperado] of [
    ['perfis_acesso_id_seq', ativos], ['permissoes_id_seq', false],
  ]) {
    const sql = 'SELECT has_sequence_privilege(?, ?, ' + "'USAGE'" + ') AS usage, ' +
      'has_sequence_privilege(?, ?, ' + "'SELECT, UPDATE'" + ') AS leitura_ou_update';
    const { rows: [acl] } = await db.raw(sql, [role, 'public.' + sequencia, role, 'public.' + sequencia]);
    assert.deepEqual(acl, { usage: usageEsperado, leitura_ou_update: false });
  }
}

test('SCRUM-417 libera somente os privilégios RBAC necessários e o provisionador os preserva', async () => {
  assert.ok(LOOPBACK.includes(process.env.POSTGRES_HOST), 'este teste só pode usar PostgreSQL local');
  assert.equal(process.env.POSTGRES_SSL, 'false');
  assert.ok(process.env.POSTGRES_APP_USER);
  assert.ok(process.env.POSTGRES_APP_PASSWORD);

  const config = criarConfigKnex({ ...process.env, DB_ROLE: 'migration' });
  assert.notEqual(config.connection.user, process.env.POSTGRES_APP_USER);
  const manutencao = knex(config);
  const bancoAnterior = process.env.POSTGRES_DB;
  const banco = 'scrum417_teste_' + randomUUID().replaceAll('-', '');

  try {
    await manutencao.raw('CREATE DATABASE ??', [banco]);
    process.env.POSTGRES_DB = banco;
    const db = knex({ ...config, connection: { ...config.connection, database: banco } });
    try {
      await provisionarUsuarioAplicacao();
      const dir = config.migrations.directory;
      const anteriores = fs.readdirSync(dir).filter(nome => nome.endsWith('.js') && nome < MIGRATION);
      await db.migrate.latest({
        migrationSource: {
          getMigrations: async () => anteriores,
          getMigrationName: nome => nome,
          getMigration: nome => require(path.join(dir, nome)),
        },
      });
      await provisionarUsuarioAplicacao();
      await grants(db, process.env.POSTGRES_APP_USER, false);

      const [classe] = await db('perfis_acesso').insert({ nome: 'Classe sintética SCRUM-417' }).returning(['id', 'nome']);
      const [, executadas] = await db.migrate.up({ name: MIGRATION });
      assert.ok(executadas.includes(MIGRATION));
      await grants(db, process.env.POSTGRES_APP_USER, true);
      await provisionarUsuarioAplicacao();
      await grants(db, process.env.POSTGRES_APP_USER, true);

      await db.migrate.down({ name: MIGRATION });
      await grants(db, process.env.POSTGRES_APP_USER, false);
      assert.deepEqual(await db('perfis_acesso').where({ id: classe.id }).first('id', 'nome'), classe);

      await db.migrate.up({ name: MIGRATION });
      await db.migrate.latest();
      await grants(db, process.env.POSTGRES_APP_USER, true);
      assert.deepEqual(await db('perfis_acesso').where({ id: classe.id }).first('id', 'nome'), classe);
    } finally {
      await db.destroy();
    }
  } finally {
    if (bancoAnterior === undefined) delete process.env.POSTGRES_DB;
    else process.env.POSTGRES_DB = bancoAnterior;
    await manutencao.raw('DROP DATABASE IF EXISTS ??', [banco]);
    await manutencao.destroy();
  }
});
