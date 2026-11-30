const privilegios = require('../privilegiosGps.cjs');

exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE viagens_frota ADD COLUMN gps_obrigatorio_na_saida boolean,
      ADD COLUMN gps_marco_disponivel_em timestamptz;
    ALTER TABLE viagens_frota ALTER COLUMN gps_marco_disponivel_em SET DEFAULT clock_timestamp();

    CREATE FUNCTION renovar_disponibilidade_marco_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF OLD.status = 'AGENDADA' AND (
        NEW.motorista_id IS DISTINCT FROM OLD.motorista_id OR NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id
        OR NEW.inicio_previsto IS DISTINCT FROM OLD.inicio_previsto) THEN
        NEW.gps_marco_disponivel_em := clock_timestamp();
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_disponibilidade_marco_adm BEFORE UPDATE OF motorista_id, veiculo_id, inicio_previsto ON viagens_frota
      FOR EACH ROW EXECUTE FUNCTION renovar_disponibilidade_marco_adm();
    ALTER TABLE deslocamentos_svo ADD COLUMN gps_obrigatorio_na_saida boolean;

    CREATE TABLE politica_emergencia_gps (
      id boolean PRIMARY KEY DEFAULT true CHECK (id),
      autorizada boolean NOT NULL DEFAULT false
    );
    INSERT INTO politica_emergencia_gps DEFAULT VALUES;

    CREATE TABLE recibos_marcos_gps (
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      chave uuid NOT NULL,
      sessao uuid NOT NULL,
      motorista_id integer NOT NULL REFERENCES motoristas(id) ON DELETE RESTRICT,
      escopo varchar(100) NOT NULL,
      hash_conteudo bytea NOT NULL CHECK (octet_length(hash_conteudo) = 32),
      checkpoint_id integer REFERENCES checkpoints_gps(id) ON DELETE SET NULL,
      confirmado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (autor_id, chave)
    );

    CREATE TABLE pedidos_dispensa_gps (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      viagem_frota_id integer REFERENCES viagens_frota(id) ON DELETE RESTRICT,
      deslocamento_svo_id integer REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      ordem_svo_id integer REFERENCES ordens_svo(id) ON DELETE RESTRICT,
      parada_id integer,
      versao integer CHECK (versao > 0),
      etapa varchar(10) NOT NULL CHECK (etapa IN ('SAIDA', 'PARADA', 'CHEGADA', 'ENTREGA', 'FINAL')),
      motorista_id integer NOT NULL REFERENCES motoristas(id) ON DELETE RESTRICT,
      veiculo_id integer NOT NULL REFERENCES veiculos(id) ON DELETE RESTRICT,
      inicio_previsto timestamptz,
      solicitada_por integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      motivo varchar(500) NOT NULL CHECK (length(btrim(motivo)) > 0),
      excecao_foto_id integer REFERENCES excecoes_odometro(id) ON DELETE RESTRICT,
      solicitada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      status varchar(10) NOT NULL DEFAULT 'PENDENTE',
      decidida_por integer REFERENCES usuarios(id) ON DELETE RESTRICT,
      decidida_em timestamptz,
      justificativa varchar(500),
      expira_em timestamptz,
      revogada_em timestamptz,
      revogada_por integer REFERENCES usuarios(id) ON DELETE RESTRICT,
      motivo_revogacao varchar(500),
      CHECK (num_nonnulls(revogada_em, revogada_por, motivo_revogacao) IN (0, 3)
        AND (revogada_em IS NULL OR status = 'APROVADA')),
      autorizacao_id integer UNIQUE REFERENCES excecoes_gps_autorizacoes(id) ON DELETE RESTRICT,
      CHECK (num_nonnulls(viagem_frota_id, deslocamento_svo_id) = 1
        OR (viagem_frota_id IS NULL AND deslocamento_svo_id IS NULL AND ordem_svo_id IS NOT NULL
          AND etapa = 'SAIDA' AND versao IS NULL)),
      CHECK ((status = 'PENDENTE' AND num_nonnulls(decidida_por, decidida_em, justificativa, autorizacao_id, expira_em) = 0)
        OR (status IN ('APROVADA', 'RECUSADA') AND num_nonnulls(decidida_por, decidida_em, justificativa) = 3
          AND (status = 'APROVADA') = (expira_em IS NOT NULL)
          AND ((status = 'RECUSADA' AND autorizacao_id IS NULL)
            OR (status = 'APROVADA' AND (autorizacao_id IS NOT NULL
              OR (viagem_frota_id IS NULL AND deslocamento_svo_id IS NULL AND ordem_svo_id IS NOT NULL))))))
    );
    CREATE FUNCTION proteger_pedido_dispensa_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'PENDENTE' THEN
          RAISE EXCEPTION 'Um pedido nasce pendente.' USING ERRCODE = '23514';
        END IF;
      ELSIF OLD.status <> 'PENDENTE' THEN
        IF ROW(OLD.status, OLD.decidida_por, OLD.decidida_em, OLD.justificativa, OLD.expira_em)
            IS DISTINCT FROM ROW(NEW.status, NEW.decidida_por, NEW.decidida_em, NEW.justificativa, NEW.expira_em)
          OR (OLD.autorizacao_id IS NOT NULL AND NEW.autorizacao_id IS DISTINCT FROM OLD.autorizacao_id)
          OR (OLD.revogada_em IS NOT NULL AND ROW(OLD.revogada_em, OLD.revogada_por, OLD.motivo_revogacao)
              IS DISTINCT FROM ROW(NEW.revogada_em, NEW.revogada_por, NEW.motivo_revogacao)) THEN
          RAISE EXCEPTION 'A decisão da dispensa é imutável.' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_proteger_pedido_dispensa_gps BEFORE INSERT OR UPDATE ON pedidos_dispensa_gps
      FOR EACH ROW EXECUTE FUNCTION proteger_pedido_dispensa_gps();

    CREATE INDEX idx_pedido_dispensa_gps_viagem ON pedidos_dispensa_gps(viagem_frota_id, etapa, id);
    CREATE INDEX idx_pedido_dispensa_gps_deslocamento ON pedidos_dispensa_gps(deslocamento_svo_id, etapa, id);

    ALTER TABLE checkpoints_gps ADD COLUMN versao_roteiro_svo integer,
      ADD CONSTRAINT fk_checkpoint_versao_svo FOREIGN KEY (deslocamento_svo_id, versao_roteiro_svo)
        REFERENCES deslocamentos_svo_roteiro_versoes(deslocamento_id, versao),
      ADD CONSTRAINT chk_checkpoint_versao_svo CHECK (versao_roteiro_svo IS NULL OR operacao = 'SVO'),
      ADD COLUMN decisao_revisao varchar(10)
      CONSTRAINT chk_checkpoint_gps_decisao_revisao CHECK (decisao_revisao IS NULL OR (decisao_revisao IN ('APROVADA', 'RECUSADA') AND revisado_em IS NOT NULL));

    CREATE FUNCTION proteger_decisao_emergencia_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.versao_roteiro_svo IS DISTINCT FROM OLD.versao_roteiro_svo THEN
        RAISE EXCEPTION 'Versão do checkpoint SVO é imutável.' USING ERRCODE = '23514';
      END IF;
      IF NEW.decisao_revisao IS DISTINCT FROM OLD.decisao_revisao
        AND (OLD.origem <> 'EMERGENCIA' OR OLD.revisado_em IS NOT NULL OR NOT OLD.revisao_pendente
          OR NEW.revisao_pendente OR NEW.revisado_em IS NULL OR NEW.decisao_revisao IS NULL) THEN
        RAISE EXCEPTION 'Decisão de emergência inválida ou já registrada.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_decisao_emergencia_gps BEFORE UPDATE ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION proteger_decisao_emergencia_gps();

    CREATE OR REPLACE FUNCTION preparar_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      NEW.recebido_em := clock_timestamp();
      IF NEW.decisao_revisao IS NOT NULL OR NEW.revisado_em IS NOT NULL OR NEW.revisado_por IS NOT NULL OR NEW.justificativa_revisao IS NOT NULL
        OR NEW.revisao_pendente IS DISTINCT FROM (NEW.origem = 'EMERGENCIA')
        OR (NEW.origem = 'EMERGENCIA' AND NOT EXISTS (SELECT 1 FROM politica_emergencia_gps WHERE autorizada)) THEN
        RAISE EXCEPTION 'Exceção emergencial indisponível ou inválida.' USING ERRCODE = '23514';
      END IF;
      IF NEW.operacao = 'SVO' AND NEW.versao_roteiro_svo IS DISTINCT FROM (
        SELECT versao FROM deslocamentos_svo_roteiros WHERE deslocamento_id = NEW.deslocamento_svo_id
      ) THEN
        RAISE EXCEPTION 'Versão incompatível com o deslocamento SVO.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem = 'REGISTRO_ADMINISTRATIVO'
        AND NOT autor_gps_competente(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id) THEN
        RAISE EXCEPTION 'Perfil incompatível com registro administrativo GPS.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem IN ('GPS', 'DISPENSA', 'EMERGENCIA')
        AND NOT motorista_gps_designado(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id, NEW.deslocamento_svo_id) THEN
        RAISE EXCEPTION 'Motorista incompatível com o marco GPS.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
  `);
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  await privilegios(knex, process.env.POSTGRES_APP_USER || 'frotas_app', schema);
};

exports.down = async (knex) => {
  await knex.raw(`
    LOCK TABLE viagens_frota, deslocamentos_svo, checkpoints_gps, recibos_marcos_gps,
      pedidos_dispensa_gps, politica_emergencia_gps IN ACCESS EXCLUSIVE MODE;
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM recibos_marcos_gps) OR EXISTS (SELECT FROM pedidos_dispensa_gps)
        OR EXISTS (SELECT FROM politica_emergencia_gps WHERE autorizada)
        OR EXISTS (SELECT FROM viagens_frota WHERE gps_obrigatorio_na_saida IS NOT NULL)
        OR EXISTS (SELECT FROM deslocamentos_svo WHERE gps_obrigatorio_na_saida IS NOT NULL)
        OR EXISTS (SELECT FROM checkpoints_gps WHERE versao_roteiro_svo IS NOT NULL OR decisao_revisao IS NOT NULL) THEN
        RAISE EXCEPTION 'Rollback bloqueado com histórico operacional da SCRUM-288. Utilize roll-forward.';
      END IF;
    END $$;

    CREATE OR REPLACE FUNCTION preparar_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      NEW.recebido_em := clock_timestamp();
      IF NEW.origem = 'EMERGENCIA' OR NEW.revisao_pendente OR NEW.revisado_em IS NOT NULL THEN
        RAISE EXCEPTION 'Exceção emergencial ainda desativada.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem = 'REGISTRO_ADMINISTRATIVO'
        AND NOT autor_gps_competente(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id) THEN
        RAISE EXCEPTION 'Perfil incompatível com registro administrativo GPS.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem IN ('GPS', 'DISPENSA')
        AND NOT motorista_gps_designado(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id, NEW.deslocamento_svo_id) THEN
        RAISE EXCEPTION 'Motorista incompatível com o marco GPS.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    DROP TRIGGER trg_decisao_emergencia_gps ON checkpoints_gps;
    DROP FUNCTION proteger_decisao_emergencia_gps();
    DROP TRIGGER trg_proteger_pedido_dispensa_gps ON pedidos_dispensa_gps;
    DROP FUNCTION proteger_pedido_dispensa_gps();
    DROP TABLE pedidos_dispensa_gps, recibos_marcos_gps, politica_emergencia_gps;
    ALTER TABLE checkpoints_gps DROP COLUMN decisao_revisao, DROP COLUMN versao_roteiro_svo;
    DROP TRIGGER trg_disponibilidade_marco_adm ON viagens_frota;
    DROP FUNCTION renovar_disponibilidade_marco_adm();
    ALTER TABLE viagens_frota DROP COLUMN gps_marco_disponivel_em, DROP COLUMN gps_obrigatorio_na_saida;
    ALTER TABLE deslocamentos_svo DROP COLUMN gps_obrigatorio_na_saida;
  `);
};
