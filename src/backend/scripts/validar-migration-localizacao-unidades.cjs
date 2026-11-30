const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { setTimeout: aguardar } = require('node:timers/promises');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129070000_scrum_278_versao_auditoria_localizacao_unidades');
const integridade = require('../database/migrations/20261129080000_scrum_278_integridade_auditoria_localizacao_unidades');

async function criarSchemaBase(trx, schema, popular) {
  await trx.raw('CREATE SCHEMA ??', [schema]);
  await trx.raw('SET LOCAL search_path TO ??', [schema]);
  await trx.raw(`
    CREATE TABLE usuarios (
      id serial PRIMARY KEY,
      nome varchar(255) NOT NULL
    );

    CREATE TABLE auditorias (
      id serial PRIMARY KEY,
      usuario_id integer REFERENCES usuarios(id) ON DELETE RESTRICT,
      acao varchar(255) NOT NULL,
      modulo varchar(100) NOT NULL,
      data_hora timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE unidades (
      id serial PRIMARY KEY,
      nome varchar(20) NOT NULL UNIQUE,
      tipo varchar(20) NOT NULL,
      endereco varchar(255),
      latitude double precision,
      longitude double precision,
      CONSTRAINT chk_unidades_nome CHECK (nome IN ('SVO', 'HEMOSE', 'LACEN')),
      CONSTRAINT chk_unidades_tipo CHECK (tipo IN ('SVO', 'ADMINISTRATIVA')),
      CONSTRAINT chk_unidades_endereco CHECK (endereco IS NULL OR length(btrim(endereco)) >= 3),
      CONSTRAINT chk_unidades_coordenadas CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (
          latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180
        )
      )
    );
  `);
  if (popular) {
    await trx.raw(`
      INSERT INTO usuarios (nome) VALUES ('Administrador Sintético'), ('Outro Usuário Sintético');
      INSERT INTO unidades (nome, tipo, endereco, latitude, longitude) VALUES
        ('SVO', 'SVO', NULL, NULL, NULL),
        ('HEMOSE', 'ADMINISTRATIVA', 'Endereço sintético original', 1.2, -3.4),
        ('LACEN', 'ADMINISTRATIVA', NULL, NULL, NULL);
    `);
  }
}

async function esperarFalhaSql(trx, codigo, fn) {
  await assert.rejects(() => trx.transaction(fn), { code: codigo });
}

function estadoLocalizacao(unidade) {
  const { id, nome, tipo, endereco, latitude, longitude, versao_localizacao } = unidade;
  return { id, nome, tipo, endereco, latitude, longitude, versao: versao_localizacao };
}

async function registrarAuditoria(trx, antes, depois, opcoes = {}) {
  const { pai = {}, detalhe = {}, auditoriaId } = opcoes;
  const aud = auditoriaId ?? (await trx('auditorias').insert({
    usuario_id: 1,
    acao: `ATUALIZOU_LOCALIZACAO_UNIDADE unidade=${antes.nome} v${antes.versao_localizacao}->v${depois.versao_localizacao}`,
    modulo: 'UNIDADES',
    ...pai,
  }).returning('id'))[0].id;

  const [registro] = await trx('auditorias_localizacao_unidade').insert({
    auditoria_id: aud,
    unidade_id: depois.id,
    versao_anterior: antes.versao_localizacao,
    versao_nova: depois.versao_localizacao,
    estado_antes: JSON.stringify(estadoLocalizacao(antes)),
    estado_depois: JSON.stringify(estadoLocalizacao(depois)),
    ...detalhe,
  }).returning('*');
  return registro;
}

function unidade(trx, id = 2) {
  return trx('unidades').where({ id }).first();
}

async function mudarLocalizacao(trx, dados, id = 2) {
  const [atualizada] = await trx('unidades').where({ id }).update(dados).returning('*');
  return atualizada;
}

async function usarSchema(trx, schema, role) {
  await trx.raw('SET LOCAL search_path TO ??', [schema]);
  if (role) await trx.raw('SET LOCAL ROLE ??', [role]);
}

async function validarPermissoesPublic(db, role) {
  if (!role || !(await db.schema.withSchema('public').hasTable('auditorias_localizacao_unidade'))) return;

  const tabela = 'public.auditorias_localizacao_unidade';
  for (const [privilegio, permitido] of [
    ['SELECT', true], ['INSERT', true], ['UPDATE', false], ['DELETE', false],
    ['TRUNCATE', false], ['TRIGGER', false],
  ]) {
    const { rows: [{ acesso }] } = await db.raw(
      'SELECT has_table_privilege(?, ?, ?) AS acesso', [role, tabela, privilegio]
    );
    assert.equal(acesso, permitido, `Privilégio ${privilegio} da role ${role} em ${tabela}`);
  }
  // O provisionamento geral continua permitindo operações legítimas de outros módulos.
  const { rows: [{ acesso }] } = await db.raw(
    "SELECT has_table_privilege(?, 'public.auditorias', 'UPDATE') AS acesso", [role]
  );
  assert.equal(acesso, true);
}

async function validarConcorrencia(db, schema, role) {
  const executar = (fn) => db.transaction(async (trx) => {
    await usarSchema(trx, schema, role);
    await trx.raw("SET LOCAL lock_timeout = '5s'");
    return fn(trx);
  });

  const esperado = 1;
  let concorrente;
  let avisarPid;
  const pidConcorrente = new Promise((resolve) => { avisarPid = resolve; });
  try {
    await executar(async (vencedora) => {
      const atual = await unidade(vencedora, 1).forUpdate();
      assert.equal(atual.versao_localizacao, esperado);

      concorrente = executar(async (trx) => {
        const { rows: [{ pid }] } = await trx.raw('SELECT pg_backend_pid() AS pid');
        avisarPid(pid);
        const vigente = await unidade(trx, 1).forUpdate();
        // Mesmo contrato do #266: uma requisição com a versão antiga recebe conflito.
        assert.notEqual(vigente.versao_localizacao, esperado);
        assert.equal(vigente.versao_localizacao, 2);
        assert.equal(vigente.endereco, 'Endereço sintético concorrente');
      });
      concorrente.catch(() => avisarPid(null));
      const pid = await pidConcorrente;
      assert.ok(pid);
      const prazo = Date.now() + 3500;
      for (;;) {
        const { rows: [{ bloqueada }] } = await vencedora.raw(
          'SELECT pg_backend_pid() = ANY(pg_blocking_pids(?)) AS bloqueada', [pid]
        );
        if (bloqueada) break;
        assert.ok(Date.now() < prazo, 'A segunda transação deveria aguardar o bloqueio da unidade');
        await aguardar(20);
      }

      const depois = await mudarLocalizacao(vencedora, { endereco: 'Endereço sintético concorrente' }, 1);
      await registrarAuditoria(vencedora, atual, depois);
    });
  } finally {
    if (concorrente) await concorrente;
  }

  await executar(async (trx) => {
    const detalhes = await trx('auditorias_localizacao_unidade').where({ unidade_id: 1 });
    assert.equal(detalhes.length, 1);
    assert.equal(detalhes[0].versao_nova, 2);
  });
}

async function executarValidacaoLocalizacaoUnidades() {
  if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST)) {
    throw new Error('Execute db:validar-localizacao-unidades exclusivamente em PostgreSQL descartável local (loopback).');
  }

  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const sufixo = randomUUID().replaceAll('-', '');
  const schemaVazio = `val_loc_vazio_${sufixo}`;
  const schemaLegado = `val_loc_legado_${sufixo}`;
  const schema = `val_loc_${sufixo}`;
  const role = process.env.POSTGRES_APP_USER;
  const noSchema = (fn, roleTeste) => db.transaction(async (trx) => {
    await usarSchema(trx, schema, roleTeste);
    return fn(trx);
  });
  const dataForjada = '2000-01-01T00:00:00Z';
  const enderecoA = 'Endereço sintético A — bloco administrativo '.padEnd(255, 'X');
  let schemaCriado = false;

  try {
    await validarPermissoesPublic(db, role);

    await db.transaction(async (trx) => {
      await criarSchemaBase(trx, schemaVazio, false);
      await migration.up(trx);
      await integridade.up(trx);
      assert.equal((await trx('unidades').select('id')).length, 0);
      await integridade.down(trx);
      await migration.down(trx);
      assert.equal(await trx.schema.withSchema(schemaVazio).hasColumn('unidades', 'versao_localizacao'), false);
      assert.equal(await trx.schema.withSchema(schemaVazio).hasColumn('auditorias', 'localizacao_unidade_xid'), false);
      assert.equal(await trx.schema.withSchema(schemaVazio).hasTable('auditorias_localizacao_unidade'), false);
      throw new Error('ROLLBACK_LIMPO');
    }).catch((erro) => { if (erro.message !== 'ROLLBACK_LIMPO') throw erro; });

    await db.transaction(async (trx) => {
      await criarSchemaBase(trx, schemaLegado, true);
      await migration.up(trx);
      const antes = await unidade(trx);
      const depois = await mudarLocalizacao(trx, { endereco: enderecoA });
      const legado = await registrarAuditoria(trx, antes, depois, {
        pai: { acao: 'Texto histórico anterior à correção' },
      });
      await trx.raw('SET CONSTRAINTS ALL IMMEDIATE');
      await integridade.up(trx);
      assert.deepEqual(await trx('auditorias_localizacao_unidade').where({ id: legado.id }).first(), legado);
      await esperarFalhaSql(trx, '23514', (sp) => sp('auditorias').where({ id: legado.auditoria_id })
        .update({ acao: 'Alteração indevida' }));
      await assert.rejects(() => integridade.down(trx), /Rollback bloqueado/);
      throw new Error('ROLLBACK_LIMPO');
    }).catch((erro) => { if (erro.message !== 'ROLLBACK_LIMPO') throw erro; });
    console.log('OK — migração e rollback em banco vazio, upgrade com histórico preservado');

    await db.transaction(async (trx) => {
      await criarSchemaBase(trx, schema, true);
      await migration.up(trx);
      await integridade.up(trx);
      if (role) {
        await trx.raw('GRANT USAGE ON SCHEMA ?? TO ??', [schema, role]);
        await trx.raw('GRANT SELECT, INSERT, UPDATE, DELETE ON unidades, auditorias TO ??', [role]);
        await trx.raw('GRANT USAGE ON SEQUENCE auditorias_id_seq, unidades_id_seq TO ??', [role]);
      }
      assert.deepEqual(await trx('unidades').select('id', 'nome', 'versao_localizacao').orderBy('id'), [
        { id: 1, nome: 'SVO', versao_localizacao: 1 },
        { id: 2, nome: 'HEMOSE', versao_localizacao: 1 },
        { id: 3, nome: 'LACEN', versao_localizacao: 1 },
      ]);
    });
    schemaCriado = true;

    const original = await noSchema((trx) => unidade(trx));
    assert.equal(original.endereco, 'Endereço sintético original');

    for (const versao of [1, 2, 5]) {
      await assert.rejects(() => noSchema((trx) => mudarLocalizacao(trx, {
        endereco: enderecoA, versao_localizacao: versao,
      }), role), { code: '23514' });
    }
    await assert.rejects(() => noSchema((trx) => trx('unidades').insert({
      nome: 'LACEN', tipo: 'ADMINISTRATIVA', versao_localizacao: 4,
    }), role), { code: '23514' });

    await noSchema(async (trx) => {
      await mudarLocalizacao(trx, { endereco: original.endereco });
      await mudarLocalizacao(trx, { tipo: 'ADMINISTRATIVA' }, 1);
      assert.equal((await unidade(trx)).versao_localizacao, 1);
      assert.equal((await unidade(trx, 1)).versao_localizacao, 1);
      assert.equal((await trx('auditorias_localizacao_unidade')).length, 0);
    }, role);

    const [paiNaoVinculado] = await noSchema((trx) => trx('auditorias').insert({
      usuario_id: 1, modulo: 'UNIDADES', acao: 'ASSOCIOU_GESTOR_UNIDADE unidade=HEMOSE',
    }).returning('id'), role);
    await assert.rejects(() => noSchema((trx) => trx('auditorias').insert({
      usuario_id: 1, modulo: 'UNIDADES', acao: 'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=HEMOSE v1->v2',
    }), role), { code: '23514' });

    const invalidos = [
      { semAuditoria: true },
      { detalhe: { estado_antes: '{}', estado_depois: '{}' } },
      { estadoAntes: { endereco: 'Endereço fictício incorreto' } },
      { estadoAntes: { latitude: null } },
      { estadoAntes: { id: 1 } },
      { estadoAntes: { versao: 8 } },
      { estadoDepois: { tipo: 'SVO' } },
      { estadoDepois: { nome: 'LACEN' } },
      { estadoDepois: { longitude: -3.6 } },
      { estadoDepois: { latitude: '1.3' } },
      { estadoDepois: { latitude: undefined } },
      { detalhe: { unidade_id: 1 } },
      { detalhe: { versao_anterior: 2, versao_nova: 3 } },
      { pai: { modulo: 'USUARIOS' } },
      { pai: { acao: 'ASSOCIOU_GESTOR_UNIDADE unidade=HEMOSE' } },
      { pai: { acao: 'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=LACEN v1->v2' } },
      { pai: { acao: 'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=HEMOSE v2->v3' } },
      { pai: { usuario_id: null } },
      { auditoriaId: paiNaoVinculado.id },
    ];
    for (const caso of invalidos) {
      await assert.rejects(() => noSchema(async (trx) => {
        const depois = await mudarLocalizacao(trx, { endereco: enderecoA, latitude: 1.3, longitude: -3.5 });
        if (caso.semAuditoria) return;
        await registrarAuditoria(trx, original, depois, {
          pai: caso.pai,
          auditoriaId: caso.auditoriaId,
          detalhe: {
            estado_antes: JSON.stringify({ ...estadoLocalizacao(original), ...caso.estadoAntes }),
            estado_depois: JSON.stringify({ ...estadoLocalizacao(depois), ...caso.estadoDepois }),
            ...caso.detalhe,
          },
        });
      }, role), { code: '23514' }, JSON.stringify(caso));
    }
    await noSchema(async (trx) => {
      assert.deepEqual(await unidade(trx), original);
      assert.deepEqual(await trx('auditorias').pluck('id'), [paiNaoVinculado.id]);
      assert.equal((await trx('auditorias_localizacao_unidade')).length, 0);
      assert.equal(await trx('auditorias').where(paiNaoVinculado).update({ acao: 'Correção de outro módulo' }), 1);
      assert.equal(await trx('auditorias').where(paiNaoVinculado).del(), 1);
    }, role);
    console.log('OK — estados falsos, versões inválidas, pais indevidos e ausência de auditoria revertem a transação');

    const [detalhe2, detalhe3, detalhe4] = await noSchema(async (trx) => {
      const locA = { endereco: enderecoA, latitude: 1.2345678901234567, longitude: -3.45 };
      const v2 = await mudarLocalizacao(trx, locA);
      const det2 = await trx.transaction((sp) => registrarAuditoria(sp, original, v2, {
        pai: { data_hora: dataForjada },
        detalhe: { criado_em: dataForjada },
      }));
      const v3 = await mudarLocalizacao(trx, { endereco: null, latitude: null, longitude: null });
      const det3 = await registrarAuditoria(trx, v2, v3);
      const v4 = await mudarLocalizacao(trx, locA);
      const det4 = await registrarAuditoria(trx, v3, v4);
      assert.deepEqual([v2, v3, v4].map((v) => v.versao_localizacao), [2, 3, 4]);
      assert.deepEqual(det3.estado_antes, estadoLocalizacao(v2));
      assert.deepEqual(det3.estado_depois, estadoLocalizacao(v3));
      assert.deepEqual(det4.estado_depois, estadoLocalizacao(v4));
      assert.notEqual(new Date(det2.criado_em).getUTCFullYear(), 2000);

      const pai = await trx('auditorias').where({ id: det2.auditoria_id }).first();
      assert.notEqual(new Date(pai.data_hora).getUTCFullYear(), 2000);
      return [det2, det3, det4];
    }, role);
    await noSchema(async (trx) => {
      const v4 = await unidade(trx);
      const v3 = { ...v4, endereco: null, latitude: null, longitude: null, versao_localizacao: 3 };
      const v2 = { ...v4, versao_localizacao: 2 };
      await esperarFalhaSql(trx, '23514', (sp) => registrarAuditoria(sp, v2, v3));
      await esperarFalhaSql(trx, '23505', (sp) => registrarAuditoria(sp, v3, v4));
      assert.deepEqual(await trx('auditorias_localizacao_unidade').orderBy('versao_nova'), [
        detalhe2, detalhe3, detalhe4,
      ]);

      const pai = { id: detalhe3.auditoria_id };
      for (const alteracao of [
        { usuario_id: 2 }, { data_hora: dataForjada }, { modulo: 'USUARIOS' }, { acao: 'Falsa descrição' },
      ]) {
        await esperarFalhaSql(trx, '23514', (sp) => sp('auditorias').where(pai).update(alteracao));
      }
      await assert.rejects(() => trx.transaction((sp) => sp('auditorias').where(pai).del()), {
        constraint: 'auditorias_localizacao_unidade_auditoria_id_fkey',
      });
    }, role);

    await noSchema(async (trx) => {
      const detalhe = { id: detalhe3.id };
      await esperarFalhaSql(trx, '23514', (sp) => sp('auditorias_localizacao_unidade').where(detalhe).update({ versao_nova: 9 }));
      await esperarFalhaSql(trx, '23514', (sp) => sp('auditorias_localizacao_unidade').where(detalhe).del());
      await esperarFalhaSql(trx, '23514', (sp) => sp.raw('TRUNCATE TABLE auditorias_localizacao_unidade'));
      await esperarFalhaSql(trx, '23514', (sp) => sp.raw('TRUNCATE TABLE auditorias CASCADE'));
      await assert.rejects(() => integridade.down(trx), /Rollback bloqueado/);
      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);
    });
    console.log('OK — transições A → B → A, versões monotônicas, nulos, relógio do banco e histórico imutável');

    await validarConcorrencia(db, schema, role);
    console.log('OK — concorrência sob FOR UPDATE e privilégios da aplicação');
  } finally {
    try {
      if (schemaCriado) await db.raw('DROP SCHEMA ?? CASCADE', [schema]);
    } finally {
      await db.destroy();
    }
  }
}

if (require.main === module) {
  executarValidacaoLocalizacaoUnidades().catch((erro) => {
    console.error('Falha na validação da migration SCRUM-278:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoLocalizacaoUnidades };
