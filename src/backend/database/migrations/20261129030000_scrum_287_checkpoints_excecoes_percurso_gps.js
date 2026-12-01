const CHECKPOINTS = 'checkpoints_gps';
const EXCECOES = 'excecoes_gps_autorizacoes';
const PERCURSO = 'pontos_percurso_gps';

exports.up = async (knex) => {
  await knex.raw(`
    CREATE TABLE excecoes_gps_autorizacoes (
      id serial PRIMARY KEY,
      operacao varchar(20) NOT NULL,
      viagem_frota_id integer NULL REFERENCES viagens_frota(id) ON DELETE RESTRICT,
      deslocamento_svo_id integer NULL REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      ordem_svo_id integer NULL REFERENCES ordens_svo(id) ON DELETE RESTRICT,
      parada_id integer NULL,
      versao_roteiro integer NULL,
      etapa varchar(20) NOT NULL,
      motorista_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      evidencia varchar(10) NOT NULL,
      motivo varchar(500) NOT NULL,
      autorizado_por integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      autorizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expira_em timestamptz NOT NULL,
      consumida_em timestamptz NULL,
      revogada_em timestamptz NULL,
      CONSTRAINT fk_excecoes_gps_deslocamento_ordem FOREIGN KEY (deslocamento_svo_id, ordem_svo_id)
        REFERENCES deslocamentos_svo_ordens(deslocamento_svo_id, ordem_svo_id) ON DELETE RESTRICT,
      CONSTRAINT chk_excecoes_gps_operacao CHECK (operacao IN ('ADMINISTRATIVA', 'SVO')),
      CONSTRAINT chk_excecoes_gps_etapa CHECK (etapa IN ('SAIDA', 'PARADA', 'CHEGADA', 'ENTREGA', 'FINAL')),
      CONSTRAINT chk_excecoes_gps_evidencia CHECK (evidencia IN ('GPS', 'FOTO', 'AMBAS')),
      CONSTRAINT chk_excecoes_gps_motivo CHECK (length(btrim(motivo)) >= 1),
      CONSTRAINT chk_excecoes_gps_versao CHECK (versao_roteiro IS NULL OR versao_roteiro >= 1),
      CONSTRAINT chk_excecoes_gps_vinculo CHECK (
        (operacao = 'ADMINISTRATIVA' AND viagem_frota_id IS NOT NULL AND deslocamento_svo_id IS NULL AND ordem_svo_id IS NULL
          AND etapa IN ('SAIDA', 'PARADA', 'FINAL')
          AND (etapa <> 'PARADA' OR (parada_id IS NOT NULL AND versao_roteiro IS NOT NULL)))
        OR
        (operacao = 'SVO' AND viagem_frota_id IS NULL AND deslocamento_svo_id IS NOT NULL
          AND parada_id IS NULL AND versao_roteiro IS NULL
          AND etapa IN ('SAIDA', 'CHEGADA', 'ENTREGA', 'FINAL')
          AND (etapa NOT IN ('CHEGADA', 'ENTREGA') OR ordem_svo_id IS NOT NULL))
      ),
      CONSTRAINT chk_excecoes_gps_datas CHECK (
        expira_em > autorizado_em
        AND (consumida_em IS NULL OR consumida_em >= autorizado_em)
        AND (revogada_em IS NULL OR revogada_em >= autorizado_em)
      )
    );

    CREATE INDEX idx_excecoes_gps_motorista_ativa
      ON excecoes_gps_autorizacoes (motorista_id, expira_em)
      WHERE consumida_em IS NULL AND revogada_em IS NULL;

    CREATE TABLE checkpoints_gps (
      id serial PRIMARY KEY,
      operacao varchar(20) NOT NULL,
      viagem_frota_id integer NULL REFERENCES viagens_frota(id) ON DELETE RESTRICT,
      deslocamento_svo_id integer NULL REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      ordem_svo_id integer NULL REFERENCES ordens_svo(id) ON DELETE RESTRICT,
      parada_id integer NULL,
      versao_roteiro integer NULL,
      etapa varchar(20) NOT NULL,
      origem varchar(30) NOT NULL,
      latitude double precision NULL,
      longitude double precision NULL,
      precisao_metros double precision NULL,
      baixa_precisao boolean GENERATED ALWAYS AS (coalesce(precisao_metros, 0) > 150) STORED,
      motivo varchar(500) NULL,
      autorizacao_excecao_id integer NULL REFERENCES excecoes_gps_autorizacoes(id) ON DELETE RESTRICT,
      revisao_pendente boolean NOT NULL DEFAULT false,
      revisado_em timestamptz NULL,
      revisado_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      justificativa_revisao varchar(500) NULL,
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      capturado_em timestamptz NULL,
      recebido_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_checkpoints_gps_deslocamento_ordem FOREIGN KEY (deslocamento_svo_id, ordem_svo_id)
        REFERENCES deslocamentos_svo_ordens(deslocamento_svo_id, ordem_svo_id) ON DELETE RESTRICT,
      CONSTRAINT chk_checkpoints_gps_operacao CHECK (operacao IN ('ADMINISTRATIVA', 'SVO')),
      CONSTRAINT chk_checkpoints_gps_etapa CHECK (etapa IN ('SAIDA', 'PARADA', 'CHEGADA', 'ENTREGA', 'FINAL')),
      CONSTRAINT chk_checkpoints_gps_origem CHECK (origem IN ('GPS', 'DISPENSA', 'REGISTRO_ADMINISTRATIVO', 'EMERGENCIA')),
      CONSTRAINT chk_checkpoints_gps_precisao CHECK (precisao_metros IS NULL OR precisao_metros >= 0),
      CONSTRAINT chk_checkpoints_gps_versao CHECK (versao_roteiro IS NULL OR versao_roteiro >= 1),
      CONSTRAINT chk_checkpoints_gps_vinculo CHECK (
        (operacao = 'ADMINISTRATIVA' AND viagem_frota_id IS NOT NULL AND deslocamento_svo_id IS NULL AND ordem_svo_id IS NULL
          AND etapa IN ('SAIDA', 'PARADA', 'FINAL')
          AND (etapa <> 'PARADA' OR (parada_id IS NOT NULL AND versao_roteiro IS NOT NULL)))
        OR
        (operacao = 'SVO' AND viagem_frota_id IS NULL AND deslocamento_svo_id IS NOT NULL
          AND parada_id IS NULL AND versao_roteiro IS NULL
          AND etapa IN ('SAIDA', 'CHEGADA', 'ENTREGA', 'FINAL')
          AND (etapa NOT IN ('CHEGADA', 'ENTREGA') OR ordem_svo_id IS NOT NULL))
      ),
      CONSTRAINT chk_checkpoints_gps_origem_dados CHECK (
        (origem = 'GPS'
          AND latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude >= -90 AND latitude <= 90
          AND longitude >= -180 AND longitude <= 180
          AND precisao_metros IS NOT NULL
          AND capturado_em IS NOT NULL
          AND autorizacao_excecao_id IS NULL)
        OR
        (origem = 'DISPENSA'
          AND latitude IS NULL AND longitude IS NULL AND precisao_metros IS NULL
          AND autorizacao_excecao_id IS NOT NULL
          AND motivo IS NOT NULL AND length(btrim(motivo)) >= 1)
        OR
        (origem IN ('REGISTRO_ADMINISTRATIVO', 'EMERGENCIA')
          AND latitude IS NULL AND longitude IS NULL AND precisao_metros IS NULL
          AND autorizacao_excecao_id IS NULL
          AND motivo IS NOT NULL AND length(btrim(motivo)) >= 1)
      ),
      CONSTRAINT chk_checkpoints_gps_revisao CHECK (
        (origem <> 'EMERGENCIA' OR revisao_pendente OR revisado_em IS NOT NULL)
        AND NOT (revisao_pendente AND revisado_em IS NOT NULL)
        AND (
          (revisado_em IS NULL AND revisado_por IS NULL AND justificativa_revisao IS NULL)
          OR (revisado_em IS NOT NULL AND revisado_por IS NOT NULL)
        )
      )
    );

    CREATE UNIQUE INDEX uq_checkpoints_gps_autorizacao_excecao
      ON checkpoints_gps (autorizacao_excecao_id)
      WHERE autorizacao_excecao_id IS NOT NULL;

    CREATE INDEX idx_checkpoints_gps_viagem_frota
      ON checkpoints_gps (viagem_frota_id, recebido_em)
      WHERE viagem_frota_id IS NOT NULL;

    CREATE INDEX idx_checkpoints_gps_deslocamento_svo
      ON checkpoints_gps (deslocamento_svo_id, recebido_em)
      WHERE deslocamento_svo_id IS NOT NULL;

    CREATE FUNCTION validar_consumir_excecao_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      auth excecoes_gps_autorizacoes%ROWTYPE;
    BEGIN
      IF NEW.origem <> 'DISPENSA' THEN
        RETURN NEW;
      END IF;

      SELECT * INTO auth
        FROM excecoes_gps_autorizacoes
       WHERE id = NEW.autorizacao_excecao_id
       FOR UPDATE;

      IF NOT FOUND
        OR auth.evidencia NOT IN ('GPS', 'AMBAS')
        OR auth.revogada_em IS NOT NULL
        OR auth.consumida_em IS NOT NULL
        OR auth.expira_em < NEW.recebido_em
        OR auth.motorista_id <> NEW.autor_id
        OR auth.operacao <> NEW.operacao
        OR auth.etapa <> NEW.etapa
        OR auth.viagem_frota_id IS DISTINCT FROM NEW.viagem_frota_id
        OR auth.deslocamento_svo_id IS DISTINCT FROM NEW.deslocamento_svo_id
        OR auth.ordem_svo_id IS DISTINCT FROM NEW.ordem_svo_id
        OR auth.parada_id IS DISTINCT FROM NEW.parada_id
        OR auth.versao_roteiro IS DISTINCT FROM NEW.versao_roteiro
      THEN
        RAISE EXCEPTION 'Autorização de dispensa de GPS inválida, vencida, revogada ou incompatível com o marco.' USING ERRCODE = '23514';
      END IF;

      UPDATE excecoes_gps_autorizacoes
         SET consumida_em = NEW.recebido_em
       WHERE id = auth.id;

      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_validar_consumir_excecao_gps
      BEFORE INSERT ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION validar_consumir_excecao_gps();

    CREATE FUNCTION proteger_imutabilidade_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.operacao IS DISTINCT FROM OLD.operacao
        OR NEW.viagem_frota_id IS DISTINCT FROM OLD.viagem_frota_id
        OR NEW.deslocamento_svo_id IS DISTINCT FROM OLD.deslocamento_svo_id
        OR NEW.ordem_svo_id IS DISTINCT FROM OLD.ordem_svo_id
        OR NEW.parada_id IS DISTINCT FROM OLD.parada_id
        OR NEW.versao_roteiro IS DISTINCT FROM OLD.versao_roteiro
        OR NEW.etapa IS DISTINCT FROM OLD.etapa
        OR NEW.origem IS DISTINCT FROM OLD.origem
        OR NEW.latitude IS DISTINCT FROM OLD.latitude
        OR NEW.longitude IS DISTINCT FROM OLD.longitude
        OR NEW.precisao_metros IS DISTINCT FROM OLD.precisao_metros
        OR NEW.motivo IS DISTINCT FROM OLD.motivo
        OR NEW.autorizacao_excecao_id IS DISTINCT FROM OLD.autorizacao_excecao_id
        OR NEW.autor_id IS DISTINCT FROM OLD.autor_id
        OR NEW.capturado_em IS DISTINCT FROM OLD.capturado_em
        OR NEW.recebido_em IS DISTINCT FROM OLD.recebido_em
      THEN
        RAISE EXCEPTION 'Dados originais de checkpoint GPS são imutáveis; apenas campos de revisão podem ser atualizados.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_imutabilidade_checkpoint_gps
      BEFORE UPDATE ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION proteger_imutabilidade_checkpoint_gps();

    REVOKE ALL ON FUNCTION validar_consumir_excecao_gps(), proteger_imutabilidade_checkpoint_gps() FROM PUBLIC;

    CREATE TABLE pontos_percurso_gps (
      id bigserial PRIMARY KEY,
      operacao varchar(20) NOT NULL,
      viagem_frota_id integer NULL REFERENCES viagens_frota(id) ON DELETE RESTRICT,
      deslocamento_svo_id integer NULL REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      tipo varchar(20) NOT NULL DEFAULT 'PONTO',
      latitude double precision NULL,
      longitude double precision NULL,
      precisao_metros double precision NULL,
      capturado_em timestamptz NOT NULL,
      lacuna_inicio_em timestamptz NULL,
      lacuna_fim_em timestamptz NULL,
      lacuna_motivo varchar(200) NULL,
      recebido_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_pontos_percurso_gps_operacao CHECK (operacao IN ('ADMINISTRATIVA', 'SVO')),
      CONSTRAINT chk_pontos_percurso_gps_tipo CHECK (tipo IN ('PONTO', 'LACUNA')),
      CONSTRAINT chk_pontos_percurso_gps_precisao CHECK (precisao_metros IS NULL OR precisao_metros >= 0),
      CONSTRAINT chk_pontos_percurso_gps_vinculo CHECK (
        (operacao = 'ADMINISTRATIVA' AND viagem_frota_id IS NOT NULL AND deslocamento_svo_id IS NULL)
        OR (operacao = 'SVO' AND viagem_frota_id IS NULL AND deslocamento_svo_id IS NOT NULL)
      ),
      CONSTRAINT chk_pontos_percurso_gps_dados CHECK (
        (tipo = 'PONTO'
          AND latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude >= -90 AND latitude <= 90
          AND longitude >= -180 AND longitude <= 180
          AND lacuna_inicio_em IS NULL AND lacuna_fim_em IS NULL AND lacuna_motivo IS NULL)
        OR
        (tipo = 'LACUNA'
          AND latitude IS NULL AND longitude IS NULL AND precisao_metros IS NULL
          AND lacuna_inicio_em IS NOT NULL AND lacuna_fim_em IS NOT NULL
          AND lacuna_fim_em >= lacuna_inicio_em)
      )
    );

    CREATE INDEX idx_pontos_percurso_viagem_capturado
      ON pontos_percurso_gps (viagem_frota_id, capturado_em)
      WHERE viagem_frota_id IS NOT NULL;

    CREATE INDEX idx_pontos_percurso_deslocamento_capturado
      ON pontos_percurso_gps (deslocamento_svo_id, capturado_em)
      WHERE deslocamento_svo_id IS NOT NULL;
  `);

  const appUser = process.env.POSTGRES_APP_USER;
  if (appUser && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(appUser)) {
    const { rows: [role] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [appUser]);
    if (role) {
      await knex.raw('REVOKE DELETE ON TABLE ??, ?? FROM ??', [CHECKPOINTS, EXCECOES, appUser]);
      await knex.raw('REVOKE UPDATE, DELETE ON TABLE ?? FROM ??', [PERCURSO, appUser]);
    }
  }
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    CHECKPOINTS,
    EXCECOES,
    PERCURSO,
  ]);

  const temDados =
    (await knex(CHECKPOINTS).first('id')) ||
    (await knex(EXCECOES).first('id')) ||
    (await knex(PERCURSO).first('id'));

  if (temDados) {
    throw new Error(
      'Rollback bloqueado: existem checkpoints, exceções ou pontos de percurso GPS persistidos. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_validar_consumir_excecao_gps ON checkpoints_gps;
    DROP TRIGGER IF EXISTS trg_proteger_imutabilidade_checkpoint_gps ON checkpoints_gps;
    DROP FUNCTION IF EXISTS validar_consumir_excecao_gps(), proteger_imutabilidade_checkpoint_gps();
    DROP TABLE IF EXISTS pontos_percurso_gps;
    DROP TABLE IF EXISTS checkpoints_gps;
    DROP TABLE IF EXISTS excecoes_gps_autorizacoes;
  `);
};
