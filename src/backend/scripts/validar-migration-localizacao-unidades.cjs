const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129070000_scrum_278_versao_auditoria_localizacao_unidades');

async function criarSchemaBase(trx, schema) {
  await trx.raw('CREATE SCHEMA ??', [schema]);
  await trx.raw('SET LOCAL search_path TO ??', [schema]);

  await trx.raw(`
    CREATE TABLE usuarios (
      id serial PRIMARY KEY,
      nome varchar(255) NOT NULL,
      email varchar(255) NOT NULL UNIQUE,
      senha varchar(255) NOT NULL,
      tipo_usuario varchar(50) NOT NULL,
      perfil varchar(50) NOT NULL,
      ativo boolean NOT NULL DEFAULT true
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
      endereco varchar(255) NULL,
      latitude double precision NULL,
      longitude double precision NULL,
      CONSTRAINT chk_unidades_nome CHECK (nome IN ('SVO', 'HEMOSE', 'LACEN')),
      CONSTRAINT chk_unidades_tipo CHECK (tipo IN ('SVO', 'ADMINISTRATIVA')),
      CONSTRAINT chk_unidades_endereco CHECK (endereco IS NULL OR length(btrim(endereco)) >= 3),
      CONSTRAINT chk_unidades_coordenadas CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (
          latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude >= -90 AND latitude <= 90
          AND longitude >= -180 AND longitude <= 180
        )
      )
    );

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES (1, 'Administrador Sintetico', 'admin.loc@testes.invalid', 'hash', 'ADMINISTRADOR', 'ADMINISTRADOR');

    INSERT INTO unidades (id, nome, tipo, endereco, latitude, longitude)
    VALUES
      (1, 'SVO', 'SVO', NULL, NULL, NULL),
      (2, 'HEMOSE', 'ADMINISTRATIVA', 'Av. Prof. José Bonifácio Fortes Neto, 400 - Capucho, Aracaju/SE', -10.9098, -37.0931),
      (3, 'LACEN', 'ADMINISTRATIVA', NULL, NULL, NULL);
    SELECT setval(pg_get_serial_sequence('unidades', 'id'), 3, true);
  `);
}

async function esperarFalhaSql(trx, codigoEsperado, fn) {
  await trx.raw('SAVEPOINT sp_loc_unidade');
  try {
    await assert.rejects(fn, { code: codigoEsperado });
  } finally {
    await trx.raw('ROLLBACK TO SAVEPOINT sp_loc_unidade');
    await trx.raw('RELEASE SAVEPOINT sp_loc_unidade');
  }
}

async function registrarAuditoria(trx, unidadeId, antes, depois, criadoEmForjado) {
  const [aud] = await trx('auditorias').insert({
    usuario_id: 1,
    acao: `ATUALIZOU_LOCALIZACAO_UNIDADE unidade=${antes.nome} v${antes.versao_localizacao}->v${depois.versao_localizacao}`,
    modulo: 'UNIDADES',
  }).returning('id');

  const payload = {
    auditoria_id: aud.id,
    unidade_id: unidadeId,
    versao_anterior: antes.versao_localizacao,
    versao_nova: depois.versao_localizacao,
    estado_antes: JSON.stringify({
      id: antes.id, nome: antes.nome, endereco: antes.endereco,
      latitude: antes.latitude, longitude: antes.longitude, versao: antes.versao_localizacao,
    }),
    estado_depois: JSON.stringify({
      id: depois.id, nome: depois.nome, endereco: depois.endereco,
      latitude: depois.latitude, longitude: depois.longitude, versao: depois.versao_localizacao,
    }),
  };
  if (criadoEmForjado) payload.criado_em = criadoEmForjado;

  const [detalhe] = await trx('auditorias_localizacao_unidade').insert(payload).returning('*');
  return detalhe;
}

async function executarValidacaoLocalizacaoUnidades() {
  const host = process.env.POSTGRES_HOST;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error('Execute db:validar-localizacao-unidades exclusivamente em PostgreSQL descartável local (loopback).');
  }

  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schemaVazio = `val_loc_unid_vazio_${Date.now()}`;
  const schemaPopulado = `val_loc_unid_pop_${Date.now()}`;
  const relatorio = [];

  try {
    // 1. Ciclo up + down limpo em schema sem alterações de localização
    await db.transaction(async (trx) => {
      await criarSchemaBase(trx, schemaVazio);
      await migration.up(trx);
      const unidades = await trx('unidades').orderBy('id');
      assert.deepEqual(
        unidades.map((u) => ({ id: u.id, nome: u.nome, versao_localizacao: u.versao_localizacao })),
        [
          { id: 1, nome: 'SVO', versao_localizacao: 1 },
          { id: 2, nome: 'HEMOSE', versao_localizacao: 1 },
          { id: 3, nome: 'LACEN', versao_localizacao: 1 },
        ]
      );
      await migration.down(trx);
      assert.equal(await trx.schema.withSchema(schemaVazio).hasColumn('unidades', 'versao_localizacao'), false);
      assert.equal(await trx.schema.withSchema(schemaVazio).hasTable('auditorias_localizacao_unidade'), false);
      throw new Error('ROLLBACK_LIMPO');
    }).catch((erro) => {
      if (erro.message !== 'ROLLBACK_LIMPO') throw erro;
    });
    relatorio.push('1. Upgrade inicial (versao_localizacao=1) e rollback limpo sem dados: OK');

    // 2. Controle monotônico, relação 1:1 com auditoria, coerência de versão/data, TRUNCATE bloqueado e rollback protegido
    await db.transaction(async (trx) => {
      await criarSchemaBase(trx, schemaPopulado);
      await migration.up(trx);

      const enderecoLongoA = 'Avenida Presidente Tancredo Neves com acentuação completa — Bloco Administrativo Sul, Setor de Hemoterapia e Coleta Externa, Referência Institucional Oficial '.padEnd(255, 'X');
      assert.equal(enderecoLongoA.length, 255);
      const enderecoLongoB = 'Rua São Cristóvão com acentuação completa — Unidade de Diagnóstico Laboratorial e Coleta Regional, Acesso Principal pela Portaria Norte, Aracaju/SE '.padEnd(255, 'Y');
      assert.equal(enderecoLongoB.length, 255);

      const v1 = await trx('unidades').where({ id: 2 }).first();
      assert.equal(v1.versao_localizacao, 1);

      // No-op não incrementa versão e não exige auditoria
      await trx('unidades').where({ id: 2 }).update({
        endereco: v1.endereco,
        latitude: v1.latitude,
        longitude: v1.longitude,
      });
      await trx.raw('SET CONSTRAINTS trg_exigir_auditoria_localizacao_unidade IMMEDIATE');
      assert.equal((await trx('unidades').where({ id: 2 }).first()).versao_localizacao, 1);
      await trx.raw('SET CONSTRAINTS trg_exigir_auditoria_localizacao_unidade DEFERRED');

      // Alteração sem auditoria correspondente falha na validação da constraint trigger
      await esperarFalhaSql(trx, '23514', async () => {
        await trx('unidades').where({ id: 2 }).update({ endereco: enderecoLongoA, latitude: -10.9123, longitude: -37.0945 });
        await trx.raw('SET CONSTRAINTS trg_exigir_auditoria_localizacao_unidade IMMEDIATE');
      });
      await trx.raw('SET CONSTRAINTS trg_exigir_auditoria_localizacao_unidade DEFERRED');

      // Atribuição manual de versao_localizacao (mesmo +1) falha com 23514
      await esperarFalhaSql(trx, '23514', () =>
        trx('unidades').where({ id: 2 }).update({ endereco: enderecoLongoA, versao_localizacao: 2 })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('unidades').where({ id: 2 }).update({ endereco: enderecoLongoA, versao_localizacao: 5 })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('unidades').where({ id: 2 }).update({ versao_localizacao: 2 })
      );

      // Ciclo A -> B -> A avança 1 -> 2 -> 3 -> 4, cada transição com auditoria coerente e relógio do servidor
      const [v2] = await trx('unidades')
        .where({ id: 2 })
        .update({ endereco: enderecoLongoA, latitude: -10.9123, longitude: -37.0945 })
        .returning('*');
      assert.equal(v2.versao_localizacao, 2);
      const dataForjada = '2000-01-01T00:00:00Z';
      const det2 = await registrarAuditoria(trx, 2, v1, v2, dataForjada);
      assert.notEqual(new Date(det2.criado_em).getUTCFullYear(), 2000);
      assert.equal(det2.estado_depois.endereco, enderecoLongoA);

      const [v3] = await trx('unidades')
        .where({ id: 2 })
        .update({ endereco: enderecoLongoB, latitude: null, longitude: null })
        .returning('*');
      assert.equal(v3.versao_localizacao, 3);
      const det3 = await registrarAuditoria(trx, 2, v2, v3);
      assert.equal(det3.estado_antes.endereco, enderecoLongoA);
      assert.equal(det3.estado_depois.endereco, enderecoLongoB);
      assert.equal(det3.estado_depois.latitude, null);

      const [v4] = await trx('unidades')
        .where({ id: 2 })
        .update({ endereco: enderecoLongoA, latitude: -10.9123, longitude: -37.0945 })
        .returning('*');
      assert.equal(v4.versao_localizacao, 4);
      await registrarAuditoria(trx, 2, v3, v4);

      await trx.raw('SET CONSTRAINTS trg_exigir_auditoria_localizacao_unidade IMMEDIATE');

      // Auditoria com versão incoerente (atrasada ou futura) falha com 23514
      const [audIncoerente] = await trx('auditorias').insert({
        usuario_id: 1,
        acao: 'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=HEMOSE teste',
        modulo: 'UNIDADES',
      }).returning('id');
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').insert({
          auditoria_id: audIncoerente.id, unidade_id: 2, versao_anterior: 2, versao_nova: 3,
          estado_antes: JSON.stringify({}), estado_depois: JSON.stringify({}),
        })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').insert({
          auditoria_id: audIncoerente.id, unidade_id: 2, versao_anterior: 4, versao_nova: 5,
          estado_antes: JSON.stringify({}), estado_depois: JSON.stringify({}),
        })
      );

      // Duplicidade na versão vigente falha com 23505
      await esperarFalhaSql(trx, '23505', () =>
        trx('auditorias_localizacao_unidade').insert({
          auditoria_id: audIncoerente.id, unidade_id: 2, versao_anterior: 3, versao_nova: 4,
          estado_antes: JSON.stringify({}), estado_depois: JSON.stringify({}),
        })
      );

      // Imutabilidade: UPDATE, DELETE e TRUNCATE (inclusive via CASCADE) falham com 23514
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').where({ id: det3.id }).update({ versao_nova: 9 })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').where({ id: det3.id }).del()
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx.raw('TRUNCATE TABLE auditorias_localizacao_unidade')
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx.raw('TRUNCATE TABLE auditorias CASCADE')
      );

      // Bloqueio de rollback quando há histórico persistido
      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);

      throw new Error('ROLLBACK_LIMPO');
    }).catch((erro) => {
      if (erro.message !== 'ROLLBACK_LIMPO') throw erro;
    });
    relatorio.push('2. Versão monotônica (A->B->A), coerência 1:1 com auditoria, relógio do servidor, bloqueio de UPDATE/DELETE/TRUNCATE e rollback protegido: OK');

    console.log('=== VALIDACAO POSTGRES VERSAO E AUDITORIA DE LOCALIZACAO DE UNIDADES (SCRUM-278) CONCLUIDA ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoLocalizacaoUnidades().catch((erro) => {
    console.error('Falha na validacao da migration SCRUM-278:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoLocalizacaoUnidades };
