const SOLICITACOES_VIAGEM = 'solicitacoes_viagem';
const SOLICITACOES_SVO = 'solicitacoes_svo';

/**
 * SCRUM-317 — Exclusão lógica rastreável de solicitações (Administrativas e SVO internas).
 *
 * - Mantém o status operacional histórico (diferencia exclusão lógica de cancelamento/recusa/expiração).
 * - Proíbe exclusão lógica de solicitações SVO externas (sujeitas a acompanhamento público e retenção Fase 3).
 * - Proíbe exclusão lógica de solicitações com viagem (viagens_frota) ou ordem de coleta (ordens_svo) vinculada,
 *   e impede vincular novas viagens/ordens a solicitações já excluídas logicamente.
 * - Garante imutabilidade dos metadados e do status após exclusão lógica.
 */
exports.up = async (knex) => {
  await knex.raw(
    'LOCK TABLE ??, ??, viagens_frota, ordens_svo IN ACCESS EXCLUSIVE MODE',
    [SOLICITACOES_VIAGEM, SOLICITACOES_SVO],
  );

  await knex.raw(`
    ALTER TABLE solicitacoes_viagem
      ADD COLUMN excluida_em TIMESTAMPTZ NULL DEFAULT NULL,
      ADD COLUMN excluida_por INTEGER NULL DEFAULT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      ADD COLUMN motivo_exclusao VARCHAR(200) NULL DEFAULT NULL,
      ADD CONSTRAINT chk_solicitacoes_viagem_exclusao_logica CHECK (
        (excluida_em IS NULL AND excluida_por IS NULL AND motivo_exclusao IS NULL)
        OR (
          excluida_em IS NOT NULL
          AND excluida_por IS NOT NULL
          AND motivo_exclusao IS NOT NULL
          AND length(btrim(motivo_exclusao)) BETWEEN 5 AND 200
          AND motivo_exclusao !~ '[[:cntrl:]]'
        )
      ),
      ADD CONSTRAINT chk_solicitacoes_viagem_exclusao_status CHECK (
        excluida_em IS NULL
        OR status IN ('PENDENTE_APROVACAO', 'RECUSADA', 'CANCELADA', 'EXPIRADA')
      );

    ALTER TABLE solicitacoes_svo
      ADD COLUMN excluida_em TIMESTAMPTZ NULL DEFAULT NULL,
      ADD COLUMN excluida_por INTEGER NULL DEFAULT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      ADD COLUMN motivo_exclusao VARCHAR(200) NULL DEFAULT NULL,
      ADD CONSTRAINT chk_solicitacoes_svo_exclusao_logica CHECK (
        (excluida_em IS NULL AND excluida_por IS NULL AND motivo_exclusao IS NULL)
        OR (
          excluida_em IS NOT NULL
          AND excluida_por IS NOT NULL
          AND motivo_exclusao IS NOT NULL
          AND length(btrim(motivo_exclusao)) BETWEEN 5 AND 200
          AND motivo_exclusao !~ '[[:cntrl:]]'
        )
      ),
      ADD CONSTRAINT chk_solicitacoes_svo_exclusao_interna CHECK (
        excluida_em IS NULL OR canal_origem = 'INTERNA'
      ),
      ADD CONSTRAINT chk_solicitacoes_svo_exclusao_status CHECK (
        excluida_em IS NULL
        OR status IN ('EM_TRIAGEM', 'RECUSADA', 'CANCELADA')
      );

    CREATE INDEX idx_solicitacoes_viagem_ativas_saida
      ON solicitacoes_viagem (data_saida_desejada, id)
      WHERE excluida_em IS NULL;

    CREATE INDEX idx_solicitacoes_svo_ativas_status_id
      ON solicitacoes_svo (status, id DESC)
      WHERE excluida_em IS NULL;

    CREATE FUNCTION proteger_exclusao_logica_solicitacoes()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
    AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND OLD.excluida_em IS NOT NULL THEN
        IF NEW.excluida_em IS DISTINCT FROM OLD.excluida_em
          OR NEW.excluida_por IS DISTINCT FROM OLD.excluida_por
          OR NEW.motivo_exclusao IS DISTINCT FROM OLD.motivo_exclusao
          OR NEW.status IS DISTINCT FROM OLD.status
        THEN
          RAISE EXCEPTION 'Solicitação excluída logicamente não pode ser alterada ou reativada.'
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.excluida_em IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.excluida_em IS NULL) THEN
        IF TG_TABLE_NAME = 'solicitacoes_viagem' THEN
          IF EXISTS (SELECT 1 FROM viagens_frota WHERE solicitacao_id = NEW.id) THEN
            RAISE EXCEPTION 'Solicitação com viagem vinculada não pode ser excluída logicamente.'
              USING ERRCODE = '23514';
          END IF;
        ELSIF TG_TABLE_NAME = 'solicitacoes_svo' THEN
          IF EXISTS (SELECT 1 FROM ordens_svo WHERE solicitacao_id = NEW.id) THEN
            RAISE EXCEPTION 'Solicitação SVO com ordem de coleta vinculada não pode ser excluída logicamente.'
              USING ERRCODE = '23514';
          END IF;
        END IF;
      END IF;

      RETURN NEW;
    END $$;

    CREATE FUNCTION impedir_vinculo_solicitacao_excluida()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
    AS $$
    DECLARE
      v_excluida_em TIMESTAMPTZ;
    BEGIN
      IF TG_TABLE_NAME = 'viagens_frota' AND NEW.solicitacao_id IS NOT NULL THEN
        -- FOR SHARE conflita com FOR NO KEY UPDATE/FOR UPDATE do UPDATE de excluida_em,
        -- eliminando write-skew MVCC entre exclusão lógica e criação/reassociação de vínculo
        -- sem introduzir lock global nem alterar a ordem canônica solicitação -> viagem.
        SELECT excluida_em INTO v_excluida_em
          FROM solicitacoes_viagem
         WHERE id = NEW.solicitacao_id
         FOR SHARE;
        IF v_excluida_em IS NOT NULL THEN
          RAISE EXCEPTION 'Não é possível vincular viagem a uma solicitação excluída logicamente.'
            USING ERRCODE = '23514';
        END IF;
      ELSIF TG_TABLE_NAME = 'ordens_svo' AND NEW.solicitacao_id IS NOT NULL THEN
        SELECT excluida_em INTO v_excluida_em
          FROM solicitacoes_svo
         WHERE id = NEW.solicitacao_id
         FOR SHARE;
        IF v_excluida_em IS NOT NULL THEN
          RAISE EXCEPTION 'Não é possível vincular ordem de coleta a uma solicitação SVO excluída logicamente.'
            USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    REVOKE ALL ON FUNCTION proteger_exclusao_logica_solicitacoes() FROM PUBLIC;
    REVOKE ALL ON FUNCTION impedir_vinculo_solicitacao_excluida() FROM PUBLIC;

    CREATE TRIGGER trg_proteger_exclusao_logica_solicitacao_viagem
      BEFORE INSERT OR UPDATE ON solicitacoes_viagem
      FOR EACH ROW EXECUTE FUNCTION proteger_exclusao_logica_solicitacoes();

    CREATE TRIGGER trg_proteger_exclusao_logica_solicitacao_svo
      BEFORE INSERT OR UPDATE ON solicitacoes_svo
      FOR EACH ROW EXECUTE FUNCTION proteger_exclusao_logica_solicitacoes();

    CREATE TRIGGER trg_impedir_viagem_solicitacao_excluida
      BEFORE INSERT OR UPDATE OF solicitacao_id ON viagens_frota
      FOR EACH ROW EXECUTE FUNCTION impedir_vinculo_solicitacao_excluida();

    CREATE TRIGGER trg_impedir_ordem_solicitacao_svo_excluida
      BEFORE INSERT OR UPDATE OF solicitacao_id ON ordens_svo
      FOR EACH ROW EXECUTE FUNCTION impedir_vinculo_solicitacao_excluida();

    -- Propaga somente SELECT (excluida_em) para roles restritas de expiração já provisionadas
    -- em bancos existentes (upgrade antes do reprovisionamento), sem ampliar outros privilégios.
    DO $$
    DECLARE
      v_role name;
    BEGIN
      FOR v_role IN
        SELECT DISTINCT r.rolname
          FROM pg_roles r
          JOIN information_schema.column_privileges cp_sel
            ON cp_sel.grantee = r.rolname
           AND cp_sel.table_schema = current_schema()
           AND cp_sel.table_name = 'solicitacoes_viagem'
           AND cp_sel.column_name = 'data_saida_desejada'
           AND cp_sel.privilege_type = 'SELECT'
          JOIN information_schema.column_privileges cp_upd
            ON cp_upd.grantee = r.rolname
           AND cp_upd.table_schema = current_schema()
           AND cp_upd.table_name = 'solicitacoes_viagem'
           AND cp_upd.column_name = 'status'
           AND cp_upd.privilege_type = 'UPDATE'
         WHERE NOT r.rolsuper
           AND NOT has_table_privilege(r.oid, format('%I.solicitacoes_viagem', current_schema()), 'SELECT')
      LOOP
        EXECUTE format(
          'GRANT SELECT (excluida_em) ON TABLE %I.solicitacoes_viagem TO %I',
          current_schema(),
          v_role
        );
      END LOOP;
    END $$;
  `);
};

exports.down = async (knex) => {
  await knex.raw(
    'LOCK TABLE ??, ??, viagens_frota, ordens_svo IN ACCESS EXCLUSIVE MODE',
    [SOLICITACOES_VIAGEM, SOLICITACOES_SVO],
  );

  const [excluidaAdm, excluidaSvo] = await Promise.all([
    knex(SOLICITACOES_VIAGEM).whereNotNull('excluida_em').first('id'),
    knex(SOLICITACOES_SVO).whereNotNull('excluida_em').first('id'),
  ]);
  if (excluidaAdm || excluidaSvo) {
    throw new Error(
      'SCRUM-317: rollback bloqueado porque existem solicitações excluídas logicamente. Utilize roll-forward.',
    );
  }

  await knex.raw(`
    DROP TRIGGER trg_impedir_ordem_solicitacao_svo_excluida ON ordens_svo;
    DROP TRIGGER trg_impedir_viagem_solicitacao_excluida ON viagens_frota;
    DROP TRIGGER trg_proteger_exclusao_logica_solicitacao_svo ON solicitacoes_svo;
    DROP TRIGGER trg_proteger_exclusao_logica_solicitacao_viagem ON solicitacoes_viagem;
    DROP FUNCTION impedir_vinculo_solicitacao_excluida();
    DROP FUNCTION proteger_exclusao_logica_solicitacoes();
    DROP INDEX idx_solicitacoes_svo_ativas_status_id;
    DROP INDEX idx_solicitacoes_viagem_ativas_saida;

    ALTER TABLE solicitacoes_svo
      DROP CONSTRAINT chk_solicitacoes_svo_exclusao_status,
      DROP CONSTRAINT chk_solicitacoes_svo_exclusao_interna,
      DROP CONSTRAINT chk_solicitacoes_svo_exclusao_logica,
      DROP COLUMN motivo_exclusao,
      DROP COLUMN excluida_por,
      DROP COLUMN excluida_em;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT chk_solicitacoes_viagem_exclusao_status,
      DROP CONSTRAINT chk_solicitacoes_viagem_exclusao_logica,
      DROP COLUMN motivo_exclusao,
      DROP COLUMN excluida_por,
      DROP COLUMN excluida_em;
  `);
};
