const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129020000_scrum_280_paradas_versoes_roteiro_adm');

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

    CREATE TABLE solicitacoes_viagem (
      id SERIAL PRIMARY KEY,
      solicitante_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      origem VARCHAR(255) NOT NULL,
      destino VARCHAR(255) NOT NULL,
      finalidade TEXT NOT NULL,
      data_saida_desejada TIMESTAMPTZ NOT NULL DEFAULT now(),
      status VARCHAR(30) NOT NULL DEFAULT 'PENDENTE'
    );

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES (1, 'Gestor', 'gestor@exemplo.invalid', 'hash', 'GESTOR_FROTA', 'GESTOR_FROTA');

    INSERT INTO solicitacoes_viagem (id, solicitante_id, origem, destino, finalidade)
    VALUES (1, 1, 'HEMOSE', 'LACEN', 'Transporte legado');
  `);
}

async function executarValidacaoParadasRoteiroAdm() {
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_paradas_adm_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
      await migration.up(trx);

      const legado = await trx('solicitacoes_viagem').where({ id: 1 }).first();
      assert.equal(legado.retornar_origem, false);
      assert.equal(legado.versao_roteiro, 1);
      relatorio.push('1. Defaults seguros em solicitacoes_viagem (retornar_origem=false, versao_roteiro=1): OK');

      const falha = async (fn, code = '23514') => {
        await trx.raw('SAVEPOINT sp_parada');
        try {
          await assert.rejects(fn, { code });
        } finally {
          await trx.raw('ROLLBACK TO SAVEPOINT sp_parada');
        }
      };

      // Ordem fora do limite 1..8 (Q13) e coordenada incompleta
      await falha(() =>
        trx('solicitacoes_viagem_paradas').insert({
          solicitacao_id: 1, ordem: 9, endereco: 'Parada 9',
        })
      );
      await falha(() =>
        trx('solicitacoes_viagem_paradas').insert({
          solicitacao_id: 1, ordem: 1, endereco: 'Parada sem lng', latitude: -10.9, longitude: null,
        })
      );

      // Insercao valida de 2 paradas + reordenacao DEFERRABLE na mesma transacao (1 <-> 2)
      const [{ id: p1 }] = await trx('solicitacoes_viagem_paradas')
        .insert({
          solicitacao_id: 1, ordem: 1, endereco: 'Hospital Urgencia', latitude: -10.91, longitude: -37.06,
        })
        .returning('id');
      const [{ id: p2 }] = await trx('solicitacoes_viagem_paradas')
        .insert({
          solicitacao_id: 1, ordem: 2, endereco: 'Clinica Central', latitude: -10.92, longitude: -37.05,
        })
        .returning('id');

      await trx('solicitacoes_viagem_paradas').where({ id: p1 }).update({ ordem: 2 });
      await trx('solicitacoes_viagem_paradas').where({ id: p2 }).update({ ordem: 1 });

      // NAO_REALIZADA exige justificativa_decisao
      await falha(() =>
        trx('solicitacoes_viagem_paradas')
          .where({ id: p2 })
          .update({ estado: 'NAO_REALIZADA', decidido_em: trx.fn.now(), decidido_por: 1 })
      );

      // Decisao + protecao total por trigger (Q17), inclusive contra reversao para PENDENTE
      await trx('solicitacoes_viagem_paradas')
        .where({ id: p1 })
        .update({ estado: 'REALIZADA', decidido_em: trx.fn.now(), decidido_por: 1 });

      await falha(() =>
        trx('solicitacoes_viagem_paradas').where({ id: p1 }).update({ ordem: 3 })
      );
      await falha(() =>
        trx('solicitacoes_viagem_paradas').where({ id: p1 }).update({ endereco: 'Outro local' })
      );
      await falha(() =>
        trx('solicitacoes_viagem_paradas')
          .where({ id: p1 })
          .update({ estado: 'PENDENTE', decidido_em: null, decidido_por: null, justificativa_decisao: null })
      );
      await falha(() =>
        trx('solicitacoes_viagem_paradas').where({ id: p1 }).del()
      );
      const paradaId = p1;
      relatorio.push('2. Limite de 8 paradas, reordenacao DEFERRABLE, justificativa em NAO_REALIZADA e imutabilidade de parada decidida: OK');

      // Versao de roteiro + unicidade + rollback bloqueado com dados
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: 1,
        versao: 2,
        justificativa: 'Inclusao de parada intermediaria autorizada',
        autor_id: 1,
        retornar_origem: true,
        snapshot_paradas: JSON.stringify([{ id: paradaId, ordem: 1, endereco: 'Hospital Urgencia' }]),
      });

      await falha(
        () =>
          trx('solicitacoes_viagem_roteiro_versoes').insert({
            solicitacao_id: 1,
            versao: 2,
            justificativa: 'Duplicada',
            autor_id: 1,
            retornar_origem: true,
            snapshot_paradas: JSON.stringify([]),
          }),
        '23505'
      );

      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);
      relatorio.push('3. Historico de versoes de roteiro, unicidade e bloqueio de rollback com dados: OK');
    });

    console.log('=== VALIDACAO POSTGRES PARADAS E VERSOES ROTEIRO ADM (SCRUM-280) CONCLUIDA COM SUCESSO ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoParadasRoteiroAdm().catch((erro) => {
    console.error('Falha na validacao de paradas e versoes de roteiro:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoParadasRoteiroAdm };
