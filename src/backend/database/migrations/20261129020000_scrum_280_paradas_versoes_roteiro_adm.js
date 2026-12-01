const SOLICITACOES_VIAGEM = 'solicitacoes_viagem';
const PARADAS = 'solicitacoes_viagem_paradas';
const VERSOES = 'solicitacoes_viagem_roteiro_versoes';
const VINCULOS = 'solicitacoes_viagem_roteiro_paradas';
const USOS = 'viagens_frota_roteiro_usos';

exports.up = async (knex) => {
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [SOLICITACOES_VIAGEM]);

  await knex.raw(`
    ALTER TABLE solicitacoes_viagem
      ADD COLUMN retornar_origem boolean NOT NULL DEFAULT false,
      ADD COLUMN versao_roteiro integer NULL;

    ALTER TABLE solicitacoes_viagem
      ADD CONSTRAINT chk_solicitacoes_viagem_versao_roteiro CHECK (versao_roteiro >= 1);

    CREATE TABLE solicitacoes_viagem_paradas (
      id serial PRIMARY KEY,
      solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id) ON DELETE RESTRICT,
      ordem integer NULL,
      endereco varchar(255) NOT NULL,
      latitude double precision NULL,
      longitude double precision NULL,
      estado varchar(20) NOT NULL DEFAULT 'PENDENTE',
      decidido_em timestamptz NULL,
      decidido_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      justificativa_decisao varchar(500) NULL,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      atualizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (solicitacao_id, id),
      CONSTRAINT uq_solicitacoes_viagem_paradas_ordem UNIQUE (solicitacao_id, ordem) DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT chk_solicitacoes_viagem_paradas_ordem CHECK (ordem >= 1 AND ordem <= 8),
      CONSTRAINT chk_solicitacoes_viagem_paradas_endereco CHECK (length(btrim(endereco)) >= 1),
      CONSTRAINT chk_solicitacoes_viagem_paradas_coordenadas CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (
          latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude >= -90 AND latitude <= 90
          AND longitude >= -180 AND longitude <= 180
        )
      ),
      CONSTRAINT chk_solicitacoes_viagem_paradas_estado CHECK (
        estado IN ('PENDENTE', 'REALIZADA', 'NAO_REALIZADA')
      ),
      CONSTRAINT chk_solicitacoes_viagem_paradas_decisao CHECK (
        (ordem IS NOT NULL OR estado = 'PENDENTE') AND (
        (estado = 'PENDENTE' AND decidido_em IS NULL AND decidido_por IS NULL AND justificativa_decisao IS NULL)
        OR (estado = 'REALIZADA' AND decidido_em IS NOT NULL AND decidido_por IS NOT NULL)
        OR (estado = 'NAO_REALIZADA' AND decidido_em IS NOT NULL AND decidido_por IS NOT NULL
          AND justificativa_decisao IS NOT NULL AND length(btrim(justificativa_decisao)) >= 1)
        )
      ),
      CONSTRAINT chk_solicitacoes_viagem_paradas_datas CHECK (atualizado_em >= criado_em)
    );

    CREATE FUNCTION proteger_parada_decidida_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM solicitacoes_viagem WHERE id = NEW.solicitacao_id FOR UPDATE;
        RETURN NEW;
      END IF;

      PERFORM 1 FROM solicitacoes_viagem WHERE id = OLD.solicitacao_id FOR UPDATE;
      IF TG_OP = 'DELETE' THEN
        IF OLD.estado <> 'PENDENTE' THEN
          RAISE EXCEPTION 'Parada decidida não pode ser removida do roteiro.' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;

      IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.solicitacao_id IS DISTINCT FROM OLD.solicitacao_id
        OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
        RAISE EXCEPTION 'Identidade da parada é imutável.' USING ERRCODE = '23514';
      END IF;

      IF OLD.estado <> 'PENDENTE' AND (
        NEW.ordem IS DISTINCT FROM OLD.ordem
        OR NEW.endereco IS DISTINCT FROM OLD.endereco
        OR NEW.latitude IS DISTINCT FROM OLD.latitude
        OR NEW.longitude IS DISTINCT FROM OLD.longitude
        OR NEW.estado IS DISTINCT FROM OLD.estado
        OR NEW.decidido_em IS DISTINCT FROM OLD.decidido_em
        OR NEW.decidido_por IS DISTINCT FROM OLD.decidido_por
        OR NEW.justificativa_decisao IS DISTINCT FROM OLD.justificativa_decisao
      ) THEN
        RAISE EXCEPTION 'Parada decidida deve preservar estado, decisão, posição e local registrados.' USING ERRCODE = '23514';
      END IF;

      NEW.atualizado_em := GREATEST(OLD.atualizado_em, clock_timestamp());
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_parada_decidida_adm
      BEFORE INSERT OR UPDATE OR DELETE ON solicitacoes_viagem_paradas
      FOR EACH ROW EXECUTE FUNCTION proteger_parada_decidida_adm();

    REVOKE ALL ON FUNCTION proteger_parada_decidida_adm() FROM PUBLIC;

    ALTER TABLE viagens_frota
      ADD CONSTRAINT uq_viagem_frota_solicitacao_roteiro UNIQUE (id, solicitacao_id);

    CREATE TABLE solicitacoes_viagem_roteiro_versoes (
      id serial PRIMARY KEY,
      solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id) ON DELETE RESTRICT,
      versao integer NOT NULL,
      justificativa varchar(500) NOT NULL,
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      retornar_origem boolean NOT NULL DEFAULT false,
      origem varchar(255) NOT NULL,
      origem_lat double precision NULL,
      origem_lng double precision NULL,
      destino varchar(255) NOT NULL,
      destino_lat double precision NULL,
      destino_lng double precision NULL,
      distancia_estimada_metros integer NULL,
      metodo_calculo_distancia varchar(24) NULL,
      geometria_roteiro text NULL,
      viagem_frota_id integer NULL,
      snapshot_paradas jsonb NOT NULL,
      FOREIGN KEY (viagem_frota_id, solicitacao_id) REFERENCES viagens_frota (id, solicitacao_id),
      CHECK (length(btrim(origem)) >= 1 AND length(btrim(destino)) >= 1),
      CHECK ((origem_lat IS NULL AND origem_lng IS NULL) OR
        (origem_lat BETWEEN -90 AND 90 AND origem_lng BETWEEN -180 AND 180) IS TRUE),
      CHECK ((destino_lat IS NULL AND destino_lng IS NULL) OR
        (destino_lat BETWEEN -90 AND 90 AND destino_lng BETWEEN -180 AND 180) IS TRUE),
      CHECK ((CASE metodo_calculo_distancia
        WHEN 'OSRM' THEN distancia_estimada_metros >= 0 AND (
          geometria_roteiro IS NULL OR (
            length(geometria_roteiro) BETWEEN 4 AND 262144 AND geometria_roteiro COLLATE "C" ~ '^[?-~]+$'
          )
        )
        WHEN 'HAVERSINE_APROXIMADO' THEN distancia_estimada_metros >= 0 AND geometria_roteiro IS NULL
        WHEN 'INDISPONIVEL' THEN distancia_estimada_metros IS NULL AND geometria_roteiro IS NULL
        ELSE metodo_calculo_distancia IS NULL AND distancia_estimada_metros IS NULL AND geometria_roteiro IS NULL
      END) IS TRUE),
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_solicitacoes_viagem_roteiro_versoes UNIQUE (solicitacao_id, versao),
      CONSTRAINT chk_solicitacoes_viagem_roteiro_versao CHECK (versao >= 1),
      CONSTRAINT chk_solicitacoes_viagem_roteiro_justificativa CHECK (length(btrim(justificativa)) >= 1),
      CONSTRAINT chk_solicitacoes_viagem_roteiro_snapshot CHECK (jsonb_typeof(snapshot_paradas) = 'array')
    );

    CREATE TABLE solicitacoes_viagem_roteiro_paradas (
      solicitacao_id integer NOT NULL,
      versao integer NOT NULL,
      parada_id integer NOT NULL,
      PRIMARY KEY (solicitacao_id, versao, parada_id),
      FOREIGN KEY (solicitacao_id, versao) REFERENCES solicitacoes_viagem_roteiro_versoes (solicitacao_id, versao),
      FOREIGN KEY (solicitacao_id, parada_id) REFERENCES solicitacoes_viagem_paradas (solicitacao_id, id)
    );

    ALTER TABLE solicitacoes_viagem
      ADD CONSTRAINT fk_solicitacoes_viagem_roteiro_vigente
        FOREIGN KEY (id, versao_roteiro) REFERENCES solicitacoes_viagem_roteiro_versoes (solicitacao_id, versao);

    ALTER TABLE viagens_frota
      ADD COLUMN versao_roteiro_aprovada integer NULL,
      ADD COLUMN versao_roteiro_inicio integer NULL,
      ADD CONSTRAINT fk_viagem_frota_roteiro_aprovado FOREIGN KEY (solicitacao_id, versao_roteiro_aprovada)
        REFERENCES solicitacoes_viagem_roteiro_versoes (solicitacao_id, versao),
      ADD CONSTRAINT fk_viagem_frota_roteiro_inicio FOREIGN KEY (solicitacao_id, versao_roteiro_inicio)
        REFERENCES solicitacoes_viagem_roteiro_versoes (solicitacao_id, versao),
      ADD CHECK (solicitacao_id IS NOT NULL OR (versao_roteiro_aprovada IS NULL AND versao_roteiro_inicio IS NULL));

    CREATE TABLE viagens_frota_roteiro_usos (
      viagem_frota_id integer NOT NULL,
      solicitacao_id integer NOT NULL,
      versao integer NOT NULL,
      criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (viagem_frota_id, solicitacao_id, versao),
      FOREIGN KEY (viagem_frota_id, solicitacao_id) REFERENCES viagens_frota (id, solicitacao_id),
      FOREIGN KEY (solicitacao_id, versao) REFERENCES solicitacoes_viagem_roteiro_versoes (solicitacao_id, versao)
    );

    CREATE FUNCTION preparar_versao_roteiro_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      atual integer;
    BEGIN
      SELECT versao_roteiro INTO atual FROM solicitacoes_viagem WHERE id = NEW.solicitacao_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Solicitação do roteiro não encontrada.' USING ERRCODE = '23503';
      END IF;
      IF NEW.versao <> COALESCE(atual, 0) + 1 THEN
        RAISE EXCEPTION 'Versão do roteiro administrativo em conflito.' USING ERRCODE = 'P0001';
      END IF;

      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.ordem), '[]'::jsonb) INTO NEW.snapshot_paradas
        FROM solicitacoes_viagem_paradas p WHERE p.solicitacao_id = NEW.solicitacao_id AND p.ordem IS NOT NULL;

      IF NEW.distancia_estimada_metros IS NOT NULL AND (
        NEW.origem_lat IS NULL OR NEW.destino_lat IS NULL OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(NEW.snapshot_paradas) AS p WHERE p->>'latitude' IS NULL
        )
      ) THEN
        RAISE EXCEPTION 'Distância completa exige coordenadas em todos os pontos.' USING ERRCODE = '23514';
      END IF;
      IF NEW.viagem_frota_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM viagens_frota
          WHERE id = NEW.viagem_frota_id AND solicitacao_id = NEW.solicitacao_id
            AND status = 'EM_ANDAMENTO'
          FOR UPDATE
      ) THEN
        RAISE EXCEPTION 'A revisão em execução exige a viagem ativa correspondente.' USING ERRCODE = '23514';
      END IF;
      NEW.criado_em := clock_timestamp();
      RETURN NEW;
    END $$;

    CREATE FUNCTION publicar_versao_roteiro_adm()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_TABLE_NAME = 'viagens_frota' THEN
        INSERT INTO viagens_frota_roteiro_usos (viagem_frota_id, solicitacao_id, versao)
          VALUES (NEW.id, NEW.solicitacao_id, NEW.versao_roteiro_inicio);
        RETURN NULL;
      END IF;
      INSERT INTO solicitacoes_viagem_roteiro_paradas (solicitacao_id, versao, parada_id)
        SELECT NEW.solicitacao_id, NEW.versao, (p->>'id')::integer
          FROM jsonb_array_elements(NEW.snapshot_paradas) AS p;

      UPDATE solicitacoes_viagem SET versao_roteiro = NEW.versao, retornar_origem = NEW.retornar_origem
        WHERE id = NEW.solicitacao_id;
      IF NEW.viagem_frota_id IS NOT NULL THEN
        INSERT INTO viagens_frota_roteiro_usos (viagem_frota_id, solicitacao_id, versao)
          VALUES (NEW.viagem_frota_id, NEW.solicitacao_id, NEW.versao);
      END IF;
      RETURN NULL;
    END $$;

    CREATE FUNCTION proteger_historico_roteiro_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' AND TG_TABLE_NAME = 'viagens_frota_roteiro_usos' THEN
        IF EXISTS (
          SELECT 1 FROM viagens_frota f
          JOIN solicitacoes_viagem_roteiro_versoes v ON v.solicitacao_id = f.solicitacao_id
          WHERE f.id = NEW.viagem_frota_id AND f.solicitacao_id = NEW.solicitacao_id AND v.versao = NEW.versao
            AND (f.versao_roteiro_inicio = v.versao OR v.viagem_frota_id = f.id)
        ) THEN
          RETURN NEW;
        END IF;
      ELSIF TG_OP = 'INSERT' THEN
        IF EXISTS (
          SELECT 1 FROM solicitacoes_viagem_roteiro_versoes
            WHERE solicitacao_id = NEW.solicitacao_id AND versao = NEW.versao
              AND snapshot_paradas @> jsonb_build_array(jsonb_build_object('id', NEW.parada_id))
        ) THEN
          RETURN NEW;
        END IF;
      END IF;
      RAISE EXCEPTION 'Histórico de roteiro administrativo é imutável.' USING ERRCODE = '23514';
    END $$;

    CREATE FUNCTION proteger_referencias_roteiro_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_TABLE_NAME = 'viagens_frota' THEN
        IF TG_OP = 'INSERT' THEN
          IF NEW.versao_roteiro_inicio IS NOT NULL THEN
            RAISE EXCEPTION 'Roteiro de início é definido na execução.' USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END IF;
        IF OLD.versao_roteiro_inicio IS NULL AND NEW.versao_roteiro_inicio IS NOT NULL AND (
          NEW.status <> 'EM_ANDAMENTO' OR NOT EXISTS (
            SELECT 1 FROM solicitacoes_viagem WHERE id = NEW.solicitacao_id AND versao_roteiro = NEW.versao_roteiro_inicio
          )
        ) THEN
          RAISE EXCEPTION 'Use o roteiro vigente no início da viagem.' USING ERRCODE = '23514';
        END IF;
        IF (OLD.versao_roteiro_aprovada IS NOT NULL AND NEW.versao_roteiro_aprovada IS DISTINCT FROM OLD.versao_roteiro_aprovada)
          OR (OLD.versao_roteiro_inicio IS NOT NULL AND NEW.versao_roteiro_inicio IS DISTINCT FROM OLD.versao_roteiro_inicio)
          OR ((OLD.versao_roteiro_aprovada IS NOT NULL OR OLD.versao_roteiro_inicio IS NOT NULL)
            AND NEW.solicitacao_id IS DISTINCT FROM OLD.solicitacao_id) THEN
          RAISE EXCEPTION 'Referência histórica de roteiro da viagem é imutável.' USING ERRCODE = '23514';
        END IF;
      ELSIF TG_OP = 'INSERT' THEN
        IF NEW.versao_roteiro IS NOT NULL OR NEW.retornar_origem THEN
          RAISE EXCEPTION 'O roteiro inicial é criado por publicação de versão.' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.versao_roteiro IS DISTINCT FROM OLD.versao_roteiro OR NEW.retornar_origem <> OLD.retornar_origem THEN
        IF NEW.versao_roteiro IS DISTINCT FROM COALESCE(OLD.versao_roteiro, 0) + 1 OR NOT EXISTS (
          SELECT 1 FROM solicitacoes_viagem_roteiro_versoes
            WHERE solicitacao_id = NEW.id AND versao = NEW.versao_roteiro AND retornar_origem = NEW.retornar_origem
        ) THEN
          RAISE EXCEPTION 'Roteiro vigente deve corresponder à versão publicada.' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    CREATE FUNCTION conferir_paradas_roteiro_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      solicitacao integer := COALESCE(NEW.solicitacao_id, OLD.solicitacao_id);
      vigentes jsonb;
      publicadas jsonb;
    BEGIN
      SELECT COALESCE(jsonb_agg(jsonb_build_array(p.id, p.ordem, p.endereco, p.latitude, p.longitude) ORDER BY p.ordem), '[]')
        INTO vigentes FROM solicitacoes_viagem_paradas p WHERE p.solicitacao_id = solicitacao AND p.ordem IS NOT NULL;
      SELECT COALESCE(jsonb_agg(jsonb_build_array(
        p->'id', p->'ordem', p->'endereco', p->'latitude', p->'longitude'
      ) ORDER BY (p->>'ordem')::integer), '[]') INTO publicadas
        FROM solicitacoes_viagem s
        JOIN solicitacoes_viagem_roteiro_versoes v ON v.solicitacao_id = s.id AND v.versao = s.versao_roteiro
        CROSS JOIN LATERAL jsonb_array_elements(v.snapshot_paradas) AS p
        WHERE s.id = solicitacao;
      IF vigentes <> publicadas THEN
        RAISE EXCEPTION 'As paradas vigentes devem corresponder ao snapshot publicado.' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END $$;

    CREATE TRIGGER trg_preparar_versao_roteiro_adm BEFORE INSERT ON solicitacoes_viagem_roteiro_versoes
      FOR EACH ROW EXECUTE FUNCTION preparar_versao_roteiro_adm();
    CREATE TRIGGER trg_publicar_versao_roteiro_adm AFTER INSERT ON solicitacoes_viagem_roteiro_versoes
      FOR EACH ROW EXECUTE FUNCTION publicar_versao_roteiro_adm();
    CREATE TRIGGER trg_proteger_historico_roteiro_adm BEFORE UPDATE OR DELETE OR TRUNCATE ON solicitacoes_viagem_roteiro_versoes
      FOR EACH STATEMENT EXECUTE FUNCTION proteger_historico_roteiro_adm();
    CREATE TRIGGER trg_conferir_vinculo_roteiro_adm BEFORE INSERT ON solicitacoes_viagem_roteiro_paradas
      FOR EACH ROW EXECUTE FUNCTION proteger_historico_roteiro_adm();
    CREATE TRIGGER trg_proteger_vinculos_roteiro_adm BEFORE UPDATE OR DELETE OR TRUNCATE ON solicitacoes_viagem_roteiro_paradas
      FOR EACH STATEMENT EXECUTE FUNCTION proteger_historico_roteiro_adm();
    CREATE TRIGGER trg_proteger_roteiro_vigente BEFORE INSERT OR UPDATE ON solicitacoes_viagem
      FOR EACH ROW EXECUTE FUNCTION proteger_referencias_roteiro_adm();
    CREATE TRIGGER trg_proteger_roteiro_viagem BEFORE INSERT OR UPDATE ON viagens_frota
      FOR EACH ROW EXECUTE FUNCTION proteger_referencias_roteiro_adm();
    CREATE TRIGGER trg_registrar_inicio_roteiro AFTER UPDATE OF versao_roteiro_inicio ON viagens_frota
      FOR EACH ROW WHEN (OLD.versao_roteiro_inicio IS NULL AND NEW.versao_roteiro_inicio IS NOT NULL)
      EXECUTE FUNCTION publicar_versao_roteiro_adm();
    CREATE TRIGGER trg_conferir_uso_roteiro_adm BEFORE INSERT ON viagens_frota_roteiro_usos
      FOR EACH ROW EXECUTE FUNCTION proteger_historico_roteiro_adm();
    CREATE TRIGGER trg_proteger_usos_roteiro_adm BEFORE UPDATE OR DELETE OR TRUNCATE ON viagens_frota_roteiro_usos
      FOR EACH STATEMENT EXECUTE FUNCTION proteger_historico_roteiro_adm();
    CREATE CONSTRAINT TRIGGER trg_conferir_paradas_roteiro_adm
      AFTER INSERT OR UPDATE OR DELETE ON solicitacoes_viagem_paradas DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION conferir_paradas_roteiro_adm();

    REVOKE ALL ON FUNCTION preparar_versao_roteiro_adm(), publicar_versao_roteiro_adm(),
      proteger_historico_roteiro_adm(), proteger_referencias_roteiro_adm(), conferir_paradas_roteiro_adm() FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON solicitacoes_viagem_roteiro_paradas, viagens_frota_roteiro_usos FROM PUBLIC;
    REVOKE UPDATE, DELETE, TRUNCATE ON solicitacoes_viagem_roteiro_versoes FROM PUBLIC;
  `);

  // pg_temp explícito e por último evita shadowing de tabelas na função SECURITY DEFINER.
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  await knex.raw('ALTER FUNCTION ??.publicar_versao_roteiro_adm() SET search_path TO ??, pg_temp', [schema, schema]);

  const appUser = process.env.POSTGRES_APP_USER;
  if (appUser && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(appUser)) {
    const { rows: [role] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [appUser]);
    if (role) {
      await knex.raw('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ?? FROM ??', [VERSOES, appUser]);
      await knex.raw('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE ??, ?? FROM ??', [VINCULOS, USOS, appUser]);
    }
  }
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ??, ??, ??, ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    SOLICITACOES_VIAGEM, 'viagens_frota', PARADAS, VERSOES, VINCULOS, USOS,
  ]);

  const temParadas = await knex(PARADAS).first('id');
  const temVersoes = await knex(VERSOES).first('id');
  if (temParadas || temVersoes) {
    throw new Error(
      'Rollback bloqueado: existem paradas ou versões de roteiro administrativo persistidas. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    DROP TRIGGER trg_proteger_roteiro_vigente ON solicitacoes_viagem;
    DROP TRIGGER trg_proteger_roteiro_viagem ON viagens_frota;
    DROP TRIGGER trg_registrar_inicio_roteiro ON viagens_frota;
    DROP TABLE IF EXISTS viagens_frota_roteiro_usos;
    ALTER TABLE solicitacoes_viagem DROP CONSTRAINT fk_solicitacoes_viagem_roteiro_vigente;
    ALTER TABLE viagens_frota
      DROP COLUMN versao_roteiro_aprovada,
      DROP COLUMN versao_roteiro_inicio;
    DROP TABLE IF EXISTS solicitacoes_viagem_roteiro_paradas;
    DROP TABLE IF EXISTS solicitacoes_viagem_roteiro_versoes;
    DROP TABLE IF EXISTS solicitacoes_viagem_paradas;
    ALTER TABLE viagens_frota DROP CONSTRAINT uq_viagem_frota_solicitacao_roteiro;
    DROP FUNCTION preparar_versao_roteiro_adm(), publicar_versao_roteiro_adm(),
      proteger_historico_roteiro_adm(), proteger_referencias_roteiro_adm(),
      conferir_paradas_roteiro_adm(), proteger_parada_decidida_adm();

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_versao_roteiro,
      DROP COLUMN IF EXISTS versao_roteiro,
      DROP COLUMN IF EXISTS retornar_origem;
  `);
};
