module.exports = async function aplicarPrivilegiosGps(knex, role, schema = 'public') {
  const { rows: [usuario] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [role]);
  if (!usuario || !await knex.schema.withSchema(schema).hasTable('lotes_percurso_gps')) return;

  for (const tabela of ['checkpoints_gps', 'excecoes_gps_autorizacoes', 'pontos_percurso_gps', 'lotes_percurso_gps']) {
    await knex.raw('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ??.?? FROM ??', [schema, tabela, role]);
  }
  await knex.raw(
    'GRANT UPDATE (revisao_pendente, revisado_em, revisado_por, justificativa_revisao) ON ??.checkpoints_gps TO ??',
    [schema, role],
  );
  await knex.raw(
    'GRANT UPDATE (revogada_em, revogada_por, motivo_revogacao) ON ??.excecoes_gps_autorizacoes TO ??',
    [schema, role],
  );
};
