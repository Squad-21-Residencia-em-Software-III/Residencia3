exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.createTable('limites_portal_svo', (table) => {
    table.bigInteger('expira_em').notNullable();
    table.string('escopo', 96).notNullable();
    table.integer('total').notNullable();
    table.check('total > 0');
    table.primary(['expira_em', 'escopo']);
  });
  await knex.raw(`
    CREATE INDEX IF NOT EXISTS idx_svo_dados_externos_duplicidade
      ON solicitacoes_svo_dados_externos (documento_falecido, data_hora_ocorrencia)
      WHERE documento_falecido IS NOT NULL
        AND anonimizado_em IS NULL
        AND expurgado_em IS NULL
  `);
  const appUser = process.env.POSTGRES_APP_USER;
  await knex.raw('REVOKE ALL ON TABLE limites_portal_svo FROM PUBLIC');
  if (appUser) {
    const { rows } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [appUser]);
    if (rows.length > 0) {
      await knex.raw('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE limites_portal_svo TO ??', [appUser]);
    }
  }
};

exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('DROP INDEX IF EXISTS idx_svo_dados_externos_duplicidade');
  await knex.schema.dropTableIfExists('limites_portal_svo');
};
