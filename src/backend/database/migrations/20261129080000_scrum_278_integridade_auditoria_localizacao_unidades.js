async function validarRollback(knex) {
  await knex.raw('LOCK TABLE unidades, auditorias, auditorias_localizacao_unidade IN ACCESS EXCLUSIVE MODE');
  const { rows: [estado] } = await knex.raw(`
    SELECT EXISTS (SELECT 1 FROM auditorias_localizacao_unidade)
        OR EXISTS (SELECT 1 FROM unidades WHERE versao_localizacao > 1) AS bloqueado
  `);
  if (estado.bloqueado) {
    throw new Error('Rollback bloqueado: há histórico de localização de unidades. Utilize roll-forward.');
  }
}

exports.up = async (knex) => {
  const { rows: [{ nome }] } = await knex.raw('SELECT current_schema() AS nome');
  const schema = knex.raw('??', [nome]).toQuery();
  const searchPath = `SET search_path TO pg_catalog, ${schema}, pg_temp`;

  await knex.raw(`
    -- Guarda apenas a transação de criação dos pais de alterações de localização.
    ALTER TABLE auditorias ADD COLUMN localizacao_unidade_xid xid8;

    CREATE FUNCTION proteger_metadados_auditoria_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER ${searchPath} AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        NEW.localizacao_unidade_xid := NULL;
        IF NEW.modulo = 'UNIDADES' AND starts_with(NEW.acao, 'ATUALIZOU_LOCALIZACAO_UNIDADE ') THEN
          NEW.localizacao_unidade_xid := pg_current_xact_id();
          NEW.data_hora := clock_timestamp();
        END IF;
      ELSIF NEW.localizacao_unidade_xid IS DISTINCT FROM OLD.localizacao_unidade_xid
        OR (
          ROW(NEW.id, NEW.usuario_id, NEW.data_hora, NEW.modulo, NEW.acao)
            IS DISTINCT FROM ROW(OLD.id, OLD.usuario_id, OLD.data_hora, OLD.modulo, OLD.acao)
          AND (
            OLD.localizacao_unidade_xid IS NOT NULL
            OR EXISTS (
              SELECT 1 FROM auditorias_localizacao_unidade WHERE auditoria_id = OLD.id
            )
          )
        ) THEN
        RAISE EXCEPTION 'Os metadados da auditoria vinculada à localização são imutáveis.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_metadados_auditoria_localizacao_unidade
      BEFORE INSERT OR UPDATE ON auditorias
      FOR EACH ROW EXECUTE FUNCTION proteger_metadados_auditoria_localizacao_unidade();

    CREATE FUNCTION exigir_detalhe_auditoria_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql ${searchPath} AS $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM auditorias_localizacao_unidade WHERE auditoria_id = NEW.id) THEN
        RAISE EXCEPTION 'A auditoria de alteração de localização exige um detalhe na mesma transação.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END $$;

    CREATE CONSTRAINT TRIGGER trg_exigir_detalhe_auditoria_localizacao_unidade
      AFTER INSERT ON auditorias DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (NEW.localizacao_unidade_xid IS NOT NULL)
      EXECUTE FUNCTION exigir_detalhe_auditoria_localizacao_unidade();

    CREATE FUNCTION rejeitar_escrita_versao_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql ${searchPath} AS $$
    BEGIN
      IF TG_OP = 'UPDATE' OR NEW.versao_localizacao IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'A versão de localização da unidade é gerenciada exclusivamente pelo banco.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_rejeitar_escrita_versao_localizacao_unidade
      BEFORE INSERT OR UPDATE OF versao_localizacao ON unidades
      FOR EACH ROW EXECUTE FUNCTION rejeitar_escrita_versao_localizacao_unidade();

    -- Compara coordenadas como double precision, tal como as colunas e o cliente JS.
    CREATE FUNCTION estado_auditado_localizacao_unidade_confere(estado jsonb, unidade unidades)
    RETURNS boolean LANGUAGE sql ${searchPath} AS $$
      SELECT (estado - 'latitude' - 'longitude') = jsonb_build_object(
        'id', unidade.id, 'nome', unidade.nome, 'tipo', unidade.tipo,
        'endereco', unidade.endereco, 'versao', unidade.versao_localizacao
      )
      AND CASE jsonb_typeof(estado->'latitude')
        WHEN 'null' THEN unidade.latitude IS NULL
        WHEN 'number' THEN (estado->>'latitude')::double precision = unidade.latitude
        ELSE false
      END
      AND CASE jsonb_typeof(estado->'longitude')
        WHEN 'null' THEN unidade.longitude IS NULL
        WHEN 'number' THEN (estado->>'longitude')::double precision = unidade.longitude
        ELSE false
      END;
    $$;

    CREATE FUNCTION conferir_auditoria_localizacao_unidade()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER ${searchPath} AS $$
    BEGIN
      IF NEW.id IS DISTINCT FROM OLD.id OR NOT EXISTS (
        SELECT 1
          FROM auditorias_localizacao_unidade detalhe
          JOIN auditorias pai ON pai.id = detalhe.auditoria_id
         WHERE detalhe.unidade_id = NEW.id
           AND detalhe.versao_anterior = OLD.versao_localizacao
           AND detalhe.versao_nova = NEW.versao_localizacao
           AND estado_auditado_localizacao_unidade_confere(detalhe.estado_antes, OLD)
           AND estado_auditado_localizacao_unidade_confere(detalhe.estado_depois, NEW)
           AND pai.localizacao_unidade_xid = pg_current_xact_id()
           AND pai.usuario_id IS NOT NULL
           AND pai.modulo = 'UNIDADES'
           AND pai.acao = format(
             'ATUALIZOU_LOCALIZACAO_UNIDADE unidade=%s v%s->v%s',
             OLD.nome, OLD.versao_localizacao, NEW.versao_localizacao
           )
      ) THEN
        RAISE EXCEPTION 'A alteração de localização exige auditoria correspondente aos estados reais e à operação.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END $$;

    DROP TRIGGER trg_exigir_auditoria_localizacao_unidade ON unidades;
    CREATE CONSTRAINT TRIGGER trg_exigir_auditoria_localizacao_unidade
      AFTER UPDATE ON unidades DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (NEW.versao_localizacao IS DISTINCT FROM OLD.versao_localizacao)
      EXECUTE FUNCTION conferir_auditoria_localizacao_unidade();

    ALTER FUNCTION preparar_auditoria_localizacao_unidade() ${searchPath};

    REVOKE ALL ON FUNCTION
      proteger_metadados_auditoria_localizacao_unidade(),
      exigir_detalhe_auditoria_localizacao_unidade(),
      rejeitar_escrita_versao_localizacao_unidade(),
      estado_auditado_localizacao_unidade_confere(jsonb, unidades),
      conferir_auditoria_localizacao_unidade()
    FROM PUBLIC;
  `);
};

exports.down = async (knex) => {
  await validarRollback(knex);

  await knex.raw(`
    ALTER FUNCTION preparar_auditoria_localizacao_unidade() SET search_path FROM CURRENT;

    DROP TRIGGER trg_exigir_auditoria_localizacao_unidade ON unidades;
    CREATE CONSTRAINT TRIGGER trg_exigir_auditoria_localizacao_unidade
      AFTER UPDATE ON unidades DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION exigir_auditoria_localizacao_unidade();

    DROP FUNCTION conferir_auditoria_localizacao_unidade();
    DROP FUNCTION estado_auditado_localizacao_unidade_confere(jsonb, unidades);
    DROP TRIGGER trg_rejeitar_escrita_versao_localizacao_unidade ON unidades;
    DROP FUNCTION rejeitar_escrita_versao_localizacao_unidade();
    DROP TRIGGER trg_exigir_detalhe_auditoria_localizacao_unidade ON auditorias;
    DROP FUNCTION exigir_detalhe_auditoria_localizacao_unidade();
    DROP TRIGGER trg_proteger_metadados_auditoria_localizacao_unidade ON auditorias;
    DROP FUNCTION proteger_metadados_auditoria_localizacao_unidade();
    ALTER TABLE auditorias DROP COLUMN localizacao_unidade_xid;
  `);
};
