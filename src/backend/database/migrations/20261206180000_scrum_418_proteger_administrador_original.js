/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  const s = knex.ref(schema).toQuery();

  await knex.raw(`
    DROP TRIGGER trg_proteger_ultimo_administrador ON ${s}.usuarios;
    DROP FUNCTION ${s}.proteger_ultimo_administrador();

    CREATE OR REPLACE FUNCTION ${s}.proteger_usuario_removido() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF OLD.removido_em IS NOT NULL THEN
        RAISE EXCEPTION 'SCRUM-408: conta removida definitivamente é imutável e não pode ser editada ou reativada.'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION ${s}.rbac_proteger_ultimo_administrador() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE administrador_id integer;
    BEGIN
      IF NOT OLD.ativo OR OLD.removido_em IS NOT NULL THEN RETURN NULL; END IF;
      SELECT id INTO administrador_id FROM ${s}.perfis_acesso WHERE codigo_legado = 'ADMINISTRADOR';
      IF OLD.perfil_acesso_id IS DISTINCT FROM administrador_id THEN RETURN NULL; END IF;
      IF TG_OP = 'UPDATE' AND NEW.ativo AND NEW.removido_em IS NULL
          AND NEW.perfil_acesso_id = administrador_id THEN RETURN NULL; END IF;

      -- A escrita faz transações com snapshot anterior falharem em REPEATABLE READ.
      UPDATE ${s}.trava_administradores_ativos SET id = true WHERE id;
      IF NOT EXISTS (
        SELECT 1 FROM ${s}.usuarios
        WHERE perfil_acesso_id = administrador_id AND ativo AND removido_em IS NULL
      ) THEN
        RAISE EXCEPTION 'É necessário manter pelo menos um administrador original ativo' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE TRIGGER rbac_proteger_ultimo_administrador
      AFTER UPDATE OF ativo, perfil, perfil_acesso_id, removido_em OR DELETE ON ${s}.usuarios
      FOR EACH ROW EXECUTE FUNCTION ${s}.rbac_proteger_ultimo_administrador();

    CREATE OR REPLACE TRIGGER trg_travar_alteracao_administrativa
      BEFORE UPDATE OF ativo, perfil, perfil_acesso_id, removido_em OR DELETE ON ${s}.usuarios
      FOR EACH STATEMENT EXECUTE FUNCTION ${s}.travar_alteracao_administrativa();
  `);
};

exports.down = async () => {
  throw new Error('SCRUM-418: preserve a proteção do Administrador original. Utilize roll-forward.');
};
