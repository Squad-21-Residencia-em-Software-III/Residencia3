const ROTEIROS = 'deslocamentos_svo_roteiros';
const ETAPAS = 'deslocamentos_svo_roteiro_etapas';
const VERSOES = 'deslocamentos_svo_roteiro_versoes';
const CORRECOES = 'deslocamentos_svo_solicitacoes_correcao';

exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE deslocamentos_svo
      ALTER COLUMN iniciado_por DROP NOT NULL,
      ALTER COLUMN km_inicial DROP NOT NULL,
      ALTER COLUMN data_hora_saida DROP NOT NULL,
      DROP CONSTRAINT chk_deslocamentos_svo_status,
      ADD CONSTRAINT chk_deslocamentos_svo_status CHECK (status IN ('PLANEJADO','EM_CURSO','CONCLUIDO','CANCELADO')),
      DROP CONSTRAINT chk_deslocamentos_svo_conclusao,
      ADD CONSTRAINT chk_deslocamentos_svo_conclusao CHECK (
        ((status = 'PLANEJADO' OR (status = 'CANCELADO' AND data_hora_saida IS NULL))
          AND data_hora_saida IS NULL AND iniciado_por IS NULL AND km_inicial IS NULL
          AND data_hora_conclusao IS NULL AND finalizado_por IS NULL AND km_final IS NULL)
        OR ((status = 'EM_CURSO' OR status = 'CANCELADO') AND data_hora_saida IS NOT NULL
          AND iniciado_por IS NOT NULL AND km_inicial IS NOT NULL
          AND data_hora_conclusao IS NULL AND finalizado_por IS NULL AND km_final IS NULL)
        OR (status = 'CONCLUIDO' AND data_hora_saida IS NOT NULL AND iniciado_por IS NOT NULL
          AND km_inicial IS NOT NULL AND data_hora_conclusao IS NOT NULL AND finalizado_por IS NOT NULL
          AND km_final IS NOT NULL AND data_hora_conclusao >= data_hora_saida)
      );

    CREATE TABLE deslocamentos_svo_roteiros (
      deslocamento_id integer PRIMARY KEY REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      versao integer NOT NULL DEFAULT 1,
      origem_endereco varchar(255) NOT NULL,
      origem_lat double precision NULL,
      origem_lng double precision NULL,
      destino_final_endereco varchar(255) NOT NULL,
      destino_final_lat double precision NULL,
      destino_final_lng double precision NULL,
      retornar_origem boolean NOT NULL DEFAULT false,
      distancia_estimada_metros integer NULL,
      metodo_calculo_distancia varchar(24) NOT NULL DEFAULT 'INDISPONIVEL',
      geometria_roteiro text NULL,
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
        (CASE metodo_calculo_distancia
          WHEN 'OSRM' THEN distancia_estimada_metros >= 0 AND origem_lat IS NOT NULL AND destino_final_lat IS NOT NULL
            AND (geometria_roteiro IS NULL OR (
              length(geometria_roteiro) BETWEEN 4 AND 262144 AND geometria_roteiro COLLATE "C" ~ '^[?-~]+$'
            ))
          WHEN 'HAVERSINE_APROXIMADO' THEN distancia_estimada_metros >= 0 AND origem_lat IS NOT NULL
            AND destino_final_lat IS NOT NULL AND geometria_roteiro IS NULL
          WHEN 'INDISPONIVEL' THEN distancia_estimada_metros IS NULL AND geometria_roteiro IS NULL
          ELSE false
        END) IS TRUE
      )
    );

    CREATE TABLE deslocamentos_svo_roteiro_etapas (
      id serial PRIMARY KEY,
      deslocamento_id integer NOT NULL REFERENCES deslocamentos_svo_roteiros(deslocamento_id) ON DELETE RESTRICT,
      ordem_id integer NOT NULL,
      FOREIGN KEY (deslocamento_id, ordem_id)
        REFERENCES deslocamentos_svo_ordens (deslocamento_svo_id, ordem_svo_id) ON DELETE RESTRICT,
      tipo varchar(20) NOT NULL,
      sequencia integer NOT NULL,
      endereco varchar(255) NOT NULL,
      latitude double precision NULL,
      longitude double precision NULL,
      realizada_em timestamptz NULL,
      realizada_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      atualizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_deslocamentos_svo_etapas_seq UNIQUE (deslocamento_id, sequencia) DEFERRABLE INITIALLY DEFERRED,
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

    CREATE FUNCTION proteger_etapa_realizada_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.realizada_em IS NOT NULL THEN
          RAISE EXCEPTION 'Etapa SVO já realizada não pode ser removida.' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;

      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.deslocamento_id IS DISTINCT FROM OLD.deslocamento_id
        OR NEW.ordem_id IS DISTINCT FROM OLD.ordem_id OR NEW.tipo IS DISTINCT FROM OLD.tipo
        OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
        RAISE EXCEPTION 'Identidade da etapa SVO é imutável.' USING ERRCODE = '23514';
      END IF;
      IF OLD.realizada_em IS NOT NULL AND (
        NEW.realizada_em IS DISTINCT FROM OLD.realizada_em
        OR NEW.realizada_por IS DISTINCT FROM OLD.realizada_por
        OR NEW.sequencia IS DISTINCT FROM OLD.sequencia
        OR NEW.endereco IS DISTINCT FROM OLD.endereco
        OR NEW.latitude IS DISTINCT FROM OLD.latitude
        OR NEW.longitude IS DISTINCT FROM OLD.longitude
      ) THEN
        RAISE EXCEPTION 'Etapa SVO já realizada deve preservar posição e local registrados.' USING ERRCODE = '23514';
      END IF;
      NEW.atualizado_em := GREATEST(OLD.atualizado_em, clock_timestamp());
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_etapa_realizada_svo
      BEFORE UPDATE OR DELETE ON deslocamentos_svo_roteiro_etapas
      FOR EACH ROW EXECUTE FUNCTION proteger_etapa_realizada_svo();

    REVOKE ALL ON FUNCTION proteger_etapa_realizada_svo() FROM PUBLIC;

    CREATE TABLE deslocamentos_svo_roteiro_versoes (
      deslocamento_id integer NOT NULL REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      versao integer NOT NULL CHECK (versao >= 1),
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      justificativa varchar(500) NOT NULL CHECK (length(btrim(justificativa)) >= 3),
      snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
      criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (deslocamento_id, versao)
    );
    ALTER TABLE deslocamentos_svo_roteiros
      ADD CONSTRAINT fk_svo_roteiro_vigente FOREIGN KEY (deslocamento_id, versao)
        REFERENCES deslocamentos_svo_roteiro_versoes (deslocamento_id, versao) DEFERRABLE INITIALLY DEFERRED;
    ALTER TABLE deslocamentos_svo
      ADD COLUMN versao_roteiro_saida integer NULL,
      ADD CONSTRAINT fk_svo_roteiro_saida FOREIGN KEY (id, versao_roteiro_saida)
        REFERENCES deslocamentos_svo_roteiro_versoes (deslocamento_id, versao);

    CREATE FUNCTION proteger_historico_roteiro_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      RAISE EXCEPTION 'Histórico de roteiro SVO é imutável.' USING ERRCODE = '23514';
    END $$;
    CREATE TRIGGER trg_proteger_historico_roteiro_svo
      BEFORE UPDATE OR DELETE OR TRUNCATE ON deslocamentos_svo_roteiro_versoes
      FOR EACH STATEMENT EXECUTE FUNCTION proteger_historico_roteiro_svo();

    CREATE FUNCTION proteger_versao_roteiro_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_TABLE_NAME = 'deslocamentos_svo' THEN
        IF OLD.versao_roteiro_saida IS NOT NULL AND NEW.versao_roteiro_saida IS DISTINCT FROM OLD.versao_roteiro_saida THEN
          RAISE EXCEPTION 'A revisão usada na saída é imutável.' USING ERRCODE = '23514';
        END IF;
      ELSIF TG_OP = 'INSERT' THEN
        IF NEW.versao <> 1 THEN
          RAISE EXCEPTION 'A primeira versão do roteiro deve ser 1.' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.deslocamento_id <> OLD.deslocamento_id OR NEW.versao <> OLD.versao + 1 THEN
        RAISE EXCEPTION 'A revisão deve avançar exatamente uma versão.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_proteger_versao_roteiro_svo BEFORE INSERT OR UPDATE ON deslocamentos_svo_roteiros
      FOR EACH ROW EXECUTE FUNCTION proteger_versao_roteiro_svo();
    CREATE TRIGGER trg_proteger_saida_roteiro_svo BEFORE UPDATE OF versao_roteiro_saida ON deslocamentos_svo
      FOR EACH ROW EXECUTE FUNCTION proteger_versao_roteiro_svo();

    CREATE TABLE deslocamentos_svo_solicitacoes_correcao (
      id serial PRIMARY KEY,
      deslocamento_id integer NOT NULL REFERENCES deslocamentos_svo_roteiros(deslocamento_id) ON DELETE RESTRICT,
      solicitante_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      motivo varchar(500) NOT NULL,
      evidencia_id integer NULL REFERENCES evidencias_odometro(id) ON DELETE RESTRICT,
      versao_solicitada integer NOT NULL,
      versao_atendida integer NULL,
      justificativa_decisao varchar(500) NULL,
      FOREIGN KEY (deslocamento_id, versao_solicitada) REFERENCES deslocamentos_svo_roteiro_versoes (deslocamento_id, versao),
      FOREIGN KEY (deslocamento_id, versao_atendida) REFERENCES deslocamentos_svo_roteiro_versoes (deslocamento_id, versao),
      status varchar(20) NOT NULL DEFAULT 'PENDENTE',
      decidido_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      decidido_em timestamptz NULL,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_deslocamentos_svo_correcao_motivo CHECK (length(btrim(motivo)) >= 3),
      CONSTRAINT chk_deslocamentos_svo_correcao_status CHECK (status IN ('PENDENTE', 'ATENDIDA', 'RECUSADA')),
      CONSTRAINT chk_deslocamentos_svo_correcao_decisao CHECK (
        (status = 'PENDENTE' AND decidido_por IS NULL AND decidido_em IS NULL AND justificativa_decisao IS NULL AND versao_atendida IS NULL)
        OR (status IN ('ATENDIDA', 'RECUSADA') AND decidido_por IS NOT NULL AND decidido_em IS NOT NULL
          AND justificativa_decisao IS NOT NULL AND length(btrim(justificativa_decisao)) >= 3
          AND ((status = 'ATENDIDA' AND versao_atendida > versao_solicitada) IS TRUE
            OR (status = 'RECUSADA' AND versao_atendida IS NULL)))
      )
    );
    CREATE FUNCTION proteger_pedido_correcao_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'O pedido de correção não pode ser removido.' USING ERRCODE = '23514';
      END IF;
      IF OLD.status <> 'PENDENTE' OR NEW.status = 'PENDENTE'
        OR ROW(NEW.id, NEW.deslocamento_id, NEW.solicitante_id, NEW.motivo, NEW.evidencia_id, NEW.versao_solicitada, NEW.criado_em)
          IS DISTINCT FROM ROW(OLD.id, OLD.deslocamento_id, OLD.solicitante_id, OLD.motivo, OLD.evidencia_id, OLD.versao_solicitada, OLD.criado_em)
      THEN
        RAISE EXCEPTION 'O pedido de correção e sua decisão são imutáveis.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_proteger_pedido_correcao_svo BEFORE UPDATE OR DELETE ON deslocamentos_svo_solicitacoes_correcao
      FOR EACH ROW EXECUTE FUNCTION proteger_pedido_correcao_svo();
    REVOKE ALL ON FUNCTION proteger_historico_roteiro_svo(), proteger_versao_roteiro_svo(), proteger_pedido_correcao_svo() FROM PUBLIC;
    REVOKE UPDATE, DELETE, TRUNCATE ON deslocamentos_svo_roteiro_versoes FROM PUBLIC;
    REVOKE DELETE, TRUNCATE ON deslocamentos_svo_solicitacoes_correcao FROM PUBLIC;
  `);
  const appUser = process.env.POSTGRES_APP_USER;
  if (appUser && await knex('pg_roles').where({ rolname: appUser }).first('rolname')) {
    await knex.raw('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ?? FROM ??', [VERSOES, appUser]);
    await knex.raw('REVOKE DELETE, TRUNCATE ON TABLE ?? FROM ??', [CORRECOES, appUser]);
  }
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ??, ??, ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    'deslocamentos_svo', ROTEIROS, ETAPAS, VERSOES, CORRECOES,
  ]);

  const temDados =
    (await knex(ROTEIROS).first('deslocamento_id')) ||
    (await knex(ETAPAS).first('id')) ||
    (await knex(CORRECOES).first('id')) ||
    (await knex(VERSOES).first('versao')) ||
    (await knex('deslocamentos_svo').whereNull('data_hora_saida').first('id'));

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
    DROP TRIGGER trg_proteger_saida_roteiro_svo ON deslocamentos_svo;
    ALTER TABLE deslocamentos_svo
      DROP COLUMN versao_roteiro_saida,
      DROP CONSTRAINT chk_deslocamentos_svo_status,
      DROP CONSTRAINT chk_deslocamentos_svo_conclusao,
      ALTER COLUMN iniciado_por SET NOT NULL,
      ALTER COLUMN km_inicial SET NOT NULL,
      ALTER COLUMN data_hora_saida SET NOT NULL,
      ADD CONSTRAINT chk_deslocamentos_svo_status CHECK (status IN ('EM_CURSO','CONCLUIDO','CANCELADO')),
      ADD CONSTRAINT chk_deslocamentos_svo_conclusao CHECK (
        (status = 'CONCLUIDO' AND data_hora_conclusao IS NOT NULL AND finalizado_por IS NOT NULL
          AND km_final IS NOT NULL AND data_hora_conclusao >= data_hora_saida)
        OR (status IN ('EM_CURSO','CANCELADO') AND data_hora_conclusao IS NULL AND finalizado_por IS NULL AND km_final IS NULL)
      );
    DROP TABLE deslocamentos_svo_roteiro_versoes;
    DROP FUNCTION proteger_historico_roteiro_svo(), proteger_versao_roteiro_svo(), proteger_pedido_correcao_svo();
  `);
};
