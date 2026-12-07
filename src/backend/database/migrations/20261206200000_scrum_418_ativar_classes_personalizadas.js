exports.up = async function up(knex) {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  const s = knex.ref(schema).toQuery();

  await knex.raw(`
    ALTER TABLE usuarios
      DROP CONSTRAINT IF EXISTS fk_usuarios_perfil_acesso_legado;

    ALTER TABLE usuarios
      DROP CONSTRAINT IF EXISTS chk_usuarios_perfil;
    ALTER TABLE usuarios
      ADD CONSTRAINT chk_usuarios_perfil CHECK (
        perfil IN (
          'ADMINISTRADOR',
          'SOLICITANTE',
          'GESTOR_FROTA',
          'GESTOR_SVO',
          'MOTORISTA_FROTA',
          'MOTORISTA_SVO',
          'INTEGRANTE_SVO',
          'PERSONALIZADO'
        )
      );

    ALTER TABLE usuarios
      DROP CONSTRAINT IF EXISTS chk_usuarios_tipo_usuario;
    ALTER TABLE usuarios
      ADD CONSTRAINT chk_usuarios_tipo_usuario CHECK (
        tipo_usuario = CASE
          WHEN perfil IN ('MOTORISTA_FROTA', 'MOTORISTA_SVO') THEN 'MOTORISTA'
          ELSE perfil
        END
      );

    CREATE OR REPLACE FUNCTION rbac_sincronizar_usuario() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      classe_codigo varchar(50);
    BEGIN
      IF TG_OP = 'INSERT' AND NEW.perfil_acesso_id IS NULL THEN
        SELECT id INTO NEW.perfil_acesso_id
        FROM ${s}.perfis_acesso
        WHERE codigo_legado = NEW.perfil;
      ELSIF TG_OP = 'UPDATE' THEN
        IF NEW.perfil IS DISTINCT FROM OLD.perfil
           AND NEW.perfil_acesso_id = OLD.perfil_acesso_id
           AND NEW.perfil <> 'PERSONALIZADO' THEN
          SELECT id INTO NEW.perfil_acesso_id
          FROM ${s}.perfis_acesso
          WHERE codigo_legado = NEW.perfil;
        END IF;
        IF NEW.perfil_acesso_id IS DISTINCT FROM OLD.perfil_acesso_id THEN
          NEW.versao_autorizacao := OLD.versao_autorizacao + 1;
        END IF;
      END IF;

      IF NEW.perfil_acesso_id IS NOT NULL THEN
        SELECT codigo_legado INTO classe_codigo
        FROM ${s}.perfis_acesso
        WHERE id = NEW.perfil_acesso_id;

        IF FOUND THEN
          IF classe_codigo IS NOT NULL AND NEW.perfil <> classe_codigo THEN
            RAISE EXCEPTION 'A conta vinculada à classe padrão % deve manter o perfil correspondente', classe_codigo
              USING ERRCODE = '23514';
          END IF;
          IF classe_codigo IS NULL AND NEW.perfil IN ('ADMINISTRADOR', 'GESTOR_FROTA', 'GESTOR_SVO') THEN
            RAISE EXCEPTION 'Contas vinculadas a classes personalizadas não podem utilizar perfil gerencial legado'
              USING ERRCODE = '23514';
          END IF;
        END IF;
      END IF;

      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION rbac_proteger_ultimo_administrador() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      administrador_id integer;
    BEGIN
      IF NOT OLD.ativo THEN
        RETURN NULL;
      END IF;

      SELECT id INTO administrador_id
      FROM ${s}.perfis_acesso
      WHERE codigo_legado = 'ADMINISTRADOR';

      IF administrador_id IS NULL OR OLD.perfil_acesso_id <> administrador_id THEN
        RETURN NULL;
      END IF;
      IF TG_OP = 'UPDATE' AND NEW.ativo AND NEW.perfil_acesso_id = administrador_id THEN
        RETURN NULL;
      END IF;

      -- Serializa retiradas concorrentes na mesma linha de perfis_acesso, inclusive em REPEATABLE READ.
      UPDATE ${s}.perfis_acesso SET nome = nome
        WHERE id = administrador_id;

      IF NOT EXISTS (
        SELECT 1 FROM ${s}.usuarios
        WHERE perfil_acesso_id = administrador_id AND ativo AND removido_em IS NULL
      ) THEN
        RAISE EXCEPTION 'Não é possível desativar ou alterar o perfil do último administrador ativo do sistema'
          USING ERRCODE = '23514';
      END IF;

      RETURN NULL;
    END;
    $$;
  `);
};

exports.down = async function down(knex) {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  const s = knex.ref(schema).toQuery();

  const personalizadas = await knex('usuarios as u')
    .join('perfis_acesso as p', 'p.id', 'u.perfil_acesso_id')
    .whereNull('p.codigo_legado')
    .count({ total: '*' })
    .first();

  if (Number(personalizadas?.total ?? 0) > 0) {
    throw new Error(
      'Rollback bloqueado (D67): existem contas vinculadas a classes personalizadas; realoque-as ou utilize roll-forward controlado.',
    );
  }

  await knex.raw(`
    ALTER TABLE usuarios
      ADD CONSTRAINT fk_usuarios_perfil_acesso_legado FOREIGN KEY (perfil_acesso_id, perfil)
        REFERENCES perfis_acesso (id, codigo_legado) ON DELETE RESTRICT;

    ALTER TABLE usuarios
      DROP CONSTRAINT IF EXISTS chk_usuarios_perfil;
    ALTER TABLE usuarios
      ADD CONSTRAINT chk_usuarios_perfil CHECK (
        perfil IN (
          'ADMINISTRADOR',
          'SOLICITANTE',
          'GESTOR_FROTA',
          'GESTOR_SVO',
          'MOTORISTA_FROTA',
          'MOTORISTA_SVO',
          'INTEGRANTE_SVO'
        )
      );

    CREATE OR REPLACE FUNCTION rbac_sincronizar_usuario() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP = 'INSERT' AND NEW.perfil_acesso_id IS NULL THEN
        SELECT id INTO NEW.perfil_acesso_id FROM ${s}.perfis_acesso WHERE codigo_legado = NEW.perfil;
      ELSIF TG_OP = 'UPDATE' THEN
        IF NEW.perfil IS DISTINCT FROM OLD.perfil AND NEW.perfil_acesso_id = OLD.perfil_acesso_id THEN
          SELECT id INTO NEW.perfil_acesso_id FROM ${s}.perfis_acesso WHERE codigo_legado = NEW.perfil;
        END IF;
        IF NEW.perfil_acesso_id IS DISTINCT FROM OLD.perfil_acesso_id THEN
          NEW.versao_autorizacao := OLD.versao_autorizacao + 1;
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$;
  `);
};
