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
      ADD COLUMN IF NOT EXISTS placa_veiculo varchar(10) NULL,
      ADD COLUMN IF NOT EXISTS placa_veiculo_origem varchar(20) NULL;

    ALTER TABLE multas
      DROP CONSTRAINT IF EXISTS chk_multas_placa_veiculo,
      DROP CONSTRAINT IF EXISTS chk_multas_placa_veiculo_origem,
      ADD CONSTRAINT chk_multas_placa_veiculo CHECK (
        placa_veiculo IS NULL OR length(btrim(placa_veiculo, ${ESPACOS})) > 0
      ),
      ADD CONSTRAINT chk_multas_placa_veiculo_origem CHECK (
        (placa_veiculo IS NULL AND placa_veiculo_origem IS NULL)
        OR (
          placa_veiculo IS NOT NULL
          AND placa_veiculo_origem IN ('CADASTRO', 'TROCA_VEICULO', 'BACKFILL_LEGADO')
        )
      );

    -- Fotografia do cadastro no momento da migração (não comprova placa na data da infração).
    UPDATE multas m
       SET placa_veiculo = btrim(v.placa, ${ESPACOS}),
           placa_veiculo_origem = 'BACKFILL_LEGADO'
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
        SELECT btrim(placa, ${ESPACOS}) INTO placa_atual
          FROM veiculos
         WHERE id = NEW.veiculo_id
         FOR SHARE;
        IF NOT FOUND THEN
          RETURN NEW;
        END IF;
        IF NEW.placa_veiculo IS NOT NULL
           AND (btrim(NEW.placa_veiculo, ${ESPACOS}) COLLATE "C") IS DISTINCT FROM (placa_atual COLLATE "C") THEN
          RAISE EXCEPTION 'A placa informada na multa diverge da placa cadastral do veículo autorizado.' USING ERRCODE = '23514';
        END IF;
        IF NEW.placa_veiculo_origem IS NOT NULL AND NEW.placa_veiculo_origem <> 'CADASTRO' THEN
          RAISE EXCEPTION 'Origem da placa histórica inválida no cadastro da multa.' USING ERRCODE = '23514';
        END IF;
        NEW.placa_veiculo := placa_atual;
        NEW.placa_veiculo_origem := 'CADASTRO';
        RETURN NEW;
      END IF;

      IF NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id THEN
        SELECT btrim(placa, ${ESPACOS}) INTO placa_atual
          FROM veiculos
         WHERE id = NEW.veiculo_id
         FOR SHARE;
        IF NOT FOUND THEN
          RETURN NEW;
        END IF;
        IF NEW.placa_veiculo IS NOT NULL
           AND NEW.placa_veiculo IS DISTINCT FROM OLD.placa_veiculo
           AND (btrim(NEW.placa_veiculo, ${ESPACOS}) COLLATE "C") IS DISTINCT FROM (placa_atual COLLATE "C") THEN
          RAISE EXCEPTION 'A placa informada na multa diverge da placa cadastral do veículo autorizado.' USING ERRCODE = '23514';
        END IF;
        IF NEW.placa_veiculo_origem IS NOT NULL
           AND NEW.placa_veiculo_origem IS DISTINCT FROM OLD.placa_veiculo_origem
           AND NEW.placa_veiculo_origem <> 'TROCA_VEICULO' THEN
          RAISE EXCEPTION 'Origem da placa histórica inválida na troca de veículo.' USING ERRCODE = '23514';
        END IF;
        NEW.placa_veiculo := placa_atual;
        NEW.placa_veiculo_origem := 'TROCA_VEICULO';
        RETURN NEW;
      END IF;

      IF OLD.placa_veiculo IS NOT NULL THEN
        IF NEW.placa_veiculo IS DISTINCT FROM OLD.placa_veiculo
           OR NEW.placa_veiculo_origem IS DISTINCT FROM OLD.placa_veiculo_origem THEN
          RAISE EXCEPTION 'A placa histórica da multa não pode ser alterada sem troca de veículo.' USING ERRCODE = '23514';
        END IF;
        NEW.placa_veiculo := OLD.placa_veiculo;
        NEW.placa_veiculo_origem := OLD.placa_veiculo_origem;
        RETURN NEW;
      END IF;

      -- Registro legado sem placa histórica preenchida: não aceita placa arbitrária.
      IF NEW.placa_veiculo IS NOT NULL THEN
        SELECT btrim(placa, ${ESPACOS}) INTO placa_atual
          FROM veiculos
         WHERE id = NEW.veiculo_id
         FOR SHARE;
        IF NOT FOUND THEN
          RETURN NEW;
        END IF;
        IF (btrim(NEW.placa_veiculo, ${ESPACOS}) COLLATE "C") IS DISTINCT FROM (placa_atual COLLATE "C") THEN
          RAISE EXCEPTION 'A placa informada na multa diverge da placa cadastral do veículo autorizado.' USING ERRCODE = '23514';
        END IF;
        NEW.placa_veiculo := placa_atual;
        NEW.placa_veiculo_origem := COALESCE(NEW.placa_veiculo_origem, 'BACKFILL_LEGADO');
      ELSIF NEW.placa_veiculo_origem IS NOT NULL THEN
        RAISE EXCEPTION 'Origem da placa histórica exige placa preenchida.' USING ERRCODE = '23514';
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
  await knex.raw('LOCK TABLE multas IN ACCESS EXCLUSIVE MODE');

  const { rows: [historico] } = await knex.raw(`
    SELECT EXISTS (
      SELECT 1 FROM multas WHERE placa_veiculo IS NOT NULL
    ) AS possui_dados
  `);
  if (historico.possui_dados) {
    throw new Error(
      'SCRUM-311: rollback bloqueado porque existem multas com placa histórica persistida. Utilize roll-forward ou reverta apenas o código mantendo a coluna e o índice.'
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_multas_placa_historica ON multas;
    DROP FUNCTION IF EXISTS preencher_placa_historica_multa();
    DROP INDEX IF EXISTS uq_multas_orgao_id_infracao_placa;
    ALTER TABLE multas
      DROP CONSTRAINT IF EXISTS chk_multas_placa_veiculo_origem,
      DROP CONSTRAINT IF EXISTS chk_multas_placa_veiculo,
      DROP COLUMN IF EXISTS placa_veiculo_origem,
      DROP COLUMN IF EXISTS placa_veiculo;
  `);
};
