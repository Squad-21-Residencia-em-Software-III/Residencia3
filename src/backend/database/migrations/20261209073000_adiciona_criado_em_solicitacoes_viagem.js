/**
 * Adiciona a coluna `criado_em` em `solicitacoes_viagem` para expor a data/hora de criação
 * na tela de solicitações, preservando o padrão temporal do banco (`TIMESTAMPTZ`).
 *
 * - Registros legados permanecem com `criado_em = NULL` (sem inventar data retroativa).
 * - Novos registros recebem automaticamente `DEFAULT CURRENT_TIMESTAMP`.
 */

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE solicitacoes_viagem
      ADD COLUMN IF NOT EXISTS criado_em TIMESTAMPTZ NULL;

    ALTER TABLE solicitacoes_viagem
      ALTER COLUMN criado_em SET DEFAULT CURRENT_TIMESTAMP;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_criado_em_finito,
      ADD CONSTRAINT chk_solicitacoes_viagem_criado_em_finito
        CHECK (criado_em IS NULL OR isfinite(criado_em));

    CREATE INDEX IF NOT EXISTS idx_solicitacoes_viagem_criado_em
      ON solicitacoes_viagem (criado_em DESC, id DESC)
      WHERE criado_em IS NOT NULL;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(`
    DROP INDEX IF EXISTS idx_solicitacoes_viagem_criado_em;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_criado_em_finito,
      DROP COLUMN IF EXISTS criado_em;
  `);
};
