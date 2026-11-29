const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129050000_scrum_311_integridade_duplicidade_multas');

async function criarSchemaLegado(trx, schema) {
  await trx.raw('CREATE SCHEMA ??', [schema]);
  await trx.raw('SET LOCAL search_path TO ??', [schema]);

  await trx.raw(`
    CREATE TABLE multas (
      id SERIAL PRIMARY KEY,
      veiculo_id INTEGER NOT NULL,
      motorista_id INTEGER NULL,
      data_infracao TIMESTAMPTZ NOT NULL,
      valor DECIMAL(10, 2) NOT NULL,
      descricao TEXT NULL,
      pontos INTEGER NOT NULL DEFAULT 0,
      status_pagamento VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
      data_vencimento DATE NULL,
      id_infracao VARCHAR(255) NULL,
      orgao_autuador VARCHAR(255) NULL
    );

    INSERT INTO multas (veiculo_id, data_infracao, valor, pontos, id_infracao, orgao_autuador)
    VALUES
      (1, '2026-11-01T10:00:00Z', 195.23, 5, NULL, NULL),
      (1, '2026-11-02T10:00:00Z', 195.23, 5, NULL, NULL);
  `);
}

async function executarValidacaoMultasIntegridade() {
  if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_pr263') {
    throw new Error('Use um PostgreSQL descartável em 127.0.0.1/frotas_pr263');
  }
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_multas_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
      const legado = await trx('multas').select('id').orderBy('id');
      await trx('multas').whereIn('id', legado.map(({ id }) => id)).update({
        orgao_autuador: 'DETRAN-TESTE', id_infracao: ' 0001-A ',
      });
      const { rows: inventario } = await trx.raw(migration.consultaInventario);
      assert.deepEqual(inventario, [{
        orgao: 'DETRAN-TESTE', auto: '0001-A', multa_ids: legado.map(({ id }) => id),
      }]);
      await assert.rejects(trx.transaction((isolada) => migration.up(isolada)), /colisões de órgão e auto/);
      const { rows: [indice] } = await trx.raw('SELECT to_regclass(?) AS nome', [schema + '.uq_multas_orgao_id_infracao']);
      assert.equal(indice.nome, null);
      assert.deepEqual((await trx.raw(migration.consultaInventario)).rows, inventario);

      // Reconciliação sintética e explícita de um identificador errado.
      await trx('multas').where({ id: legado[1].id }).update({ id_infracao: '0001-B' });
      await migration.up(trx);
      assert.deepEqual(await trx('multas').select('id').orderBy('id'), legado);
      relatorio.push('Colisões inventariadas sem mutação, falha atômica e upgrade após reconciliação sintética: OK');

      // 1. Mesmo auto em orgaos distintos e preservacao de zeros a esquerda
      await trx('multas').insert([
        { veiculo_id: 1, data_infracao: '2026-11-10T10:00:00Z', valor: 130.16, pontos: 4, orgao_autuador: 'DETRAN-SE', id_infracao: '0012345' },
        { veiculo_id: 1, data_infracao: '2026-11-10T10:00:00Z', valor: 130.16, pontos: 4, orgao_autuador: 'SMTT', id_infracao: '0012345' },
      ]);
      const gravada = await trx('multas').where({ orgao_autuador: 'DETRAN-SE' }).first();
      assert.equal(gravada.id_infracao, '0012345');
      relatorio.push('1. Preservacao de legado sem auto, zeros a esquerda e mesmo auto em orgaos distintos: OK');

      // 2. Duplicidade forte (mesmo orgao + auto normalizados por trim) bloqueada com 23505
      await trx.raw('SAVEPOINT sp_dup');
      try {
        await assert.rejects(
          () =>
            trx('multas').insert({
              veiculo_id: 2, data_infracao: '2026-11-11T10:00:00Z', valor: 200.0, pontos: 5,
              orgao_autuador: ' DETRAN-SE ', id_infracao: ' 0012345 ',
            }),
          { code: '23505' }
        );
      } finally {
        await trx.raw('ROLLBACK TO SAVEPOINT sp_dup');
      }
      relatorio.push('2. Unicidade parcial normalizada bloqueando duplicidade forte (23505): OK');

      // 3. Rollback limpo do indice
      await migration.down(trx);
      relatorio.push('3. Rollback limpo do indice uq_multas_orgao_id_infracao: OK');
    });

    console.log('=== VALIDACAO POSTGRES INTEGRIDADE E DUPLICIDADE DE MULTAS (SCRUM-311) CONCLUIDA COM SUCESSO ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    try {
      await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    } finally {
      await db.destroy();
    }
  }
}

if (require.main === module) {
  executarValidacaoMultasIntegridade().catch((erro) => {
    console.error('Falha na validacao de multas:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoMultasIntegridade };
