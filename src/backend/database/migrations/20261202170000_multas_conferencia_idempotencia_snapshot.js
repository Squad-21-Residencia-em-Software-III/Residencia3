/** Protege reenvios e preserva a identificação canônica conferida. */
exports.up = async (knex) => {
  await knex.raw(String.raw`
    ALTER TABLE multas_conferencias
      ADD COLUMN chave_idempotencia uuid,
      ADD COLUMN hash_requisicao varchar(64),
      ADD COLUMN auto_conferido varchar(255),
      ADD COLUMN placa_conferida varchar(20),
      ADD COLUMN veiculo_conferido_id integer,
      ADD CONSTRAINT chk_conferencia_idempotencia CHECK ((chave_idempotencia IS NULL) = (hash_requisicao IS NULL)),
      ADD CONSTRAINT uq_conferencia_intencao UNIQUE (autor_id, chave_idempotencia);
    CREATE FUNCTION snapshot_identificacao_conferencia() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      SELECT id_infracao, placa_veiculo, veiculo_id
        INTO NEW.auto_conferido, NEW.placa_conferida, NEW.veiculo_conferido_id
        FROM multas WHERE id = NEW.multa_id AND versao_identificacao = NEW.versao_identificacao FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Identificação da multa alterada' USING ERRCODE = '23514'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER multas_conferencias_snapshot BEFORE INSERT ON multas_conferencias
      FOR EACH ROW EXECUTE FUNCTION snapshot_identificacao_conferencia();
    REVOKE ALL ON FUNCTION snapshot_identificacao_conferencia() FROM PUBLIC;
    CREATE OR REPLACE FUNCTION versionar_identificacao_multa()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN NEW.versao_identificacao := 1; RETURN NEW; END IF;
      IF btrim(NEW.orgao_autuador, E' \t\n\r\f\013') COLLATE "C" IS DISTINCT FROM btrim(OLD.orgao_autuador, E' \t\n\r\f\013') COLLATE "C"
         OR btrim(NEW.id_infracao, E' \t\n\r\f\013') COLLATE "C" IS DISTINCT FROM btrim(OLD.id_infracao, E' \t\n\r\f\013') COLLATE "C"
         OR btrim(NEW.placa_veiculo, E' \t\n\r\f\013') COLLATE "C" IS DISTINCT FROM btrim(OLD.placa_veiculo, E' \t\n\r\f\013') COLLATE "C"
         OR NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id
         OR NEW.data_infracao IS DISTINCT FROM OLD.data_infracao
         OR NEW.precisao_data_infracao IS DISTINCT FROM OLD.precisao_data_infracao THEN
        NEW.versao_identificacao := OLD.versao_identificacao + 1;
      ELSE NEW.versao_identificacao := OLD.versao_identificacao; END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION conferir_estado_conferencia_multa()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM multas WHERE id = NEW.multa_id
          AND versao_identificacao = NEW.versao_identificacao
          AND NULLIF(btrim(orgao_autuador, E' \t\n\r\f\013'), '') COLLATE "C"
            IS NOT DISTINCT FROM NEW.orgao_autuador_conferido COLLATE "C"
          AND CASE WHEN precisao_data_infracao = 'INSTANTE' THEN data_infracao <= NEW.consultado_em
                   ELSE (data_infracao AT TIME ZONE 'America/Sao_Paulo')::date <= (NEW.consultado_em AT TIME ZONE 'America/Sao_Paulo')::date END
      ) THEN RAISE EXCEPTION 'A conferência diverge da identificação ou do período da multa' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
  `);
};

exports.down = async (knex) => {
  await knex.raw(String.raw`
    LOCK TABLE multas_conferencias IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM multas_conferencias) THEN
        RAISE EXCEPTION 'Rollback bloqueado: preserva os recibos e a idempotência do histórico.';
      END IF;
    END $$;
    DROP TRIGGER multas_conferencias_snapshot ON multas_conferencias;
    DROP FUNCTION snapshot_identificacao_conferencia();
    ALTER TABLE multas_conferencias
      DROP CONSTRAINT uq_conferencia_intencao,
      DROP CONSTRAINT chk_conferencia_idempotencia,
      DROP COLUMN chave_idempotencia,
      DROP COLUMN hash_requisicao,
      DROP COLUMN auto_conferido,
      DROP COLUMN placa_conferida,
      DROP COLUMN veiculo_conferido_id;
    CREATE OR REPLACE FUNCTION versionar_identificacao_multa()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN NEW.versao_identificacao := 1; RETURN NEW; END IF;
      IF btrim(NEW.orgao_autuador, E' \t\n\r\f\013') COLLATE "C" IS DISTINCT FROM btrim(OLD.orgao_autuador, E' \t\n\r\f\013') COLLATE "C"
         OR btrim(NEW.id_infracao, E' \t\n\r\f\013') COLLATE "C" IS DISTINCT FROM btrim(OLD.id_infracao, E' \t\n\r\f\013') COLLATE "C"
         OR btrim(NEW.placa_veiculo, E' \t\n\r\f\013') COLLATE "C" IS DISTINCT FROM btrim(OLD.placa_veiculo, E' \t\n\r\f\013') COLLATE "C"
         OR NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id THEN
        NEW.versao_identificacao := OLD.versao_identificacao + 1;
      ELSE NEW.versao_identificacao := OLD.versao_identificacao; END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION conferir_estado_conferencia_multa()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM multas WHERE id = NEW.multa_id
          AND versao_identificacao = NEW.versao_identificacao
          AND NULLIF(btrim(orgao_autuador, E' \t\n\r\f\013'), '') COLLATE "C"
            IS NOT DISTINCT FROM NEW.orgao_autuador_conferido COLLATE "C"
          AND data_infracao <= NEW.consultado_em
      ) THEN RAISE EXCEPTION 'A conferência diverge da identificação ou do período da multa' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
  `);
};
