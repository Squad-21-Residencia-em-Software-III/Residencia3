const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const { consultaInventario } = require('../database/migrations/20261129050000_scrum_311_integridade_duplicidade_multas');

async function inventariar() {
  const db = knex(criarConfigKnex({ ...process.env, DB_ROLE: 'app' }));
  try {
    const { rows } = await db.transaction(
      (trx) => trx.raw(consultaInventario),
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
