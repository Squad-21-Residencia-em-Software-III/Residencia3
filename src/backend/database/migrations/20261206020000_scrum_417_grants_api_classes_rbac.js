const privilegios = require('../privilegiosRbac417.cjs');

exports.up = async (knex) => {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  await privilegios.aplicar(knex, schema, process.env.POSTGRES_APP_USER);
};

exports.down = async (knex) => {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  await privilegios.reverter(knex, schema, process.env.POSTGRES_APP_USER);
};
