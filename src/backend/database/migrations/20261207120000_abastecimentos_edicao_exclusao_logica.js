const ABASTECIMENTOS = 'abastecimentos';

/**
 * Edição e exclusão lógica rastreável de abastecimentos.
 *
 * - A exclusão não apaga a linha: grava quem excluiu, quando e o motivo. O registro sai das listagens,
 *   dos totais e do cálculo de consumo (km/L), mas continua no banco para auditoria.
 * - Depois de excluído, o abastecimento não pode mais ser alterado nem reativado.
 * - O veículo de um abastecimento não muda (para trocar o veículo, exclui-se e lança-se de novo).
 * - Índice parcial dos ativos para o histórico por veículo, que é a consulta mais usada.
 */
exports.up = async (knex) => {
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [ABASTECIMENTOS]);

  await knex.raw(`
    ALTER TABLE abastecimentos
      ADD COLUMN excluido_em TIMESTAMPTZ NULL DEFAULT NULL,
      ADD COLUMN excluido_por INTEGER NULL DEFAULT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      ADD COLUMN motivo_exclusao VARCHAR(200) NULL DEFAULT NULL,
      ADD CONSTRAINT chk_abastecimentos_exclusao_logica CHECK (
        (excluido_em IS NULL AND excluido_por IS NULL AND motivo_exclusao IS NULL)
        OR (
          excluido_em IS NOT NULL
          AND excluido_por IS NOT NULL
          AND motivo_exclusao IS NOT NULL
          AND length(btrim(motivo_exclusao)) BETWEEN 5 AND 200
          AND motivo_exclusao !~ '[[:cntrl:]]'
        )
      );

    CREATE INDEX idx_abastecimentos_ativos_veiculo_data_id
      ON abastecimentos (veiculo_id, data_abastecimento DESC, id DESC)
      WHERE excluido_em IS NULL;

    CREATE FUNCTION proteger_abastecimento_excluido()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
    AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.excluido_em IS NOT NULL THEN
          RAISE EXCEPTION 'Abastecimento não pode ser cadastrado já excluído.'
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF OLD.excluido_em IS NOT NULL THEN
        RAISE EXCEPTION 'Abastecimento excluído logicamente não pode ser alterado ou reativado.'
          USING ERRCODE = '23514';
      END IF;

      IF NEW.veiculo_id IS DISTINCT FROM OLD.veiculo_id THEN
        RAISE EXCEPTION 'O veículo de um abastecimento não pode ser alterado.'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END $$;

    REVOKE ALL ON FUNCTION proteger_abastecimento_excluido() FROM PUBLIC;

    CREATE TRIGGER trg_proteger_abastecimento_excluido
      BEFORE INSERT OR UPDATE ON abastecimentos
      FOR EACH ROW EXECUTE FUNCTION proteger_abastecimento_excluido();
  `);
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [ABASTECIMENTOS]);

  // Desfazer apagaria a marca de exclusão e devolveria os registros às listagens e aos totais
  const excluido = await knex(ABASTECIMENTOS).whereNotNull('excluido_em').first('id');
  if (excluido) {
    throw new Error(
      'Há abastecimentos excluídos logicamente: desfazer esta migration os reativaria. Trate esses registros antes.',
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_proteger_abastecimento_excluido ON abastecimentos;
    DROP FUNCTION IF EXISTS proteger_abastecimento_excluido();
    DROP INDEX IF EXISTS idx_abastecimentos_ativos_veiculo_data_id;
    ALTER TABLE abastecimentos
      DROP CONSTRAINT IF EXISTS chk_abastecimentos_exclusao_logica,
      DROP COLUMN IF EXISTS motivo_exclusao,
      DROP COLUMN IF EXISTS excluido_por,
      DROP COLUMN IF EXISTS excluido_em;
  `);
};
