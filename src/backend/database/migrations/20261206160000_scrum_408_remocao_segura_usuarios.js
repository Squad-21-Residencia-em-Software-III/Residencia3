/**
 * SCRUM-408 — Remoção segura de usuários com preservação de vínculos e auditoria.
 *
 * Permite diferenciar:
 * - desativação reversível (ativo = false, removido_em IS NULL),
 * - arquivamento definitivo (ativo = false, removido_em IS NOT NULL, e-mail liberado sem misturar identidades),
 * - exclusão física (somente para contas comprovadamente sem dependências históricas/operacionais).
 */

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.raw('LOCK TABLE usuarios IN ACCESS EXCLUSIVE MODE');

  await knex.raw(`
    ALTER TABLE usuarios
      ADD COLUMN removido_em timestamptz NULL,
      ADD COLUMN removido_por integer NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      ADD COLUMN motivo_remocao varchar(200) NULL,
      ADD COLUMN email_removido_sha256 char(64) NULL,
      ADD CONSTRAINT chk_usuarios_remocao_segura CHECK (
        (
          removido_em IS NULL
          AND removido_por IS NULL
          AND motivo_remocao IS NULL
          AND email_removido_sha256 IS NULL
        )
        OR (
          removido_em IS NOT NULL
          AND removido_por IS NOT NULL
          AND removido_por <> id
          AND ativo = false
          AND motivo_remocao IS NOT NULL
          AND char_length(btrim(motivo_remocao)) BETWEEN 5 AND 200
          AND motivo_remocao !~ '[[:cntrl:]]'
          AND email_removido_sha256 IS NOT NULL
          AND email_removido_sha256 ~ '^[0-9a-f]{64}$'
          AND email = ('removido+' || id || '@arquivado.fsph.invalid')
        )
      );

    CREATE INDEX idx_usuarios_nao_removidos_nome
      ON usuarios (nome)
      WHERE removido_em IS NULL;

    CREATE INDEX idx_usuarios_removidos_em
      ON usuarios (removido_em DESC)
      WHERE removido_em IS NOT NULL;

    CREATE FUNCTION proteger_usuario_removido()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF OLD.removido_em IS NOT NULL THEN
        RAISE EXCEPTION 'SCRUM-408: conta removida definitivamente é imutável e não pode ser editada ou reativada.'
          USING ERRCODE = '23514';
      END IF;

      IF NEW.removido_em IS NOT NULL AND OLD.perfil = 'ADMINISTRADOR' AND OLD.ativo = true THEN
        IF NOT EXISTS (
          SELECT 1
            FROM usuarios
           WHERE perfil = 'ADMINISTRADOR'
             AND ativo = true
             AND removido_em IS NULL
             AND id <> OLD.id
        ) THEN
          RAISE EXCEPTION 'SCRUM-408: não é possível remover o último administrador ativo do sistema.'
            USING ERRCODE = '23514';
        END IF;
      END IF;

      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_usuario_removido
      BEFORE UPDATE ON usuarios
      FOR EACH ROW EXECUTE FUNCTION proteger_usuario_removido();

    REVOKE ALL ON FUNCTION proteger_usuario_removido() FROM PUBLIC;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('LOCK TABLE usuarios IN ACCESS EXCLUSIVE MODE');

  const temRemovidos = await knex('usuarios').whereNotNull('removido_em').first('id');
  if (temRemovidos) {
    throw new Error(
      'SCRUM-408: rollback bloqueado porque existem usuários arquivados definitivamente. Utilize roll-forward.',
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_proteger_usuario_removido ON usuarios;
    DROP FUNCTION IF EXISTS proteger_usuario_removido();
    DROP INDEX IF EXISTS idx_usuarios_removidos_em;
    DROP INDEX IF EXISTS idx_usuarios_nao_removidos_nome;
    ALTER TABLE usuarios
      DROP CONSTRAINT IF EXISTS chk_usuarios_remocao_segura,
      DROP COLUMN IF EXISTS email_removido_sha256,
      DROP COLUMN IF EXISTS motivo_remocao,
      DROP COLUMN IF EXISTS removido_por,
      DROP COLUMN IF EXISTS removido_em;
  `);
};
