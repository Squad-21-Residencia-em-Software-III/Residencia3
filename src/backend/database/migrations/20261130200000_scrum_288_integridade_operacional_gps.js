exports.up = async knex => {
  await knex.raw(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE ordens_svo ADD COLUMN gps_marco_disponivel_em timestamptz;
    CREATE FUNCTION renovar_disponibilidade_marco_svo()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.status = 'ALOCADA' AND (TG_OP = 'INSERT' OR
          ROW(NEW.status, NEW.motorista_id, NEW.veiculo_id, NEW.inicio_previsto, NEW.fim_previsto)
          IS DISTINCT FROM ROW(OLD.status, OLD.motorista_id, OLD.veiculo_id, OLD.inicio_previsto, OLD.fim_previsto)) THEN
        NEW.gps_marco_disponivel_em := clock_timestamp();
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_disponibilidade_marco_svo
      BEFORE INSERT OR UPDATE OF status, motorista_id, veiculo_id, inicio_previsto, fim_previsto ON ordens_svo
      FOR EACH ROW EXECUTE FUNCTION renovar_disponibilidade_marco_svo();

    ALTER TABLE pedidos_dispensa_gps
      ADD CONSTRAINT fk_pedido_gps_ordem_deslocamento FOREIGN KEY (deslocamento_svo_id, ordem_svo_id)
        REFERENCES deslocamentos_svo_ordens(deslocamento_svo_id, ordem_svo_id) ON DELETE RESTRICT,
      ADD CONSTRAINT chk_pedido_gps_marco CHECK (
        (viagem_frota_id IS NOT NULL AND deslocamento_svo_id IS NULL AND ordem_svo_id IS NULL
          AND ((etapa = 'PARADA' AND parada_id IS NOT NULL AND versao IS NOT NULL)
            OR (etapa IN ('SAIDA', 'FINAL') AND parada_id IS NULL)))
        OR (viagem_frota_id IS NULL AND deslocamento_svo_id IS NOT NULL AND parada_id IS NULL
          AND ((etapa IN ('CHEGADA', 'ENTREGA') AND ordem_svo_id IS NOT NULL)
            OR (etapa IN ('SAIDA', 'FINAL') AND ordem_svo_id IS NULL)))
        OR (viagem_frota_id IS NULL AND deslocamento_svo_id IS NULL AND ordem_svo_id IS NOT NULL
          AND etapa = 'SAIDA' AND parada_id IS NULL AND versao IS NULL)
      ),
      ADD CONSTRAINT chk_pedido_gps_justificativas CHECK (
        (justificativa IS NULL OR length(btrim(justificativa)) > 0)
        AND (motivo_revogacao IS NULL OR length(btrim(motivo_revogacao)) > 0)
        AND (decidida_por IS NULL OR decidida_por <> solicitada_por)
      ),
      ADD CONSTRAINT chk_pedido_gps_cronologia CHECK (
        isfinite(solicitada_em)
        AND (inicio_previsto IS NULL OR isfinite(inicio_previsto))
        AND (decidida_em IS NULL OR (isfinite(decidida_em) AND decidida_em >= solicitada_em))
        AND (expira_em IS NULL OR (isfinite(expira_em) AND expira_em > decidida_em))
        AND (revogada_em IS NULL OR (isfinite(revogada_em) AND revogada_em >= decidida_em))
      );

    ALTER TABLE checkpoints_gps
      ADD COLUMN ocorrido_em timestamptz,
      ADD CONSTRAINT chk_checkpoint_gps_ocorrencia CHECK (
        ocorrido_em IS NULL OR (isfinite(ocorrido_em) AND ocorrido_em <= recebido_em
          AND (capturado_em IS NULL OR capturado_em <= ocorrido_em))
      ),
      DROP CONSTRAINT fk_checkpoint_versao_svo,
      ADD CONSTRAINT fk_checkpoint_versao_svo FOREIGN KEY (deslocamento_svo_id, versao_roteiro_svo)
        REFERENCES deslocamentos_svo_roteiro_versoes(deslocamento_id, versao) ON DELETE RESTRICT;

    CREATE INDEX idx_recibo_marco_gps_checkpoint ON recibos_marcos_gps (checkpoint_id) WHERE checkpoint_id IS NOT NULL;
    CREATE INDEX idx_pedido_dispensa_gps_ordem ON pedidos_dispensa_gps (ordem_svo_id, etapa, id) WHERE ordem_svo_id IS NOT NULL;

    CREATE OR REPLACE FUNCTION proteger_pedido_dispensa_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    DECLARE
      tipo varchar := CASE WHEN NEW.viagem_frota_id IS NULL THEN 'SVO' ELSE 'ADMINISTRATIVA' END;
      dispensa excecoes_gps_autorizacoes%ROWTYPE;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'PENDENTE' THEN
          RAISE EXCEPTION 'Um pedido nasce pendente.' USING ERRCODE = '23514';
        END IF;
        NEW.solicitada_em := clock_timestamp();
        RETURN NEW;
      END IF;

      IF (to_jsonb(NEW) - ARRAY['status', 'decidida_por', 'decidida_em', 'justificativa', 'expira_em',
            'autorizacao_id', 'revogada_em', 'revogada_por', 'motivo_revogacao'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decidida_por', 'decidida_em', 'justificativa', 'expira_em',
            'autorizacao_id', 'revogada_em', 'revogada_por', 'motivo_revogacao']) THEN
        RAISE EXCEPTION 'A identidade do pedido é imutável.' USING ERRCODE = '23514';
      END IF;

      IF OLD.status = 'PENDENTE' AND NEW.status IN ('APROVADA', 'RECUSADA') THEN
        IF NEW.decidida_por IS NULL OR NEW.decidida_por = NEW.solicitada_por
          OR NOT autor_gps_competente(NEW.decidida_por, tipo, NEW.viagem_frota_id) THEN
          RAISE EXCEPTION 'A decisão exige gestor competente e independente.' USING ERRCODE = '23514';
        END IF;
        NEW.decidida_em := clock_timestamp();
      ELSIF ROW(OLD.status, OLD.decidida_por, OLD.decidida_em, OLD.justificativa, OLD.expira_em)
          IS DISTINCT FROM ROW(NEW.status, NEW.decidida_por, NEW.decidida_em, NEW.justificativa, NEW.expira_em) THEN
        RAISE EXCEPTION 'A decisão da dispensa é imutável.' USING ERRCODE = '23514';
      END IF;

      IF NEW.autorizacao_id IS DISTINCT FROM OLD.autorizacao_id THEN
        IF OLD.autorizacao_id IS NOT NULL OR NEW.autorizacao_id IS NULL OR NEW.status <> 'APROVADA'
          OR OLD.revogada_em IS NOT NULL OR NEW.revogada_em IS NOT NULL
          OR NOT autor_gps_competente(NEW.decidida_por, tipo, NEW.viagem_frota_id) THEN
          RAISE EXCEPTION 'Autorização incompatível com a decisão da dispensa.' USING ERRCODE = '23514';
        END IF;
        SELECT * INTO dispensa FROM excecoes_gps_autorizacoes WHERE id = NEW.autorizacao_id FOR SHARE;
        IF NOT FOUND OR dispensa.operacao <> tipo OR dispensa.etapa <> NEW.etapa
          OR dispensa.motorista_id <> NEW.solicitada_por OR dispensa.autorizado_por <> NEW.decidida_por
          OR dispensa.motivo IS DISTINCT FROM NEW.justificativa OR dispensa.expira_em IS DISTINCT FROM NEW.expira_em
          OR dispensa.consumida_em IS NOT NULL OR dispensa.revogada_em IS NOT NULL OR dispensa.expira_em <= clock_timestamp()
          OR dispensa.evidencia <> (CASE WHEN NEW.excecao_foto_id IS NULL THEN 'GPS' ELSE 'AMBAS' END)
          OR dispensa.viagem_frota_id IS DISTINCT FROM NEW.viagem_frota_id
          OR dispensa.parada_id IS DISTINCT FROM NEW.parada_id
          OR (tipo = 'ADMINISTRATIVA' AND dispensa.versao_roteiro IS DISTINCT FROM NEW.versao) THEN
          RAISE EXCEPTION 'Autorização divergente do pedido aprovado.' USING ERRCODE = '23514';
        END IF;
        IF tipo = 'SVO' THEN
          IF NEW.deslocamento_svo_id IS NOT NULL THEN
            IF dispensa.deslocamento_svo_id IS DISTINCT FROM NEW.deslocamento_svo_id
              OR dispensa.ordem_svo_id IS DISTINCT FROM NEW.ordem_svo_id
              OR NEW.versao IS DISTINCT FROM (
                SELECT r.versao FROM deslocamentos_svo_roteiros r WHERE r.deslocamento_id = NEW.deslocamento_svo_id FOR SHARE
              ) THEN
              RAISE EXCEPTION 'Autorização divergente do marco SVO.' USING ERRCODE = '23514';
            END IF;
          ELSIF OLD.status <> 'APROVADA' OR dispensa.ordem_svo_id IS NOT NULL OR NOT EXISTS (
            SELECT FROM deslocamentos_svo_ordens v
              JOIN ordens_svo o ON o.id = v.ordem_svo_id
              JOIN deslocamentos_svo d ON d.id = v.deslocamento_svo_id
              JOIN motoristas m ON m.id = o.motorista_id
            WHERE v.ordem_svo_id = NEW.ordem_svo_id AND d.id = dispensa.deslocamento_svo_id AND d.status = 'EM_CURSO'
              AND d.motorista_id = NEW.motorista_id AND o.motorista_id = NEW.motorista_id
              AND d.veiculo_id = NEW.veiculo_id AND o.veiculo_id = NEW.veiculo_id AND m.usuario_id = NEW.solicitada_por
              AND o.inicio_previsto IS NOT DISTINCT FROM NEW.inicio_previsto
              AND NOT EXISTS (SELECT FROM deslocamentos_svo_roteiros r WHERE r.deslocamento_id = d.id)
              AND NOT EXISTS (SELECT FROM checkpoints_gps c WHERE c.deslocamento_svo_id = d.id AND c.etapa = 'SAIDA')
          ) THEN
            RAISE EXCEPTION 'A dispensa inicial não corresponde à primeira saída da ordem SVO.' USING ERRCODE = '23514';
          END IF;
        END IF;
      END IF;

      IF ROW(NEW.revogada_em, NEW.revogada_por, NEW.motivo_revogacao)
          IS DISTINCT FROM ROW(OLD.revogada_em, OLD.revogada_por, OLD.motivo_revogacao) THEN
        IF OLD.revogada_em IS NOT NULL OR OLD.status <> 'APROVADA' OR NEW.revogada_em IS NULL
          OR NEW.revogada_por IS NULL OR NOT autor_gps_competente(NEW.revogada_por, tipo, NEW.viagem_frota_id)
          OR (NEW.autorizacao_id IS NOT NULL AND NOT EXISTS (
            SELECT FROM excecoes_gps_autorizacoes e WHERE e.id = NEW.autorizacao_id
              AND e.revogada_em IS NOT NULL AND e.revogada_por = NEW.revogada_por
          )) THEN
          RAISE EXCEPTION 'Revogação de pedido GPS inválida.' USING ERRCODE = '23514';
        END IF;
        NEW.revogada_em := clock_timestamp();
      END IF;
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION proteger_decisao_emergencia_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.versao_roteiro_svo IS DISTINCT FROM OLD.versao_roteiro_svo
        OR NEW.ocorrido_em IS DISTINCT FROM OLD.ocorrido_em THEN
        RAISE EXCEPTION 'Versão e ocorrência do checkpoint são imutáveis.' USING ERRCODE = '23514';
      END IF;
      IF OLD.origem = 'EMERGENCIA' AND OLD.revisao_pendente AND NOT NEW.revisao_pendente THEN
        IF NEW.decisao_revisao IS NULL OR NEW.revisado_por IS NULL OR NEW.revisado_por = OLD.autor_id
          OR NEW.justificativa_revisao IS NULL OR length(btrim(NEW.justificativa_revisao)) = 0
          OR NOT autor_gps_competente(NEW.revisado_por, OLD.operacao, OLD.viagem_frota_id) THEN
          RAISE EXCEPTION 'A revisão de emergência exige decisão, justificativa e gestor independente.' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.decisao_revisao IS DISTINCT FROM OLD.decisao_revisao THEN
        RAISE EXCEPTION 'Decisão de emergência inválida ou já registrada.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION preparar_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      NEW.recebido_em := clock_timestamp();
      IF NEW.decisao_revisao IS NOT NULL OR NEW.revisado_em IS NOT NULL OR NEW.revisado_por IS NOT NULL OR NEW.justificativa_revisao IS NOT NULL
        OR NEW.revisao_pendente IS DISTINCT FROM (NEW.origem = 'EMERGENCIA')
        OR (NEW.origem = 'EMERGENCIA' AND NOT EXISTS (SELECT 1 FROM politica_emergencia_gps WHERE autorizada)) THEN
        RAISE EXCEPTION 'Exceção emergencial indisponível ou inválida.' USING ERRCODE = '23514';
      END IF;
      IF NEW.operacao = 'SVO' AND NEW.versao_roteiro_svo IS DISTINCT FROM (
        SELECT versao FROM deslocamentos_svo_roteiros WHERE deslocamento_id = NEW.deslocamento_svo_id FOR SHARE
      ) THEN
        RAISE EXCEPTION 'Versão incompatível com o deslocamento SVO.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem = 'REGISTRO_ADMINISTRATIVO'
        AND NOT autor_gps_competente(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id) THEN
        RAISE EXCEPTION 'Perfil incompatível com registro administrativo GPS.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem IN ('GPS', 'DISPENSA', 'EMERGENCIA')
        AND NOT motorista_gps_designado(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id, NEW.deslocamento_svo_id) THEN
        RAISE EXCEPTION 'Motorista incompatível com o marco GPS.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    REVOKE ALL ON FUNCTION renovar_disponibilidade_marco_adm(), proteger_pedido_dispensa_gps(),
      proteger_decisao_emergencia_gps(), renovar_disponibilidade_marco_svo() FROM PUBLIC;
  `);
};

exports.down = async knex => {
  await knex.raw(`
    SET LOCAL lock_timeout = '5s';
    LOCK TABLE ordens_svo, pedidos_dispensa_gps, checkpoints_gps IN ACCESS EXCLUSIVE MODE;
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM checkpoints_gps WHERE ocorrido_em IS NOT NULL) THEN
        RAISE EXCEPTION 'Rollback bloqueado com horários de ocorrência persistidos. Utilize roll-forward.';
      END IF;
    END $$;

    CREATE OR REPLACE FUNCTION proteger_pedido_dispensa_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'PENDENTE' THEN
          RAISE EXCEPTION 'Um pedido nasce pendente.' USING ERRCODE = '23514';
        END IF;
      ELSIF OLD.status <> 'PENDENTE' THEN
        IF ROW(OLD.status, OLD.decidida_por, OLD.decidida_em, OLD.justificativa, OLD.expira_em)
            IS DISTINCT FROM ROW(NEW.status, NEW.decidida_por, NEW.decidida_em, NEW.justificativa, NEW.expira_em)
          OR (OLD.autorizacao_id IS NOT NULL AND NEW.autorizacao_id IS DISTINCT FROM OLD.autorizacao_id)
          OR (OLD.revogada_em IS NOT NULL AND ROW(OLD.revogada_em, OLD.revogada_por, OLD.motivo_revogacao)
              IS DISTINCT FROM ROW(NEW.revogada_em, NEW.revogada_por, NEW.motivo_revogacao)) THEN
          RAISE EXCEPTION 'A decisão da dispensa é imutável.' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION proteger_decisao_emergencia_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      IF NEW.versao_roteiro_svo IS DISTINCT FROM OLD.versao_roteiro_svo THEN
        RAISE EXCEPTION 'Versão do checkpoint SVO é imutável.' USING ERRCODE = '23514';
      END IF;
      IF NEW.decisao_revisao IS DISTINCT FROM OLD.decisao_revisao
        AND (OLD.origem <> 'EMERGENCIA' OR OLD.revisado_em IS NOT NULL OR NOT OLD.revisao_pendente
          OR NEW.revisao_pendente OR NEW.revisado_em IS NULL OR NEW.decisao_revisao IS NULL) THEN
        RAISE EXCEPTION 'Decisão de emergência inválida ou já registrada.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION preparar_checkpoint_gps()
    RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      NEW.recebido_em := clock_timestamp();
      IF NEW.decisao_revisao IS NOT NULL OR NEW.revisado_em IS NOT NULL OR NEW.revisado_por IS NOT NULL OR NEW.justificativa_revisao IS NOT NULL
        OR NEW.revisao_pendente IS DISTINCT FROM (NEW.origem = 'EMERGENCIA')
        OR (NEW.origem = 'EMERGENCIA' AND NOT EXISTS (SELECT 1 FROM politica_emergencia_gps WHERE autorizada)) THEN
        RAISE EXCEPTION 'Exceção emergencial indisponível ou inválida.' USING ERRCODE = '23514';
      END IF;
      IF NEW.operacao = 'SVO' AND NEW.versao_roteiro_svo IS DISTINCT FROM (
        SELECT versao FROM deslocamentos_svo_roteiros WHERE deslocamento_id = NEW.deslocamento_svo_id
      ) THEN
        RAISE EXCEPTION 'Versão incompatível com o deslocamento SVO.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem = 'REGISTRO_ADMINISTRATIVO'
        AND NOT autor_gps_competente(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id) THEN
        RAISE EXCEPTION 'Perfil incompatível com registro administrativo GPS.' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem IN ('GPS', 'DISPENSA', 'EMERGENCIA')
        AND NOT motorista_gps_designado(NEW.autor_id, NEW.operacao, NEW.viagem_frota_id, NEW.deslocamento_svo_id) THEN
        RAISE EXCEPTION 'Motorista incompatível com o marco GPS.' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;

    DROP TRIGGER trg_disponibilidade_marco_svo ON ordens_svo;
    DROP FUNCTION renovar_disponibilidade_marco_svo();
    ALTER TABLE ordens_svo DROP COLUMN gps_marco_disponivel_em;
    DROP INDEX idx_recibo_marco_gps_checkpoint, idx_pedido_dispensa_gps_ordem;
    ALTER TABLE pedidos_dispensa_gps
      DROP CONSTRAINT fk_pedido_gps_ordem_deslocamento, DROP CONSTRAINT chk_pedido_gps_marco,
      DROP CONSTRAINT chk_pedido_gps_justificativas, DROP CONSTRAINT chk_pedido_gps_cronologia;
    ALTER TABLE checkpoints_gps DROP COLUMN ocorrido_em, DROP CONSTRAINT fk_checkpoint_versao_svo,
      ADD CONSTRAINT fk_checkpoint_versao_svo FOREIGN KEY (deslocamento_svo_id, versao_roteiro_svo)
        REFERENCES deslocamentos_svo_roteiro_versoes(deslocamento_id, versao);
  `);
};
