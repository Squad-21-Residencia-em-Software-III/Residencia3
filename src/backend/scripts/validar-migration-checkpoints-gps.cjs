const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129030000_scrum_287_checkpoints_excecoes_percurso_gps');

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
    CREATE TABLE viagens_frota (id SERIAL PRIMARY KEY);
    CREATE TABLE deslocamentos_svo (id SERIAL PRIMARY KEY);
    CREATE TABLE ordens_svo (id SERIAL PRIMARY KEY);

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES
      (1, 'Gestor', 'gestor@exemplo.invalid', 'hash', 'GESTOR_FROTA', 'GESTOR_FROTA'),
      (2, 'Motorista', 'motorista@exemplo.invalid', 'hash', 'MOTORISTA', 'MOTORISTA_FROTA');
    INSERT INTO viagens_frota (id) VALUES (1);
    INSERT INTO deslocamentos_svo (id) VALUES (1);
    INSERT INTO ordens_svo (id) VALUES (1);
  `);
}

async function executarValidacaoCheckpointsGps() {
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_gps_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
      await migration.up(trx);

      const falha = async (fn, code = '23514') => {
        await trx.raw('SAVEPOINT sp_gps');
        try {
          await assert.rejects(fn, { code });
        } finally {
          await trx.raw('ROLLBACK TO SAVEPOINT sp_gps');
        }
      };

      // 1. Rejeicoes de integridade (GPS sem coordenadas, DISPENSA sem autorizacao, vinculo cruzado)
      await falha(() =>
        trx('checkpoints_gps').insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'SAIDA', origem: 'GPS', autor_id: 2,
        })
      );
      await falha(() =>
        trx('checkpoints_gps').insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'SAIDA', origem: 'DISPENSA', motivo: 'Sem auth', autor_id: 2,
        })
      );
      await falha(() =>
        trx('checkpoints_gps').insert({
          operacao: 'SVO', deslocamento_svo_id: 1, etapa: 'CHEGADA', origem: 'EMERGENCIA', motivo: 'Sem ordem', autor_id: 2,
        })
      );

      // 2. Insercoes validas: autorizacao de dispensa + checkpoint GPS + ponto de percurso + lacuna
      const [{ id: authId }] = await trx('excecoes_gps_autorizacoes')
        .insert({
          operacao: 'ADMINISTRATIVA',
          viagem_frota_id: 1,
          etapa: 'FINAL',
          motorista_id: 2,
          evidencia: 'GPS',
          motivo: 'Area sem sinal de GPS',
          autorizado_por: 1,
          expira_em: trx.raw("CURRENT_TIMESTAMP + interval '2 hours'"),
        })
        .returning('id');

      await trx('checkpoints_gps').insert([
        {
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'SAIDA', origem: 'GPS',
          latitude: -10.9095, longitude: -37.0928, precisao_metros: 180, baixa_precisao: true,
          autor_id: 2, capturado_em: trx.fn.now(),
        },
        {
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'FINAL', origem: 'DISPENSA',
          motivo: 'Area sem sinal de GPS', autorizacao_excecao_id: authId, autor_id: 2,
        },
      ]);

      await trx('pontos_percurso_gps').insert([
        {
          operacao: 'SVO', deslocamento_svo_id: 1, tipo: 'PONTO',
          latitude: -10.91, longitude: -37.08, precisao_metros: 25, capturado_em: trx.fn.now(),
        },
        {
          operacao: 'SVO', deslocamento_svo_id: 1, tipo: 'LACUNA',
          capturado_em: trx.fn.now(),
          lacuna_inicio_em: trx.raw("CURRENT_TIMESTAMP - interval '5 minutes'"),
          lacuna_fim_em: trx.fn.now(),
          lacuna_motivo: 'Sem sinal na rodovia',
        },
      ]);
      relatorio.push('1. Checkpoints GPS/DISPENSA, excecoes autorizadas e pontos/lacunas de percurso: OK');

      // 3. Bloqueio de rollback com dados persistidos
      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);
      relatorio.push('2. Bloqueio de rollback com dados GPS persistidos: OK');
    });

    console.log('=== VALIDACAO POSTGRES CHECKPOINTS E PERCURSO GPS (SCRUM-287) CONCLUIDA COM SUCESSO ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoCheckpointsGps().catch((erro) => {
    console.error('Falha na validacao de checkpoints GPS:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoCheckpointsGps };
