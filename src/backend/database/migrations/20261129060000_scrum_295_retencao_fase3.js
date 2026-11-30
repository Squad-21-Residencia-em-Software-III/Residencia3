const { DEFINER, DADOS_A_REMOVER, CAMPOS_GEOS_SOLICITACAO } = require('../privilegiosRetencaoFase3.cjs');
const aplicarPrivilegiosGps = require('../privilegiosGps.cjs');

async function resolverSchemas(knex) {
  const schema = (await knex.raw('SELECT current_schema() AS nome')).rows[0].nome;
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`Schema inválido para migration SCRUM-295: ${schema}`);
  }
  const schemaRetencao = schema === 'public' ? 'retencao_fase3' : `${schema}_retencao_fase3`;
  return { schema, schemaRetencao };
}

function sqlAplicar(s, r, complemento = false) {
  return `
    CREATE OR REPLACE FUNCTION ${r}.aplicar(politica_alvo text, executor integer, motivo text, limite integer)
    RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE
      alvo record;
      prazo timestamptz;
      tratados integer := 0;
    BEGIN
      IF current_user <> 'fsph_retencao_fase3_definer'
         OR politica_alvo IS NULL OR politica_alvo NOT IN ('externa', 'gps_checkpoints'${complemento ? ", 'gps_intermediarios'" : ''})
         OR limite IS NULL OR limite NOT BETWEEN 1 AND 500
         OR motivo IS NULL OR motivo !~ '^[A-Z][A-Z0-9_]{4,99}$' THEN
        RAISE EXCEPTION 'Retenção indisponível ou parâmetros inválidos' USING ERRCODE = '42501';
      END IF;

      PERFORM 1 FROM ${r}.autorizacoes a JOIN ${s}.usuarios u ON u.id = a.executor_id
      WHERE a.login = session_user AND a.executor_id = executor AND a.politica = politica_alvo
        AND a.autorizada_ate > clock_timestamp() AND u.ativo AND u.perfil = 'ADMINISTRADOR'
      FOR SHARE OF a, u;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Executor sem autorização vigente para a política' USING ERRCODE = '42501';
      END IF;

      ${complemento ? `PERFORM pg_advisory_xact_lock(166, 182);
      -- A autorização pode vencer durante a espera pela trava.
      IF NOT EXISTS (SELECT FROM ${r}.autorizacoes
        WHERE login = session_user AND executor_id = executor AND politica = politica_alvo
          AND autorizada_ate > clock_timestamp()) THEN
        RAISE EXCEPTION 'Executor sem autorização vigente para a política' USING ERRCODE = '42501';
      END IF;
      IF politica_alvo = 'gps_intermediarios' THEN
        tratados := ${r}.descartar_pontos(limite);
      ` : ''}${complemento ? 'ELSIF' : 'IF'} politica_alvo = 'gps_checkpoints' THEN
        FOR alvo IN
          SELECT c.id, c.viagem_frota_id, c.deslocamento_svo_id
          FROM ${s}.checkpoints_gps c
          JOIN ${s}.retencao_fase3_checkpoints e ON e.id = c.id AND e.situacao = 'elegivel'
          ORDER BY c.id LIMIT limite FOR UPDATE OF c SKIP LOCKED
        LOOP
          IF alvo.viagem_frota_id IS NOT NULL THEN
            PERFORM 1 FROM ${s}.viagens_frota WHERE id = alvo.viagem_frota_id FOR SHARE;
          ELSE
            PERFORM 1 FROM ${s}.deslocamentos_svo WHERE id = alvo.deslocamento_svo_id FOR SHARE;
          END IF;
          DELETE FROM ${s}.checkpoints_gps c WHERE c.id = alvo.id
            AND EXISTS (SELECT FROM ${s}.retencao_fase3_checkpoints e WHERE e.id = c.id AND e.situacao = 'elegivel');
          IF FOUND THEN tratados := tratados + 1; END IF;
        END LOOP;
      ELSE
        -- Mesma trava transacional usada pela agenda do SVO para publicar e alterar vínculos.
        PERFORM pg_advisory_xact_lock(166, 182);
        FOR alvo IN
          SELECT d.solicitacao_id AS id FROM ${s}.solicitacoes_svo_dados_externos d
          JOIN ${s}.solicitacoes_svo s ON s.id = d.solicitacao_id
          JOIN ${s}.retencao_fase3_externa e ON e.id = s.id AND e.situacao = 'elegivel'
          ORDER BY d.solicitacao_id LIMIT limite FOR UPDATE OF s, d SKIP LOCKED
        LOOP
          -- Serializa com início, conclusão e revisões de roteiro SVO (#259).
          PERFORM 1 FROM ${s}.deslocamentos_svo ds
          JOIN ${s}.deslocamentos_svo_ordens v ON v.deslocamento_svo_id = ds.id
          JOIN ${s}.ordens_svo o ON o.id = v.ordem_svo_id
          WHERE o.solicitacao_id = alvo.id FOR ${complemento ? 'UPDATE' : 'SHARE'} OF ds;

          SELECT e.retencao_ate INTO prazo FROM ${s}.retencao_fase3_externa e
          WHERE e.id = alvo.id AND e.situacao = 'elegivel';
          IF NOT FOUND THEN CONTINUE; END IF;

          DELETE FROM ${s}.solicitacoes_svo_recuperacoes_tentativa WHERE solicitacao_id = alvo.id;
          DELETE FROM ${s}.solicitacoes_svo_credenciais_externas WHERE solicitacao_id = alvo.id;
          UPDATE ${s}.solicitacoes_svo SET
            local_ocorrencia = 'Endereço removido', dados_solicitante = 'Solicitação externa',
            ${CAMPOS_GEOS_SOLICITACAO.map((coluna) => coluna + ' = NULL').join(', ')}
          WHERE id = alvo.id;

          UPDATE ${s}.solicitacoes_svo_dados_externos SET
            ${DADOS_A_REMOVER.map((coluna) => coluna + ' = NULL').join(', ')},
            retencao_ate = prazo, expurgado_em = CURRENT_TIMESTAMP, expurgado_por = executor,
            expurgo_motivo = motivo, atualizado_em = CURRENT_TIMESTAMP
          WHERE solicitacao_id = alvo.id;
          tratados := tratados + 1;
        END LOOP;
        SET CONSTRAINTS ${s}.trg_svo_externo_completo, ${s}.trg_svo_dados_externos_completos,
          ${s}.trg_svo_credencial_externa_completa IMMEDIATE;
      END IF;

      IF tratados > 0 THEN
        INSERT INTO ${s}.auditorias (usuario_id, acao, modulo)
        VALUES (executor, CASE politica_alvo
          WHEN 'externa' THEN 'RETENCAO_EXTERNA_SVO'
          WHEN 'gps_checkpoints' THEN 'RETENCAO_GPS_CHECKPOINTS'
          ELSE 'RETENCAO_GPS_INTERMEDIARIOS' END || ' tratados=' || tratados || ' motivo=' || motivo,
          CASE politica_alvo WHEN 'externa' THEN 'SOLICITACOES_SVO' ELSE 'VIAGENS' END);
      END IF;
      RETURN tratados;
    END $$;

  `;
}

exports.sqlAplicar = sqlAplicar;
exports.resolverSchemas = resolverSchemas;

exports.up = async (knex) => {
  const { schema: s, schemaRetencao: r } = await resolverSchemas(knex);
  await knex.raw(`
    ALTER TABLE ${s}.checkpoints_gps ADD COLUMN preservacao_legal boolean NOT NULL DEFAULT false;
    CREATE SCHEMA ${r};
    REVOKE ALL ON SCHEMA ${r} FROM PUBLIC;
    CREATE TABLE ${r}.autorizacoes (
      login name NOT NULL,
      executor_id integer NOT NULL REFERENCES ${s}.usuarios(id) ON DELETE RESTRICT,
      politica text NOT NULL CHECK (politica IN ('externa', 'gps_checkpoints')),
      autorizada_ate timestamptz NOT NULL,
      PRIMARY KEY (login, executor_id, politica)
    );

    CREATE VIEW ${s}.retencao_fase3_checkpoints AS
    SELECT c.id,
      CASE
        WHEN COALESCE(
          (c.operacao = 'ADMINISTRATIVA' AND v.status = 'CONCLUIDA'
            AND isfinite(v.data_hora_efetiva_saida) AND isfinite(v.data_hora_efetiva_chegada)
            AND v.data_hora_efetiva_chegada >= v.data_hora_efetiva_saida
            AND ((v.data_hora_efetiva_chegada AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC') <= CURRENT_TIMESTAMP)
          OR (c.operacao = 'SVO' AND ds.status = 'CONCLUIDO'
            AND isfinite(ds.data_hora_saida) AND isfinite(ds.data_hora_conclusao)
            AND ds.data_hora_conclusao >= ds.data_hora_saida
            AND ((ds.data_hora_conclusao AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC') <= CURRENT_TIMESTAMP),
          false
        ) THEN
          CASE
            WHEN c.preservacao_legal THEN 'preservacao'
            WHEN c.revisao_pendente THEN 'revisao'
            ELSE 'elegivel'
          END
      END AS situacao
    FROM ${s}.checkpoints_gps c
    LEFT JOIN ${s}.viagens_frota v ON v.id = c.viagem_frota_id
    LEFT JOIN ${s}.deslocamentos_svo ds ON ds.id = c.deslocamento_svo_id;

    -- O #259 pode ser instalado antes ou depois desta migration. Qualquer roteiro vinculado
    -- pode conter uma cópia em etapas, geometria ou versões históricas.
    CREATE FUNCTION ${s}.retencao_fase3_tem_roteiro(deslocamento integer)
    RETURNS boolean LANGUAGE plpgsql STABLE STRICT SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE resultado boolean;
    BEGIN
      IF to_regclass('${s}.deslocamentos_svo_roteiros') IS NULL THEN RETURN false; END IF;
      SELECT EXISTS (SELECT FROM ${s}.deslocamentos_svo_roteiros WHERE deslocamento_id = deslocamento)
        INTO resultado;
      RETURN resultado;
    END $$;

    CREATE VIEW ${s}.retencao_fase3_externa AS
    SELECT d.solicitacao_id AS id, prazo.retencao_ate,
      CASE
        WHEN COALESCE(
          s.status IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA')
            AND isfinite(d.encerrado_operacional_em)
            AND NOT COALESCE(fisico.em_aberto, false)
            AND prazo.retencao_ate <= CURRENT_TIMESTAMP,
          false
        ) THEN
          CASE
            WHEN d.preservacao_legal THEN 'preservacao'
            WHEN d.cancelamento_status = 'PENDENTE' THEN 'revisao'
            WHEN fisico.tem_roteiro THEN 'copias'
            ELSE 'elegivel'
          END
      END AS situacao
    FROM ${s}.solicitacoes_svo_dados_externos d
    JOIN ${s}.solicitacoes_svo s ON s.id = d.solicitacao_id
    CROSS JOIN LATERAL (
      SELECT bool_or(${s}.retencao_fase3_tem_roteiro(ds.id)) AS tem_roteiro,
             bool_or(ds.data_hora_saida IS NOT NULL AND
               (ds.status <> 'CONCLUIDO' OR ds.data_hora_conclusao IS NULL
                 OR NOT isfinite(ds.data_hora_saida) OR NOT isfinite(ds.data_hora_conclusao)
                 OR ds.data_hora_conclusao < ds.data_hora_saida)) AS em_aberto,
             max(ds.data_hora_conclusao) AS conclusao
      FROM ${s}.ordens_svo o
      JOIN ${s}.deslocamentos_svo_ordens v ON v.ordem_svo_id = o.id
      JOIN ${s}.deslocamentos_svo ds ON ds.id = v.deslocamento_svo_id
      WHERE o.solicitacao_id = s.id
    ) fisico
    CROSS JOIN LATERAL (
      SELECT GREATEST(d.retencao_ate,
        ((GREATEST(d.encerrado_operacional_em, fisico.conclusao) AT TIME ZONE 'UTC'
          + interval '12 months') AT TIME ZONE 'UTC')) AS retencao_ate
    ) prazo
    WHERE s.canal_origem = 'EXTERNA' AND d.anonimizado_em IS NULL AND d.expurgado_em IS NULL;

    ${sqlAplicar(s, r)}

    REVOKE ALL ON FUNCTION ${r}.aplicar(text, integer, text, integer) FROM PUBLIC;
  `);
  if (process.env.POSTGRES_APP_USER) await aplicarPrivilegiosGps(knex, process.env.POSTGRES_APP_USER, s);
};

exports.down = async (knex) => {
  const { schema: s, schemaRetencao: r } = await resolverSchemas(knex);
  await knex.raw(`LOCK TABLE ${s}.checkpoints_gps IN ACCESS EXCLUSIVE MODE`);
  if (await knex.withSchema(s).from('checkpoints_gps').where('preservacao_legal', true).first('id')) {
    throw new Error('Remover a política exige tratar primeiro as preservações legais vigentes.');
  }
  const { rows: [role] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [DEFINER]);
  if (role && s === 'public') {
    // As tabelas da operação sobrevivem à reversão. Remova também ACLs a nível de coluna.
    const tabelas = [
      'auditorias', 'checkpoints_gps', 'deslocamentos_svo', 'deslocamentos_svo_ordens',
      'deslocamentos_svo_roteiros', 'ordens_svo', 'solicitacoes_svo', 'solicitacoes_svo_credenciais_externas',
      'solicitacoes_svo_dados_externos', 'solicitacoes_svo_recuperacoes_tentativa', 'usuarios', 'viagens_frota',
    ];
    for (const tabela of tabelas) {
      const colunas = Object.keys(await knex('public.' + tabela).columnInfo());
      if (!colunas.length) continue;
      await knex.raw('REVOKE ALL ON public.?? FROM ??', [tabela, DEFINER]);
      const lista = colunas.map(() => '??').join(', ');
      await knex.raw(`REVOKE ALL (${lista}) ON public.?? FROM ??`, [...colunas, tabela, DEFINER]);
    }
    const { rows: [sequencia] } = await knex.raw(`
      SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid = pg_get_serial_sequence('public.auditorias', 'id')::regclass
    `);
    await knex.raw('REVOKE USAGE ON SEQUENCE ??.?? FROM ??', [sequencia.nspname, sequencia.relname, DEFINER]);
  }
  await knex.raw(`
    DROP FUNCTION ${r}.aplicar(text, integer, text, integer);
    DROP TABLE ${r}.autorizacoes;
    DROP SCHEMA ${r};
    DROP VIEW ${s}.retencao_fase3_externa, ${s}.retencao_fase3_checkpoints;
    DROP FUNCTION ${s}.retencao_fase3_tem_roteiro(integer);
    ALTER TABLE ${s}.checkpoints_gps DROP COLUMN preservacao_legal;
  `);
};
