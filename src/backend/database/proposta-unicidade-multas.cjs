const migrationDefinitiva = require('./migrations/20261130150000_scrum_311_unicidade_multas_placa.js');

const ESPACOS = "E' \\t\\n\\r\\f\\013'";
const ORGAO = `btrim(m.orgao_autuador, ${ESPACOS}) COLLATE "C"`;
const AUTO = `btrim(m.id_infracao, ${ESPACOS}) COLLATE "C"`;
const PLACA_LEGADO = `btrim(v.placa, ${ESPACOS}) COLLATE "C"`;

/**
 * Consulta de inventário compatível com bancos antes da migration definitiva
 * (quando multas.placa_veiculo ainda não existe).
 */
exports.consultaInventarioPreMigration = `
  SELECT ${ORGAO} AS orgao,
         ${AUTO} AS auto,
         ${PLACA_LEGADO} AS placa,
         array_agg(m.id ORDER BY m.id) AS multa_ids
    FROM multas m
    LEFT JOIN veiculos v ON v.id = m.veiculo_id
   WHERE (${ORGAO}) <> '' AND (${AUTO}) <> '' AND (${PLACA_LEGADO}) <> ''
   GROUP BY 1, 2, 3
  HAVING count(*) > 1
   ORDER BY 1, 2, 3
`;

exports.consultaInventario = migrationDefinitiva.consultaInventario;
exports.up = migrationDefinitiva.up;
exports.down = migrationDefinitiva.down;
