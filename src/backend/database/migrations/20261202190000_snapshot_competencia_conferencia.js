/** Congela a competência do veículo no instante da conferência sem retropreencher registros. */
exports.up = async (knex) => {
  await knex.raw(String.raw`
    ALTER TABLE multas_conferencias ADD COLUMN tipo_frota_conferido varchar(20);
    CREATE OR REPLACE FUNCTION snapshot_identificacao_conferencia() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      SELECT m.id_infracao, m.placa_veiculo, m.veiculo_id, v.tipo_frota
        INTO NEW.auto_conferido, NEW.placa_conferida, NEW.veiculo_conferido_id, NEW.tipo_frota_conferido
        FROM multas m JOIN veiculos v ON v.id = m.veiculo_id
       WHERE m.id = NEW.multa_id AND m.versao_identificacao = NEW.versao_identificacao
       FOR SHARE OF m, v;
      IF NOT FOUND THEN RAISE EXCEPTION 'Identificação da multa alterada' USING ERRCODE = '23514'; END IF;
      RETURN NEW;
    END $$;
  `);
};

exports.down = async (knex) => {
  await knex.raw(String.raw`
    LOCK TABLE multas_conferencias IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM multas_conferencias WHERE tipo_frota_conferido IS NOT NULL) THEN
        RAISE EXCEPTION 'Rollback bloqueado: preserva a competência histórica das conferências.';
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION snapshot_identificacao_conferencia() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      SELECT id_infracao, placa_veiculo, veiculo_id
        INTO NEW.auto_conferido, NEW.placa_conferida, NEW.veiculo_conferido_id
        FROM multas WHERE id = NEW.multa_id AND versao_identificacao = NEW.versao_identificacao FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Identificação da multa alterada' USING ERRCODE = '23514'; END IF;
      RETURN NEW;
    END $$;
    ALTER TABLE multas_conferencias DROP COLUMN tipo_frota_conferido;
  `);
};
