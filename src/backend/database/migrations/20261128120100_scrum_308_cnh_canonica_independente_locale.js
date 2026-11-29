const { sqlCnhCanonica } = require('../cnh-canonica.cjs');

const INDICE = 'uq_motoristas_numero_cnh_canonico';
const ANTERIOR = "regexp_replace(numero_cnh, '[[:space:].-]', '', 'g')";

async function trocarIndice(knex, expressao) {
  // Impede inserções/edições entre a checagem e a criação. A transação do Knex mantém o índice
  // anterior se houver colisão ou se a criação falhar. A troca exige uma janela de manutenção.
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('LOCK TABLE motoristas IN ACCESS EXCLUSIVE MODE');
  const { rows: [{ grupos }] } = await knex.raw(
    'SELECT count(*)::int AS grupos FROM (SELECT 1 FROM motoristas GROUP BY ' +
      expressao + ' HAVING count(*) > 1) AS colisoes',
  );
  if (grupos > 0) {
    throw new Error('SCRUM-308: grupos de CNH equivalente: ' + grupos +
      '. Rode npm run db:inventariar-cnh e siga docs/scrum-308-cadastro-cnh.md.');
  }

  await knex.raw('DROP INDEX ' + INDICE);
  await knex.raw('CREATE UNIQUE INDEX ' + INDICE + ' ON motoristas ((' + expressao + '))');
}

exports.up = (knex) => trocarIndice(knex, sqlCnhCanonica());
exports.down = (knex) => trocarIndice(knex, ANTERIOR);
