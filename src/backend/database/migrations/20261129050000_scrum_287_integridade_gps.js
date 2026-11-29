// Migration aditiva: a migração original pode já existir em bancos de revisão.
const aplicarPrivilegios = require('../privilegiosGps.cjs');

exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE viagens_frota ADD CONSTRAINT uq_viagem_gps_solicitacao UNIQUE (id, solicitacao_id);
    ALTER TABLE checkpoints_gps ADD COLUMN solicitacao_id integer;
    ALTER TABLE excecoes_gps_autorizacoes
      ADD COLUMN solicitacao_id integer,
      ADD COLUMN revogada_por integer REFERENCES usuarios(id) ON DELETE RESTRICT,
      ADD COLUMN motivo_revogacao varchar(500);

    CREATE FUNCTION instalar_fks_roteiro_checkpoint_gps()
    RETURNS void LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      tabela text;
      orfao boolean;
    BEGIN
      IF to_regclass('solicitacoes_viagem_paradas') IS NULL
        OR to_regclass('solicitacoes_viagem_roteiro_versoes') IS NULL THEN
        RAISE EXCEPTION 'Aplique primeiro a migration SCRUM-280.';
      END IF;
      IF EXISTS (
        SELECT FROM pg_constraint WHERE conrelid = 'checkpoints_gps'::regclass AND conname = 'fk_gps_versao_adm'
      ) THEN
        RETURN;
      END IF;

      ALTER TABLE solicitacoes_viagem_paradas
        ADD CONSTRAINT uq_parada_gps_solicitacao UNIQUE (id, solicitacao_id);
      FOREACH tabela IN ARRAY ARRAY['checkpoints_gps', 'excecoes_gps_autorizacoes'] LOOP
        EXECUTE format('SELECT EXISTS (
          SELECT FROM %I gps LEFT JOIN solicitacoes_viagem_roteiro_versoes v
            ON (v.solicitacao_id, v.versao) = (gps.solicitacao_id, gps.versao_roteiro)
          WHERE gps.versao_roteiro IS NOT NULL AND (
            v.solicitacao_id IS NULL OR (gps.parada_id IS NOT NULL
              AND NOT (v.snapshot_paradas @> jsonb_build_array(jsonb_build_object(''id'', gps.parada_id))))
          )
        )', tabela) INTO orfao;
        IF orfao THEN
          RAISE EXCEPTION 'Vínculos GPS legados precisam de reconciliação auditada em %.', tabela;
        END IF;
        EXECUTE format('ALTER TABLE %I
          ADD CONSTRAINT fk_gps_parada_adm FOREIGN KEY (parada_id, solicitacao_id)
            REFERENCES solicitacoes_viagem_paradas(id, solicitacao_id) ON DELETE RESTRICT,
          ADD CONSTRAINT fk_gps_versao_adm FOREIGN KEY (solicitacao_id, versao_roteiro)
            REFERENCES solicitacoes_viagem_roteiro_versoes(solicitacao_id, versao) ON DELETE RESTRICT', tabela);
      END LOOP;
    END $$;

    DO $$
    DECLARE
      tabela text;
    BEGIN
      FOREACH tabela IN ARRAY ARRAY['checkpoints_gps', 'excecoes_gps_autorizacoes'] LOOP
        EXECUTE format('ALTER TABLE %I
          ADD CONSTRAINT fk_gps_viagem_solicitacao FOREIGN KEY (viagem_frota_id, solicitacao_id)
            REFERENCES viagens_frota(id, solicitacao_id) ON DELETE RESTRICT,
          ADD CONSTRAINT chk_gps_identidade_marco CHECK (
            (operacao = ''SVO'' AND solicitacao_id IS NULL
              AND ((etapa IN (''CHEGADA'', ''ENTREGA'')) = (ordem_svo_id IS NOT NULL)))
            OR (operacao = ''ADMINISTRATIVA''
              AND ((etapa = ''PARADA'') = (parada_id IS NOT NULL))
              AND ((versao_roteiro IS NOT NULL) = (solicitacao_id IS NOT NULL)))
          ) NOT VALID', tabela);
      END LOOP;

      IF to_regclass('solicitacoes_viagem_paradas') IS NOT NULL THEN
        UPDATE checkpoints_gps c SET solicitacao_id = v.solicitacao_id
          FROM viagens_frota v WHERE c.viagem_frota_id = v.id AND c.versao_roteiro IS NOT NULL;
        UPDATE excecoes_gps_autorizacoes e SET solicitacao_id = v.solicitacao_id
          FROM viagens_frota v WHERE e.viagem_frota_id = v.id AND e.versao_roteiro IS NOT NULL;
        PERFORM instalar_fks_roteiro_checkpoint_gps();
      ELSIF EXISTS (SELECT FROM checkpoints_gps WHERE versao_roteiro IS NOT NULL)
         OR EXISTS (SELECT FROM excecoes_gps_autorizacoes WHERE versao_roteiro IS NOT NULL) THEN
        RAISE EXCEPTION 'Há vínculos GPS legados com roteiro. Aplique primeiro a migration SCRUM-280.';
      END IF;
    END $$;

    CREATE UNIQUE INDEX uq_checkpoint_adm_marco ON checkpoints_gps (viagem_frota_id, etapa)
      WHERE operacao = 'ADMINISTRATIVA' AND etapa <> 'PARADA';
    CREATE UNIQUE INDEX uq_checkpoint_adm_parada ON checkpoints_gps (viagem_frota_id, parada_id)
      WHERE operacao = 'ADMINISTRATIVA' AND etapa = 'PARADA';
    CREATE UNIQUE INDEX uq_checkpoint_svo_fisico ON checkpoints_gps (deslocamento_svo_id, etapa)
      WHERE operacao = 'SVO' AND etapa IN ('SAIDA', 'FINAL');
    CREATE UNIQUE INDEX uq_checkpoint_svo_ordem ON checkpoints_gps (deslocamento_svo_id, ordem_svo_id, etapa)
      WHERE operacao = 'SVO' AND etapa IN ('CHEGADA', 'ENTREGA');

    CREATE FUNCTION vincular_roteiro_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      solicitacao integer;
      versao_atual integer;
      snapshot jsonb;
    BEGIN
      IF NEW.operacao <> 'ADMINISTRATIVA' THEN
        RETURN NEW;
      END IF;
      IF NOT EXISTS (
        SELECT FROM pg_constraint WHERE conrelid = TG_RELID AND conname = 'fk_gps_versao_adm'
      ) THEN
        IF NEW.versao_roteiro IS NULL AND NEW.parada_id IS NULL THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Vínculo GPS com o roteiro administrativo ainda indisponível.' USING ERRCODE = '23514';
      END IF;

      SELECT v.solicitacao_id, s.versao_roteiro INTO solicitacao, versao_atual
        FROM viagens_frota v JOIN solicitacoes_viagem s ON s.id = v.solicitacao_id
        WHERE v.id = NEW.viagem_frota_id FOR SHARE OF v, s;
      IF NOT FOUND OR (NEW.solicitacao_id IS NOT NULL AND NEW.solicitacao_id <> solicitacao) THEN
        IF NEW.versao_roteiro IS NULL AND NEW.solicitacao_id IS NULL AND NEW.parada_id IS NULL THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Solicitação incompatível com a viagem.' USING ERRCODE = '23503';
      END IF;
      SELECT snapshot_paradas INTO snapshot FROM solicitacoes_viagem_roteiro_versoes
        WHERE solicitacao_id = solicitacao AND versao = versao_atual;
      IF NEW.versao_roteiro IS NULL AND NOT FOUND AND NEW.parada_id IS NULL THEN
        RETURN NEW;
      END IF;
      NEW.versao_roteiro := coalesce(NEW.versao_roteiro, versao_atual);
      IF NEW.versao_roteiro <> versao_atual THEN
        RAISE EXCEPTION 'Versão incompatível com o roteiro em uso.' USING ERRCODE = '23514';
      END IF;
      NEW.solicitacao_id := solicitacao;

      IF NEW.parada_id IS NOT NULL
        AND (snapshot IS NULL OR NOT (snapshot @> jsonb_build_array(jsonb_build_object('id', NEW.parada_id)))) THEN
        RAISE EXCEPTION 'Parada ausente da versão do roteiro.' USING ERRCODE = '23503';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_10_checkpoint_roteiro BEFORE INSERT ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION vincular_roteiro_checkpoint_gps();
    CREATE TRIGGER trg_10_excecao_roteiro BEFORE INSERT ON excecoes_gps_autorizacoes
      FOR EACH ROW EXECUTE FUNCTION vincular_roteiro_checkpoint_gps();

    ALTER TABLE checkpoints_gps ADD CONSTRAINT chk_checkpoint_gps_dados_finitos CHECK (
      (precisao_metros IS NULL OR precisao_metros < 'Infinity'::float8)
      AND (capturado_em IS NULL OR isfinite(capturado_em))
      AND isfinite(recebido_em)
      AND (origem <> 'GPS' OR motivo IS NULL)
      AND (revisado_em IS NULL OR (
        isfinite(revisado_em) AND revisado_em >= recebido_em
        AND justificativa_revisao IS NOT NULL AND length(btrim(justificativa_revisao)) > 0
      ))
    ) NOT VALID;

    CREATE FUNCTION autor_gps_competente(autor integer, tipo varchar, viagem integer)
    RETURNS boolean LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
      SELECT EXISTS (SELECT FROM usuarios WHERE id = autor AND ativo AND (
        perfil = 'ADMINISTRADOR'
        OR (tipo = 'ADMINISTRATIVA' AND perfil = 'GESTOR_FROTA' AND EXISTS (
          SELECT FROM viagens_frota v JOIN solicitacoes_viagem s ON s.id = v.solicitacao_id
          JOIN gestores_unidades g ON g.unidade_id = s.unidade_id
          WHERE v.id = viagem AND g.usuario_id = autor
        ))
        OR (tipo = 'SVO' AND perfil = 'GESTOR_SVO' AND EXISTS (
          SELECT FROM gestores_unidades g JOIN unidades u ON u.id = g.unidade_id
          WHERE u.nome = 'SVO' AND g.usuario_id = autor
        ))
      ));
    $$;

    CREATE FUNCTION motorista_gps_designado(ator integer, tipo varchar, viagem integer, deslocamento integer)
    RETURNS boolean LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
      SELECT EXISTS (
        SELECT FROM motoristas m JOIN usuarios u ON u.id = m.usuario_id
        WHERE m.usuario_id = ator AND u.ativo AND (
          (tipo = 'ADMINISTRATIVA' AND u.perfil = 'MOTORISTA_FROTA' AND EXISTS (
            SELECT FROM viagens_frota v WHERE v.id = viagem AND v.motorista_id = m.id
          ))
          OR (tipo = 'SVO' AND u.perfil = 'MOTORISTA_SVO' AND EXISTS (
            SELECT FROM deslocamentos_svo d WHERE d.id = deslocamento AND d.motorista_id = m.id
          ))
        )
      );
    $$;

    CREATE FUNCTION proteger_autorizacao_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        NEW.autorizado_em := clock_timestamp();
        IF NOT autor_gps_competente(NEW.autorizado_por, NEW.operacao, NEW.viagem_frota_id)
          OR NOT motorista_gps_designado(NEW.motorista_id, NEW.operacao, NEW.viagem_frota_id, NEW.deslocamento_svo_id)
          OR NEW.autorizado_por = NEW.motorista_id
          OR num_nonnulls(NEW.consumida_em, NEW.revogada_em, NEW.revogada_por, NEW.motivo_revogacao) <> 0 THEN
          RAISE EXCEPTION 'Concessão de dispensa GPS inválida.' USING ERRCODE = '23514';
        END IF;
      ELSE
        IF (to_jsonb(NEW) - ARRAY['consumida_em', 'revogada_em', 'revogada_por', 'motivo_revogacao'])
           IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['consumida_em', 'revogada_em', 'revogada_por', 'motivo_revogacao'])
          OR (OLD.consumida_em IS NOT NULL AND NEW.consumida_em IS DISTINCT FROM OLD.consumida_em)
          OR (OLD.revogada_em IS NOT NULL AND ROW(NEW.revogada_em, NEW.revogada_por, NEW.motivo_revogacao)
                IS DISTINCT FROM ROW(OLD.revogada_em, OLD.revogada_por, OLD.motivo_revogacao))
          OR (NEW.revogada_em IS NOT NULL AND NEW.consumida_em IS NOT NULL) THEN
          RAISE EXCEPTION 'Decisão de dispensa GPS é imutável.' USING ERRCODE = '23514';
        END IF;
        IF OLD.revogada_em IS NULL AND NEW.revogada_em IS NOT NULL THEN
          IF NOT autor_gps_competente(NEW.revogada_por, NEW.operacao, NEW.viagem_frota_id) THEN
            RAISE EXCEPTION 'Perfil incompatível com revogação da dispensa GPS.' USING ERRCODE = '23514';
          END IF;
          NEW.revogada_em := clock_timestamp();
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    ALTER TABLE excecoes_gps_autorizacoes ADD CONSTRAINT chk_excecao_gps_datas_finitas CHECK (
      isfinite(autorizado_em) AND isfinite(expira_em)
      AND (consumida_em IS NULL OR (isfinite(consumida_em) AND consumida_em < expira_em))
      AND (revogada_em IS NULL OR isfinite(revogada_em))
    ) NOT VALID;
    ALTER TABLE excecoes_gps_autorizacoes ADD CONSTRAINT chk_excecao_gps_revogacao CHECK (
      num_nonnulls(revogada_em, revogada_por, motivo_revogacao) IN (0, 3)
      AND (motivo_revogacao IS NULL OR length(btrim(motivo_revogacao)) > 0)
    ) NOT VALID;

    CREATE TRIGGER trg_proteger_autorizacao_gps BEFORE INSERT OR UPDATE ON excecoes_gps_autorizacoes
      FOR EACH ROW EXECUTE FUNCTION proteger_autorizacao_checkpoint_gps();

    CREATE FUNCTION preparar_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      NEW.recebido_em := clock_timestamp();
      IF NEW.origem = 'EMERGENCIA' OR NEW.revisao_pendente OR NEW.revisado_em IS NOT NULL THEN
        RAISE EXCEPTION 'Exceção emergencial ainda desativada.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem = 'REGISTRO_ADMINISTRATIVO'
        AND NOT autor_gps_competente(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id) THEN
        RAISE EXCEPTION 'Perfil incompatível com registro administrativo GPS.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem IN ('GPS', 'DISPENSA')
        AND NOT motorista_gps_designado(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id, NEW.deslocamento_svo_id) THEN
        RAISE EXCEPTION 'Motorista incompatível com o marco GPS.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_20_preparar_checkpoint_gps BEFORE INSERT ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION preparar_checkpoint_gps();

    CREATE FUNCTION consumir_excecao_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
    DECLARE
      autorizacao excecoes_gps_autorizacoes%ROWTYPE;
      instante timestamptz;
    BEGIN
      IF NEW.origem <> 'DISPENSA' THEN
        RETURN NEW;
      END IF;

      SELECT * INTO autorizacao FROM excecoes_gps_autorizacoes
        WHERE id = NEW.autorizacao_excecao_id FOR UPDATE;
      instante := clock_timestamp();
      IF NOT FOUND OR autorizacao.evidencia NOT IN ('GPS', 'AMBAS')
        OR autorizacao.revogada_em IS NOT NULL OR autorizacao.consumida_em IS NOT NULL
        OR instante < autorizacao.autorizado_em OR instante >= autorizacao.expira_em
        OR autorizacao.motorista_id <> NEW.autor_id
        OR autorizacao.operacao <> NEW.operacao OR autorizacao.etapa <> NEW.etapa
        OR autorizacao.viagem_frota_id IS DISTINCT FROM NEW.viagem_frota_id
        OR autorizacao.deslocamento_svo_id IS DISTINCT FROM NEW.deslocamento_svo_id
        OR autorizacao.ordem_svo_id IS DISTINCT FROM NEW.ordem_svo_id
        OR autorizacao.parada_id IS DISTINCT FROM NEW.parada_id
        OR autorizacao.versao_roteiro IS DISTINCT FROM NEW.versao_roteiro THEN
        RAISE EXCEPTION 'Autorização de dispensa de GPS inválida, vencida, revogada ou incompatível com o marco.'
          USING ERRCODE = '23514';
      END IF;
      UPDATE excecoes_gps_autorizacoes SET consumida_em = instante WHERE id = autorizacao.id;
      RETURN NEW;
    END $$;

    DROP TRIGGER trg_validar_consumir_excecao_gps ON checkpoints_gps;
    CREATE TRIGGER trg_validar_consumir_excecao_gps AFTER INSERT ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION consumir_excecao_checkpoint_gps();

    CREATE FUNCTION proteger_revisao_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.solicitacao_id IS DISTINCT FROM OLD.solicitacao_id THEN
        RAISE EXCEPTION 'Identidade de checkpoint GPS é imutável.' USING ERRCODE = '23514';
      END IF;
      IF ROW(NEW.revisao_pendente, NEW.revisado_em, NEW.revisado_por, NEW.justificativa_revisao)
        IS DISTINCT FROM ROW(OLD.revisao_pendente, OLD.revisado_em, OLD.revisado_por, OLD.justificativa_revisao) THEN
        IF NOT OLD.revisao_pendente OR OLD.revisado_em IS NOT NULL OR NEW.revisao_pendente
          OR NEW.revisado_em IS NULL
          OR NOT autor_gps_competente(NEW.revisado_por, OLD.operacao, OLD.viagem_frota_id) THEN
          RAISE EXCEPTION 'Revisão de checkpoint GPS inválida ou já decidida.' USING ERRCODE = '23514';
        END IF;
        NEW.revisado_em := clock_timestamp();
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER trg_proteger_revisao_checkpoint_gps BEFORE UPDATE ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION proteger_revisao_checkpoint_gps();

    CREATE TABLE lotes_percurso_gps (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      viagem_frota_id integer REFERENCES viagens_frota(id) ON DELETE RESTRICT,
      deslocamento_svo_id integer REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      chave uuid NOT NULL,
      motorista_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      hash_conteudo bytea NOT NULL CHECK (octet_length(hash_conteudo) = 32),
      recebido_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK (num_nonnulls(viagem_frota_id, deslocamento_svo_id) = 1),
      UNIQUE (viagem_frota_id, chave), UNIQUE (deslocamento_svo_id, chave),
      UNIQUE (viagem_frota_id, id), UNIQUE (deslocamento_svo_id, id)
    );

    ALTER TABLE pontos_percurso_gps
      ADD COLUMN lote_id bigint,
      ADD COLUMN geracao uuid,
      ADD COLUMN sequencia integer,
      ADD CONSTRAINT fk_percurso_lote_adm FOREIGN KEY (viagem_frota_id, lote_id)
        REFERENCES lotes_percurso_gps(viagem_frota_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT fk_percurso_lote_svo FOREIGN KEY (deslocamento_svo_id, lote_id)
        REFERENCES lotes_percurso_gps(deslocamento_svo_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT chk_percurso_identidade CHECK (
        num_nonnulls(lote_id, geracao, sequencia) = 3 AND sequencia > 0
      ) NOT VALID,
      ADD CONSTRAINT chk_percurso_gps_dados_finitos CHECK (
        isfinite(capturado_em) AND isfinite(recebido_em) AND
        ((tipo = 'PONTO' AND precisao_metros IS NOT NULL AND precisao_metros < 'Infinity'::float8)
          OR (tipo = 'LACUNA' AND isfinite(lacuna_inicio_em) AND isfinite(lacuna_fim_em)
            AND lacuna_inicio_em < lacuna_fim_em AND capturado_em = lacuna_fim_em
            AND lacuna_motivo IS NOT NULL AND lacuna_motivo IN (
              'GPS_INDISPONIVEL', 'PWA_SUSPENSO', 'SEM_PERMISSAO_GPS', 'SINAL_PERDIDO'
            )))
      ) NOT VALID;

    CREATE UNIQUE INDEX uq_percurso_amostra_adm ON pontos_percurso_gps (viagem_frota_id, geracao, sequencia)
      WHERE viagem_frota_id IS NOT NULL AND geracao IS NOT NULL;
    CREATE UNIQUE INDEX uq_percurso_amostra_svo ON pontos_percurso_gps (deslocamento_svo_id, geracao, sequencia)
      WHERE deslocamento_svo_id IS NOT NULL AND geracao IS NOT NULL;
    CREATE INDEX idx_percurso_ordenacao_adm ON pontos_percurso_gps (viagem_frota_id, capturado_em, id)
      WHERE viagem_frota_id IS NOT NULL;
    CREATE INDEX idx_percurso_ordenacao_svo ON pontos_percurso_gps (deslocamento_svo_id, capturado_em, id)
      WHERE deslocamento_svo_id IS NOT NULL;
    CREATE INDEX idx_percurso_lote ON pontos_percurso_gps (lote_id) WHERE lote_id IS NOT NULL;

    CREATE FUNCTION carimbar_recebimento_percurso_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      NEW.recebido_em := clock_timestamp();
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_recebimento_lote_gps BEFORE INSERT ON lotes_percurso_gps
      FOR EACH ROW EXECUTE FUNCTION carimbar_recebimento_percurso_gps();
    CREATE TRIGGER trg_recebimento_percurso_gps BEFORE INSERT ON pontos_percurso_gps
      FOR EACH ROW EXECUTE FUNCTION carimbar_recebimento_percurso_gps();

    REVOKE ALL ON FUNCTION instalar_fks_roteiro_checkpoint_gps(), vincular_roteiro_checkpoint_gps(), preparar_checkpoint_gps(),
      proteger_autorizacao_checkpoint_gps(), proteger_revisao_checkpoint_gps(), carimbar_recebimento_percurso_gps(),
      consumir_excecao_checkpoint_gps() FROM PUBLIC;
  `);
  const schema = (await knex.raw('SELECT current_schema() AS nome')).rows[0].nome;
  await knex.raw('ALTER FUNCTION consumir_excecao_checkpoint_gps() SET search_path TO ??, pg_temp', [schema]);
  await aplicarPrivilegios(knex, process.env.POSTGRES_APP_USER || 'frotas_app', schema);
};

exports.down = async (knex) => {
  await knex.raw(`
    LOCK TABLE checkpoints_gps, excecoes_gps_autorizacoes, pontos_percurso_gps, lotes_percurso_gps
      IN ACCESS EXCLUSIVE MODE;
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM checkpoints_gps) OR EXISTS (SELECT FROM excecoes_gps_autorizacoes)
        OR EXISTS (SELECT FROM pontos_percurso_gps) OR EXISTS (SELECT FROM lotes_percurso_gps) THEN
        RAISE EXCEPTION 'Rollback bloqueado com evidências, autorizações ou lotes GPS. Utilize roll-forward.';
      END IF;
    END $$;

    DROP TRIGGER trg_validar_consumir_excecao_gps ON checkpoints_gps;
    DROP TRIGGER trg_20_preparar_checkpoint_gps ON checkpoints_gps;
    DROP TRIGGER trg_10_checkpoint_roteiro ON checkpoints_gps;
    DROP TRIGGER trg_proteger_revisao_checkpoint_gps ON checkpoints_gps;
    DROP TRIGGER trg_10_excecao_roteiro ON excecoes_gps_autorizacoes;
    DROP TRIGGER trg_proteger_autorizacao_gps ON excecoes_gps_autorizacoes;
    DROP TRIGGER trg_recebimento_percurso_gps ON pontos_percurso_gps;

    ALTER TABLE checkpoints_gps
      DROP CONSTRAINT chk_checkpoint_gps_dados_finitos,
      DROP COLUMN solicitacao_id;
    ALTER TABLE excecoes_gps_autorizacoes
      DROP CONSTRAINT chk_excecao_gps_datas_finitas,
      DROP COLUMN solicitacao_id,
      DROP COLUMN revogada_por,
      DROP COLUMN motivo_revogacao;
    ALTER TABLE pontos_percurso_gps
      DROP CONSTRAINT chk_percurso_gps_dados_finitos,
      DROP COLUMN lote_id, DROP COLUMN geracao, DROP COLUMN sequencia;
    DROP TABLE lotes_percurso_gps;
    DROP INDEX uq_checkpoint_adm_marco, uq_checkpoint_adm_parada, uq_checkpoint_svo_fisico,
      uq_checkpoint_svo_ordem, idx_percurso_ordenacao_adm, idx_percurso_ordenacao_svo;
    ALTER TABLE viagens_frota DROP CONSTRAINT uq_viagem_gps_solicitacao;
    ALTER TABLE IF EXISTS solicitacoes_viagem_paradas DROP CONSTRAINT IF EXISTS uq_parada_gps_solicitacao;

    DROP FUNCTION instalar_fks_roteiro_checkpoint_gps(), vincular_roteiro_checkpoint_gps(), preparar_checkpoint_gps(),
      proteger_autorizacao_checkpoint_gps(), proteger_revisao_checkpoint_gps(), carimbar_recebimento_percurso_gps(),
      consumir_excecao_checkpoint_gps(), autor_gps_competente(integer, varchar, integer),
      motorista_gps_designado(integer, varchar, integer, integer);
    CREATE TRIGGER trg_validar_consumir_excecao_gps BEFORE INSERT ON checkpoints_gps
      FOR EACH ROW EXECUTE FUNCTION validar_consumir_excecao_gps();
  `);
};
