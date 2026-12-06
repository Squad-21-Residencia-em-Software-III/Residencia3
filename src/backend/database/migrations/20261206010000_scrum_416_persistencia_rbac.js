const catalogo = require('../catalogos/20261206010000_rbac.cjs');
const aplicarPrivilegiosRbac = require('../privilegiosRbac.cjs');

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  const s = knex.ref(schema).toQuery();

  await knex.raw(`
    CREATE TABLE perfis_acesso (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      codigo_legado varchar(50) UNIQUE CHECK (codigo_legado IN (
        'ADMINISTRADOR', 'GESTOR_FROTA', 'GESTOR_SVO', 'SOLICITANTE',
        'MOTORISTA_FROTA', 'MOTORISTA_SVO', 'INTEGRANTE_SVO'
      )),
      nome varchar(100) NOT NULL CHECK (nome <> '' AND nome !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
      descricao text NOT NULL DEFAULT '',
      estado varchar(12) NOT NULL DEFAULT 'ATIVO'
        CHECK (estado IN ('ATIVO', 'DESATIVADO', 'ARQUIVADO')),
      versao_permissoes integer NOT NULL DEFAULT 1 CHECK (versao_permissoes >= 1),
      criado_em timestamptz NOT NULL DEFAULT now(),
      atualizado_em timestamptz NOT NULL DEFAULT now(),
      UNIQUE (id, estado),
      UNIQUE (id, codigo_legado)
    );
    CREATE UNIQUE INDEX uq_perfis_acesso_nome ON perfis_acesso (lower(nome));

    CREATE TABLE permissoes (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      codigo varchar(100) NOT NULL UNIQUE CHECK (codigo ~ '^[a-z_]+[.][a-z_]+$'),
      modulo varchar(50) NOT NULL,
      nome varchar(125) NOT NULL,
      descricao text NOT NULL,
      sensivel boolean NOT NULL DEFAULT false,
      bloqueada boolean NOT NULL DEFAULT false,
      reservada boolean NOT NULL DEFAULT false
    );

    CREATE TABLE permissao_escopos (
      permissao_id integer NOT NULL REFERENCES permissoes(id) ON DELETE RESTRICT,
      operacao varchar(8) NOT NULL CHECK (operacao IN ('ADM', 'SVO', 'GLOBAL')),
      alcance varchar(12) NOT NULL CHECK (alcance IN ('OPERACAO', 'PROPRIO', 'VINCULADO', 'UNIDADES', 'GLOBAL')),
      CHECK (operacao <> 'GLOBAL' OR alcance IN ('GLOBAL', 'PROPRIO')),
      CHECK (alcance <> 'GLOBAL' OR operacao = 'GLOBAL'),
      PRIMARY KEY (permissao_id, operacao, alcance)
    );

    CREATE TABLE perfil_permissoes (
      perfil_acesso_id integer NOT NULL REFERENCES perfis_acesso(id) ON DELETE RESTRICT,
      permissao_id integer NOT NULL,
      operacao varchar(8) NOT NULL,
      alcance varchar(12) NOT NULL,
      PRIMARY KEY (perfil_acesso_id, permissao_id, operacao),
      FOREIGN KEY (permissao_id, operacao, alcance)
        REFERENCES permissao_escopos(permissao_id, operacao, alcance) ON DELETE RESTRICT
    );
    CREATE INDEX ix_perfil_permissoes_escopo ON perfil_permissoes (permissao_id, operacao, alcance);

    ALTER TABLE usuarios
      ADD COLUMN perfil_acesso_id integer,
      ADD COLUMN versao_autorizacao integer NOT NULL DEFAULT 1 CHECK (versao_autorizacao >= 1),
      ADD COLUMN estado_perfil_acesso varchar(12) GENERATED ALWAYS AS ('ATIVO') STORED;
    ALTER TABLE auditorias
      ADD COLUMN detalhes_rbac jsonb CHECK (jsonb_typeof(detalhes_rbac) = 'object');
  `);

  await catalogo.preencher(knex);

  await knex.raw(`
    UPDATE usuarios u SET perfil_acesso_id = p.id FROM perfis_acesso p WHERE p.codigo_legado = u.perfil;
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM usuarios WHERE perfil_acesso_id IS NULL) THEN
        RAISE EXCEPTION 'SCRUM-416: há contas com perfil legado sem classe equivalente';
      END IF;
    END;
    $$;
    ALTER TABLE usuarios
      ALTER COLUMN perfil_acesso_id SET NOT NULL,
      ADD CONSTRAINT fk_usuarios_perfil_acesso_ativo FOREIGN KEY (perfil_acesso_id, estado_perfil_acesso)
        REFERENCES perfis_acesso (id, estado) ON DELETE RESTRICT,
      ADD CONSTRAINT fk_usuarios_perfil_acesso_legado FOREIGN KEY (perfil_acesso_id, perfil)
        REFERENCES perfis_acesso (id, codigo_legado) ON DELETE RESTRICT;
    CREATE INDEX ix_usuarios_perfil_acesso ON usuarios (perfil_acesso_id);
    CREATE INDEX ix_usuarios_rbac_admin_ativo ON usuarios (perfil_acesso_id) WHERE ativo;

    CREATE FUNCTION rbac_sincronizar_usuario() RETURNS trigger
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
    CREATE TRIGGER rbac_sincronizar_usuario BEFORE INSERT OR UPDATE OF perfil, perfil_acesso_id ON usuarios
      FOR EACH ROW EXECUTE FUNCTION rbac_sincronizar_usuario();

    CREATE FUNCTION rbac_proteger_classe() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Use o arquivamento para preservar a classe de acesso' USING ERRCODE = '23514';
      END IF;
      IF NEW.id <> OLD.id OR NEW.codigo_legado IS DISTINCT FROM OLD.codigo_legado THEN
        RAISE EXCEPTION 'A identidade técnica da classe é imutável' USING ERRCODE = '23514';
      END IF;
      IF OLD.codigo_legado = 'ADMINISTRADOR'
        AND (to_jsonb(NEW) - 'nome') IS DISTINCT FROM (to_jsonb(OLD) - 'nome') THEN
        RAISE EXCEPTION 'Somente o nome do Administrador original pode ser alterado' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER rbac_proteger_classe BEFORE UPDATE OR DELETE ON perfis_acesso
      FOR EACH ROW EXECUTE FUNCTION rbac_proteger_classe();

    CREATE FUNCTION rbac_proteger_concessao() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP <> 'INSERT' AND EXISTS (
        SELECT 1 FROM ${s}.perfis_acesso WHERE id = OLD.perfil_acesso_id AND codigo_legado = 'ADMINISTRADOR'
      ) THEN
        RAISE EXCEPTION 'As concessões do Administrador original são imutáveis' USING ERRCODE = '23514';
      END IF;
      IF TG_OP <> 'DELETE' AND (
        EXISTS (SELECT 1 FROM ${s}.perfis_acesso WHERE id = NEW.perfil_acesso_id AND codigo_legado = 'ADMINISTRADOR')
        OR EXISTS (SELECT 1 FROM ${s}.permissoes WHERE id = NEW.permissao_id AND (reservada OR bloqueada))
      ) THEN
        RAISE EXCEPTION 'Concessão bloqueada pelo catálogo ou reservada ao Administrador original' USING ERRCODE = '23514';
      END IF;
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END;
    $$;
    CREATE TRIGGER rbac_proteger_concessao BEFORE INSERT OR UPDATE OR DELETE ON perfil_permissoes
      FOR EACH ROW EXECUTE FUNCTION rbac_proteger_concessao();

    CREATE FUNCTION rbac_proteger_ultimo_administrador() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE administrador_id integer;
    BEGIN
      IF NOT OLD.ativo OR OLD.perfil <> 'ADMINISTRADOR' THEN
        RETURN NULL;
      END IF;
      IF TG_OP = 'UPDATE' AND NEW.ativo AND NEW.perfil = 'ADMINISTRADOR' THEN
        RETURN NULL;
      END IF;

      -- Escreve na mesma linha para serializar retiradas, inclusive em REPEATABLE READ.
      UPDATE ${s}.perfis_acesso SET nome = nome
        WHERE codigo_legado = 'ADMINISTRADOR' RETURNING id INTO administrador_id;
      IF NOT EXISTS (
        SELECT 1 FROM ${s}.usuarios WHERE perfil_acesso_id = administrador_id AND ativo
      ) THEN
        RAISE EXCEPTION 'É necessário manter pelo menos um administrador original ativo' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER rbac_proteger_ultimo_administrador AFTER UPDATE OF ativo, perfil OR DELETE ON usuarios
      FOR EACH ROW EXECUTE FUNCTION rbac_proteger_ultimo_administrador();
    REVOKE EXECUTE ON FUNCTION rbac_proteger_ultimo_administrador() FROM PUBLIC;
  `);

  await aplicarPrivilegiosRbac(knex, schema, process.env.POSTGRES_APP_USER);
};

exports.down = async () => {
  throw new Error('SCRUM-416: rollback de schema bloqueado para preservar classes e concessões. Consulte docs/scrum-416-persistencia-rbac.md.');
};
