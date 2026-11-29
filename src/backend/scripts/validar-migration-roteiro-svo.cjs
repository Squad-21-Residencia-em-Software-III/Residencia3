const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129040000_scrum_283_roteiro_compartilhado_svo');

async function criarSchemaLegado(trx, schema) {
  await trx.raw('CREATE SCHEMA ??', [schema]);
  await trx.raw('SET LOCAL search_path TO ??', [schema]);

  await trx.raw(`
    CREATE TABLE usuarios (
      id SERIAL PRIMARY KEY,
      nome VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      senha VARCHAR(255) NOT NULL,
      tipo_usuario VARCHAR(50) NOT NULL,
      perfil VARCHAR(50) NOT NULL
    );
    CREATE TABLE deslocamentos_svo (
      id SERIAL PRIMARY KEY, iniciado_por integer NOT NULL, km_inicial integer NOT NULL,
      data_hora_saida timestamptz NOT NULL, data_hora_conclusao timestamptz NULL,
      status varchar(30) NOT NULL DEFAULT 'EM_CURSO', km_final integer NULL, finalizado_por integer NULL,
      CONSTRAINT chk_deslocamentos_svo_status CHECK (status IN ('EM_CURSO','CONCLUIDO','CANCELADO')),
      CONSTRAINT chk_deslocamentos_svo_conclusao CHECK (status <> 'CONCLUIDO' OR data_hora_conclusao IS NOT NULL)
    );
    CREATE TABLE ordens_svo (id SERIAL PRIMARY KEY);

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES
      (1, 'Gestor SVO', 'gestor@exemplo.invalid', 'hash', 'GESTOR_SVO', 'GESTOR_SVO'),
      (2, 'Motorista SVO', 'motorista@exemplo.invalid', 'hash', 'MOTORISTA', 'MOTORISTA_SVO');
    CREATE TABLE deslocamentos_svo_ordens (
      deslocamento_svo_id integer REFERENCES deslocamentos_svo(id),
      ordem_svo_id integer UNIQUE REFERENCES ordens_svo(id),
      PRIMARY KEY (deslocamento_svo_id, ordem_svo_id)
    );
    CREATE TABLE evidencias_odometro (id integer PRIMARY KEY);
    INSERT INTO deslocamentos_svo (id, iniciado_por, km_inicial, data_hora_saida)
      VALUES (1, 2, 1000, clock_timestamp()), (2, 2, 1000, clock_timestamp());
    INSERT INTO ordens_svo (id) VALUES (10), (11);
    INSERT INTO deslocamentos_svo_ordens VALUES (1, 10), (2, 11);
  `);
}

async function executarValidacaoRoteiroSvo() {
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_roteiro_svo_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
      const role = process.env.POSTGRES_APP_USER;
      assert.ok(role, 'Informe POSTGRES_APP_USER para validar privilégios efetivos');
      await trx.raw('GRANT USAGE ON SCHEMA ?? TO ??', [schema, role]);
      await trx.raw('ALTER DEFAULT PRIVILEGES IN SCHEMA ?? GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ??', [schema, role]);
      await migration.up(trx);
      assert.equal((await trx('deslocamentos_svo').where({ id: 1 }).first()).km_inicial, 1000);
      await migration.down(trx);
      await migration.up(trx);

      const falha = async (fn, code = '23514') => {
        await trx.raw('SAVEPOINT sp_svo');
        try {
          await assert.rejects(fn, { code });
        } finally {
          await trx.raw('ROLLBACK TO SAVEPOINT sp_svo');
        }
      };

      await trx('deslocamentos_svo_roteiros').insert({
        deslocamento_id: 1,
        versao: 1,
        origem_endereco: 'Sede SVO - Aracaju',
        origem_lat: -10.9098,
        origem_lng: -37.0931,
        destino_final_endereco: 'Sede SVO - Aracaju',
        destino_final_lat: -10.9098,
        destino_final_lng: -37.0931,
        atualizado_por: 1,
      });

      await trx('deslocamentos_svo_roteiro_versoes').insert({
        deslocamento_id: 1, versao: 1, autor_id: 1,
        justificativa: 'Publicação inicial', snapshot: { origem: 'Local de teste' },
      });
      for (const ordemId of [11, 999]) {
        await falha(() => trx('deslocamentos_svo_roteiro_etapas').insert({
          deslocamento_id: 1, ordem_id: ordemId, tipo: 'COLETA', sequencia: 3, endereco: 'Teste',
        }), '23503');
      }
      const [{ id: etapaId }] = await trx('deslocamentos_svo_roteiro_etapas')
        .insert({
          deslocamento_id: 1, ordem_id: 10, tipo: 'COLETA', sequencia: 1,
          endereco: 'Hospital A', latitude: -10.91, longitude: -37.07,
        })
        .returning('id');

      await trx('deslocamentos_svo_roteiro_etapas').insert({
        deslocamento_id: 1, ordem_id: 10, tipo: 'ENTREGA', sequencia: 2,
        endereco: 'Sede SVO', latitude: -10.9098, longitude: -37.0931,
      });

      await trx('deslocamentos_svo_roteiro_etapas').where({ id: etapaId }).update({ sequencia: 2 });
      await trx('deslocamentos_svo_roteiro_etapas').where({ ordem_id: 10, tipo: 'ENTREGA' }).update({ sequencia: 1 });
      await trx('deslocamentos_svo_roteiro_etapas').where({ id: etapaId }).update({ sequencia: 1 });
      await trx('deslocamentos_svo_roteiro_etapas').where({ ordem_id: 10, tipo: 'ENTREGA' }).update({ sequencia: 2 });
      // Marca coleta como realizada e comprova bloqueio de alteracao/remocao
      await trx('deslocamentos_svo_roteiro_etapas')
        .where({ id: etapaId })
        .update({ realizada_em: trx.fn.now(), realizada_por: 2 });

      await falha(() =>
        trx('deslocamentos_svo_roteiro_etapas').where({ id: etapaId }).update({ sequencia: 3 })
      );
      await falha(() =>
        trx('deslocamentos_svo_roteiro_etapas').where({ id: etapaId }).del()
      );
      await falha(() => trx('deslocamentos_svo_roteiro_etapas').where({ id: etapaId }).update({
        realizada_em: null, realizada_por: null,
      }));
      await falha(() => trx('deslocamentos_svo_roteiro_versoes').where({ deslocamento_id: 1 }).del());
      await trx.raw('SET LOCAL ROLE ??', [role]);
      assert.equal((await trx.raw('SELECT current_user AS papel')).rows[0].papel, role);
      await falha(() => trx('deslocamentos_svo_roteiro_versoes').where({ deslocamento_id: 1 }).update({ justificativa: 'Alterada' }), '42501');
      await falha(() => trx('deslocamentos_svo_roteiro_versoes').where({ deslocamento_id: 1 }).del(), '42501');
      await trx.raw('RESET ROLE');
      relatorio.push('1. Roteiro compartilhado SVO, etapas ordenadas e trigger de etapa realizada: OK');

      // Pedido de correcao pelo motorista + bloqueio de rollback
      await trx('deslocamentos_svo_solicitacoes_correcao').insert({
        deslocamento_id: 1,
        solicitante_id: 2,
        versao_solicitada: 1,
        motivo: 'Via bloqueada por obra, necessario reordenar entrega',
      });
      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);
      relatorio.push('2. Pedido de correcao do motorista e bloqueio de rollback com dados: OK');
    });

    console.log('=== VALIDACAO POSTGRES ROTEIRO COMPARTILHADO SVO (SCRUM-283) CONCLUIDA COM SUCESSO ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoRoteiroSvo().catch((erro) => {
    console.error('Falha na validacao de roteiro SVO:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoRoteiroSvo };
