const { resolverSchemas } = require('./20261129060000_scrum_295_retencao_fase3');
const { instalarSaneamentoIndividual } = require('../retencaoFase3Individual.cjs');
const aplicarPrivilegiosGps = require('../privilegiosGps.cjs');
const { DEFINER, concederRevisaoFinal } = require('../privilegiosRetencaoFase3.cjs');

exports.up = async (knex) => {
  const { schema: s, schemaRetencao: r } = await resolverSchemas(knex);
  const { rows: [funcao] } = await knex.raw(
    'SELECT pg_get_userbyid(proowner) AS dono FROM pg_proc WHERE oid = ?::regprocedure',
    [`${r}.aplicar(text,integer,text,integer)`],
  );
  const { rows: executores } = await knex.raw(`
    SELECT rolname FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
    JOIN pg_roles papel ON papel.oid = a.grantee WHERE p.oid = ?::regprocedure AND a.grantee <> p.proowner
  `, [`${r}.aplicar(text,integer,text,integer)`]);

  await knex.raw(`
    CREATE TABLE ${r}.definicoes_saneamento (ordem integer PRIMARY KEY, ddl text NOT NULL);
    REVOKE ALL ON ${r}.definicoes_saneamento FROM PUBLIC;
    INSERT INTO ${r}.definicoes_saneamento VALUES
      (1, concat('CREATE OR REPLACE VIEW ${s}.retencao_fase3_externa AS ', pg_get_viewdef('${s}.retencao_fase3_externa'::regclass))),
      (2, pg_get_functiondef('${r}.sanear_copias_externas()'::regprocedure)),
      (3, pg_get_functiondef('${r}.simular(text)'::regprocedure));

    ALTER TABLE ${r}.descartes DROP CONSTRAINT descartes_politica_check,
      DROP CONSTRAINT descartes_check,
      ADD CONSTRAINT descartes_politica_check CHECK (politica IN ('externa', 'externa_roteiro', 'gps_checkpoints', 'gps_intermediarios')),
      ADD CONSTRAINT descartes_check CHECK (num_nonnulls(viagem_frota_id, deslocamento_svo_id) =
        CASE WHEN politica IN ('externa', 'externa_roteiro') THEN 0 ELSE 1 END);

    ALTER FUNCTION ${r}.aplicar(text, integer, text, integer) RENAME TO aplicar_base;

    CREATE TABLE ${r}.janela_diario (
      unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
      rodada text NOT NULL CHECK (rodada ~ '^[0-9]{1,20}$'),
      aberta boolean NOT NULL,
      aplicar boolean NOT NULL,
      iniciada_em timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    REVOKE ALL ON TABLE ${r}.janela_diario FROM PUBLIC;

    CREATE FUNCTION ${r}.abrir_diario(rodada_nova text, rodada_anterior text, aplicar_descarte boolean)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE anterior text;
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 182);
      IF EXISTS (SELECT FROM ${r}.modo_restauracao) THEN RAISE EXCEPTION 'Banco em recuperação'; END IF;
      SELECT rodada INTO anterior FROM ${r}.janela_diario;
      IF anterior IS DISTINCT FROM rodada_anterior OR rodada_nova = anterior
        THEN RAISE EXCEPTION 'Janela do diário divergente'; END IF;
      INSERT INTO ${r}.janela_diario (rodada, aberta, aplicar)
      VALUES (rodada_nova, true, aplicar_descarte)
      ON CONFLICT (unica) DO UPDATE SET rodada = excluded.rodada, aberta = true,
        aplicar = excluded.aplicar, iniciada_em = clock_timestamp();
    END $$;
    CREATE FUNCTION ${r}.fechar_diario(rodada_alvo text)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 182);
      UPDATE ${r}.janela_diario SET aberta = false WHERE rodada = rodada_alvo;
      IF NOT FOUND THEN RAISE EXCEPTION 'Janela do diário divergente'; END IF;
    END $$;

    CREATE FUNCTION ${r}.estado_diario()
    RETURNS TABLE (rodada text, aberta boolean)
    LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
      SELECT rodada, aberta FROM ${r}.janela_diario
    $$;

    CREATE FUNCTION ${r}.exportar_diario() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 182);
      IF EXISTS (SELECT FROM ${r}.modo_restauracao) THEN RAISE EXCEPTION 'Origem em recuperação'; END IF;
      RETURN jsonb_build_object(
        'origem', jsonb_build_object('banco', current_database(), 'registrado_em', clock_timestamp()),
        'descartes', (SELECT coalesce(jsonb_agg(to_jsonb(d) || jsonb_build_object('registro_id', d.registro_id::text)
           ORDER BY d.politica, d.registro_id), '[]') FROM ${r}.descartes d),
        'protecoes', jsonb_build_object(
          'operacoes', (SELECT coalesce(jsonb_agg(to_jsonb(p)), '[]') FROM ${r}.preservacoes p),
          'roteiros', (SELECT coalesce(jsonb_agg(DISTINCT deslocamento_id), '[]')
            FROM ${s}.deslocamentos_svo_solicitacoes_correcao WHERE status = 'PENDENTE'),
          'externas', (SELECT coalesce(jsonb_agg(solicitacao_id), '[]') FROM ${s}.solicitacoes_svo_dados_externos
            WHERE preservacao_legal OR cancelamento_status = 'PENDENTE'),
          'checkpoints', (SELECT coalesce(jsonb_agg(id), '[]') FROM ${s}.checkpoints_gps
            WHERE preservacao_legal OR revisao_pendente)
        )
      );
    END $$;
    REVOKE ALL ON FUNCTION ${r}.abrir_diario(text,text,boolean), ${r}.fechar_diario(text),
      ${r}.estado_diario(), ${r}.exportar_diario() FROM PUBLIC;
  `);
  await instalarSaneamentoIndividual(knex, s, r);
  const { rows: [simulacao] } = await knex.raw(
    'SELECT pg_get_functiondef(?::regprocedure) AS ddl', [`${r}.simular(text)`],
  );
  await knex.raw(simulacao.ddl.replace("'retencao_fase3_externa'", "'retencao_fase3_externa_inventario'"));
  await knex.raw(`
    CREATE FUNCTION ${r}.aplicar(politica_alvo text, executor integer, motivo text, limite integer)
    RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    DECLARE tratados integer;
    BEGIN
      PERFORM pg_advisory_xact_lock(166, 182);
      IF NOT EXISTS (SELECT FROM ${r}.modo_restauracao) AND NOT EXISTS (
        SELECT FROM ${r}.janela_diario j WHERE j.aberta AND j.aplicar
          AND j.rodada = current_setting('retencao_fase3.rodada', true)
          AND j.iniciada_em > clock_timestamp() - interval '20 minutes'
      ) THEN RAISE EXCEPTION 'Diário independente indisponível' USING ERRCODE = '42501'; END IF;

      tratados := ${r}.aplicar_base(politica_alvo, executor, motivo, limite);
      IF politica_alvo = 'externa' AND tratados < limite THEN
        tratados := tratados + ${r}.sanear_residuos_roteiro(executor, limite - tratados);
      END IF;
      RETURN tratados;
    END $$;
    REVOKE ALL ON FUNCTION ${r}.aplicar(text,integer,text,integer) FROM PUBLIC;
  `);
  for (const { rolname } of executores) {
    await knex.raw('REVOKE ALL ON FUNCTION ??.aplicar_base(text,integer,text,integer) FROM ??', [r, rolname]);
    await knex.raw('GRANT EXECUTE ON FUNCTION ??.aplicar(text,integer,text,integer) TO ??', [r, rolname]);
  }
  if (funcao.dono === DEFINER) await concederRevisaoFinal(knex, s, r);
  if (process.env.POSTGRES_APP_USER) await aplicarPrivilegiosGps(knex, process.env.POSTGRES_APP_USER, s);
};

exports.down = async (knex) => {
  const { schema: s, schemaRetencao: r } = await resolverSchemas(knex);
  await knex.raw(`SELECT pg_advisory_xact_lock(166, 182);
    LOCK TABLE ${r}.janela_diario, ${r}.descartes, ${r}.modo_restauracao IN ACCESS EXCLUSIVE MODE`);
  const { rows: [estado] } = await knex.raw(`SELECT EXISTS (SELECT FROM ${r}.janela_diario)
    OR EXISTS (SELECT FROM ${r}.descartes) OR EXISTS (SELECT FROM ${r}.modo_restauracao) AS em_uso`);
  if (estado.em_uso) throw new Error('Rollback bloqueado para preservar descartes e diário. Utilize roll-forward.');
  const { rows: executores } = await knex.raw(`
    SELECT rolname FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
    JOIN pg_roles papel ON papel.oid = a.grantee WHERE p.oid = ?::regprocedure AND a.grantee <> p.proowner
  `, [`${r}.aplicar(text,integer,text,integer)`]);
  const { rows: [papel] } = await knex.raw('SELECT 1 FROM pg_roles WHERE rolname = ?', [DEFINER]);
  if (papel) await knex.raw(
    'REVOKE SELECT (ordem_id, endereco, latitude, longitude) ON ??.deslocamentos_svo_roteiro_etapas FROM ??', [s, DEFINER],
  );
  for (const { ddl } of await knex.withSchema(r).from('definicoes_saneamento').select('ddl').orderBy('ordem')) {
    await knex.raw(ddl);
  }
  await knex.raw(`
    DROP FUNCTION ${r}.aplicar(text,integer,text,integer);
    ALTER FUNCTION ${r}.aplicar_base(text,integer,text,integer) RENAME TO aplicar;
    DROP TRIGGER trg_retencao_roteiro_saneado ON ${s}.deslocamentos_svo_roteiros;
    DROP TRIGGER trg_retencao_etapa_saneada ON ${s}.deslocamentos_svo_roteiro_etapas;
    DROP TRIGGER trg_retencao_versao_saneada ON ${s}.deslocamentos_svo_roteiro_versoes;
    DROP FUNCTION ${r}.proteger_roteiro_saneado(), ${r}.roteiro_tem_descarte(integer),
      ${r}.sanear_residuos_roteiro(integer,integer), ${r}.abrir_diario(text,text,boolean),
      ${r}.fechar_diario(text), ${r}.estado_diario(), ${r}.exportar_diario();
    DROP VIEW ${s}.retencao_fase3_externa_inventario, ${s}.retencao_fase3_externa_estado,
      ${s}.retencao_fase3_residuos_roteiro, ${s}.retencao_fase3_externa_individual, ${s}.retencao_fase3_ordens_roteiro;
    DROP TABLE ${r}.definicoes_saneamento, ${r}.janela_diario;
    ALTER TABLE ${r}.descartes DROP CONSTRAINT descartes_politica_check, DROP CONSTRAINT descartes_check,
      ADD CONSTRAINT descartes_politica_check CHECK (politica IN ('externa', 'gps_checkpoints', 'gps_intermediarios')),
      ADD CONSTRAINT descartes_check CHECK (num_nonnulls(viagem_frota_id, deslocamento_svo_id) =
        CASE WHEN politica = 'externa' THEN 0 ELSE 1 END);
  `);
  for (const { rolname } of executores) {
    await knex.raw('GRANT EXECUTE ON FUNCTION ??.aplicar(text,integer,text,integer) TO ??', [r, rolname]);
  }
};
