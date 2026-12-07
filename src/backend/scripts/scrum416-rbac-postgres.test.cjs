const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const { provisionarUsuarioAplicacao } = require('./provisionar-usuario-app.cjs');

const MIGRATION = '20261206010000_scrum_416_persistencia_rbac.js';
const CODIGOS = ['ADMINISTRADOR', 'GESTOR_FROTA', 'GESTOR_SVO', 'INTEGRANTE_SVO',
  'MOTORISTA_FROTA', 'MOTORISTA_SVO', 'SOLICITANTE'];
const TABELAS = ['usuarios', 'motoristas', 'unidades', 'gestores_unidades', 'equipes_svo',
  'equipes_svo_integrantes', 'ordens_svo_integrantes', 'viagens_frota', 'ordens_svo',
  'solicitacoes_viagem', 'solicitacoes_svo', 'abastecimentos', 'multas', 'manutencoes',
  'auditorias', 'notificacoes'];

async function retrato(db) {
  return Promise.all(TABELAS.map(async tabela => {
    const excluir = tabela === 'usuarios'
      ? ['perfil_acesso_id', 'estado_perfil_acesso', 'versao_autorizacao']
      : ['detalhes_rbac'];
    const { rows: [resultado] } = await db.raw(
      'SELECT count(*)::int AS total, md5(jsonb_agg(to_jsonb(t) - ?::text[] ORDER BY to_jsonb(t))::text) AS digest FROM ?? t',
      [excluir, tabela],
    );
    assert.ok(resultado.total > 0, tabela + ' precisa de dados sintéticos');
    return [tabela, resultado];
  }));
}

async function povoar(db) {
  await db.seed.run();
  const [{ id: membro }] = await db('usuarios').insert({
    nome: 'Integrante sintético', email: 'integrante@exemplo.com', senha: 'sintetico',
    perfil: 'INTEGRANTE_SVO', tipo_usuario: 'INTEGRANTE_SVO', ativo: false, versao_sessao: 4,
  }).returning('id');
  const { id: admin } = await db('usuarios').where({ perfil: 'ADMINISTRADOR' }).first('id');
  const { id: ordem, equipe_id: equipe } = await db('ordens_svo').first('id', 'equipe_id');
  await db('equipes_svo_integrantes').insert({ usuario_id: membro, equipe_id: equipe });
  await db('ordens_svo_integrantes').insert({
    usuario_id: membro, equipe_id: equipe, ordem_id: ordem, designado_por: admin,
  });
  await db('notificacoes').insert({
    usuario_id: admin, tipo: 'TESTE', titulo: 'Teste de migração', mensagem: 'Registro sintético',
    operacao: 'Administrativo', url_destino: '/viagens', chave_idempotencia: 'scrum416',
  });
}

async function verificarAcls(db, role) {
  for (const tabela of ['perfis_acesso', 'permissoes', 'permissao_escopos', 'perfil_permissoes']) {
    const { rows: [acl] } = await db.raw(`SELECT
      has_table_privilege(?, ?, 'SELECT') AS leitura,
      has_table_privilege(?, ?, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS escrita`,
    [role, tabela, role, tabela]);
    assert.deepEqual(acl, {
      leitura: true,
      escrita: tabela === 'perfil_permissoes',
    });
  }
  for (const sequencia of ['perfis_acesso_id_seq', 'permissoes_id_seq']) {
    const { rows: [acl] } = await db.raw(
      "SELECT has_sequence_privilege(?, ?, 'USAGE, SELECT, UPDATE') AS acesso", [role, sequencia],
    );
    assert.equal(acl.acesso, sequencia === 'perfis_acesso_id_seq');
  }
}

async function verificarIntegridade(db, role) {
  const perfis = Object.fromEntries((await db('perfis_acesso').whereNotNull('codigo_legado'))
    .map(p => [p.codigo_legado, p.id]));
  const admin = perfis.ADMINISTRADOR;
  const permissoes = Object.fromEntries((await db('permissoes')).map(p => [p.codigo, p.id]));
  const iniciais = await db('perfil_permissoes AS g')
    .join('perfis_acesso AS c', 'c.id', 'g.perfil_acesso_id')
    .join('permissoes AS p', 'p.id', 'g.permissao_id')
    .whereIn('p.codigo', ['veiculos.editar', 'classes.delegar', 'solicitacoes_svo.revelar_saude'])
    .select('p.codigo', 'c.codigo_legado', 'g.operacao', 'g.alcance')
    .orderBy(['p.codigo', 'c.codigo_legado', 'g.operacao']);
  assert.deepEqual(iniciais.map(g => [g.codigo, g.codigo_legado, g.operacao, g.alcance]), [
    ['classes.delegar', 'ADMINISTRADOR', 'GLOBAL', 'GLOBAL'],
    ['solicitacoes_svo.revelar_saude', 'ADMINISTRADOR', 'SVO', 'OPERACAO'],
    ['solicitacoes_svo.revelar_saude', 'GESTOR_SVO', 'SVO', 'UNIDADES'],
    ['veiculos.editar', 'ADMINISTRADOR', 'ADM', 'OPERACAO'],
    ['veiculos.editar', 'ADMINISTRADOR', 'SVO', 'OPERACAO'],
    ['veiculos.editar', 'GESTOR_FROTA', 'ADM', 'OPERACAO'],
    ['veiculos.editar', 'GESTOR_SVO', 'SVO', 'UNIDADES'],
  ]);
  const criar = async (nome, estado) => (await db('perfis_acesso').insert({ nome, estado }).returning('id'))[0].id;
  const vazio = await criar('Classe vazia');
  const leitura = await criar('Somente leitura');
  const combinado = await criar('Gestor de Frota e SVO');
  const manutencao = await criar('Gestor de manutenção');
  const arquivado = await criar('Classe arquivada', 'ARQUIVADO');
  const derivado = await criar('Cópia do gestor de frota');
  const conceder = (classe, codigo, operacao, alcance) => db('perfil_permissoes').insert({
    perfil_acesso_id: classe, permissao_id: permissoes[codigo], operacao, alcance,
  });
  await conceder(leitura, 'veiculos.consultar', 'ADM', 'OPERACAO');
  await conceder(combinado, 'veiculos.editar', 'ADM', 'OPERACAO');
  await conceder(combinado, 'veiculos.editar', 'SVO', 'UNIDADES');
  await conceder(manutencao, 'manutencoes.editar', 'ADM', 'OPERACAO');
  await db.raw(`INSERT INTO perfil_permissoes (perfil_acesso_id, permissao_id, operacao, alcance)
    SELECT ?, permissao_id, operacao, alcance FROM perfil_permissoes WHERE perfil_acesso_id = ?`,
  [derivado, perfis.GESTOR_FROTA]);
  assert.equal((await db('perfil_permissoes').where({ perfil_acesso_id: vazio })).length, 0);
  assert.equal((await db('perfil_permissoes').where({ perfil_acesso_id: combinado })).length, 2);
  assert.ok((await db('perfil_permissoes').where({ perfil_acesso_id: derivado })).length > 0);

  await assert.rejects(criar('SOMENTE LEITURA'), { code: '23505' });
  await assert.rejects(criar('Incompatível', 'INVALIDO'), { code: '23514' });
  await assert.rejects(conceder(leitura, 'veiculos.consultar', 'ADM', 'OPERACAO'), { code: '23505' });
  await assert.rejects(conceder(leitura, 'veiculos.consultar', 'GLOBAL', 'GLOBAL'), { code: '23503' });
  await assert.rejects(conceder(-1, 'veiculos.consultar', 'ADM', 'OPERACAO'), { code: '23503' });
  await assert.rejects(db('perfil_permissoes').insert({
    perfil_acesso_id: vazio, permissao_id: -1, operacao: 'ADM', alcance: 'OPERACAO',
  }), { code: '23503' });
  await assert.rejects(conceder(vazio, 'classes.delegar', 'GLOBAL', 'GLOBAL'), { code: '23514' });
  await assert.rejects(conceder(vazio, 'usuarios.remover', 'GLOBAL', 'GLOBAL'), { code: '23514' });
  await assert.rejects(db('perfil_permissoes').where({ perfil_acesso_id: admin }).delete(), { code: '23514' });
  await assert.rejects(db('perfis_acesso').where({ id: admin }).update({ codigo_legado: 'OUTRO' }), { code: '23514' });
  await assert.rejects(db('perfis_acesso').where({ id: admin }).update({ descricao: 'Outra descrição' }), { code: '23514' });
  await assert.rejects(db('perfis_acesso').where({ id: admin }).update({ estado: 'ARQUIVADO' }), { code: '23514' });
  await db('perfis_acesso').where({ id: admin }).update({ nome: 'Administrador renomeado' });
  await assert.rejects(db('perfis_acesso').where({ id: perfis.GESTOR_FROTA }).update({ estado: 'DESATIVADO' }), { code: '23503' });
  await assert.rejects(db('perfis_acesso').where({ id: admin }).delete(), { code: '23514' });
  await assert.rejects(db('perfis_acesso').where({ id: arquivado }).delete(), { code: '23514' });

  const conta = (email, perfil = 'SOLICITANTE') => ({
    nome: 'Conta de teste', email, senha: 'sintetico', perfil, tipo_usuario: perfil,
  });
  await assert.rejects(db('usuarios').insert({ ...conta('custom-admin@teste.local', 'ADMINISTRADOR'), perfil_acesso_id: vazio }),
    { code: '23514' });
  await db('usuarios').insert({ ...conta('custom@teste.local', 'PERSONALIZADO'), perfil_acesso_id: vazio });
  await db('usuarios').where({ email: 'custom@teste.local' }).delete();
  await assert.rejects(db('usuarios').insert({ ...conta('inativa@teste.local'), perfil_acesso_id: arquivado }), { code: '23503' });
  await assert.rejects(db('usuarios').insert({ ...conta('inexistente@teste.local'), perfil_acesso_id: -1 }), { code: '23503' });

  await db.transaction(async trx => {
    await trx.raw('SET LOCAL ROLE ??', [role]);
    const [legado] = await trx('usuarios').insert(conta('legado@teste.local')).returning('perfil_acesso_id');
    assert.equal(legado.perfil_acesso_id, perfis.SOLICITANTE);
    const [alterado] = await trx('usuarios').where({ email: 'legado@teste.local' }).update({
      perfil: 'GESTOR_FROTA', tipo_usuario: 'GESTOR_FROTA',
    }).returning(['perfil_acesso_id', 'versao_autorizacao', 'versao_sessao']);
    assert.deepEqual(alterado, {
      perfil_acesso_id: perfis.GESTOR_FROTA, versao_autorizacao: 2, versao_sessao: 1,
    });
  });

  await assert.rejects(db.transaction(async trx => {
    await trx('perfis_acesso').insert({ nome: 'Mudança parcial' });
    await trx('perfil_permissoes').insert({
      perfil_acesso_id: vazio, permissao_id: -1, operacao: 'ADM', alcance: 'OPERACAO',
    });
  }), { code: '23503' });
  assert.equal(await db('perfis_acesso').where({ nome: 'Mudança parcial' }).first(), undefined);

  await db('usuarios').insert(conta('admin2@teste.local', 'ADMINISTRADOR'));
  const admins = await db('usuarios').where({ perfil: 'ADMINISTRADOR', ativo: true }).pluck('id');
  const retirar = (id, mudanca) => db.transaction(async trx => {
    await trx.raw('SET LOCAL ROLE ??', [role]);
    await trx('usuarios').where({ id }).update(mudanca);
  });
  const mudancas = await Promise.allSettled([
    retirar(admins[0], { ativo: false }),
    retirar(admins[1], { perfil: 'SOLICITANTE', tipo_usuario: 'SOLICITANTE' }),
  ]);
  assert.equal(mudancas.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(mudancas.find(r => r.status === 'rejected').reason.code, '23514');
  assert.equal((await db('usuarios').where({ perfil: 'ADMINISTRADOR', ativo: true })).length, 1);

  const concessoes = await db('perfil_permissoes').orderBy(['perfil_acesso_id', 'permissao_id', 'operacao']);
  await assert.rejects(db.migrate.down({ name: MIGRATION }), /rollback de schema bloqueado/);
  assert.deepEqual(await db('perfil_permissoes').orderBy(['perfil_acesso_id', 'permissao_id', 'operacao']), concessoes);
  assert.ok(await db('perfis_acesso').where({ id: vazio }).first());
  assert.deepEqual((await db.migrate.latest())[1], []);
}

test('SCRUM-416 migra bancos vazios e populados, preserva registros e valida integridade e privilégios', async () => {
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST));
  assert.equal(process.env.POSTGRES_SSL, 'false');
  assert.ok(process.env.POSTGRES_APP_USER);
  assert.ok(process.env.POSTGRES_APP_PASSWORD);
  const config = criarConfigKnex({ ...process.env, DB_ROLE: 'migration' });
  assert.notEqual(config.connection.user, process.env.POSTGRES_APP_USER);
  const manutencao = knex(config);
  const anterior = process.env.POSTGRES_DB;
  try {
    for (const populado of [false, true]) {
      const banco = 'scrum416_teste_' + randomUUID().replaceAll('-', '');
      await manutencao.raw('CREATE DATABASE ??', [banco]);
      const db = knex({ ...config, connection: { ...config.connection, database: banco } });
      try {
        process.env.POSTGRES_DB = banco;
        await provisionarUsuarioAplicacao();
        if (populado) {
          const dir = config.migrations.directory;
          const arquivos = fs.readdirSync(dir).filter(nome => nome.endsWith('.js') && nome < MIGRATION);
          assert.ok(arquivos.length > 0);
          await db.migrate.latest({
            migrationSource: {
              getMigrations: async () => arquivos,
              getMigrationName: nome => nome,
              getMigration: nome => require(path.join(dir, nome)),
            },
          });
          await povoar(db);
          const antes = await retrato(db);
          await db.migrate.up({ name: MIGRATION });
          assert.deepEqual(await retrato(db), antes);
        }
        const [, executadas] = await db.migrate.latest();
        if (!populado) assert.ok(executadas.includes(MIGRATION));
        assert.deepEqual(await db('perfis_acesso').orderBy('codigo_legado').pluck('codigo_legado'), CODIGOS);
        assert.ok((await db('permissoes')).length > 80);
        await verificarAcls(db, process.env.POSTGRES_APP_USER);
        await provisionarUsuarioAplicacao();
        await verificarAcls(db, process.env.POSTGRES_APP_USER);
        if (populado) {
          const mapeados = await db('usuarios AS u').join('perfis_acesso AS p', 'p.id', 'u.perfil_acesso_id')
            .select('u.perfil', 'p.codigo_legado').orderBy('u.perfil');
          assert.deepEqual(mapeados, CODIGOS.map(perfil => ({ perfil, codigo_legado: perfil })));
          await verificarIntegridade(db, process.env.POSTGRES_APP_USER);
        } else {
          assert.equal((await db('usuarios')).length, 0);
        }
      } finally {
        await db.destroy();
        await manutencao.raw('DROP DATABASE ??', [banco]);
      }
    }
  } finally {
    process.env.POSTGRES_DB = anterior;
    await manutencao.destroy();
  }
});
