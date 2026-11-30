const ESPACOS = "E' \\t\\n\\r\\f\\013'";
const ORGAO = `btrim(m.orgao_autuador, ${ESPACOS}) COLLATE "C"`;
const AUTO = `btrim(m.id_infracao, ${ESPACOS}) COLLATE "C"`;
const PLACA_ORIGEM = `btrim(COALESCE(m.placa_veiculo, v.placa), ${ESPACOS}) COLLATE "C"`;
const ORGAO_IDX = `btrim(orgao_autuador, ${ESPACOS}) COLLATE "C"`;
const AUTO_IDX = `btrim(id_infracao, ${ESPACOS}) COLLATE "C"`;
const PLACA_IDX = `btrim(placa_veiculo, ${ESPACOS}) COLLATE "C"`;

const IDENTIFICACAO_COMPLETA_INVENTARIO = `(${ORGAO}) <> '' AND (${AUTO}) <> '' AND (${PLACA_ORIGEM}) <> ''`;
const IDENTIFICACAO_COMPLETA_INDICE = `(${ORGAO_IDX}) <> '' AND (${AUTO_IDX}) <> '' AND (${PLACA_IDX}) <> ''`;

exports.consultaInventario = `
  SELECT ${ORGAO} AS orgao,
         ${AUTO} AS auto,
         ${PLACA_ORIGEM} AS placa,
         array_agg(m.id ORDER BY m.id) AS multa_ids
    FROM multas m
    LEFT JOIN veiculos v ON v.id = m.veiculo_id
   WHERE ${IDENTIFICACAO_COMPLETA_INVENTARIO}
   GROUP BY 1, 2, 3
  HAVING count(*) > 1
   ORDER BY 1, 2, 3
`;

exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('LOCK TABLE multas IN SHARE ROW EXCLUSIVE MODE');

  await knex.raw(`
    ALTER TABLE multas
      ADD COLUMN IF NOT EXISTS placa_veiculo varchar(10) NULL;

    ALTER TABLE multas
      DROP CONSTRAINT IF EXISTS chk_multas_placa_veiculo,
      ADD CONSTRAINT chk_multas_placa_veiculo CHECK (
        placa_veiculo IS NULL OR length(btrim(placa_veiculo, ${ESPACOS})) > 0
      );

    UPDATE multas m
       SET placa_veiculo = btrim(v.placa, ${ESPACOS})
      FROM veiculos v
     WHERE v.id = m.veiculo_id
       AND m.placa_veiculo IS NULL;
  `);

  const { rows } = await knex.raw(`${exports.consultaInventario} LIMIT 1`);
  if (rows.length) {
    throw new Error(
      'SCRUM-311: colisões de órgão, auto e placa. Execute db:inventariar-multas e reconcilie o legado antes de repetir a migration.'
    );
  }

  await knex.raw(`
    DROP INDEX IF EXISTS uq_multas_orgao_id_infracao;

    CREATE UNIQUE INDEX uq_multas_orgao_id_infracao_placa
      ON multas ((${ORGAO_IDX}), (${AUTO_IDX}), (${PLACA_IDX}))
      WHERE ${IDENTIFICACAO_COMPLETA_INDICE};

    CREATE OR REPLACE FUNCTION preencher_placa_historica_multa()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      placa_atual varchar(10);
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.placa_veiculo IS NULL OR btrim(NEW.placa_veiculo, ${ESPACOS}) = '' THEN
          SELECT btrim(placa, ${ESPACOS}) INTO placa_atual FROM veiculos WHERE id = NEW.veiculo_id;
          NEW.placa_veiculo := placa_atual;
        ELSE
          NEW.placa_veiculo := btrim(NEW.placa_veiculo, ${ESPACOS});
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id THEN
        IF NEW.placa_veiculo IS NULL OR NEW.placa_veiculo IS NOT DISTINCT FROM OLD.placa_veiculo THEN
          SELECT btrim(placa, ${ESPACOS}) INTO placa_atual FROM veiculos WHERE id = NEW.veiculo_id;
          NEW.placa_veiculo := placa_atual;
        ELSE
          NEW.placa_veiculo := btrim(NEW.placa_veiculo, ${ESPACOS});
        END IF;
      ELSIF OLD.placa_veiculo IS NOT NULL THEN
        NEW.placa_veiculo := OLD.placa_veiculo;
      ELSIF NEW.placa_veiculo IS NULL OR btrim(NEW.placa_veiculo, ${ESPACOS}) = '' THEN
        SELECT btrim(placa, ${ESPACOS}) INTO placa_atual FROM veiculos WHERE id = NEW.veiculo_id;
        NEW.placa_veiculo := placa_atual;
      ELSE
        NEW.placa_veiculo := btrim(NEW.placa_veiculo, ${ESPACOS});
      END IF;

      RETURN NEW;
    END $$;

    DROP TRIGGER IF EXISTS trg_multas_placa_historica ON multas;
    CREATE TRIGGER trg_multas_placa_historica
      BEFORE INSERT OR UPDATE ON multas
      FOR EACH ROW EXECUTE FUNCTION preencher_placa_historica_multa();

    REVOKE ALL ON FUNCTION preencher_placa_historica_multa() FROM PUBLIC;
  `);
};

exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_multas_placa_historica ON multas;
    DROP FUNCTION IF EXISTS preencher_placa_historica_multa();
    DROP INDEX IF EXISTS uq_multas_orgao_id_infracao_placa;
    ALTER TABLE multas
      DROP CONSTRAINT IF EXISTS chk_multas_placa_veiculo,
      DROP COLUMN IF EXISTS placa_veiculo;
  `);
};
