const {
  aplicarPrivilegiosRecuperacaoAcessoSvo,
  DADOS,
  CREDENCIAIS,
  RECUPERACOES_ACESSO,
  CREDENCIAIS_ROTACIONADAS,
} = require('../privilegiosSolicitacoesExternasSvo.cjs');

const SOLICITACOES = 'solicitacoes_svo';

async function bloquearEscritas(knex) {
  await knex.raw('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    SOLICITACOES,
    DADOS,
    CREDENCIAIS,
  ]);
}

exports.up = async (knex) => {
  const {
    rows: [contexto],
  } = await knex.raw('SELECT current_schema() AS schema');
  const appUser = process.env.POSTGRES_APP_USER;
  const bancoDescartavel =
    (process.env.SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL === '1' ||
      process.env.SCRUM263_DB_DESCARTAVEL === '1') &&
    ['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST);

  if (
    (!appUser && !bancoDescartavel) ||
    (appUser && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(appUser))
  ) {
    throw new Error(
      'SCRUM-322: configure POSTGRES_APP_USER para uma role de aplicação separada.',
    );
  }

  await bloquearEscritas(knex);

  await knex.raw(`
    CREATE TABLE ${RECUPERACOES_ACESSO} (
      id serial PRIMARY KEY,
      solicitacao_id integer NOT NULL
        REFERENCES ${CREDENCIAIS}(solicitacao_id) ON DELETE CASCADE,
      codigo_digest varchar(64) NOT NULL UNIQUE
        CHECK (codigo_digest ~ '^[0-9a-f]{64}$'),
      versao_chave integer NOT NULL DEFAULT 1
        CHECK (versao_chave >= 1),
      canal_verificacao varchar(30) NOT NULL
        CHECK (canal_verificacao IN ('TELEFONE_CADASTRADO', 'EMAIL_CADASTRADO', 'PRESENCIAL_DOCUMENTAL')),
      motivo varchar(200) NOT NULL
        CHECK (char_length(btrim(motivo)) BETWEEN 5 AND 200 AND motivo !~ '[[:cntrl:]]'),
      emitido_por integer NOT NULL
        REFERENCES usuarios(id) ON DELETE RESTRICT,
      emitido_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expira_em timestamptz NOT NULL,
      tentativas_falhas integer NOT NULL DEFAULT 0
        CHECK (tentativas_falhas >= 0 AND tentativas_falhas <= 5),
      usado_em timestamptz NULL,
      cancelado_em timestamptz NULL,
      cancelado_motivo varchar(120) NULL,
      CONSTRAINT chk_svo_rec_acesso_janela CHECK (
        expira_em > emitido_em AND expira_em <= emitido_em + interval '2 hours'
      ),
      CONSTRAINT chk_svo_rec_acesso_estado CHECK (
        NOT (usado_em IS NOT NULL AND cancelado_em IS NOT NULL)
      ),
      CONSTRAINT chk_svo_rec_acesso_uso CHECK (
        usado_em IS NULL OR usado_em >= emitido_em
      ),
      CONSTRAINT chk_svo_rec_acesso_cancelamento CHECK (
        (cancelado_em IS NULL AND cancelado_motivo IS NULL)
        OR (
          cancelado_em IS NOT NULL
          AND cancelado_em >= emitido_em
          AND cancelado_motivo IS NOT NULL
          AND char_length(btrim(cancelado_motivo)) >= 3
          AND cancelado_motivo !~ '[[:cntrl:]]'
        )
      )
    );

    CREATE UNIQUE INDEX uq_svo_rec_acesso_ativo
      ON ${RECUPERACOES_ACESSO} (solicitacao_id)
      WHERE usado_em IS NULL AND cancelado_em IS NULL;

    CREATE INDEX idx_svo_rec_acesso_solicitacao
      ON ${RECUPERACOES_ACESSO} (solicitacao_id, emitido_em DESC);

    CREATE TABLE ${CREDENCIAIS_ROTACIONADAS} (
      id serial PRIMARY KEY,
      solicitacao_id integer NOT NULL
        REFERENCES ${CREDENCIAIS}(solicitacao_id) ON DELETE CASCADE,
      recuperacao_id integer NOT NULL UNIQUE
        REFERENCES ${RECUPERACOES_ACESSO}(id) ON DELETE CASCADE,
      sequencia integer NOT NULL
        CHECK (sequencia >= 2),
      segredo_digest varchar(64) NOT NULL
        CHECK (segredo_digest ~ '^[0-9a-f]{64}$'),
      algoritmo_digest varchar(20) NOT NULL DEFAULT 'HMAC-SHA-256'
        CHECK (algoritmo_digest IN ('SHA-256', 'HMAC-SHA-256')),
      versao_credencial integer NOT NULL DEFAULT 1
        CHECK (versao_credencial >= 1),
      emitida_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ultimo_acesso_em timestamptz NULL,
      revogada_em timestamptz NULL,
      revogada_motivo varchar(120) NULL,
      atualizado_em timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_svo_cred_rot_solicitacao_seq UNIQUE (solicitacao_id, sequencia),
      CONSTRAINT chk_svo_cred_rot_revogacao CHECK (
        (revogada_em IS NULL AND revogada_motivo IS NULL)
        OR (
          revogada_em IS NOT NULL
          AND revogada_em >= emitida_em
          AND revogada_motivo IS NOT NULL
          AND char_length(btrim(revogada_motivo)) >= 3
          AND revogada_motivo !~ '[[:cntrl:]]'
        )
      ),
      CONSTRAINT chk_svo_cred_rot_ultimo_acesso CHECK (
        ultimo_acesso_em IS NULL OR ultimo_acesso_em >= emitida_em
      ),
      CONSTRAINT chk_svo_cred_rot_atualizado CHECK (
        atualizado_em >= emitida_em
      )
    );

    CREATE UNIQUE INDEX uq_svo_cred_rot_ativa
      ON ${CREDENCIAIS_ROTACIONADAS} (solicitacao_id)
      WHERE revogada_em IS NULL;

    CREATE INDEX idx_svo_cred_rot_solicitacao_seq
      ON ${CREDENCIAIS_ROTACIONADAS} (solicitacao_id, sequencia DESC);

    CREATE FUNCTION validar_emissao_recuperacao_acesso_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
          FROM ${SOLICITACOES} s
          JOIN ${DADOS} d ON d.solicitacao_id = s.id
          JOIN ${CREDENCIAIS} c ON c.solicitacao_id = s.id
         WHERE s.id = NEW.solicitacao_id
           AND s.canal_origem = 'EXTERNA'
           AND s.excluida_em IS NULL
           AND d.anonimizado_em IS NULL
           AND d.expurgado_em IS NULL
           AND (
             (s.status NOT IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA') AND d.consulta_publica_expira_em IS NULL)
             OR d.consulta_publica_expira_em > NEW.emitido_em
           )
           AND NOT COALESCE(
             (
               SELECT (cr.revogada_em IS NOT NULL AND cr.revogada_motivo IS DISTINCT FROM 'ROTACIONADA_POR_RECUPERACAO')
                 FROM ${CREDENCIAIS_ROTACIONADAS} cr
                WHERE cr.solicitacao_id = c.solicitacao_id
                ORDER BY cr.sequencia DESC
                LIMIT 1
             ),
             (c.revogada_em IS NOT NULL AND c.revogada_motivo IS DISTINCT FROM 'ROTACIONADA_POR_RECUPERACAO')
           )
      ) THEN
        RAISE EXCEPTION 'SCRUM-322: recuperação indisponível para solicitação interna, retida, fora do prazo público ou com credencial revogada administrativamente.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_svo_rec_acesso_validar_insert
      BEFORE INSERT ON ${RECUPERACOES_ACESSO}
      FOR EACH ROW EXECUTE FUNCTION validar_emissao_recuperacao_acesso_svo();

    CREATE FUNCTION proteger_recuperacao_acesso_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF OLD.usado_em IS NOT NULL OR OLD.cancelado_em IS NOT NULL THEN
        RAISE EXCEPTION 'SCRUM-322: código de recuperação finalizado é imutável.'
          USING ERRCODE = '23514';
      END IF;
      IF NEW.tentativas_falhas < OLD.tentativas_falhas THEN
        RAISE EXCEPTION 'SCRUM-322: contador de tentativas de recuperação não pode retroceder.'
          USING ERRCODE = '23514';
      END IF;
      IF NEW.solicitacao_id <> OLD.solicitacao_id
         OR NEW.codigo_digest <> OLD.codigo_digest
         OR NEW.versao_chave <> OLD.versao_chave
         OR NEW.canal_verificacao <> OLD.canal_verificacao
         OR NEW.motivo <> OLD.motivo
         OR NEW.emitido_por <> OLD.emitido_por
         OR NEW.emitido_em <> OLD.emitido_em
         OR NEW.expira_em <> OLD.expira_em THEN
        RAISE EXCEPTION 'SCRUM-322: metadados de emissão da recuperação são imutáveis.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_svo_rec_acesso_proteger_update
      BEFORE UPDATE ON ${RECUPERACOES_ACESSO}
      FOR EACH ROW EXECUTE FUNCTION proteger_recuperacao_acesso_svo();

    CREATE FUNCTION validar_credencial_rotacionada_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
          FROM ${RECUPERACOES_ACESSO} r
          JOIN ${CREDENCIAIS} c ON c.solicitacao_id = r.solicitacao_id
          JOIN ${SOLICITACOES} s ON s.id = r.solicitacao_id
          JOIN ${DADOS} d ON d.solicitacao_id = r.solicitacao_id
         WHERE r.id = NEW.recuperacao_id
           AND r.solicitacao_id = NEW.solicitacao_id
           AND r.usado_em IS NOT NULL
           AND c.revogada_em IS NOT NULL
           AND c.revogada_motivo = 'ROTACIONADA_POR_RECUPERACAO'
           AND s.canal_origem = 'EXTERNA'
           AND s.excluida_em IS NULL
           AND d.anonimizado_em IS NULL
           AND d.expurgado_em IS NULL
           AND (
             (s.status NOT IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA') AND d.consulta_publica_expira_em IS NULL)
             OR d.consulta_publica_expira_em > NEW.emitida_em
           )
           AND NOT EXISTS (
             SELECT 1
               FROM ${CREDENCIAIS_ROTACIONADAS} cr_ant
              WHERE cr_ant.solicitacao_id = NEW.solicitacao_id
                AND cr_ant.revogada_em IS NOT NULL
                AND cr_ant.revogada_motivo IS DISTINCT FROM 'ROTACIONADA_POR_RECUPERACAO'
           )
      ) THEN
        RAISE EXCEPTION 'SCRUM-322: credencial rotacionada exige recuperação concluída, solicitação elegível e ausência de revogação administrativa.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_svo_cred_rot_validar_insert
      BEFORE INSERT ON ${CREDENCIAIS_ROTACIONADAS}
      FOR EACH ROW EXECUTE FUNCTION validar_credencial_rotacionada_svo();

    CREATE FUNCTION proteger_credencial_rotacionada_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.solicitacao_id <> OLD.solicitacao_id
         OR NEW.recuperacao_id <> OLD.recuperacao_id
         OR NEW.sequencia <> OLD.sequencia
         OR NEW.segredo_digest <> OLD.segredo_digest
         OR NEW.algoritmo_digest <> OLD.algoritmo_digest
         OR NEW.versao_credencial <> OLD.versao_credencial
         OR NEW.emitida_em <> OLD.emitida_em THEN
        RAISE EXCEPTION 'SCRUM-322: credencial rotacionada é imutável.'
          USING ERRCODE = '23514';
      END IF;
      IF OLD.revogada_em IS NOT NULL AND (
         NEW.revogada_em IS NULL
         OR NEW.revogada_em <> OLD.revogada_em
         OR NEW.revogada_motivo IS DISTINCT FROM OLD.revogada_motivo
      ) THEN
        RAISE EXCEPTION 'SCRUM-322: revogação de credencial rotacionada é irreversível.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_svo_cred_rot_proteger_update
      BEFORE UPDATE ON ${CREDENCIAIS_ROTACIONADAS}
      FOR EACH ROW EXECUTE FUNCTION proteger_credencial_rotacionada_svo();

    REVOKE ALL ON FUNCTION validar_emissao_recuperacao_acesso_svo() FROM PUBLIC;
    REVOKE ALL ON FUNCTION proteger_recuperacao_acesso_svo() FROM PUBLIC;
    REVOKE ALL ON FUNCTION validar_credencial_rotacionada_svo() FROM PUBLIC;
    REVOKE ALL ON FUNCTION proteger_credencial_rotacionada_svo() FROM PUBLIC;
  `);

  await aplicarPrivilegiosRecuperacaoAcessoSvo(knex, contexto.schema, appUser);
};

exports.down = async (knex) => {
  await bloquearEscritas(knex);

  const temRecuperacoes = await knex(RECUPERACOES_ACESSO).first('id');
  const temRotacionadas = await knex(CREDENCIAIS_ROTACIONADAS).first('id');
  if (temRecuperacoes || temRotacionadas) {
    throw new Error(
      'SCRUM-322: rollback bloqueado porque existem registros de recuperação ou credenciais rotacionadas. Utilize roll-forward.',
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_svo_cred_rot_proteger_update ON ${CREDENCIAIS_ROTACIONADAS};
    DROP TRIGGER IF EXISTS trg_svo_cred_rot_validar_insert ON ${CREDENCIAIS_ROTACIONADAS};
    DROP TRIGGER IF EXISTS trg_svo_rec_acesso_proteger_update ON ${RECUPERACOES_ACESSO};
    DROP TRIGGER IF EXISTS trg_svo_rec_acesso_validar_insert ON ${RECUPERACOES_ACESSO};
    DROP FUNCTION IF EXISTS proteger_credencial_rotacionada_svo();
    DROP FUNCTION IF EXISTS validar_credencial_rotacionada_svo();
    DROP FUNCTION IF EXISTS proteger_recuperacao_acesso_svo();
    DROP FUNCTION IF EXISTS validar_emissao_recuperacao_acesso_svo();
    DROP TABLE IF EXISTS ${CREDENCIAIS_ROTACIONADAS};
    DROP TABLE IF EXISTS ${RECUPERACOES_ACESSO};
  `);
};
