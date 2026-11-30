exports.up = async (knex) => {
  await knex.raw('LOCK TABLE unidades IN ACCESS EXCLUSIVE MODE');

  await knex.raw(`
    ALTER TABLE unidades
      ADD COLUMN versao_localizacao integer NOT NULL DEFAULT 1;

    ALTER TABLE unidades
      ADD CONSTRAINT chk_unidades_versao_localizacao CHECK (versao_localizacao >= 1);

    CREATE FUNCTION proteger_versao_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.versao_localizacao IS DISTINCT FROM OLD.versao_localizacao THEN
        RAISE EXCEPTION 'A versão de localização da unidade é gerenciada exclusivamente pelo banco.' USING ERRCODE = '23514';
      END IF;
      IF ROW(NEW.endereco, NEW.latitude, NEW.longitude) IS DISTINCT FROM ROW(OLD.endereco, OLD.latitude, OLD.longitude) THEN
        NEW.versao_localizacao := OLD.versao_localizacao + 1;
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_unidades_versao_localizacao
      BEFORE UPDATE ON unidades
      FOR EACH ROW EXECUTE FUNCTION proteger_versao_localizacao_unidade();

    CREATE TABLE auditorias_localizacao_unidade (
      id serial PRIMARY KEY,
      auditoria_id integer NOT NULL UNIQUE REFERENCES auditorias(id) ON DELETE RESTRICT,
      unidade_id integer NOT NULL REFERENCES unidades(id) ON DELETE RESTRICT,
      versao_anterior integer NOT NULL CHECK (versao_anterior >= 1),
      versao_nova integer NOT NULL CHECK (versao_nova = versao_anterior + 1),
      estado_antes jsonb NOT NULL CHECK (jsonb_typeof(estado_antes) = 'object'),
      estado_depois jsonb NOT NULL CHECK (jsonb_typeof(estado_depois) = 'object'),
      criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT uq_auditorias_loc_unidade_versao UNIQUE (unidade_id, versao_nova)
    );

    CREATE INDEX idx_auditorias_loc_unidade_consulta
      ON auditorias_localizacao_unidade (unidade_id, criado_em DESC, id DESC);

    CREATE FUNCTION preparar_auditoria_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      versao_atual integer;
    BEGIN
      SELECT versao_localizacao INTO versao_atual
        FROM unidades
       WHERE id = NEW.unidade_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Unidade da auditoria de localização não encontrada.' USING ERRCODE = '23503';
      END IF;
      IF NEW.versao_nova <> versao_atual OR NEW.versao_anterior <> versao_atual - 1 THEN
        RAISE EXCEPTION 'A auditoria deve corresponder à versão vigente de localização da unidade.' USING ERRCODE = '23514';
      END IF;
      NEW.criado_em := clock_timestamp();
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_preparar_auditoria_localizacao_unidade
      BEFORE INSERT ON auditorias_localizacao_unidade
      FOR EACH ROW EXECUTE FUNCTION preparar_auditoria_localizacao_unidade();

    CREATE FUNCTION proteger_auditoria_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      RAISE EXCEPTION 'Registros de auditoria de localização de unidade são imutáveis.' USING ERRCODE = '23514';
    END $$;

    CREATE TRIGGER trg_proteger_auditoria_localizacao_unidade
      BEFORE UPDATE OR DELETE OR TRUNCATE ON auditorias_localizacao_unidade
      FOR EACH STATEMENT EXECUTE FUNCTION proteger_auditoria_localizacao_unidade();

    CREATE FUNCTION exigir_auditoria_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF ROW(NEW.endereco, NEW.latitude, NEW.longitude) IS NOT DISTINCT FROM ROW(OLD.endereco, OLD.latitude, OLD.longitude) THEN
        RETURN NULL;
      END IF;
      IF NOT EXISTS (
        SELECT 1
          FROM auditorias_localizacao_unidade
         WHERE unidade_id = NEW.id
           AND versao_nova = NEW.versao_localizacao
      ) THEN
        RAISE EXCEPTION 'Toda alteração de localização de unidade exige registro correspondente em auditorias_localizacao_unidade.' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END $$;

    CREATE CONSTRAINT TRIGGER trg_exigir_auditoria_localizacao_unidade
      AFTER UPDATE ON unidades
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION exigir_auditoria_localizacao_unidade();

    REVOKE ALL ON FUNCTION
      proteger_versao_localizacao_unidade(),
      preparar_auditoria_localizacao_unidade(),
      proteger_auditoria_localizacao_unidade(),
      exigir_auditoria_localizacao_unidade()
      FROM PUBLIC;
  `);

  const schema = (await knex.raw('SELECT current_schema() AS nome')).rows[0].nome;
  await knex.raw(
    'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ??.auditorias_localizacao_unidade FROM PUBLIC',
    [schema]
  );

  const appUser = process.env.POSTGRES_APP_USER;
  if (appUser) {
    const { rows: [role] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [appUser]);
    if (role) {
      await knex.raw(
        'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ??.auditorias_localizacao_unidade FROM ??',
        [schema, appUser]
      );
      await knex.raw(
        'GRANT SELECT, INSERT ON TABLE ??.auditorias_localizacao_unidade TO ??',
        [schema, appUser]
      );
      await knex.raw(
        'GRANT USAGE, SELECT ON SEQUENCE ??.auditorias_localizacao_unidade_id_seq TO ??',
        [schema, appUser]
      );
    }
  }
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE unidades, auditorias_localizacao_unidade IN ACCESS EXCLUSIVE MODE');

  const { rows: [ocupada] } = await knex.raw(`
    SELECT
      EXISTS (SELECT 1 FROM auditorias_localizacao_unidade)
      OR EXISTS (SELECT 1 FROM unidades WHERE versao_localizacao > 1) AS bloqueado
  `);

  if (ocupada.bloqueado) {
    throw new Error(
      'Rollback bloqueado: existem versões ou auditorias de localização de unidades persistidas. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_exigir_auditoria_localizacao_unidade ON unidades;
    DROP FUNCTION IF EXISTS exigir_auditoria_localizacao_unidade();
    DROP TRIGGER IF EXISTS trg_proteger_auditoria_localizacao_unidade ON auditorias_localizacao_unidade;
    DROP FUNCTION IF EXISTS proteger_auditoria_localizacao_unidade();
    DROP TRIGGER IF EXISTS trg_preparar_auditoria_localizacao_unidade ON auditorias_localizacao_unidade;
    DROP FUNCTION IF EXISTS preparar_auditoria_localizacao_unidade();
    DROP TABLE IF EXISTS auditorias_localizacao_unidade;
    DROP TRIGGER IF EXISTS trg_unidades_versao_localizacao ON unidades;
    DROP FUNCTION IF EXISTS proteger_versao_localizacao_unidade();
    ALTER TABLE unidades
      DROP CONSTRAINT IF EXISTS chk_unidades_versao_localizacao,
      DROP COLUMN IF EXISTS versao_localizacao;
  `);
};
