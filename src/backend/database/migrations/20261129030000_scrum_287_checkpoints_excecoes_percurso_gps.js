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
      baixa_precisao boolean NOT NULL DEFAULT false,
      motivo varchar(500) NULL,
      autorizacao_excecao_id integer NULL REFERENCES excecoes_gps_autorizacoes(id) ON DELETE RESTRICT,
      revisao_pendente boolean NOT NULL DEFAULT false,
      revisado_em timestamptz NULL,
      revisado_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      justificativa_revisao varchar(500) NULL,
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      capturado_em timestamptz NULL,
      recebido_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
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
        (revisado_em IS NULL AND revisado_por IS NULL AND justificativa_revisao IS NULL)
        OR (revisado_em IS NOT NULL AND revisado_por IS NOT NULL)
      )
    );

    CREATE INDEX idx_checkpoints_gps_viagem_frota
      ON checkpoints_gps (viagem_frota_id, recebido_em)
      WHERE viagem_frota_id IS NOT NULL;

    CREATE INDEX idx_checkpoints_gps_deslocamento_svo
      ON checkpoints_gps (deslocamento_svo_id, recebido_em)
      WHERE deslocamento_svo_id IS NOT NULL;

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
          AND lacuna_inicio_em IS NULL AND lacuna_fim_em IS NULL)
        OR
        (tipo = 'LACUNA'
          AND latitude IS NULL AND longitude IS NULL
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
    DROP TABLE IF EXISTS pontos_percurso_gps;
    DROP TABLE IF EXISTS checkpoints_gps;
    DROP TABLE IF EXISTS excecoes_gps_autorizacoes;
  `);
};
