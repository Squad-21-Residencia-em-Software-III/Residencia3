/**
 * Persiste a precisão conhecida da data da infração sem inferi-la dos dados legados.
 * Linhas preexistentes são marcadas como desconhecidas; somente novos cadastros recebem
 * DATA ou INSTANTE a partir da entrada original.
 * @param {import('knex').Knex} knex
 */
exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE multas
      ADD COLUMN precisao_data_infracao VARCHAR(24) NOT NULL DEFAULT 'LEGADO_DESCONHECIDO',
      ADD CONSTRAINT chk_multas_precisao_data_infracao CHECK (
        precisao_data_infracao IN ('DATA', 'INSTANTE', 'LEGADO_DESCONHECIDO')
      );

    ALTER TABLE multas_vinculos_historico
      ADD COLUMN precisao_data_infracao VARCHAR(24) NOT NULL DEFAULT 'LEGADO_DESCONHECIDO',
      ADD CONSTRAINT chk_multas_vinculos_historico_precisao CHECK (
        precisao_data_infracao IN ('DATA', 'INSTANTE', 'LEGADO_DESCONHECIDO')
      );

    CREATE OR REPLACE FUNCTION conferir_estado_historico_vinculo() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM multas
        WHERE id = NEW.multa_id AND versao_vinculo = NEW.versao_nova
          AND motorista_id IS NOT DISTINCT FROM NEW.motorista_novo_id
          AND veiculo_id = NEW.veiculo_id AND data_infracao = NEW.instante_infracao
          AND precisao_data_infracao = NEW.precisao_data_infracao
      ) THEN
        RAISE EXCEPTION 'A decisão de vínculo diverge do estado da multa' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END;
    $$;

    CREATE FUNCTION validar_evidencia_historico_vinculo() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.origem_evidencia = 'MANUAL' THEN RETURN NEW; END IF;
      IF NEW.precisao_data_infracao <> 'INSTANTE' THEN
        RAISE EXCEPTION 'Evidência operacional exige instante de infração conhecido' USING ERRCODE = '23514';
      END IF;
      IF NEW.origem_evidencia = 'VIAGEM_ADMINISTRATIVA' THEN
        PERFORM 1 FROM viagens_frota
          WHERE id = NEW.evidencia_id AND veiculo_id = NEW.veiculo_id
            AND motorista_id = NEW.motorista_novo_id
            AND data_hora_efetiva_saida = NEW.evidencia_inicio
            AND data_hora_efetiva_chegada IS NOT DISTINCT FROM NEW.evidencia_fim
            AND data_hora_efetiva_saida <= NEW.instante_infracao
            AND (data_hora_efetiva_chegada >= NEW.instante_infracao
              OR (data_hora_efetiva_chegada IS NULL
                AND data_hora_efetiva_saida >= NEW.instante_infracao - interval '24 hours'))
          FOR SHARE;
      ELSIF NEW.origem_evidencia = 'ORDEM_SVO' THEN
        PERFORM 1 FROM ordens_svo
          WHERE id = NEW.evidencia_id AND veiculo_id = NEW.veiculo_id
            AND motorista_id = NEW.motorista_novo_id
            AND data_hora_saida = NEW.evidencia_inicio
            AND data_hora_conclusao IS NOT DISTINCT FROM NEW.evidencia_fim
            AND data_hora_saida <= NEW.instante_infracao
            AND (data_hora_conclusao >= NEW.instante_infracao
              OR (data_hora_conclusao IS NULL
                AND data_hora_saida >= NEW.instante_infracao - interval '24 hours'))
            AND NOT EXISTS (
              SELECT 1 FROM deslocamentos_svo_ordens WHERE ordem_svo_id = NEW.evidencia_id
            )
          FOR SHARE;
      ELSE
        PERFORM 1 FROM deslocamentos_svo
          WHERE id = NEW.evidencia_id AND veiculo_id = NEW.veiculo_id
            AND motorista_id = NEW.motorista_novo_id
            AND data_hora_saida = NEW.evidencia_inicio
            AND data_hora_conclusao IS NOT DISTINCT FROM NEW.evidencia_fim
            AND data_hora_saida <= NEW.instante_infracao
            AND (data_hora_conclusao >= NEW.instante_infracao
              OR (data_hora_conclusao IS NULL
                AND data_hora_saida >= NEW.instante_infracao - interval '24 hours'))
          FOR SHARE;
      END IF;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'A evidência não corresponde ao motorista, veículo e janela históricos' USING ERRCODE = '23503';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER multas_vinculos_validar_evidencia
      BEFORE INSERT ON multas_vinculos_historico
      FOR EACH ROW EXECUTE FUNCTION validar_evidencia_historico_vinculo();

    CREATE FUNCTION exigir_historico_para_alteracao_motorista() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.motorista_id IS NOT NULL OR NEW.versao_vinculo <> 1 THEN
          RAISE EXCEPTION 'A multa deve ser criada sem vínculo; registre a decisão auditada em seguida' USING ERRCODE = '23514';
        END IF;
        RETURN NULL;
      END IF;
      IF (NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id
          OR NEW.data_infracao IS DISTINCT FROM OLD.data_infracao
          OR NEW.precisao_data_infracao IS DISTINCT FROM OLD.precisao_data_infracao)
         AND (OLD.motorista_id IS NOT NULL OR EXISTS (
           SELECT 1 FROM multas_vinculos_historico WHERE multa_id = OLD.id
         )) THEN
        RAISE EXCEPTION 'O contexto da multa possui decisão de vínculo protegida' USING ERRCODE = '23514';
      END IF;
      IF NEW.versao_vinculo IS DISTINCT FROM OLD.versao_vinculo THEN
        IF NEW.versao_vinculo <> OLD.versao_vinculo + 1 THEN
          RAISE EXCEPTION 'A decisão exige incremento unitário de versão' USING ERRCODE = '23514';
        END IF;
        IF NOT (
          OLD.motorista_id IS NULL AND NEW.motorista_id IS NULL
          AND (NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id
            OR NEW.data_infracao IS DISTINCT FROM OLD.data_infracao
            OR NEW.precisao_data_infracao IS DISTINCT FROM OLD.precisao_data_infracao)
          AND NOT EXISTS (SELECT 1 FROM multas_vinculos_historico WHERE multa_id = OLD.id)
        ) AND NOT EXISTS (
          SELECT 1 FROM multas_vinculos_historico
           WHERE multa_id = NEW.id AND versao_anterior = OLD.versao_vinculo
             AND versao_nova = NEW.versao_vinculo
             AND motorista_anterior_id IS NOT DISTINCT FROM OLD.motorista_id
             AND motorista_novo_id IS NOT DISTINCT FROM NEW.motorista_id
             AND veiculo_id = NEW.veiculo_id AND instante_infracao = NEW.data_infracao
             AND precisao_data_infracao = NEW.precisao_data_infracao
             AND tipo_decisao = CASE
               WHEN OLD.motorista_id IS NULL AND NEW.motorista_id IS NULL THEN 'SEM_VINCULO'
               WHEN OLD.motorista_id IS NULL THEN 'VINCULO'
               WHEN NEW.motorista_id IS NULL THEN 'REMOCAO'
               ELSE 'CORRECAO'
             END
        ) THEN
          RAISE EXCEPTION 'O incremento de versão exige decisão histórica correspondente' USING ERRCODE = '23514';
        END IF;
      END IF;
      IF (NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id
          OR NEW.data_infracao IS DISTINCT FROM OLD.data_infracao
          OR NEW.precisao_data_infracao IS DISTINCT FROM OLD.precisao_data_infracao)
         AND NEW.versao_vinculo <> OLD.versao_vinculo + 1 THEN
        RAISE EXCEPTION 'A alteração do contexto exige incremento unitário de versão' USING ERRCODE = '23514';
      END IF;
      IF NEW.motorista_id IS DISTINCT FROM OLD.motorista_id AND NOT EXISTS (
        SELECT 1 FROM multas_vinculos_historico
         WHERE multa_id = NEW.id AND versao_anterior = OLD.versao_vinculo
           AND versao_nova = NEW.versao_vinculo
           AND motorista_anterior_id IS NOT DISTINCT FROM OLD.motorista_id
           AND motorista_novo_id IS NOT DISTINCT FROM NEW.motorista_id
           AND veiculo_id = NEW.veiculo_id AND instante_infracao = NEW.data_infracao
           AND precisao_data_infracao = NEW.precisao_data_infracao
      ) THEN
        RAISE EXCEPTION 'A alteração do vínculo exige histórico correspondente' USING ERRCODE = '23514';
      END IF;
      IF NEW.motorista_id IS DISTINCT FROM OLD.motorista_id AND NEW.versao_vinculo <> OLD.versao_vinculo + 1 THEN
        RAISE EXCEPTION 'A alteração do vínculo exige incremento unitário de versão' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END;
    $$;
    CREATE CONSTRAINT TRIGGER multas_vinculos_exigem_historico
      AFTER INSERT OR UPDATE ON multas DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION exigir_historico_para_alteracao_motorista();
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw(`
    LOCK TABLE multas IN ACCESS EXCLUSIVE MODE;
    LOCK TABLE multas_vinculos_historico IN ACCESS EXCLUSIVE MODE;
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM multas WHERE precisao_data_infracao <> 'LEGADO_DESCONHECIDO') THEN
        RAISE EXCEPTION 'Há registros com precisão temporal conhecida; use uma migration de avanço';
      END IF;
      IF EXISTS (SELECT 1 FROM multas_vinculos_historico WHERE precisao_data_infracao <> 'LEGADO_DESCONHECIDO') THEN
        RAISE EXCEPTION 'Há decisões com precisão temporal conhecida; use uma migration de avanço';
      END IF;
    END;
    $$;
    ALTER TABLE multas_vinculos_historico DROP CONSTRAINT chk_multas_vinculos_historico_precisao;
    ALTER TABLE multas_vinculos_historico DROP COLUMN precisao_data_infracao;
    DROP TRIGGER multas_vinculos_exigem_historico ON multas;
    DROP TRIGGER multas_vinculos_validar_evidencia ON multas_vinculos_historico;
    DROP FUNCTION exigir_historico_para_alteracao_motorista();
    DROP FUNCTION validar_evidencia_historico_vinculo();
    ALTER TABLE multas DROP CONSTRAINT chk_multas_precisao_data_infracao;
    ALTER TABLE multas DROP COLUMN precisao_data_infracao;
    CREATE OR REPLACE FUNCTION conferir_estado_historico_vinculo() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM multas
        WHERE id = NEW.multa_id AND versao_vinculo = NEW.versao_nova
          AND motorista_id IS NOT DISTINCT FROM NEW.motorista_novo_id
          AND veiculo_id = NEW.veiculo_id AND data_infracao = NEW.instante_infracao
      ) THEN
        RAISE EXCEPTION 'A decisão de vínculo diverge do estado da multa' USING ERRCODE = '23514';
      END IF;
      RETURN NULL;
    END;
    $$;
  `);
};
