exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw(`
    CREATE TABLE pedidos_confirmacao_parada_adm (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      viagem_frota_id integer NOT NULL REFERENCES viagens_frota(id) ON DELETE RESTRICT,
      solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id) ON DELETE RESTRICT,
      parada_id integer NOT NULL,
      versao_roteiro integer NOT NULL CHECK (versao_roteiro >= 1),
      motorista_id integer NOT NULL REFERENCES motoristas(id) ON DELETE RESTRICT,
      solicitado_por integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      apresentado_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      sessao_apresentacao varchar(128) NULL,
      sessao_apresentacao_versao integer NULL CHECK (sessao_apresentacao_versao IS NULL OR sessao_apresentacao_versao >= 1),
      sessao_apresentacao_expira_em timestamptz NULL,
      apresentado_em timestamptz NULL,
      registrado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      respondido_em timestamptz NULL,
      origem_decisao varchar(20) NULL,
      chave_idempotencia uuid NULL,
      hash_decisao bytea NULL CHECK (hash_decisao IS NULL OR octet_length(hash_decisao) = 32),
      invalidado_em timestamptz NULL,
      motivo_invalidacao varchar(100) NULL,
      CONSTRAINT fk_pedido_conf_parada_viagem FOREIGN KEY (viagem_frota_id, solicitacao_id)
        REFERENCES viagens_frota (id, solicitacao_id) ON DELETE RESTRICT,
      CONSTRAINT fk_pedido_conf_parada_item FOREIGN KEY (solicitacao_id, parada_id)
        REFERENCES solicitacoes_viagem_paradas (solicitacao_id, id) ON DELETE RESTRICT,
      CONSTRAINT fk_pedido_conf_parada_versao FOREIGN KEY (solicitacao_id, versao_roteiro, parada_id)
        REFERENCES solicitacoes_viagem_roteiro_paradas (solicitacao_id, versao, parada_id) ON DELETE RESTRICT,
      CONSTRAINT chk_pedido_conf_parada_origem CHECK (
        origem_decisao IS NULL OR origem_decisao IN ('MANUAL', 'AUTOMATICA')
      ),
      CONSTRAINT chk_pedido_conf_parada_estado CHECK (
        NOT (respondido_em IS NOT NULL AND invalidado_em IS NOT NULL)
      ),
      CONSTRAINT chk_pedido_conf_parada_apresentacao CHECK (
        (
          apresentado_em IS NULL
          AND apresentado_por IS NULL
          AND sessao_apresentacao IS NULL
          AND sessao_apresentacao_versao IS NULL
          AND sessao_apresentacao_expira_em IS NULL
        )
        OR (
          apresentado_em IS NOT NULL
          AND apresentado_por IS NOT NULL
          AND sessao_apresentacao IS NOT NULL
          AND length(btrim(sessao_apresentacao)) > 0
          AND sessao_apresentacao_versao IS NOT NULL
          AND sessao_apresentacao_versao >= 1
          AND sessao_apresentacao_expira_em IS NOT NULL
          AND isfinite(apresentado_em)
          AND isfinite(sessao_apresentacao_expira_em)
          AND apresentado_em >= registrado_em
        )
      ),
      CONSTRAINT chk_pedido_conf_parada_invalidacao CHECK (
        (invalidado_em IS NULL AND motivo_invalidacao IS NULL)
        OR (
          invalidado_em IS NOT NULL
          AND motivo_invalidacao IS NOT NULL
          AND length(btrim(motivo_invalidacao)) > 0
          AND isfinite(invalidado_em)
          AND invalidado_em >= registrado_em
        )
      ),
      CONSTRAINT chk_pedido_conf_parada_datas CHECK (
        isfinite(registrado_em)
        AND (
          (respondido_em IS NULL AND origem_decisao IS NULL AND hash_decisao IS NULL)
          OR (
            respondido_em IS NOT NULL
            AND origem_decisao IS NOT NULL
            AND isfinite(respondido_em)
            AND respondido_em >= registrado_em
          )
        )
      )
    );

    CREATE UNIQUE INDEX uq_pedido_conf_parada_aberto
      ON pedidos_confirmacao_parada_adm (viagem_frota_id, parada_id)
      WHERE respondido_em IS NULL AND invalidado_em IS NULL;

    CREATE UNIQUE INDEX uq_pedido_conf_parada_decidido
      ON pedidos_confirmacao_parada_adm (viagem_frota_id, parada_id)
      WHERE respondido_em IS NOT NULL;

    CREATE UNIQUE INDEX uq_pedido_conf_parada_chave
      ON pedidos_confirmacao_parada_adm (viagem_frota_id, chave_idempotencia)
      WHERE chave_idempotencia IS NOT NULL;

    CREATE FUNCTION proteger_pedido_confirmacao_parada_adm()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        NEW.registrado_em := clock_timestamp();
        IF NEW.apresentado_em IS NOT NULL THEN
          NEW.apresentado_em := GREATEST(NEW.registrado_em, clock_timestamp());
        END IF;
        IF NEW.respondido_em IS NOT NULL THEN
          NEW.respondido_em := GREATEST(COALESCE(NEW.apresentado_em, NEW.registrado_em), clock_timestamp());
        END IF;
        IF NEW.invalidado_em IS NOT NULL THEN
          NEW.invalidado_em := GREATEST(NEW.registrado_em, clock_timestamp());
        END IF;
        RETURN NEW;
      END IF;

      IF ROW(OLD.id, OLD.viagem_frota_id, OLD.solicitacao_id, OLD.parada_id,
             OLD.versao_roteiro, OLD.motorista_id, OLD.solicitado_por, OLD.registrado_em)
         IS DISTINCT FROM
         ROW(NEW.id, NEW.viagem_frota_id, NEW.solicitacao_id, NEW.parada_id,
             NEW.versao_roteiro, NEW.motorista_id, NEW.solicitado_por, NEW.registrado_em) THEN
        RAISE EXCEPTION 'Identidade do pedido de confirmação de parada é imutável.' USING ERRCODE = '23514';
      END IF;

      IF OLD.apresentado_em IS NOT NULL AND ROW(
           OLD.apresentado_em,
           OLD.apresentado_por,
           OLD.sessao_apresentacao,
           OLD.sessao_apresentacao_versao,
           OLD.sessao_apresentacao_expira_em
         ) IS DISTINCT FROM ROW(
           NEW.apresentado_em,
           NEW.apresentado_por,
           NEW.sessao_apresentacao,
           NEW.sessao_apresentacao_versao,
           NEW.sessao_apresentacao_expira_em
         ) THEN
        RAISE EXCEPTION 'Apresentação do pedido de confirmação de parada é imutável.' USING ERRCODE = '23514';
      END IF;

      IF OLD.respondido_em IS NOT NULL OR OLD.invalidado_em IS NOT NULL THEN
        RAISE EXCEPTION 'Estado terminal do pedido de confirmação de parada é imutável.' USING ERRCODE = '23514';
      END IF;

      IF OLD.apresentado_em IS NULL AND NEW.apresentado_em IS NOT NULL THEN
        NEW.apresentado_em := GREATEST(OLD.registrado_em, clock_timestamp());
      END IF;
      IF NEW.respondido_em IS NOT NULL THEN
        NEW.respondido_em := GREATEST(COALESCE(NEW.apresentado_em, OLD.registrado_em), clock_timestamp());
      END IF;
      IF NEW.invalidado_em IS NOT NULL THEN
        NEW.invalidado_em := GREATEST(OLD.registrado_em, clock_timestamp());
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_pedido_confirmacao_parada_adm
      BEFORE INSERT OR UPDATE ON pedidos_confirmacao_parada_adm
      FOR EACH ROW EXECUTE FUNCTION proteger_pedido_confirmacao_parada_adm();

    REVOKE ALL ON FUNCTION proteger_pedido_confirmacao_parada_adm() FROM PUBLIC;
  `);

  const appUser = process.env.POSTGRES_APP_USER || 'frotas_app';
  const { rows: [role] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [appUser]);
  if (role) {
    await knex.raw('REVOKE ALL ON TABLE pedidos_confirmacao_parada_adm FROM PUBLIC, ??', [appUser]);
    await knex.raw('GRANT SELECT, INSERT ON TABLE pedidos_confirmacao_parada_adm TO ??', [appUser]);
    await knex.raw(
      'GRANT UPDATE (apresentado_em, apresentado_por, sessao_apresentacao, sessao_apresentacao_versao, sessao_apresentacao_expira_em, respondido_em, origem_decisao, chave_idempotencia, hash_decisao, invalidado_em, motivo_invalidacao) ON TABLE pedidos_confirmacao_parada_adm TO ??',
      [appUser],
    );
    await knex.raw('GRANT USAGE ON SEQUENCE pedidos_confirmacao_parada_adm_id_seq TO ??', [appUser]);
  }
};

exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.raw('LOCK TABLE pedidos_confirmacao_parada_adm IN ACCESS EXCLUSIVE MODE');
  const { rows: [historico] } = await knex.raw(
    'SELECT EXISTS (SELECT 1 FROM pedidos_confirmacao_parada_adm) AS possui_dados',
  );
  if (historico.possui_dados) {
    throw new Error(
      'SCRUM-285: rollback bloqueado porque existem pedidos de confirmação de parada persistidos. Utilize roll-forward.',
    );
  }
  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_proteger_pedido_confirmacao_parada_adm ON pedidos_confirmacao_parada_adm;
    DROP FUNCTION IF EXISTS proteger_pedido_confirmacao_parada_adm();
    DROP TABLE IF EXISTS pedidos_confirmacao_parada_adm;
  `);
};
