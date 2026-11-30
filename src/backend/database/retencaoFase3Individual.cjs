const { DEFINER } = require('./privilegiosRetencaoFase3.cjs');

async function instalarSaneamentoIndividual(knex, s, r) {
  await knex.raw(`
    CREATE VIEW ${s}.retencao_fase3_ordens_roteiro AS
    SELECT deslocamento_svo_id AS deslocamento_id, ordem_svo_id AS ordem_id FROM ${s}.deslocamentos_svo_ordens
    UNION
    SELECT v.deslocamento_id, (e ->> 'ordemId')::integer
    FROM ${s}.deslocamentos_svo_roteiro_versoes v
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot #> '{roteiro,etapas}') e
    WHERE jsonb_typeof(e -> 'ordemId') = 'number';

    CREATE VIEW ${s}.retencao_fase3_externa_individual AS
    SELECT d.solicitacao_id AS id, prazo.retencao_ate, d.expurgado_em,
      CASE WHEN prazo.retencao_ate <= CURRENT_TIMESTAMP
        AND isfinite(d.encerrado_operacional_em) AND q.status IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA')
        AND NOT coalesce(fisico.em_aberto, false)
        THEN CASE
          WHEN d.preservacao_legal OR fisico.preservado THEN 'preservacao'
          WHEN d.cancelamento_status = 'PENDENTE' OR fisico.em_revisao OR EXISTS (
            SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'EXTERNA' AND h.id = d.solicitacao_id
          ) THEN 'revisao'
          WHEN d.anonimizado_em IS NOT NULL AND d.expurgado_em IS NULL THEN 'copias'
          ELSE 'elegivel'
        END END AS situacao
    FROM ${s}.solicitacoes_svo_dados_externos d JOIN ${s}.solicitacoes_svo q ON q.id = d.solicitacao_id
    CROSS JOIN LATERAL (
      SELECT bool_or(ds.data_hora_saida IS NOT NULL AND f.id IS NULL
                    OR ds.status IN ('PLANEJADO', 'EM_CURSO')) AS em_aberto,
        max(f.fim) AS conclusao,
        bool_or(EXISTS (SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'SVO' AND h.id = ds.id)) AS preservado,
        bool_or(EXISTS (SELECT FROM ${s}.deslocamentos_svo_solicitacoes_correcao c
          WHERE c.deslocamento_id = ds.id AND c.status = 'PENDENTE')) AS em_revisao
      FROM ${s}.ordens_svo o
      JOIN ${s}.retencao_fase3_ordens_roteiro v ON o.id = v.ordem_id
      JOIN ${s}.deslocamentos_svo ds ON ds.id = v.deslocamento_id
      LEFT JOIN ${s}.retencao_fase3_fechamentos f ON f.operacao = 'SVO' AND f.id = ds.id
      WHERE o.solicitacao_id = d.solicitacao_id
    ) fisico
    CROSS JOIN LATERAL (
      SELECT greatest(d.retencao_ate, ((greatest(d.encerrado_operacional_em, fisico.conclusao)
        AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC')) AS retencao_ate
    ) prazo
    WHERE q.canal_origem = 'EXTERNA';

    CREATE VIEW ${s}.retencao_fase3_residuos_roteiro AS
    SELECT rota.deslocamento_id AS id, CASE WHEN NOT EXISTS (
      SELECT FROM ${s}.retencao_fase3_ordens_roteiro v
      LEFT JOIN ${s}.ordens_svo o ON o.id = v.ordem_id
      LEFT JOIN ${s}.retencao_fase3_externa_base d ON d.id = o.solicitacao_id
      WHERE v.deslocamento_id = rota.deslocamento_id
        AND (d.expurgado_em IS NULL OR d.situacao IS DISTINCT FROM 'elegivel')
    ) AND (f.id IS NOT NULL OR (ds.status = 'CANCELADO' AND ds.data_hora_saida IS NULL))
      AND NOT g.preservado AND NOT g.em_revisao
      AND NOT EXISTS (SELECT FROM ${s}.pontos_percurso_gps p WHERE p.deslocamento_svo_id = rota.deslocamento_id AND p.tipo = 'PONTO')
      AND NOT EXISTS (SELECT FROM ${s}.checkpoints_gps c WHERE c.deslocamento_svo_id = rota.deslocamento_id
        AND (c.latitude IS NOT NULL OR c.preservacao_legal OR c.revisao_pendente OR EXISTS (
          SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'CHECKPOINT' AND h.id = c.id
        )))
      THEN 'elegivel' ELSE 'copias' END AS situacao
    FROM ${s}.deslocamentos_svo_roteiros rota
    JOIN ${s}.deslocamentos_svo ds ON ds.id = rota.deslocamento_id
    LEFT JOIN ${s}.retencao_fase3_fechamentos f ON f.operacao = 'SVO' AND f.id = rota.deslocamento_id
    JOIN ${s}.retencao_fase3_protecoes_svo g ON g.id = rota.deslocamento_id
    WHERE rota.local_descartado_em IS NULL AND EXISTS (
      SELECT FROM ${s}.retencao_fase3_ordens_roteiro v
      JOIN ${s}.ordens_svo o ON o.id = v.ordem_id
      JOIN ${s}.retencao_fase3_externa_base d ON d.id = o.solicitacao_id
      WHERE v.deslocamento_id = rota.deslocamento_id AND d.expurgado_em IS NOT NULL
    ) AND (
      NOT EXISTS (SELECT FROM ${r}.modo_restauracao) OR EXISTS (
        SELECT FROM ${r}.reaplicar WHERE politica = 'externa_roteiro' AND registro_id = rota.deslocamento_id
      )
    );

    CREATE VIEW ${s}.retencao_fase3_externa_estado AS
    SELECT b.id, b.retencao_ate, CASE WHEN b.expurgado_em IS NULL AND b.situacao = 'elegivel' AND EXISTS (
      SELECT FROM ${s}.retencao_fase3_ordens_roteiro v JOIN ${s}.ordens_svo o ON o.id = v.ordem_id
      JOIN ${s}.checkpoints_gps c ON c.deslocamento_svo_id = v.deslocamento_id
      WHERE o.solicitacao_id = b.id AND (c.ordem_svo_id IS NULL OR c.ordem_svo_id = o.id)
        AND (c.preservacao_legal OR c.revisao_pendente OR EXISTS (
        SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'CHECKPOINT' AND h.id = c.id
      ))
    ) THEN 'revisao' WHEN b.expurgado_em IS NULL THEN b.situacao ELSE 'copias' END AS situacao,
    CASE WHEN b.expurgado_em IS NULL THEN 'PENDENTE'
      WHEN p.pendentes THEN 'DESCARTADO_PARCIAL' ELSE 'DESCARTADO_RETENCAO' END AS estado_descarte
    FROM ${s}.retencao_fase3_externa_individual b
    CROSS JOIN LATERAL (
      SELECT EXISTS (
        SELECT FROM ${s}.retencao_fase3_ordens_roteiro v JOIN ${s}.ordens_svo o ON o.id = v.ordem_id
        WHERE o.solicitacao_id = b.id AND (
          EXISTS (SELECT FROM ${s}.deslocamentos_svo_roteiros rota
            WHERE rota.deslocamento_id = v.deslocamento_id AND rota.local_descartado_em IS NULL)
          OR EXISTS (SELECT FROM ${s}.pontos_percurso_gps gps
            WHERE gps.deslocamento_svo_id = v.deslocamento_id AND gps.tipo = 'PONTO')
          OR EXISTS (SELECT FROM ${s}.checkpoints_gps c
            WHERE c.deslocamento_svo_id = v.deslocamento_id AND c.latitude IS NOT NULL
              AND (c.ordem_svo_id IS NULL OR c.ordem_svo_id = v.ordem_id))
        )
      ) AS pendentes
    ) p
;

    CREATE OR REPLACE VIEW ${s}.retencao_fase3_externa AS
    SELECT e.id, e.retencao_ate, e.situacao FROM ${s}.retencao_fase3_externa_estado e
    WHERE e.estado_descarte <> 'DESCARTADO_RETENCAO'
      AND (NOT EXISTS (SELECT FROM ${r}.modo_restauracao) OR EXISTS (
        SELECT FROM ${r}.reaplicar WHERE politica = 'externa' AND registro_id = e.id
      ));

    CREATE VIEW ${s}.retencao_fase3_externa_inventario AS
    SELECT situacao FROM ${s}.retencao_fase3_externa
    UNION ALL
    SELECT situacao FROM ${s}.retencao_fase3_residuos_roteiro WHERE situacao = 'elegivel';

    CREATE OR REPLACE FUNCTION ${r}.sanear_copias_externas() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE rota record;
      removido constant text := 'Local descartado conforme retenção';
    BEGIN
      IF current_user <> '${DEFINER}' THEN RETURN NEW; END IF;
      FOR rota IN
        SELECT d.id FROM ${s}.deslocamentos_svo d WHERE EXISTS (
          SELECT FROM ${s}.retencao_fase3_ordens_roteiro v JOIN ${s}.ordens_svo o ON o.id = v.ordem_id
          WHERE v.deslocamento_id = d.id AND o.solicitacao_id = NEW.solicitacao_id
        ) ORDER BY d.id FOR UPDATE
      LOOP
        IF NOT EXISTS (SELECT FROM ${s}.retencao_fase3_externa_individual e
          WHERE e.id = NEW.solicitacao_id AND e.situacao = 'elegivel')
        THEN RAISE EXCEPTION 'Roteiro sujeito a proteção ou operação aberta' USING ERRCODE = '23514'; END IF;

        UPDATE ${s}.deslocamentos_svo_roteiro_etapas e SET endereco = removido, latitude = NULL, longitude = NULL
        FROM ${s}.ordens_svo o WHERE o.id = e.ordem_id AND o.solicitacao_id = NEW.solicitacao_id
          AND e.deslocamento_id = rota.id AND (e.endereco IS DISTINCT FROM removido OR e.latitude IS NOT NULL OR e.longitude IS NOT NULL);

        UPDATE ${s}.deslocamentos_svo_roteiro_versoes v SET snapshot = jsonb_set(
          v.snapshot, '{roteiro,etapas}', (
            SELECT jsonb_agg(CASE WHEN o.id IS NOT NULL THEN
              (e - 'coordenadas') || jsonb_build_object('endereco', removido, 'estadoLocal', 'DESCARTADO_RETENCAO')
              ELSE e END ORDER BY pos)
            FROM jsonb_array_elements(v.snapshot #> '{roteiro,etapas}') WITH ORDINALITY x(e, pos)
            LEFT JOIN ${s}.ordens_svo o ON o.id = (e ->> 'ordemId')::integer AND o.solicitacao_id = NEW.solicitacao_id
          )
        )
        WHERE v.deslocamento_id = rota.id AND EXISTS (
          SELECT FROM jsonb_array_elements(v.snapshot #> '{roteiro,etapas}') e
          JOIN ${s}.ordens_svo o ON o.id = (e ->> 'ordemId')::integer
          WHERE o.solicitacao_id = NEW.solicitacao_id AND e ->> 'estadoLocal' IS DISTINCT FROM 'DESCARTADO_RETENCAO'
        );
      END LOOP;
      UPDATE ${s}.auditorias SET acao = concat('RECUSOU_SOLICITACAO_SVO id=', NEW.solicitacao_id,
        ' motivo_descartado_retencao=true')
      WHERE modulo = 'SOLICITACOES_SVO'
        AND starts_with(acao, concat('RECUSOU_SOLICITACAO_SVO id=', NEW.solicitacao_id, ' motivo='));
      INSERT INTO ${r}.descartes (politica, registro_id, descartado_em)
      VALUES ('externa', NEW.solicitacao_id, NEW.expurgado_em);
      RETURN NEW;
    END $$;

    CREATE FUNCTION ${r}.sanear_residuos_roteiro(executor integer, limite integer) RETURNS integer
    LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE alvo record;
      tratados integer := 0;
      removido constant text := 'Local descartado conforme retenção';
      texto constant text := 'Texto descartado conforme retenção';
    BEGIN
      FOR alvo IN
        SELECT d.id FROM ${s}.deslocamentos_svo d JOIN ${s}.retencao_fase3_residuos_roteiro e USING (id)
        WHERE e.situacao = 'elegivel' ORDER BY d.id LIMIT limite FOR UPDATE OF d SKIP LOCKED
      LOOP
        IF NOT EXISTS (SELECT FROM ${s}.retencao_fase3_residuos_roteiro e WHERE e.id = alvo.id AND e.situacao = 'elegivel')
          THEN CONTINUE; END IF;
        UPDATE ${s}.deslocamentos_svo_roteiro_versoes v SET
          justificativa = texto,
          snapshot = (v.snapshot - 'roteiro') || jsonb_build_object(
            'origemDados', 'PLANEJAMENTO', 'estadoLocal', 'DESCARTADO_RETENCAO',
            'distanciaMetros', NULL, 'metodo', 'INDISPONIVEL', 'geometria', NULL,
            'roteiro', (v.snapshot -> 'roteiro') || jsonb_build_object(
              'origem', jsonb_build_object('endereco', removido),
              'destinoFinal', jsonb_build_object('endereco', removido)
            ))
        WHERE v.deslocamento_id = alvo.id;
        UPDATE ${s}.deslocamentos_svo_solicitacoes_correcao SET motivo = texto, justificativa_decisao = texto
          WHERE deslocamento_id = alvo.id;
        UPDATE ${s}.deslocamentos_svo_roteiros SET origem_endereco = removido, destino_final_endereco = removido,
          origem_lat = NULL, origem_lng = NULL, destino_final_lat = NULL, destino_final_lng = NULL,
          geometria_roteiro = NULL, distancia_estimada_metros = NULL, metodo_calculo_distancia = 'INDISPONIVEL',
          local_descartado_em = clock_timestamp() WHERE deslocamento_id = alvo.id;
        INSERT INTO ${r}.descartes (politica, registro_id) VALUES ('externa_roteiro', alvo.id);
        tratados := tratados + 1;
      END LOOP;
      IF tratados > 0 THEN
        INSERT INTO ${s}.auditorias (usuario_id, acao, modulo)
        VALUES (executor, concat('RETENCAO_ROTEIRO_SVO tratados=', tratados), 'SOLICITACOES_SVO');
      END IF;
      RETURN tratados;
    END $$;

    CREATE FUNCTION ${r}.proteger_roteiro_saneado() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        IF NEW.local_descartado_em IS NOT NULL THEN RETURN NEW; END IF;
      END IF;
      IF TG_TABLE_NAME = 'deslocamentos_svo_roteiro_versoes' THEN
        IF EXISTS (
          SELECT FROM jsonb_array_elements(NEW.snapshot #> '{roteiro,etapas}') e
          JOIN ${s}.ordens_svo o ON o.id = (e ->> 'ordemId')::integer
          JOIN ${s}.solicitacoes_svo_dados_externos d ON d.solicitacao_id = o.solicitacao_id
          WHERE d.expurgado_em IS NOT NULL
        ) THEN RAISE EXCEPTION 'Versão contém etapa descartada conforme retenção' USING ERRCODE = '23514'; END IF;
      END IF;
      IF ${r}.roteiro_tem_descarte(NEW.deslocamento_id) THEN
        RAISE EXCEPTION 'Roteiro contém dados descartados conforme retenção' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE FUNCTION ${r}.roteiro_tem_descarte(alvo integer) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
      SELECT EXISTS (
        SELECT FROM ${s}.retencao_fase3_ordens_roteiro v JOIN ${s}.ordens_svo o ON o.id = v.ordem_id
        JOIN ${s}.solicitacoes_svo_dados_externos d ON d.solicitacao_id = o.solicitacao_id
        WHERE v.deslocamento_id = alvo AND d.expurgado_em IS NOT NULL
      )
    $$;
    CREATE TRIGGER trg_retencao_roteiro_saneado BEFORE INSERT OR UPDATE ON ${s}.deslocamentos_svo_roteiros
      FOR EACH ROW EXECUTE FUNCTION ${r}.proteger_roteiro_saneado();
    CREATE TRIGGER trg_retencao_etapa_saneada BEFORE INSERT ON ${s}.deslocamentos_svo_roteiro_etapas
      FOR EACH ROW EXECUTE FUNCTION ${r}.proteger_roteiro_saneado();
    CREATE TRIGGER trg_retencao_versao_saneada BEFORE INSERT ON ${s}.deslocamentos_svo_roteiro_versoes
      FOR EACH ROW EXECUTE FUNCTION ${r}.proteger_roteiro_saneado();
    REVOKE ALL ON FUNCTION ${r}.sanear_residuos_roteiro(integer, integer), ${r}.proteger_roteiro_saneado(), ${r}.roteiro_tem_descarte(integer) FROM PUBLIC;

    INSERT INTO ${r}.descartes (politica, registro_id, descartado_em)
      SELECT 'externa_roteiro', deslocamento_id, local_descartado_em FROM ${s}.deslocamentos_svo_roteiros
      WHERE local_descartado_em IS NOT NULL;
  `);
}

module.exports = { instalarSaneamentoIndividual };
