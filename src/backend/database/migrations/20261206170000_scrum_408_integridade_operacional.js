/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.raw(`
    CREATE FUNCTION travar_alteracao_administrativa()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 408);
      RETURN NULL;
    END $$;

    CREATE TRIGGER trg_travar_alteracao_administrativa
      BEFORE UPDATE OF perfil, ativo, removido_em OR DELETE ON usuarios
      FOR EACH STATEMENT EXECUTE FUNCTION travar_alteracao_administrativa();

    CREATE TABLE trava_administradores_ativos (id boolean PRIMARY KEY CHECK (id));
    ALTER TABLE trava_administradores_ativos ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON trava_administradores_ativos FROM PUBLIC;
    INSERT INTO trava_administradores_ativos VALUES (true);

    CREATE FUNCTION proteger_ultimo_administrador()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    BEGIN
      IF OLD.perfil = 'ADMINISTRADOR' AND OLD.ativo
        AND (TG_OP = 'DELETE' OR NEW.perfil <> 'ADMINISTRADOR' OR NOT NEW.ativo)
      THEN
        -- A escrita também invalida snapshots antigos de transações REPEATABLE READ.
        UPDATE public.trava_administradores_ativos SET id = true WHERE id;
        IF NOT EXISTS (
          SELECT 1 FROM public.usuarios
          WHERE id <> OLD.id AND perfil = 'ADMINISTRADOR' AND ativo AND removido_em IS NULL
        )
        THEN
          RAISE EXCEPTION 'SCRUM-408: o sistema deve preservar um administrador ativo'
            USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NULL;
    END $$;

    CREATE TRIGGER trg_proteger_ultimo_administrador
      AFTER UPDATE OF perfil, ativo, removido_em OR DELETE ON usuarios
      FOR EACH ROW EXECUTE FUNCTION proteger_ultimo_administrador();

    -- Inclui FKs RESTRICT, SET NULL e CASCADE de migrations atuais e futuras.
    CREATE FUNCTION usuario_tem_referencia_historica(usuario integer)
    RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    DECLARE
      referencia record;
      existe boolean;
    BEGIN
      FOR referencia IN
        SELECT n.nspname AS esquema, c.relname AS tabela, a.attname AS coluna
        FROM pg_constraint f
        JOIN pg_class c ON c.oid = f.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = f.conkey[1]
        JOIN pg_attribute pai ON pai.attrelid = f.confrelid AND pai.attnum = f.confkey[1]
        WHERE f.contype = 'f' AND f.confrelid = 'public.usuarios'::regclass
          AND cardinality(f.conkey) = 1 AND pai.attname = 'id'
          AND f.conrelid <> 'public.push_subscriptions'::regclass
      LOOP
        EXECUTE format('SELECT EXISTS (SELECT FROM %I.%I WHERE %I = $1)',
          referencia.esquema, referencia.tabela, referencia.coluna)
          INTO existe USING usuario;
        IF existe THEN RETURN true; END IF;
      END LOOP;
      RETURN false;
    END $$;

    CREATE FUNCTION proteger_novo_vinculo_usuario()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      dados jsonb := to_jsonb(NEW);
      usuario integer;
      elegivel boolean;
    BEGIN
      IF TG_NARGS > 1 AND NOT ((dados->>'status') = ANY(TG_ARGV[1]::text[])) THEN
        RETURN NEW;
      END IF;
      usuario := (dados->>TG_ARGV[0])::integer;
      IF usuario IS NULL THEN RETURN NEW; END IF;
      IF TG_NARGS = 3 THEN
        SELECT usuario_id INTO usuario FROM motoristas WHERE id = usuario;
        IF usuario IS NULL THEN RETURN NEW; END IF;
      END IF;
      SELECT removido_em IS NULL INTO elegivel FROM usuarios WHERE id = usuario FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'SCRUM-408: conta não encontrada para novo vínculo'
          USING ERRCODE = '23503', CONSTRAINT = 'usuario_disponivel_para_vinculo';
      END IF;
      IF NOT elegivel THEN
        RAISE EXCEPTION 'SCRUM-408: conta indisponível para novo vínculo'
          USING ERRCODE = '23514', CONSTRAINT = 'usuario_disponivel_para_vinculo';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_408_motoristas BEFORE INSERT OR UPDATE OF usuario_id ON motoristas
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('usuario_id');
    CREATE TRIGGER trg_408_gestores BEFORE INSERT OR UPDATE OF usuario_id ON gestores_unidades
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('usuario_id');
    CREATE TRIGGER trg_408_equipes BEFORE INSERT OR UPDATE OF usuario_id ON equipes_svo_integrantes
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('usuario_id');
    CREATE TRIGGER trg_408_designacoes BEFORE INSERT OR UPDATE OF usuario_id ON ordens_svo_integrantes
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('usuario_id');
    CREATE TRIGGER trg_408_push BEFORE INSERT OR UPDATE OF usuario_id ON push_subscriptions
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('usuario_id');
    CREATE TRIGGER trg_408_viagens BEFORE INSERT OR UPDATE OF motorista_id, status ON viagens_frota
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('motorista_id', '{AGENDADA,EM_ANDAMENTO}', 'motorista');
    CREATE TRIGGER trg_408_ordens BEFORE INSERT OR UPDATE OF motorista_id, status ON ordens_svo
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('motorista_id', '{ALOCADA,EM_DESLOCAMENTO,NO_LOCAL}', 'motorista');
    CREATE TRIGGER trg_408_deslocamentos BEFORE INSERT OR UPDATE OF motorista_id, status ON deslocamentos_svo
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('motorista_id', '{EM_CURSO}', 'motorista');

    CREATE TRIGGER trg_408_solicitacoes_adm
      BEFORE INSERT OR UPDATE OF solicitante_id, status ON solicitacoes_viagem
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('solicitante_id', '{PENDENTE_APROVACAO,APROVADA,AGENDADA}');
    CREATE TRIGGER trg_408_solicitacoes_svo
      BEFORE INSERT OR UPDATE OF registrante_id, status ON solicitacoes_svo
      FOR EACH ROW EXECUTE FUNCTION proteger_novo_vinculo_usuario('registrante_id', '{EM_TRIAGEM,CONFIRMADA,EM_ANDAMENTO}');

    CREATE FUNCTION reservar_endereco_usuario_arquivado()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.removido_em IS NULL AND lower(NEW.email) LIKE '%@arquivado.fsph.invalid' THEN
        RAISE EXCEPTION 'SCRUM-408: domínio de e-mail reservado'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_reservar_endereco_usuario_arquivado
      BEFORE INSERT OR UPDATE OF email ON usuarios
      FOR EACH ROW EXECUTE FUNCTION reservar_endereco_usuario_arquivado();

    REVOKE ALL ON FUNCTION reservar_endereco_usuario_arquivado(), travar_alteracao_administrativa(), proteger_ultimo_administrador(),
      proteger_novo_vinculo_usuario() FROM PUBLIC;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(`
    DROP TRIGGER trg_reservar_endereco_usuario_arquivado ON usuarios;
    DROP FUNCTION reservar_endereco_usuario_arquivado();
    DROP TRIGGER trg_408_solicitacoes_svo ON solicitacoes_svo;
    DROP TRIGGER trg_408_solicitacoes_adm ON solicitacoes_viagem;
    DROP TRIGGER trg_408_deslocamentos ON deslocamentos_svo;
    DROP TRIGGER trg_408_ordens ON ordens_svo;
    DROP TRIGGER trg_408_viagens ON viagens_frota;
    DROP TRIGGER trg_408_push ON push_subscriptions;
    DROP TRIGGER trg_408_designacoes ON ordens_svo_integrantes;
    DROP TRIGGER trg_408_equipes ON equipes_svo_integrantes;
    DROP TRIGGER trg_408_gestores ON gestores_unidades;
    DROP TRIGGER trg_408_motoristas ON motoristas;
    DROP TRIGGER trg_proteger_ultimo_administrador ON usuarios;
    DROP TRIGGER trg_travar_alteracao_administrativa ON usuarios;
    DROP FUNCTION proteger_novo_vinculo_usuario(), usuario_tem_referencia_historica(integer),
      proteger_ultimo_administrador(), travar_alteracao_administrativa();
    DROP TABLE trava_administradores_ativos;
  `);
};
