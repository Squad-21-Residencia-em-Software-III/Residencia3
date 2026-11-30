const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const { provisionarRetencaoFase3, provisionarDiario } = require('../database/privilegiosRetencaoFase3.cjs');

async function executar() {
  const login = process.env.POSTGRES_RETENCAO_FASE3_USER;
  if (!login) throw new Error('Login dedicado obrigatório');
  const db = knex({
    ...criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }),
    log: { warn: () => {}, error: () => {}, debug: () => {}, deprecate: () => {} },
  });
  try {
    await db.transaction(async (trx) => {
      await provisionarRetencaoFase3(trx, login);
      if (process.env.POSTGRES_RETENCAO_DIARIO_USER) await provisionarDiario(trx, process.env.POSTGRES_RETENCAO_DIARIO_USER);
    });
  } finally {
    await db.destroy();
  }
}

executar().catch(() => {
  console.error('Falha no provisionamento da rotina de retenção.');
  process.exitCode = 1;
});
