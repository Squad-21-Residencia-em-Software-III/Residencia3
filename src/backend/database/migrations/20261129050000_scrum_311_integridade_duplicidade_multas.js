exports.up = async (knex) => {
  await knex.raw('LOCK TABLE multas IN ACCESS EXCLUSIVE MODE');

  // Inventaria duplicatas fortes existentes antes de criar a unicidade parcial (nunca descarta nem funde legado)
  const { rows: duplicatas } = await knex.raw(`
    SELECT upper(btrim(orgao_autuador)) AS orgao,
           upper(btrim(id_infracao)) AS auto,
           count(*) AS total
      FROM multas
     WHERE orgao_autuador IS NOT NULL AND length(btrim(orgao_autuador)) > 0
       AND id_infracao IS NOT NULL AND length(btrim(id_infracao)) > 0
     GROUP BY upper(btrim(orgao_autuador)), upper(btrim(id_infracao))
    HAVING count(*) > 1
     LIMIT 5
  `);

  if (duplicatas.length > 0) {
    throw new Error(
      'SCRUM-311: existem multas duplicadas com mesmo órgão autuador e número de auto. Reconcilie o legado antes de aplicar a unicidade.'
    );
  }

  await knex.raw(`
    CREATE UNIQUE INDEX uq_multas_orgao_id_infracao
      ON multas (upper(btrim(orgao_autuador)), upper(btrim(id_infracao)))
      WHERE orgao_autuador IS NOT NULL AND length(btrim(orgao_autuador)) > 0
        AND id_infracao IS NOT NULL AND length(btrim(id_infracao)) > 0;
  `);
};

exports.down = async (knex) => {
  await knex.raw('DROP INDEX IF EXISTS uq_multas_orgao_id_infracao');
};
