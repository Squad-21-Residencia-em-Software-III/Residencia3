const tabelas = [
  'solicitacoes_viagem',
  'solicitacoes_viagem_roteiro_versoes',
  'deslocamentos_svo_roteiros',
];

exports.up = async (knex) => {
  for (const tabela of tabelas) {
    await knex.schema.alterTable(tabela, (table) => {
      table.integer('duracao_estimada_segundos');
    });
  }
};

exports.down = async (knex) => {
  for (const tabela of tabelas) {
    await knex.schema.alterTable(tabela, (table) => {
      table.dropColumn('duracao_estimada_segundos');
    });
  }
};
