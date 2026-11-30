const ESPACOS = "E' \\t\\n\\r\\f\\013'";
const ORGAO = `btrim(orgao_autuador, ${ESPACOS}) COLLATE "C"`;
const AUTO = `btrim(id_infracao, ${ESPACOS}) COLLATE "C"`;
const IDENTIFICACAO_COMPLETA = `(${ORGAO}) <> '' AND (${AUTO}) <> ''`;

exports.consultaInventario = `
  SELECT ${ORGAO} AS orgao, ${AUTO} AS auto, array_agg(id ORDER BY id) AS multa_ids
    FROM multas
   WHERE ${IDENTIFICACAO_COMPLETA}
   GROUP BY 1, 2
  HAVING count(*) > 1
   ORDER BY 1, 2
`;

exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('LOCK TABLE multas IN SHARE MODE');

  const { rows } = await knex.raw(`${exports.consultaInventario} LIMIT 1`);
  if (rows.length) {
    throw new Error(
      'SCRUM-311: colisões de órgão e auto. Execute db:inventariar-multas e reconcilie o legado antes de repetir a migration.'
    );
  }

  await knex.raw(`
    CREATE UNIQUE INDEX uq_multas_orgao_id_infracao
      ON multas ((${ORGAO}), (${AUTO}))
      WHERE ${IDENTIFICACAO_COMPLETA}
  `);
};

exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('DROP INDEX IF EXISTS uq_multas_orgao_id_infracao');
};
