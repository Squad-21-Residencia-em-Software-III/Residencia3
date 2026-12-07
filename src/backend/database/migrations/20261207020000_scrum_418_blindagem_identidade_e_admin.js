'use strict';

async function schemaAtual(knex) {
  const { rows } = await knex.raw('SELECT current_schema() AS schema');
  return rows[0]?.schema || 'public';
}

function ident(knex, valor) {
  return knex.ref(valor).toQuery();
}

/**
 * SCRUM-418: blindagem definitiva no banco contra escalada indireta por identidade operacional
 * e consolidação da proteção do Administrador original / último administrador ativo (SCRUM-408 + D26/D36).
 */
exports.up = async function up(knex) {
  const schema = await schemaAtual(knex);
  const s = ident(knex, schema);

  await knex.raw(`
    CREATE OR REPLACE FUNCTION ${s}.rbac_sincronizar_usuario() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      classe_antiga_codigo varchar(50);
      classe_nova_codigo varchar(50);
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.perfil_acesso_id IS NULL THEN
          IF NEW.perfil = 'PERSONALIZADO' THEN
            RAISE EXCEPTION 'Contas vinculadas a classes personalizadas exigem perfil_acesso_id explícito'
              USING ERRCODE = '23514';
          END IF;
          SELECT id INTO NEW.perfil_acesso_id
          FROM ${s}.perfis_acesso
          WHERE codigo_legado = NEW.perfil;
        END IF;
      ELSIF TG_OP = 'UPDATE' THEN
        SELECT codigo_legado INTO classe_antiga_codigo
        FROM ${s}.perfis_acesso
        WHERE id = OLD.perfil_acesso_id;

        -- Identidade operacional independente (D36): contas vinculadas a classes personalizadas
        -- NUNCA têm perfil_acesso_id substituído automaticamente ao alterar o campo perfil.
        IF classe_antiga_codigo IS NOT NULL
           AND NEW.perfil IS DISTINCT FROM OLD.perfil
           AND NEW.perfil_acesso_id = OLD.perfil_acesso_id THEN
          IF NEW.perfil = 'PERSONALIZADO' THEN
            RAISE EXCEPTION 'Informe explicitamente o perfil_acesso_id da classe personalizada'
              USING ERRCODE = '23514';
          END IF;
          SELECT id INTO NEW.perfil_acesso_id
          FROM ${s}.perfis_acesso
          WHERE codigo_legado = NEW.perfil;
        END IF;

        IF NEW.perfil_acesso_id IS DISTINCT FROM OLD.perfil_acesso_id THEN
          NEW.versao_autorizacao := OLD.versao_autorizacao + 1;
        END IF;
      END IF;

      IF NEW.perfil_acesso_id IS NULL THEN
        RAISE EXCEPTION 'Toda conta deve possuir uma classe de acesso válida'
          USING ERRCODE = '23514';
      END IF;

      SELECT codigo_legado INTO classe_nova_codigo
      FROM ${s}.perfis_acesso
      WHERE id = NEW.perfil_acesso_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Classe de acesso inexistente'
          USING ERRCODE = '23503';
      END IF;

      IF classe_nova_codigo IS NOT NULL AND NEW.perfil <> classe_nova_codigo THEN
        RAISE EXCEPTION 'A conta vinculada à classe padrão % deve manter o perfil correspondente', classe_nova_codigo
          USING ERRCODE = '23514';
      END IF;

      IF classe_nova_codigo IS NULL AND NEW.perfil IN ('ADMINISTRADOR', 'GESTOR_FROTA', 'GESTOR_SVO') THEN
        RAISE EXCEPTION 'Contas vinculadas a classes personalizadas não podem utilizar perfil gerencial legado'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION ${s}.rbac_proteger_ultimo_administrador() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      administrador_id integer;
    BEGIN
      IF NOT OLD.ativo OR OLD.removido_em IS NOT NULL THEN
        RETURN NULL;
      END IF;

      SELECT id INTO administrador_id
      FROM ${s}.perfis_acesso
      WHERE codigo_legado = 'ADMINISTRADOR';

      IF administrador_id IS NULL OR OLD.perfil_acesso_id IS DISTINCT FROM administrador_id THEN
        RETURN NULL;
      END IF;

      IF TG_OP = 'UPDATE'
         AND NEW.ativo
         AND NEW.removido_em IS NULL
         AND NEW.perfil_acesso_id = administrador_id THEN
        RETURN NULL;
      END IF;

      -- Serializa retiradas concorrentes na tabela dedicada sem disputar lock de leitura/edição de perfis_acesso
      -- e força falha de serialização em transações REPEATABLE READ com snapshot anterior.
      UPDATE ${s}.trava_administradores_ativos SET id = true WHERE id;

      IF NOT EXISTS (
        SELECT 1
        FROM ${s}.usuarios
        WHERE perfil_acesso_id = administrador_id
          AND ativo
          AND removido_em IS NULL
      ) THEN
        RAISE EXCEPTION 'É necessário manter pelo menos um administrador original ativo'
          USING ERRCODE = '23514';
      END IF;

      RETURN NULL;
    END;
    $$;

    CREATE OR REPLACE TRIGGER rbac_proteger_ultimo_administrador
      AFTER UPDATE OF ativo, perfil, perfil_acesso_id, removido_em OR DELETE ON ${s}.usuarios
      FOR EACH ROW EXECUTE FUNCTION ${s}.rbac_proteger_ultimo_administrador();
  `);
};

exports.down = async function down() {
  throw new Error(
    'SCRUM-418: rollback bloqueado para preservar a blindagem contra escalada por identidade operacional e a proteção do último Administrador original ativo. Utilize roll-forward.',
  );
};
