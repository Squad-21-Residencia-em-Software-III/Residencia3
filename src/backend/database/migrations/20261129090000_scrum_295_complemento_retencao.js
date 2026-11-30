const anterior = require('./20261129060000_scrum_295_retencao_fase3');
const { DEFINER, concederComplemento, revogarComplemento } = require('../privilegiosRetencaoFase3.cjs');
const aplicarPrivilegiosGps = require('../privilegiosGps.cjs');

exports.up = async (knex) => {
  const { schema: s, schemaRetencao: r } = await anterior.resolverSchemas(knex);
  await knex.raw(`
    CREATE TABLE ${r}.definicoes_anteriores (ddl text NOT NULL);
    REVOKE ALL ON TABLE ${r}.definicoes_anteriores FROM PUBLIC;
    INSERT INTO ${r}.definicoes_anteriores
      SELECT concat('CREATE OR REPLACE VIEW ', format('%I.%I', '${s}', nome), ' AS ',
        pg_get_viewdef(format('%I.%I', '${s}', nome)::regclass))
      FROM unnest(ARRAY['retencao_fase3_checkpoints', 'retencao_fase3_externa']) AS nome
      UNION ALL
      SELECT pg_get_functiondef(format('%I.%I()', '${s}', nome)::regprocedure)
      FROM unnest(ARRAY['proteger_etapa_realizada_svo', 'proteger_versao_roteiro_svo',
        'proteger_historico_roteiro_svo', 'proteger_pedido_correcao_svo']) AS nome;

    ALTER TABLE ${r}.autorizacoes DROP CONSTRAINT autorizacoes_politica_check,
      ADD CONSTRAINT autorizacoes_politica_check
        CHECK (politica IN ('externa', 'gps_checkpoints', 'gps_intermediarios'));

    CREATE TABLE ${r}.descartes (
      politica text NOT NULL CHECK (politica IN ('externa', 'gps_checkpoints', 'gps_intermediarios')),
      registro_id bigint NOT NULL,
      viagem_frota_id integer,
      deslocamento_svo_id integer,
      descartado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (politica, registro_id),
      CHECK (num_nonnulls(viagem_frota_id, deslocamento_svo_id) =
        CASE WHEN politica = 'externa' THEN 0 ELSE 1 END)
    );
    CREATE INDEX ON ${r}.descartes (viagem_frota_id, politica) WHERE viagem_frota_id IS NOT NULL;
    CREATE INDEX ON ${r}.descartes (deslocamento_svo_id, politica) WHERE deslocamento_svo_id IS NOT NULL;

    CREATE TABLE ${r}.reaplicar (
      politica text NOT NULL,
      registro_id bigint NOT NULL,
      PRIMARY KEY (politica, registro_id)
    );
    CREATE TABLE ${r}.modo_restauracao (
      isolado boolean PRIMARY KEY CHECK (isolado),
      fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$')
    );

    CREATE TABLE ${r}.preservacoes (
      escopo text NOT NULL CHECK (escopo IN ('ADMINISTRATIVA', 'SVO', 'EXTERNA', 'CHECKPOINT')),
      id integer NOT NULL,
      retida_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (escopo, id)
    );

    CREATE TABLE ${r}.responsaveis_preservacao (
      login name PRIMARY KEY,
      administrador_id integer NOT NULL REFERENCES ${s}.usuarios(id) ON DELETE RESTRICT
    );

    CREATE FUNCTION ${r}.preservar(escopo_alvo text, alvo integer, manter boolean, responsavel integer, motivo text)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 182);
      IF escopo_alvo IS NULL OR escopo_alvo NOT IN ('ADMINISTRATIVA', 'SVO', 'EXTERNA', 'CHECKPOINT')
        OR manter IS NULL OR motivo IS NULL
        OR motivo NOT IN ('INVESTIGACAO', 'CONTESTACAO', 'REVISAO', 'OBRIGACAO_LEGAL', 'LIBERACAO_FORMAL')
        OR manter = (motivo = 'LIBERACAO_FORMAL')
        OR NOT EXISTS (
          SELECT FROM ${r}.responsaveis_preservacao p JOIN ${s}.usuarios u ON u.id = p.administrador_id
          WHERE p.login = session_user AND u.id = responsavel AND u.ativo AND u.perfil = 'ADMINISTRADOR'
          FOR SHARE OF p, u
        )
      THEN
        RAISE EXCEPTION 'Preservação sem autorização ou parâmetros inválidos' USING ERRCODE = '42501';
      END IF;
      IF escopo_alvo = 'EXTERNA' THEN
        UPDATE ${s}.solicitacoes_svo_dados_externos
        SET preservacao_legal = manter, preservacao_motivo = CASE WHEN manter THEN motivo END
        WHERE solicitacao_id = alvo AND expurgado_em IS NULL AND anonimizado_em IS NULL
          AND (manter OR cancelamento_status IS DISTINCT FROM 'PENDENTE');
        IF FOUND AND NOT manter THEN
          DELETE FROM ${r}.preservacoes WHERE escopo = escopo_alvo AND id = alvo;
          PERFORM 1;
        END IF;
      ELSIF escopo_alvo = 'CHECKPOINT' THEN
        UPDATE ${s}.checkpoints_gps SET preservacao_legal = manter WHERE id = alvo AND (manter OR NOT revisao_pendente);
        IF FOUND AND NOT manter THEN
          DELETE FROM ${r}.preservacoes WHERE escopo = escopo_alvo AND id = alvo;
          PERFORM 1;
        END IF;
      ELSE
        IF escopo_alvo = 'ADMINISTRATIVA' THEN
          PERFORM 1 FROM ${s}.viagens_frota WHERE id = alvo FOR UPDATE;
        ELSE
          PERFORM 1 FROM ${s}.deslocamentos_svo WHERE id = alvo
            AND (manter OR NOT EXISTS (SELECT FROM ${s}.deslocamentos_svo_solicitacoes_correcao
              WHERE deslocamento_id = alvo AND status = 'PENDENTE')) FOR UPDATE;
        END IF;
        IF FOUND THEN
          IF manter THEN
            INSERT INTO ${r}.preservacoes (escopo, id) VALUES (escopo_alvo, alvo) ON CONFLICT DO NOTHING;
          ELSE
            DELETE FROM ${r}.preservacoes WHERE escopo = escopo_alvo AND id = alvo;
          END IF;
        END IF;
      END IF;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Alvo indisponível ou preservação já alterada';
      END IF;
      INSERT INTO ${s}.auditorias (usuario_id, acao, modulo)
      VALUES (responsavel, concat('RETENCAO_PRESERVACAO escopo=', escopo_alvo, ' id=', alvo,
        ' ativa=', manter, ' motivo=', motivo, ' conta=', session_user), 'VIAGENS');
    END $$;
    REVOKE ALL ON FUNCTION ${r}.preservar(text, integer, boolean, integer, text) FROM PUBLIC;

    CREATE FUNCTION ${r}.serializar_protecao() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 182);
      RETURN NULL;
    END $$;
    CREATE TRIGGER trg_retencao_trava_checkpoint
      BEFORE INSERT OR UPDATE OF preservacao_legal, revisao_pendente ON ${s}.checkpoints_gps
      FOR EACH STATEMENT EXECUTE FUNCTION ${r}.serializar_protecao();
    CREATE TRIGGER trg_retencao_trava_externa
      BEFORE INSERT OR UPDATE OF preservacao_legal, cancelamento_status ON ${s}.solicitacoes_svo_dados_externos
      FOR EACH STATEMENT EXECUTE FUNCTION ${r}.serializar_protecao();
    CREATE TRIGGER trg_retencao_trava_roteiro
      BEFORE INSERT OR UPDATE OF status ON ${s}.deslocamentos_svo_solicitacoes_correcao
      FOR EACH STATEMENT EXECUTE FUNCTION ${r}.serializar_protecao();

    -- Encerrar a revisão operacional não libera a guarda. A liberação formal é separada.
    CREATE FUNCTION ${r}.reter_revisao() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_ARGV[0] = 'CHECKPOINT' THEN
        INSERT INTO ${r}.preservacoes (escopo, id) VALUES ('CHECKPOINT', NEW.id) ON CONFLICT DO NOTHING;
      ELSIF TG_ARGV[0] = 'EXTERNA' THEN
        INSERT INTO ${r}.preservacoes (escopo, id) VALUES ('EXTERNA', NEW.solicitacao_id) ON CONFLICT DO NOTHING;
      ELSE
        INSERT INTO ${r}.preservacoes (escopo, id) VALUES ('SVO', NEW.deslocamento_id) ON CONFLICT DO NOTHING;
      END IF;
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION ${r}.reter_revisao() FROM PUBLIC;
    CREATE TRIGGER trg_retencao_reter_revisao_checkpoint AFTER INSERT OR UPDATE OF revisao_pendente ON ${s}.checkpoints_gps
      FOR EACH ROW WHEN (NEW.revisao_pendente) EXECUTE FUNCTION ${r}.reter_revisao('CHECKPOINT');
    CREATE TRIGGER trg_retencao_reter_contestacao_externa AFTER INSERT OR UPDATE OF cancelamento_status
      ON ${s}.solicitacoes_svo_dados_externos
      FOR EACH ROW WHEN (NEW.cancelamento_status = 'PENDENTE') EXECUTE FUNCTION ${r}.reter_revisao('EXTERNA');
    CREATE TRIGGER trg_retencao_reter_revisao_roteiro AFTER INSERT ON ${s}.deslocamentos_svo_solicitacoes_correcao
      FOR EACH ROW WHEN (NEW.status = 'PENDENTE') EXECUTE FUNCTION ${r}.reter_revisao('SVO');

    INSERT INTO ${r}.preservacoes (escopo, id)
      SELECT 'CHECKPOINT', id FROM ${s}.checkpoints_gps WHERE revisao_pendente
      UNION SELECT 'EXTERNA', solicitacao_id FROM ${s}.solicitacoes_svo_dados_externos WHERE cancelamento_status = 'PENDENTE'
      UNION SELECT 'SVO', deslocamento_id FROM ${s}.deslocamentos_svo_solicitacoes_correcao WHERE status = 'PENDENTE';

    CREATE VIEW ${s}.retencao_fase3_fechamentos AS
    SELECT 'ADMINISTRATIVA'::text AS operacao, id, data_hora_efetiva_chegada AS fim
      FROM ${s}.viagens_frota
      WHERE (status = 'CONCLUIDA' OR (status = 'CANCELADA' AND km_final >= km_inicial))
        AND isfinite(data_hora_efetiva_saida) AND isfinite(data_hora_efetiva_chegada)
        AND data_hora_efetiva_chegada >= data_hora_efetiva_saida
    UNION ALL
    SELECT 'SVO', ds.id, ds.data_hora_conclusao FROM ${s}.deslocamentos_svo ds
      WHERE ds.status = 'CONCLUIDO' AND ds.finalizado_por IS NOT NULL
        AND isfinite(ds.data_hora_saida) AND isfinite(ds.data_hora_conclusao)
        AND ds.data_hora_conclusao >= ds.data_hora_saida
        AND NOT EXISTS (
          SELECT FROM ${s}.deslocamentos_svo_ordens v JOIN ${s}.ordens_svo o ON o.id = v.ordem_svo_id
          WHERE v.deslocamento_svo_id = ds.id AND o.status IS DISTINCT FROM 'CONCLUIDA'
            AND o.status IS DISTINCT FROM 'CANCELADA'
        );

    CREATE VIEW ${s}.retencao_fase3_protecoes_svo AS
    SELECT ds.id,
      EXISTS (SELECT FROM ${r}.preservacoes p WHERE p.escopo = 'SVO' AND p.id = ds.id) OR EXISTS (
        SELECT FROM ${s}.deslocamentos_svo_ordens v JOIN ${s}.ordens_svo o ON o.id = v.ordem_svo_id
        JOIN ${s}.solicitacoes_svo_dados_externos d ON d.solicitacao_id = o.solicitacao_id
        WHERE v.deslocamento_svo_id = ds.id AND (d.preservacao_legal OR EXISTS (
          SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'EXTERNA' AND h.id = d.solicitacao_id
        ))
      ) AS preservado,
      EXISTS (SELECT FROM ${s}.deslocamentos_svo_solicitacoes_correcao c
        WHERE c.deslocamento_id = ds.id AND c.status = 'PENDENTE') OR EXISTS (
        SELECT FROM ${s}.deslocamentos_svo_ordens v JOIN ${s}.ordens_svo o ON o.id = v.ordem_svo_id
        JOIN ${s}.solicitacoes_svo_dados_externos d ON d.solicitacao_id = o.solicitacao_id
        WHERE v.deslocamento_svo_id = ds.id AND d.cancelamento_status = 'PENDENTE'
      ) AS em_revisao
    FROM ${s}.deslocamentos_svo ds;

    CREATE VIEW ${s}.retencao_fase3_intermediarios AS
    SELECT p.id, CASE WHEN f.fim <= CURRENT_TIMESTAMP - interval '2160 hours' THEN CASE
      WHEN g.preservado OR EXISTS (SELECT FROM ${r}.preservacoes h
        WHERE h.escopo = f.operacao AND h.id = f.id)
        OR EXISTS (SELECT FROM ${s}.checkpoints_gps c WHERE c.preservacao_legal AND
          (c.viagem_frota_id = p.viagem_frota_id OR c.deslocamento_svo_id = p.deslocamento_svo_id))
        THEN 'preservacao'
      WHEN g.em_revisao OR EXISTS (SELECT FROM ${s}.checkpoints_gps c
        WHERE (c.revisao_pendente OR EXISTS (
          SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'CHECKPOINT' AND h.id = c.id
        )) AND (c.viagem_frota_id = p.viagem_frota_id OR c.deslocamento_svo_id = p.deslocamento_svo_id))
        THEN 'revisao'
      ELSE 'elegivel' END END AS situacao
    FROM ${s}.pontos_percurso_gps p
    LEFT JOIN ${s}.retencao_fase3_fechamentos f
      ON f.operacao = p.operacao AND f.id = coalesce(p.viagem_frota_id, p.deslocamento_svo_id)
    LEFT JOIN ${s}.retencao_fase3_protecoes_svo g ON g.id = p.deslocamento_svo_id
    WHERE p.tipo = 'PONTO'
      AND (NOT EXISTS (SELECT FROM ${r}.modo_restauracao) OR EXISTS (
        SELECT FROM ${r}.reaplicar WHERE politica = 'gps_intermediarios' AND registro_id = p.id
      ));

    CREATE OR REPLACE VIEW ${s}.retencao_fase3_checkpoints AS
    SELECT c.id, CASE WHEN ((f.fim AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC') <= CURRENT_TIMESTAMP
      THEN CASE
        WHEN c.preservacao_legal OR g.preservado OR EXISTS (SELECT FROM ${r}.preservacoes h
          WHERE h.escopo = f.operacao AND h.id = f.id) THEN 'preservacao'
        WHEN c.revisao_pendente OR g.em_revisao OR EXISTS (
          SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'CHECKPOINT' AND h.id = c.id
        ) THEN 'revisao'
        ELSE 'elegivel'
      END END AS situacao
    FROM ${s}.checkpoints_gps c
    LEFT JOIN ${s}.retencao_fase3_fechamentos f
      ON f.operacao = c.operacao AND f.id = coalesce(c.viagem_frota_id, c.deslocamento_svo_id)
    LEFT JOIN ${s}.retencao_fase3_protecoes_svo g ON g.id = c.deslocamento_svo_id
    WHERE NOT EXISTS (SELECT FROM ${r}.modo_restauracao) OR EXISTS (
      SELECT FROM ${r}.reaplicar WHERE politica = 'gps_checkpoints' AND registro_id = c.id
    );

    CREATE FUNCTION ${r}.descartar_pontos(limite integer) RETURNS integer
    LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE
      alvo record;
      tratados integer := 0;
    BEGIN
      FOR alvo IN
        SELECT p.id, p.viagem_frota_id, p.deslocamento_svo_id
        FROM ${s}.retencao_fase3_intermediarios e JOIN ${s}.pontos_percurso_gps p USING (id)
        WHERE e.situacao = 'elegivel' ORDER BY p.id LIMIT limite
      LOOP
        IF alvo.viagem_frota_id IS NOT NULL THEN
          PERFORM 1 FROM ${s}.viagens_frota WHERE id = alvo.viagem_frota_id FOR UPDATE SKIP LOCKED;
        ELSE
          PERFORM 1 FROM ${s}.deslocamentos_svo WHERE id = alvo.deslocamento_svo_id FOR UPDATE SKIP LOCKED;
        END IF;
        IF NOT FOUND THEN CONTINUE; END IF;
        DELETE FROM ${s}.pontos_percurso_gps WHERE id = alvo.id AND EXISTS (
          SELECT FROM ${s}.retencao_fase3_intermediarios WHERE id = alvo.id AND situacao = 'elegivel'
        );
        IF FOUND THEN tratados := tratados + 1; END IF;
      END LOOP;
      RETURN tratados;
    END $$;
    REVOKE ALL ON FUNCTION ${r}.descartar_pontos(integer) FROM PUBLIC;

    CREATE FUNCTION ${r}.registrar_gps() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF current_user = '${DEFINER}' THEN
        INSERT INTO ${r}.descartes (politica, registro_id, viagem_frota_id, deslocamento_svo_id)
        VALUES (TG_ARGV[0], OLD.id, OLD.viagem_frota_id, OLD.deslocamento_svo_id);
      END IF;
      RETURN OLD;
    END $$;
    CREATE TRIGGER trg_retencao_registrar_pontos AFTER DELETE ON ${s}.pontos_percurso_gps
      FOR EACH ROW EXECUTE FUNCTION ${r}.registrar_gps('gps_intermediarios');
    CREATE TRIGGER trg_retencao_registrar_checkpoints AFTER DELETE ON ${s}.checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION ${r}.registrar_gps('gps_checkpoints');

    CREATE FUNCTION ${r}.bloquear_reingestao() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF NEW.viagem_frota_id IS NOT NULL THEN
        PERFORM 1 FROM ${s}.viagens_frota WHERE id = NEW.viagem_frota_id FOR SHARE;
      ELSE
        PERFORM 1 FROM ${s}.deslocamentos_svo WHERE id = NEW.deslocamento_svo_id FOR SHARE;
      END IF;
      IF EXISTS (SELECT FROM ${r}.descartes WHERE politica = TG_ARGV[0]
        AND (viagem_frota_id = NEW.viagem_frota_id OR deslocamento_svo_id = NEW.deslocamento_svo_id)) THEN
        RAISE EXCEPTION 'GPS removido conforme política de retenção' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION ${r}.bloquear_reingestao() FROM PUBLIC;
    CREATE TRIGGER trg_retencao_reingestao_pontos BEFORE INSERT ON ${s}.pontos_percurso_gps
      FOR EACH ROW EXECUTE FUNCTION ${r}.bloquear_reingestao('gps_intermediarios');
    CREATE TRIGGER trg_retencao_reingestao_lotes BEFORE INSERT ON ${s}.lotes_percurso_gps
      FOR EACH ROW EXECUTE FUNCTION ${r}.bloquear_reingestao('gps_intermediarios');
    CREATE TRIGGER trg_retencao_reingestao_checkpoints BEFORE INSERT ON ${s}.checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION ${r}.bloquear_reingestao('gps_checkpoints');

    CREATE VIEW ${s}.retencao_fase3_historico AS
    SELECT 'ADMINISTRATIVA'::text AS operacao, viagem_frota_id AS operacao_id, politica, min(descartado_em) AS descartado_em
      FROM ${r}.descartes WHERE viagem_frota_id IS NOT NULL GROUP BY viagem_frota_id, politica
    UNION ALL
    SELECT 'SVO', deslocamento_svo_id, politica, min(descartado_em)
      FROM ${r}.descartes WHERE deslocamento_svo_id IS NOT NULL GROUP BY deslocamento_svo_id, politica;

    ${anterior.sqlAplicar(s, r, true)}
  `);
  await require('../retencaoFase3Roteiros.cjs').instalar(knex, s, r);
  await knex.raw(`
    CREATE FUNCTION ${r}.simular(politica text)
    RETURNS TABLE (total bigint, elegiveis bigint, preservacao bigint, revisao bigint, copias bigint)
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE fonte text;
    BEGIN
      fonte := CASE politica
        WHEN 'externa' THEN 'retencao_fase3_externa'
        WHEN 'gps_checkpoints' THEN 'retencao_fase3_checkpoints'
        WHEN 'gps_intermediarios' THEN 'retencao_fase3_intermediarios' END;
      IF fonte IS NULL THEN RAISE EXCEPTION 'Política de retenção inválida'; END IF;
      RETURN QUERY EXECUTE format(
        'SELECT count(*), count(*) FILTER (WHERE situacao = ''elegivel''),
            count(*) FILTER (WHERE situacao = ''preservacao''), count(*) FILTER (WHERE situacao = ''revisao''),
            count(*) FILTER (WHERE situacao = ''copias'') FROM %I.%I', '${s}', fonte);
    END $$;
    REVOKE ALL ON FUNCTION ${r}.simular(text) FROM PUBLIC;
  `);
  const { rows: [implantado] } = await knex.raw(`
    SELECT pg_get_userbyid(proowner) = ? AS provisionado
    FROM pg_proc WHERE oid = ?::regprocedure
  `, [DEFINER, `${r}.aplicar(text,integer,text,integer)`]);
  if (implantado.provisionado) await concederComplemento(knex, s, r);
  if (process.env.POSTGRES_APP_USER) await aplicarPrivilegiosGps(knex, process.env.POSTGRES_APP_USER, s);
};

exports.down = async (knex) => {
  const { schema: s, schemaRetencao: r } = await anterior.resolverSchemas(knex);
  await knex.raw(`
    SELECT pg_advisory_xact_lock(166, 182);
    LOCK TABLE ${r}.autorizacoes, ${r}.preservacoes, ${r}.descartes, ${r}.modo_restauracao IN ACCESS EXCLUSIVE MODE;
    LOCK TABLE ${s}.pontos_percurso_gps, ${s}.checkpoints_gps,
      ${s}.solicitacoes_svo_dados_externos, ${s}.deslocamentos_svo_solicitacoes_correcao IN ACCESS EXCLUSIVE MODE;
  `);
  const { rows: [estado] } = await knex.raw(`
    SELECT EXISTS (SELECT FROM ${r}.descartes)
      OR EXISTS (SELECT FROM ${r}.preservacoes)
      OR EXISTS (SELECT FROM ${r}.modo_restauracao)
      OR EXISTS (SELECT FROM ${r}.autorizacoes WHERE politica = 'gps_intermediarios') AS em_uso,
      pg_get_userbyid(proowner) = ? AS provisionado
    FROM pg_proc WHERE oid = ?::regprocedure
  `, [DEFINER, `${r}.aplicar(text,integer,text,integer)`]);
  if (estado.em_uso) throw new Error('Rollback bloqueado por descarte, preservação, recuperação ou autorização. Utilize roll-forward.');
  if (estado.provisionado) await revogarComplemento(knex, s);

  // As definições pertencem ao schema administrativo e foram capturadas antes do upgrade.
  for (const { ddl } of await knex.withSchema(r).from('definicoes_anteriores').select('ddl')) {
    await knex.raw(ddl);
  }
  await knex.raw(`
    ${anterior.sqlAplicar(s, r)}
    ALTER TABLE ${r}.autorizacoes DROP CONSTRAINT autorizacoes_politica_check,
      ADD CONSTRAINT autorizacoes_politica_check CHECK (politica IN ('externa', 'gps_checkpoints'));

    DROP TRIGGER trg_retencao_trava_checkpoint ON ${s}.checkpoints_gps;
    DROP TRIGGER trg_retencao_trava_externa ON ${s}.solicitacoes_svo_dados_externos;
    DROP TRIGGER trg_retencao_trava_roteiro ON ${s}.deslocamentos_svo_solicitacoes_correcao;
    DROP TRIGGER trg_retencao_reter_revisao_checkpoint ON ${s}.checkpoints_gps;
    DROP TRIGGER trg_retencao_reter_contestacao_externa ON ${s}.solicitacoes_svo_dados_externos;
    DROP TRIGGER trg_retencao_reter_revisao_roteiro ON ${s}.deslocamentos_svo_solicitacoes_correcao;
    DROP TRIGGER trg_retencao_registrar_pontos ON ${s}.pontos_percurso_gps;
    DROP TRIGGER trg_retencao_registrar_checkpoints ON ${s}.checkpoints_gps;
    DROP TRIGGER trg_retencao_reingestao_pontos ON ${s}.pontos_percurso_gps;
    DROP TRIGGER trg_retencao_reingestao_lotes ON ${s}.lotes_percurso_gps;
    DROP TRIGGER trg_retencao_reingestao_checkpoints ON ${s}.checkpoints_gps;
    DROP TRIGGER trg_retencao_sanear_copias_externas ON ${s}.solicitacoes_svo_dados_externos;

    DROP VIEW ${s}.retencao_fase3_historico, ${s}.retencao_fase3_intermediarios, ${s}.retencao_fase3_externa_base,
      ${s}.retencao_fase3_fechamentos, ${s}.retencao_fase3_protecoes_svo;
    DROP FUNCTION ${r}.preservar(text, integer, boolean, integer, text), ${r}.serializar_protecao(), ${r}.reter_revisao(),
      ${r}.descartar_pontos(integer), ${r}.registrar_gps(), ${r}.bloquear_reingestao(),
      ${r}.sanear_copias_externas(), ${r}.simular(text);
    ALTER TABLE ${s}.deslocamentos_svo_roteiros DROP COLUMN local_descartado_em;
    DROP TABLE ${r}.definicoes_anteriores, ${r}.preservacoes, ${r}.responsaveis_preservacao,
      ${r}.descartes, ${r}.reaplicar, ${r}.modo_restauracao;
  `);
};
