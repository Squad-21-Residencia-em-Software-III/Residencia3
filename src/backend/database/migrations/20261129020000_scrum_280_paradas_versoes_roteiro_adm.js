const SOLICITACOES_VIAGEM = 'solicitacoes_viagem';
const PARADAS = 'solicitacoes_viagem_paradas';
const VERSOES = 'solicitacoes_viagem_roteiro_versoes';

exports.up = async (knex) => {
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [SOLICITACOES_VIAGEM]);

  await knex.raw(`
    ALTER TABLE solicitacoes_viagem
      ADD COLUMN IF NOT EXISTS retornar_origem boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS versao_roteiro integer NOT NULL DEFAULT 1;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_versao_roteiro,
      ADD CONSTRAINT chk_solicitacoes_viagem_versao_roteiro CHECK (versao_roteiro >= 1);

    CREATE TABLE solicitacoes_viagem_paradas (
      id serial PRIMARY KEY,
      solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id) ON DELETE RESTRICT,
      ordem integer NOT NULL,
      endereco varchar(255) NOT NULL,
      latitude double precision NULL,
      longitude double precision NULL,
      estado varchar(20) NOT NULL DEFAULT 'PENDENTE',
      decidido_em timestamptz NULL,
      decidido_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      justificativa_decisao varchar(500) NULL,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      atualizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_solicitacoes_viagem_paradas_ordem UNIQUE (solicitacao_id, ordem),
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
        (estado = 'PENDENTE' AND decidido_em IS NULL AND decidido_por IS NULL AND justificativa_decisao IS NULL)
        OR (estado IN ('REALIZADA', 'NAO_REALIZADA') AND decidido_em IS NOT NULL AND decidido_por IS NOT NULL)
      ),
      CONSTRAINT chk_solicitacoes_viagem_paradas_datas CHECK (atualizado_em >= criado_em)
    );

    CREATE INDEX idx_solicitacoes_viagem_paradas_sol_ordem
      ON solicitacoes_viagem_paradas (solicitacao_id, ordem);

    CREATE FUNCTION proteger_parada_decidida_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.estado <> 'PENDENTE' THEN
          RAISE EXCEPTION 'Parada decidida não pode ser removida do roteiro.' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;

      IF OLD.estado <> 'PENDENTE' AND (
        NEW.solicitacao_id IS DISTINCT FROM OLD.solicitacao_id
        OR NEW.ordem IS DISTINCT FROM OLD.ordem
        OR NEW.endereco IS DISTINCT FROM OLD.endereco
        OR NEW.latitude IS DISTINCT FROM OLD.latitude
        OR NEW.longitude IS DISTINCT FROM OLD.longitude
      ) THEN
        RAISE EXCEPTION 'Parada decidida deve preservar posição e local registrados.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_parada_decidida_adm
      BEFORE UPDATE OR DELETE ON solicitacoes_viagem_paradas
      FOR EACH ROW EXECUTE FUNCTION proteger_parada_decidida_adm();

    REVOKE ALL ON FUNCTION proteger_parada_decidida_adm() FROM PUBLIC;

    CREATE TABLE solicitacoes_viagem_roteiro_versoes (
      id serial PRIMARY KEY,
      solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id) ON DELETE RESTRICT,
      versao integer NOT NULL,
      justificativa varchar(500) NOT NULL,
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      retornar_origem boolean NOT NULL DEFAULT false,
      snapshot_paradas jsonb NOT NULL,
      criado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_solicitacoes_viagem_roteiro_versoes UNIQUE (solicitacao_id, versao),
      CONSTRAINT chk_solicitacoes_viagem_roteiro_versao CHECK (versao >= 1),
      CONSTRAINT chk_solicitacoes_viagem_roteiro_justificativa CHECK (length(btrim(justificativa)) >= 1),
      CONSTRAINT chk_solicitacoes_viagem_roteiro_snapshot CHECK (jsonb_typeof(snapshot_paradas) = 'array')
    );

    CREATE INDEX idx_solicitacoes_viagem_roteiro_versoes_sol
      ON solicitacoes_viagem_roteiro_versoes (solicitacao_id, versao DESC);
  `);
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    SOLICITACOES_VIAGEM,
    PARADAS,
    VERSOES,
  ]);

  const temParadas = await knex(PARADAS).first('id');
  const temVersoes = await knex(VERSOES).first('id');
  if (temParadas || temVersoes) {
    throw new Error(
      'Rollback bloqueado: existem paradas ou versões de roteiro administrativo persistidas. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_proteger_parada_decidida_adm ON solicitacoes_viagem_paradas;
    DROP FUNCTION IF EXISTS proteger_parada_decidida_adm();
    DROP TABLE IF EXISTS solicitacoes_viagem_roteiro_versoes;
    DROP TABLE IF EXISTS solicitacoes_viagem_paradas;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_versao_roteiro,
      DROP COLUMN IF EXISTS versao_roteiro,
      DROP COLUMN IF EXISTS retornar_origem;
  `);
};
