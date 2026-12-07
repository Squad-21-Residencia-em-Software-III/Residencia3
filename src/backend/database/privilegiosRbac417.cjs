const TABELAS = ['perfis_acesso', 'permissoes', 'permissao_escopos', 'perfil_permissoes'];

async function aplicar(knex, schema, appUser) {
  if (!appUser) return;
  for (const tabela of TABELAS) {
    await knex.raw('REVOKE ALL ON TABLE ??.?? FROM PUBLIC', [schema, tabela]);
    await knex.raw('REVOKE ALL ON TABLE ??.?? FROM ??', [schema, tabela, appUser]);
    await knex.raw('GRANT SELECT ON TABLE ??.?? TO ??', [schema, tabela, appUser]);
  }

  await knex.raw('GRANT INSERT (nome, descricao) ON TABLE ??.perfis_acesso TO ??', [schema, appUser]);
  await knex.raw(
    'GRANT UPDATE (nome, descricao, estado, versao_permissoes, atualizado_em) ON TABLE ??.perfis_acesso TO ??',
    [schema, appUser],
  );
  await knex.raw('GRANT INSERT, DELETE ON TABLE ??.perfil_permissoes TO ??', [schema, appUser]);

  for (const sequencia of ['perfis_acesso_id_seq', 'permissoes_id_seq']) {
    await knex.raw('REVOKE ALL ON SEQUENCE ??.?? FROM PUBLIC', [schema, sequencia]);
    await knex.raw('REVOKE ALL ON SEQUENCE ??.?? FROM ??', [schema, sequencia, appUser]);
  }
  await knex.raw('GRANT USAGE ON SEQUENCE ??.perfis_acesso_id_seq TO ??', [schema, appUser]);

  const resultadoFn = await knex.raw(
    "SELECT to_regprocedure(format('%I.rbac_usuarios_com_capacidade(text,text,text[],integer[],text[],boolean)', ?::text)) AS fn",
    [schema],
  );
  if (resultadoFn?.rows?.[0]?.fn) {
    await knex.raw(
      'REVOKE ALL ON FUNCTION ??.rbac_usuarios_com_capacidade(text, text, text[], integer[], text[], boolean) FROM PUBLIC',
      [schema],
    );
    await knex.raw(
      'GRANT EXECUTE ON FUNCTION ??.rbac_usuarios_com_capacidade(text, text, text[], integer[], text[], boolean) TO ??',
      [schema, appUser],
    );
  }
}

async function reverter(knex, schema, appUser) {
  if (!appUser) return;
  await knex.raw('REVOKE INSERT (nome, descricao) ON TABLE ??.perfis_acesso FROM ??', [schema, appUser]);
  await knex.raw(
    'REVOKE UPDATE (nome, descricao, estado, versao_permissoes, atualizado_em) ON TABLE ??.perfis_acesso FROM ??',
    [schema, appUser],
  );
  await knex.raw('REVOKE INSERT, DELETE ON TABLE ??.perfil_permissoes FROM ??', [schema, appUser]);
  await knex.raw('REVOKE USAGE ON SEQUENCE ??.perfis_acesso_id_seq FROM ??', [schema, appUser]);
}

module.exports = { aplicar, reverter };