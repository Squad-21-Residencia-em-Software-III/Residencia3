const ROTEIROS = 'deslocamentos_svo_roteiros';
const ETAPAS = 'deslocamentos_svo_roteiro_etapas';
const CORRECOES = 'deslocamentos_svo_solicitacoes_correcao';

exports.up = async (knex) => {
  await knex.raw(`
    CREATE TABLE deslocamentos_svo_roteiros (
      deslocamento_id integer PRIMARY KEY REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      versao integer NOT NULL DEFAULT 1,
      origem_endereco varchar(255) NOT NULL,
      origem_lat double precision NULL,
      origem_lng double precision NULL,
      destino_final_endereco varchar(255) NOT NULL,
      destino_final_lat double precision NULL,
      destino_final_lng double precision NULL,
      distancia_estimada_metros integer NULL,
      atualizado_por integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      atualizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_deslocamentos_svo_roteiros_versao CHECK (versao >= 1),
      CONSTRAINT chk_deslocamentos_svo_roteiros_origem CHECK (length(btrim(origem_endereco)) >= 1),
      CONSTRAINT chk_deslocamentos_svo_roteiros_destino CHECK (length(btrim(destino_final_endereco)) >= 1),
      CONSTRAINT chk_deslocamentos_svo_roteiros_origem_coord CHECK (
        (origem_lat IS NULL AND origem_lng IS NULL)
        OR (origem_lat IS NOT NULL AND origem_lng IS NOT NULL
          AND origem_lat >= -90 AND origem_lat <= 90
          AND origem_lng >= -180 AND origem_lng <= 180)
      ),
      CONSTRAINT chk_deslocamentos_svo_roteiros_destino_coord CHECK (
        (destino_final_lat IS NULL AND destino_final_lng IS NULL)
        OR (destino_final_lat IS NOT NULL AND destino_final_lng IS NOT NULL
          AND destino_final_lat >= -90 AND destino_final_lat <= 90
          AND destino_final_lng >= -180 AND destino_final_lng <= 180)
      ),
      CONSTRAINT chk_deslocamentos_svo_roteiros_distancia CHECK (
        distancia_estimada_metros IS NULL OR distancia_estimada_metros >= 0
      )
    );

    CREATE TABLE deslocamentos_svo_roteiro_etapas (
      id serial PRIMARY KEY,
      deslocamento_id integer NOT NULL REFERENCES deslocamentos_svo_roteiros(deslocamento_id) ON DELETE RESTRICT,
      ordem_id integer NOT NULL REFERENCES ordens_svo(id) ON DELETE RESTRICT,
      tipo varchar(20) NOT NULL,
      sequencia integer NOT NULL,
      endereco varchar(255) NOT NULL,
      latitude double precision NULL,
      longitude double precision NULL,
      realizada_em timestamptz NULL,
      realizada_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      atualizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_deslocamentos_svo_etapas_seq UNIQUE (deslocamento_id, sequencia),
      CONSTRAINT uq_deslocamentos_svo_etapas_ordem_tipo UNIQUE (deslocamento_id, ordem_id, tipo),
      CONSTRAINT chk_deslocamentos_svo_etapas_tipo CHECK (tipo IN ('COLETA', 'ENTREGA')),
      CONSTRAINT chk_deslocamentos_svo_etapas_seq CHECK (sequencia >= 1),
      CONSTRAINT chk_deslocamentos_svo_etapas_endereco CHECK (length(btrim(endereco)) >= 1),
      CONSTRAINT chk_deslocamentos_svo_etapas_coord CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude >= -90 AND latitude <= 90
          AND longitude >= -180 AND longitude <= 180)
      ),
      CONSTRAINT chk_deslocamentos_svo_etapas_realizada CHECK (
        (realizada_em IS NULL AND realizada_por IS NULL)
        OR (realizada_em IS NOT NULL AND realizada_por IS NOT NULL)
      )
    );

    CREATE INDEX idx_deslocamentos_svo_etapas_desloc_seq
      ON deslocamentos_svo_roteiro_etapas (deslocamento_id, sequencia);

    CREATE FUNCTION proteger_etapa_realizada_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.realizada_em IS NOT NULL THEN
          RAISE EXCEPTION 'Etapa SVO já realizada não pode ser removida.' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;

      IF OLD.realizada_em IS NOT NULL AND (
        NEW.deslocamento_id IS DISTINCT FROM OLD.deslocamento_id
        OR NEW.ordem_id IS DISTINCT FROM OLD.ordem_id
        OR NEW.tipo IS DISTINCT FROM OLD.tipo
        OR NEW.sequencia IS DISTINCT FROM OLD.sequencia
        OR NEW.endereco IS DISTINCT FROM OLD.endereco
        OR NEW.latitude IS DISTINCT FROM OLD.latitude
        OR NEW.longitude IS DISTINCT FROM OLD.longitude
      ) THEN
        RAISE EXCEPTION 'Etapa SVO já realizada deve preservar posição e local registrados.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_etapa_realizada_svo
      BEFORE UPDATE OR DELETE ON deslocamentos_svo_roteiro_etapas
      FOR EACH ROW EXECUTE FUNCTION proteger_etapa_realizada_svo();

    REVOKE ALL ON FUNCTION proteger_etapa_realizada_svo() FROM PUBLIC;

    CREATE TABLE deslocamentos_svo_solicitacoes_correcao (
      id serial PRIMARY KEY,
      deslocamento_id integer NOT NULL REFERENCES deslocamentos_svo_roteiros(deslocamento_id) ON DELETE RESTRICT,
      solicitante_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      motivo varchar(500) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'PENDENTE',
      decidido_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      decidido_em timestamptz NULL,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_deslocamentos_svo_correcao_motivo CHECK (length(btrim(motivo)) >= 3),
      CONSTRAINT chk_deslocamentos_svo_correcao_status CHECK (status IN ('PENDENTE', 'ATENDIDA', 'RECUSADA')),
      CONSTRAINT chk_deslocamentos_svo_correcao_decisao CHECK (
        (status = 'PENDENTE' AND decidido_por IS NULL AND decidido_em IS NULL)
        OR (status IN ('ATENDIDA', 'RECUSADA') AND decidido_por IS NOT NULL AND decidido_em IS NOT NULL)
      )
    );
  `);
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    ROTEIROS,
    ETAPAS,
    CORRECOES,
  ]);

  const temDados =
    (await knex(ROTEIROS).first('deslocamento_id')) ||
    (await knex(ETAPAS).first('id')) ||
    (await knex(CORRECOES).first('id'));

  if (temDados) {
    throw new Error(
      'Rollback bloqueado: existem roteiros compartilhados SVO persistidos. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_proteger_etapa_realizada_svo ON deslocamentos_svo_roteiro_etapas;
    DROP FUNCTION IF EXISTS proteger_etapa_realizada_svo();
    DROP TABLE IF EXISTS deslocamentos_svo_solicitacoes_correcao;
    DROP TABLE IF EXISTS deslocamentos_svo_roteiro_etapas;
    DROP TABLE IF EXISTS deslocamentos_svo_roteiros;
  `);
};
