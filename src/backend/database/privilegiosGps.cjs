module.exports = async function aplicarPrivilegiosGps(knex, role, schema = 'public') {
  const { rows: [usuario] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [role]);
  if (!usuario || !await knex.schema.withSchema(schema).hasTable('lotes_percurso_gps')) return;

  for (const tabela of ['checkpoints_gps', 'excecoes_gps_autorizacoes', 'pontos_percurso_gps', 'lotes_percurso_gps']) {
    await knex.raw('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ??.?? FROM ??', [schema, tabela, role]);
  }
  if (await knex.schema.withSchema(schema).hasTable('recibos_marcos_gps')) {
    for (const tabela of ['recibos_marcos_gps', 'politica_emergencia_gps', 'pedidos_dispensa_gps']) {
      await knex.raw('REVOKE ALL ON ??.?? FROM PUBLIC, ??', [schema, tabela, role]);
      await knex.raw('GRANT SELECT ON ??.?? TO ??', [schema, tabela, role]);
    }
    await knex.raw('GRANT INSERT ON ??.recibos_marcos_gps, ??.pedidos_dispensa_gps TO ??', [schema, schema, role]);
    await knex.raw('GRANT UPDATE (status, decidida_por, decidida_em, justificativa, autorizacao_id, expira_em, revogada_em, revogada_por, motivo_revogacao) ON ??.pedidos_dispensa_gps TO ??', [schema, role]);
    await knex.raw('GRANT USAGE ON SEQUENCE ??.pedidos_dispensa_gps_id_seq TO ??', [schema, role]);
    await knex.raw('GRANT UPDATE (decisao_revisao) ON ??.checkpoints_gps TO ??', [schema, role]);
  }

  if (await knex.schema.withSchema(schema).hasColumn('checkpoints_gps', 'preservacao_legal')) {
    await knex.raw('REVOKE UPDATE (preservacao_legal) ON ??.checkpoints_gps FROM PUBLIC, ??', [schema, role]);
    for (const view of ['retencao_fase3_checkpoints', 'retencao_fase3_externa']) {
      await knex.raw('REVOKE ALL ON ??.?? FROM PUBLIC, ??', [schema, view, role]);
      await knex.raw('GRANT SELECT ON ??.?? TO ??', [schema, view, role]);
    }
  }
  for (const view of ['retencao_fase3_intermediarios', 'retencao_fase3_historico', 'retencao_fase3_externa_inventario', 'retencao_fase3_externa_estado']) {
    const { rows: [relacao] } = await knex.raw('SELECT to_regclass(?) AS nome', [`${schema}.${view}`]);
    if (relacao.nome) await knex.raw('GRANT SELECT ON ??.?? TO ??', [schema, view, role]);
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
