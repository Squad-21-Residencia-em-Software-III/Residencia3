const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');

const ESPACOS = "E' \\t\\n\\r\\f\\013'";

/**
 * Inventário por órgão autuador para levantar os canais oficiais relevantes à frota.
 * Somente leitura e agregado: não devolve auto, placa, motorista, referência nem observação.
 */
const consultaInventarioOrgaos = `
  WITH base AS (
    SELECT COALESCE(NULLIF(btrim(m.orgao_autuador, ${ESPACOS}), ''), '(sem órgão informado)') AS orgao,
           v.tipo_frota,
           m.status_pagamento,
           m.data_vencimento,
           m.id
      FROM multas m
      JOIN veiculos v ON v.id = m.veiculo_id
  ), orgaos AS (
    SELECT orgao FROM base
    UNION
    SELECT COALESCE(NULLIF(btrim(orgao_autuador_conferido, ${ESPACOS}), ''), '(sem órgão informado)') FROM multas_conferencias
  )
  SELECT o.orgao,
         count(b.id)::int AS multas,
         count(*) FILTER (WHERE b.tipo_frota = 'ADMINISTRATIVA')::int AS frota_administrativa,
         count(*) FILTER (WHERE b.tipo_frota = 'SVO')::int AS frota_svo,
         count(*) FILTER (WHERE b.status_pagamento = 'PENDENTE')::int AS pendentes,
         count(*) FILTER (WHERE b.status_pagamento = 'PENDENTE' AND b.data_vencimento IS NULL)::int AS pendentes_sem_vencimento,
         count(*) FILTER (WHERE EXISTS (SELECT 1 FROM multas_conferencias c WHERE c.multa_id = b.id))::int AS com_conferencia,
         (SELECT max(c.consultado_em) FROM multas_conferencias c WHERE COALESCE(NULLIF(btrim(c.orgao_autuador_conferido, ${ESPACOS}), ''), '(sem órgão informado)') = o.orgao) AS ultima_consulta,
         COALESCE((
           SELECT jsonb_object_agg(r.chave, r.total)
             FROM (
               SELECT c.fonte || ':' || c.resultado AS chave, count(*)::int AS total
                 FROM multas_conferencias c
                WHERE COALESCE(NULLIF(btrim(c.orgao_autuador_conferido, ${ESPACOS}), ''), '(sem órgão informado)') = o.orgao
                GROUP BY 1
             ) r
         ), '{}'::jsonb) AS conferencias_por_fonte_e_resultado
    FROM orgaos o LEFT JOIN base b ON b.orgao = o.orgao
   GROUP BY o.orgao
   ORDER BY multas DESC, o.orgao
`;

async function inventariar() {
  const db = knex(criarConfigKnex({ ...process.env, DB_ROLE: 'app' }));
  try {
    const { rows } = await db.transaction((trx) => trx.raw(consultaInventarioOrgaos), { readOnly: true });
    console.log(JSON.stringify(rows, null, 2));
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  inventariar().catch((erro) => {
    console.error('Falha no inventário de órgãos das multas.', erro.code ?? '');
    process.exitCode = 1;
  });
}

module.exports = { consultaInventarioOrgaos };
