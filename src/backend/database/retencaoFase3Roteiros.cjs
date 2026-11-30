const { DEFINER } = require('./privilegiosRetencaoFase3.cjs');

async function instalar(knex, s, r) {
  await knex.raw(`
    ALTER TABLE ${s}.deslocamentos_svo_roteiros ADD COLUMN local_descartado_em timestamptz;

    CREATE VIEW ${s}.retencao_fase3_externa_base AS
    SELECT d.solicitacao_id AS id, prazo.retencao_ate, d.expurgado_em,
      CASE WHEN prazo.retencao_ate <= CURRENT_TIMESTAMP
        AND isfinite(d.encerrado_operacional_em)
        AND q.status IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA')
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
        max(f.fim) AS conclusao, bool_or(g.preservado) AS preservado, bool_or(g.em_revisao) AS em_revisao
      FROM ${s}.ordens_svo o
      JOIN ${s}.deslocamentos_svo_ordens v ON o.id = v.ordem_svo_id
      JOIN ${s}.deslocamentos_svo ds ON ds.id = v.deslocamento_svo_id
      LEFT JOIN ${s}.retencao_fase3_fechamentos f ON f.operacao = 'SVO' AND f.id = ds.id
      JOIN ${s}.retencao_fase3_protecoes_svo g ON g.id = ds.id
      WHERE o.solicitacao_id = d.solicitacao_id
    ) fisico
    CROSS JOIN LATERAL (
      SELECT greatest(d.retencao_ate, ((greatest(d.encerrado_operacional_em, fisico.conclusao)
        AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC')) AS retencao_ate
    ) prazo
    WHERE q.canal_origem = 'EXTERNA';

    CREATE OR REPLACE VIEW ${s}.retencao_fase3_externa AS
    SELECT b.id, b.retencao_ate,
      CASE WHEN b.situacao = 'elegivel' AND EXISTS (
        SELECT FROM ${s}.ordens_svo o
        JOIN ${s}.deslocamentos_svo_ordens v ON v.ordem_svo_id = o.id
        WHERE o.solicitacao_id = b.id AND (
          EXISTS (SELECT FROM ${s}.pontos_percurso_gps p
            WHERE p.deslocamento_svo_id = v.deslocamento_svo_id AND p.tipo = 'PONTO')
          OR EXISTS (SELECT FROM ${s}.checkpoints_gps c
            WHERE c.deslocamento_svo_id = v.deslocamento_svo_id AND (c.preservacao_legal OR c.revisao_pendente
              OR (c.ordem_svo_id = o.id AND c.latitude IS NOT NULL)
              OR EXISTS (SELECT FROM ${r}.preservacoes h WHERE h.escopo = 'CHECKPOINT' AND h.id = c.id)))
          OR EXISTS (
            SELECT FROM ${s}.deslocamentos_svo_roteiros rota
            JOIN ${s}.deslocamentos_svo_ordens compartilhado ON compartilhado.deslocamento_svo_id = rota.deslocamento_id
            JOIN ${s}.ordens_svo outra ON outra.id = compartilhado.ordem_svo_id
            LEFT JOIN ${s}.retencao_fase3_externa_base outra_base ON outra_base.id = outra.solicitacao_id
            WHERE rota.deslocamento_id = v.deslocamento_svo_id AND rota.local_descartado_em IS NULL
              AND outra_base.situacao IS DISTINCT FROM 'elegivel'
          )
        )
      ) THEN 'copias' ELSE b.situacao END AS situacao
    FROM ${s}.retencao_fase3_externa_base b WHERE b.expurgado_em IS NULL
      AND (NOT EXISTS (SELECT FROM ${r}.modo_restauracao) OR EXISTS (
        SELECT FROM ${r}.reaplicar WHERE politica = 'externa' AND registro_id = b.id
      ));

    CREATE OR REPLACE FUNCTION ${s}.proteger_etapa_realizada_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.realizada_em IS NOT NULL OR OLD.endereco = 'Local descartado conforme retenção' THEN
          RAISE EXCEPTION 'Etapa SVO protegida não pode ser removida' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.deslocamento_id IS DISTINCT FROM OLD.deslocamento_id
        OR NEW.ordem_id IS DISTINCT FROM OLD.ordem_id OR NEW.tipo IS DISTINCT FROM OLD.tipo
        OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
        RAISE EXCEPTION 'Identidade da etapa SVO é imutável.' USING ERRCODE = '23514';
      END IF;
      IF (OLD.realizada_em IS NOT NULL OR OLD.endereco = 'Local descartado conforme retenção') AND (
        NEW.realizada_em IS DISTINCT FROM OLD.realizada_em
        OR NEW.realizada_por IS DISTINCT FROM OLD.realizada_por
        OR NEW.sequencia IS DISTINCT FROM OLD.sequencia
        OR ((NEW.endereco IS DISTINCT FROM OLD.endereco OR NEW.latitude IS DISTINCT FROM OLD.latitude
            OR NEW.longitude IS DISTINCT FROM OLD.longitude)
          AND NOT (current_user = '${DEFINER}' AND NEW.endereco = 'Local descartado conforme retenção'
            AND NEW.latitude IS NULL AND NEW.longitude IS NULL))
      ) THEN
        RAISE EXCEPTION 'Etapa SVO já realizada deve preservar posição e local registrados.' USING ERRCODE = '23514';
      END IF;
      NEW.atualizado_em := greatest(OLD.atualizado_em, clock_timestamp());
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION ${s}.proteger_versao_roteiro_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_TABLE_NAME = 'deslocamentos_svo' THEN
        IF OLD.versao_roteiro_saida IS NOT NULL AND NEW.versao_roteiro_saida IS DISTINCT FROM OLD.versao_roteiro_saida THEN
          RAISE EXCEPTION 'A revisão usada na saída é imutável.' USING ERRCODE = '23514';
        END IF;
      ELSIF TG_OP = 'INSERT' THEN
        IF NEW.versao <> 1 OR NEW.local_descartado_em IS NOT NULL THEN
          RAISE EXCEPTION 'A primeira versão do roteiro deve ser 1.' USING ERRCODE = '23514';
        END IF;
      ELSIF current_user = '${DEFINER}' AND OLD.local_descartado_em IS NULL AND NEW.local_descartado_em IS NOT NULL
        AND NEW.versao = OLD.versao AND NEW.deslocamento_id = OLD.deslocamento_id THEN
        RETURN NEW;
      ELSIF OLD.local_descartado_em IS NOT NULL OR NEW.local_descartado_em IS DISTINCT FROM OLD.local_descartado_em
        OR NEW.deslocamento_id <> OLD.deslocamento_id OR NEW.versao <> OLD.versao + 1 THEN
        RAISE EXCEPTION 'A revisão deve avançar uma versão e preservar a retenção.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION ${s}.proteger_historico_roteiro_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND current_user = '${DEFINER}' THEN RETURN NULL; END IF;
      RAISE EXCEPTION 'Histórico de roteiro SVO é imutável.' USING ERRCODE = '23514';
    END $$;

    CREATE OR REPLACE FUNCTION ${s}.proteger_pedido_correcao_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'O pedido de correção não pode ser removido.' USING ERRCODE = '23514';
      END IF;
      IF current_user = '${DEFINER}' AND OLD.status <> 'PENDENTE' AND NEW.motivo = 'Texto descartado conforme retenção'
        AND (to_jsonb(NEW) - ARRAY['motivo', 'justificativa_decisao'])
          = (to_jsonb(OLD) - ARRAY['motivo', 'justificativa_decisao']) THEN
        RETURN NEW;
      END IF;
      IF OLD.status <> 'PENDENTE' OR NEW.status = 'PENDENTE'
        OR ROW(NEW.id, NEW.deslocamento_id, NEW.solicitante_id, NEW.motivo, NEW.evidencia_id, NEW.versao_solicitada, NEW.criado_em)
          IS DISTINCT FROM ROW(OLD.id, OLD.deslocamento_id, OLD.solicitante_id, OLD.motivo, OLD.evidencia_id, OLD.versao_solicitada, OLD.criado_em)
      THEN
        RAISE EXCEPTION 'O pedido de correção e sua decisão são imutáveis.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE FUNCTION ${r}.sanear_copias_externas() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE rota record;
      local_removido constant text := 'Local descartado conforme retenção';
      texto_removido constant text := 'Texto descartado conforme retenção';
    BEGIN
      IF current_user <> '${DEFINER}' THEN RETURN NEW; END IF;
      FOR rota IN
        SELECT a.deslocamento_id AS id FROM ${s}.deslocamentos_svo_roteiros a
        WHERE a.local_descartado_em IS NULL AND EXISTS (
          SELECT FROM ${s}.deslocamentos_svo_ordens v JOIN ${s}.ordens_svo o ON o.id = v.ordem_svo_id
          WHERE v.deslocamento_svo_id = a.deslocamento_id AND o.solicitacao_id = NEW.solicitacao_id
        ) ORDER BY a.deslocamento_id FOR UPDATE
      LOOP
        -- Revalida todos os titulares da representação indivisível. As etapas próprias
        -- das demais solicitações ainda passam pelo prazo e pelas proteções acima.
        IF EXISTS (
          SELECT FROM ${s}.deslocamentos_svo_ordens v JOIN ${s}.ordens_svo o ON o.id = v.ordem_svo_id
          LEFT JOIN ${s}.retencao_fase3_externa_base b ON b.id = o.solicitacao_id
          WHERE v.deslocamento_svo_id = rota.id AND b.situacao IS DISTINCT FROM 'elegivel'
        ) THEN
          RAISE EXCEPTION 'Cópia compartilhada protegida' USING ERRCODE = '23514';
        END IF;
        UPDATE ${s}.deslocamentos_svo_roteiro_etapas SET endereco = local_removido, latitude = NULL, longitude = NULL
          WHERE deslocamento_id = rota.id;
        UPDATE ${s}.deslocamentos_svo_roteiro_versoes v SET
          justificativa = texto_removido,
          snapshot = jsonb_build_object(
            'deslocamentoId', v.deslocamento_id, 'versao', v.versao,
            'versaoOriginal', 1, 'versaoSaida', v.snapshot -> 'versaoSaida',
            'statusFisico', v.snapshot -> 'statusFisico',
            'origemDados', 'PLANEJAMENTO', 'estadoLocal', 'DESCARTADO_RETENCAO',
            'distanciaMetros', NULL, 'metodo', 'INDISPONIVEL', 'geometria', NULL,
            'roteiro', jsonb_build_object(
              'origem', jsonb_build_object('endereco', local_removido),
              'destinoFinal', jsonb_build_object('endereco', local_removido),
              'retornarOrigem', v.snapshot #> '{roteiro,retornarOrigem}',
              'etapas', coalesce((
                SELECT jsonb_agg(jsonb_build_object(
                  'id', e -> 'id', 'ordemId', e -> 'ordemId', 'tipo', e -> 'tipo',
                  'sequencia', coalesce(e -> 'sequencia', to_jsonb(pos)),
                  'realizadaEm', e -> 'realizadaEm', 'realizadaPor', e -> 'realizadaPor',
                  'endereco', local_removido, 'estadoLocal', 'DESCARTADO_RETENCAO'
                ) ORDER BY pos) FROM jsonb_array_elements(v.snapshot #> '{roteiro,etapas}') WITH ORDINALITY AS x(e, pos)
              ), '[]'::jsonb)
            )
          )
          WHERE v.deslocamento_id = rota.id;
        UPDATE ${s}.deslocamentos_svo_solicitacoes_correcao
          SET motivo = texto_removido, justificativa_decisao = texto_removido WHERE deslocamento_id = rota.id;
        UPDATE ${s}.deslocamentos_svo_roteiros SET
          origem_endereco = local_removido, destino_final_endereco = local_removido,
          origem_lat = NULL, origem_lng = NULL, destino_final_lat = NULL, destino_final_lng = NULL,
          geometria_roteiro = NULL, distancia_estimada_metros = NULL, metodo_calculo_distancia = 'INDISPONIVEL',
          local_descartado_em = NEW.expurgado_em WHERE deslocamento_id = rota.id;
      END LOOP;
      -- Formato legado da recusa em triagem. A trilha preserva ação, ID, autor e horário.
      UPDATE ${s}.auditorias SET acao = concat('RECUSOU_SOLICITACAO_SVO id=', NEW.solicitacao_id,
        ' motivo_descartado_retencao=true')
      WHERE modulo = 'SOLICITACOES_SVO'
        AND starts_with(acao, concat('RECUSOU_SOLICITACAO_SVO id=', NEW.solicitacao_id, ' motivo='));
      INSERT INTO ${r}.descartes (politica, registro_id, descartado_em)
      VALUES ('externa', NEW.solicitacao_id, NEW.expurgado_em);
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION ${r}.sanear_copias_externas() FROM PUBLIC;
    CREATE TRIGGER trg_retencao_sanear_copias_externas
      AFTER UPDATE OF expurgado_em ON ${s}.solicitacoes_svo_dados_externos
      FOR EACH ROW WHEN (OLD.expurgado_em IS NULL AND NEW.expurgado_em IS NOT NULL)
      EXECUTE FUNCTION ${r}.sanear_copias_externas();

    INSERT INTO ${r}.descartes (politica, registro_id, descartado_em)
      SELECT 'externa', solicitacao_id, expurgado_em FROM ${s}.solicitacoes_svo_dados_externos
      WHERE expurgado_em IS NOT NULL;
  `);
}

module.exports = { instalar };
