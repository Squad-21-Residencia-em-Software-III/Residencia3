const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const {
  consultaInventario,
  consultaInventarioPreMigration,
} = require('../database/proposta-unicidade-multas.cjs');

async function inventariar() {
  const db = knex(criarConfigKnex({ ...process.env, DB_ROLE: 'app' }));
  try {
    const temColunaPlaca = await db.schema.hasColumn('multas', 'placa_veiculo');
    const consulta = temColunaPlaca ? consultaInventario : consultaInventarioPreMigration;
    const { rows } = await db.transaction(
      (trx) => trx.raw(consulta),
      { readOnly: true }
    );
    console.log(JSON.stringify(rows, null, 2));
  } finally {
    await db.destroy();
  }
}

inventariar().catch((erro) => {
  console.error('Falha no inventário de multas.', erro.code ?? '');
  process.exitCode = 1;
});
