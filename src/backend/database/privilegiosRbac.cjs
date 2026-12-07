const TABELAS = ['perfis_acesso', 'permissoes', 'permissao_escopos', 'perfil_permissoes'];

module.exports = async function aplicarPrivilegiosRbac(knex, schema, appUser) {
  for (const tabela of TABELAS) {
    await knex.raw('REVOKE ALL ON TABLE ??.?? FROM PUBLIC', [schema, tabela]);
    if (appUser) {
      await knex.raw('REVOKE ALL ON TABLE ??.?? FROM ??', [schema, tabela, appUser]);
      await knex.raw('GRANT SELECT ON TABLE ??.?? TO ??', [schema, tabela, appUser]);
    }
  }
  for (const sequencia of ['perfis_acesso_id_seq', 'permissoes_id_seq']) {
    await knex.raw('REVOKE ALL ON SEQUENCE ??.?? FROM PUBLIC', [schema, sequencia]);
    if (appUser) await knex.raw('REVOKE ALL ON SEQUENCE ??.?? FROM ??', [schema, sequencia, appUser]);
  }
};
