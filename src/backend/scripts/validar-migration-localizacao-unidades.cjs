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

    // 2. Controle monotônico de versão, ciclo A->B->A, JSONB completo (255 chars), imutabilidade e bloqueio de rollback
    await db.transaction(async (trx) => {
      await criarSchemaBase(trx, schemaPopulado);
      await migration.up(trx);

      const enderecoLongoA = 'Avenida Presidente Tancredo Neves com acentuação completa — Bloco Administrativo Sul, Setor de Hemoterapia e Coleta Externa, Referência Institucional Oficial '.padEnd(255, 'X');
      assert.equal(enderecoLongoA.length, 255);
      const enderecoLongoB = 'Rua São Cristóvão com acentuação completa — Unidade de Diagnóstico Laboratorial e Coleta Regional, Acesso Principal pela Portaria Norte, Aracaju/SE '.padEnd(255, 'Y');
      assert.equal(enderecoLongoB.length, 255);

      const antes = await trx('unidades').where({ id: 2 }).first();
      assert.equal(antes.versao_localizacao, 1);

      // No-op não incrementa versão
      await trx('unidades').where({ id: 2 }).update({
        endereco: antes.endereco,
        latitude: antes.latitude,
        longitude: antes.longitude,
      });
      assert.equal((await trx('unidades').where({ id: 2 }).first()).versao_localizacao, 1);

      // Alteração sem passar versao_localizacao avança atomicamente 1 -> 2
      const [v2] = await trx('unidades')
        .where({ id: 2 })
        .update({ endereco: enderecoLongoA, latitude: -10.9123, longitude: -37.0945 })
        .returning('*');
      assert.equal(v2.versao_localizacao, 2);

      // Salto ou regressão manual de versão falha com 23514
      await esperarFalhaSql(trx, '23514', () =>
        trx('unidades').where({ id: 2 }).update({ endereco: enderecoLongoB, versao_localizacao: 5 })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('unidades').where({ id: 2 }).update({ endereco: enderecoLongoB, versao_localizacao: 1 })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('unidades').where({ id: 2 }).update({ versao_localizacao: 3 })
      );

      // Ciclo A -> B -> A avança 2 -> 3 -> 4 (nunca repete versão)
      const [v3] = await trx('unidades')
        .where({ id: 2 })
        .update({ endereco: enderecoLongoB, latitude: null, longitude: null })
        .returning('*');
      assert.equal(v3.versao_localizacao, 3);

      const [v4] = await trx('unidades')
        .where({ id: 2 })
        .update({ endereco: enderecoLongoA, latitude: -10.9123, longitude: -37.0945 })
        .returning('*');
      assert.equal(v4.versao_localizacao, 4);

      // Auditoria JSONB completa sem truncamento de 255 caracteres
      const [aud] = await trx('auditorias').insert({
        usuario_id: 1,
        acao: 'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=HEMOSE v2->v3',
        modulo: 'UNIDADES',
      }).returning('id');

      await trx('auditorias_localizacao_unidade').insert({
        auditoria_id: aud.id,
        unidade_id: 2,
        versao_anterior: 2,
        versao_nova: 3,
        estado_antes: JSON.stringify({ id: 2, nome: 'HEMOSE', endereco: enderecoLongoA, latitude: -10.9123, longitude: -37.0945, versao: 2 }),
        estado_depois: JSON.stringify({ id: 2, nome: 'HEMOSE', endereco: enderecoLongoB, latitude: null, longitude: null, versao: 3 }),
      });

      const detalhe = await trx('auditorias_localizacao_unidade').where({ auditoria_id: aud.id }).first();
      assert.equal(detalhe.estado_antes.endereco, enderecoLongoA);
      assert.equal(detalhe.estado_depois.endereco, enderecoLongoB);
      assert.equal(detalhe.estado_depois.latitude, null);

      // Constraints de versão consecutiva, unicidade e imutabilidade
      const [aud2] = await trx('auditorias').insert({
        usuario_id: 1,
        acao: 'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=HEMOSE v3->v4',
        modulo: 'UNIDADES',
      }).returning('id');
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').insert({
          auditoria_id: aud2.id, unidade_id: 2, versao_anterior: 2, versao_nova: 4,
          estado_antes: JSON.stringify({}), estado_depois: JSON.stringify({}),
        })
      );
      await esperarFalhaSql(trx, '23505', () =>
        trx('auditorias_localizacao_unidade').insert({
          auditoria_id: aud2.id, unidade_id: 2, versao_anterior: 2, versao_nova: 3,
          estado_antes: JSON.stringify({}), estado_depois: JSON.stringify({}),
        })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').where({ id: detalhe.id }).update({ versao_nova: 9 })
      );
      await esperarFalhaSql(trx, '23514', () =>
        trx('auditorias_localizacao_unidade').where({ id: detalhe.id }).del()
      );

      // Bloqueio de rollback quando há histórico persistido
      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);

      throw new Error('ROLLBACK_LIMPO');
    }).catch((erro) => {
      if (erro.message !== 'ROLLBACK_LIMPO') throw erro;
    });
    relatorio.push('2. Versão monotônica (inclusive A->B->A), JSONB 255 chars, imutabilidade e bloqueio de rollback: OK');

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
