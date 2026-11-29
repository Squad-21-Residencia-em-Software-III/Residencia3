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
    CREATE TABLE deslocamentos_svo (id SERIAL PRIMARY KEY);
    CREATE TABLE ordens_svo (id SERIAL PRIMARY KEY);

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES
      (1, 'Gestor SVO', 'gestor@exemplo.invalid', 'hash', 'GESTOR_SVO', 'GESTOR_SVO'),
      (2, 'Motorista SVO', 'motorista@exemplo.invalid', 'hash', 'MOTORISTA', 'MOTORISTA_SVO');
    INSERT INTO deslocamentos_svo (id) VALUES (1);
    INSERT INTO ordens_svo (id) VALUES (10), (11);
  `);
}

async function executarValidacaoRoteiroSvo() {
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_roteiro_svo_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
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
      relatorio.push('1. Roteiro compartilhado SVO, etapas ordenadas e trigger de etapa realizada: OK');

      // Pedido de correcao pelo motorista + bloqueio de rollback
      await trx('deslocamentos_svo_solicitacoes_correcao').insert({
        deslocamento_id: 1,
        solicitante_id: 2,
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
