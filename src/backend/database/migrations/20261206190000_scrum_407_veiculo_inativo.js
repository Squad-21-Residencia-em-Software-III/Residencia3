// SCRUM-407: o código já trata veículo INATIVO (abastecimento, manutenção, roteiro SVO), mas o CHECK
// de veiculos.status não aceitava o valor. Só amplia a lista; nenhum dado existente muda.

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE veiculos DROP CONSTRAINT IF EXISTS chk_veiculos_status;
    ALTER TABLE veiculos
    ADD CONSTRAINT chk_veiculos_status
    CHECK (status IN ('DISPONIVEL', 'EM_USO', 'MANUTENCAO', 'RESERVADO', 'INATIVO'));
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  // Não apaga nem altera dado real: com veículo inativo, a reversão é recusada.
  const { rows } = await knex.raw(`SELECT count(*)::int AS n FROM veiculos WHERE status = 'INATIVO'`);
  if (rows[0].n > 0) {
    throw new Error(`Há ${rows[0].n} veículo(s) INATIVO(s). Reative-os antes de reverter esta migration.`);
  }
  await knex.raw(`
    ALTER TABLE veiculos DROP CONSTRAINT IF EXISTS chk_veiculos_status;
    ALTER TABLE veiculos
    ADD CONSTRAINT chk_veiculos_status
    CHECK (status IN ('DISPONIVEL', 'EM_USO', 'MANUTENCAO', 'RESERVADO'));
  `);
};
