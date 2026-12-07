const ABASTECIMENTOS = 'abastecimentos';
const AUDITORIAS = 'auditorias';

/**
 * Atribui autoria comprovável aos abastecimentos e guarda alterações completas
 * na trilha de auditoria existente. Registros sem evidência única permanecem
 * com autor NULL e continuam administráveis por gestor/admin.
 */
exports.up = async (knex) => {
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [ABASTECIMENTOS]);
  await knex.raw('LOCK TABLE ?? IN SHARE ROW EXCLUSIVE MODE', [AUDITORIAS]);

  await knex.raw(`
    ALTER TABLE abastecimentos
      ADD COLUMN registrado_por_id INTEGER NULL,
      ADD CONSTRAINT fk_abastecimentos_registrado_por
        FOREIGN KEY (registrado_por_id) REFERENCES usuarios(id) ON DELETE RESTRICT;

    ALTER TABLE auditorias ADD COLUMN detalhes JSONB NULL;

    WITH evidencias AS (
      SELECT a.id, MIN(au.usuario_id)::integer AS autor_id
        FROM abastecimentos a
        JOIN auditorias au
          ON au.acao = format('CRIOU_ABASTECIMENTO id=%s veiculo=%s', a.id, a.veiculo_id)
         AND au.modulo = 'VEICULOS'
         AND au.usuario_id IS NOT NULL
       WHERE a.registrado_por_id IS NULL
         AND a.excluido_em IS NULL
       GROUP BY a.id
      HAVING COUNT(*) = 1
    )
    UPDATE abastecimentos a
       SET registrado_por_id = evidencias.autor_id
      FROM evidencias
     WHERE a.id = evidencias.id;

    CREATE INDEX idx_abastecimentos_registrado_por
      ON abastecimentos (registrado_por_id)
      WHERE registrado_por_id IS NOT NULL;

    CREATE FUNCTION proteger_autoria_abastecimento()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path FROM CURRENT
    AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.registrado_por_id IS NULL THEN
          RAISE EXCEPTION 'Novo abastecimento exige autoria autenticada.'
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.registrado_por_id IS DISTINCT FROM OLD.registrado_por_id THEN
        RAISE EXCEPTION 'A autoria de um abastecimento é imutável.'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END $$;

    REVOKE ALL ON FUNCTION proteger_autoria_abastecimento() FROM PUBLIC;

    CREATE TRIGGER trg_proteger_autoria_abastecimento
      BEFORE INSERT OR UPDATE ON abastecimentos
      FOR EACH ROW EXECUTE FUNCTION proteger_autoria_abastecimento();
  `);
};

exports.down = async (knex) => {
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [ABASTECIMENTOS]);
  await knex.raw('LOCK TABLE ?? IN SHARE ROW EXCLUSIVE MODE', [AUDITORIAS]);

  const autorAtribuido = await knex(ABASTECIMENTOS).whereNotNull('registrado_por_id').first('id');
  if (autorAtribuido) {
    throw new Error(
      'Há autoria de abastecimentos preservada. Não remova este histórico; avance com uma nova migration.',
    );
  }
  const detalhes = await knex(AUDITORIAS).whereNotNull('detalhes').first('id');
  if (detalhes) {
    throw new Error(
      'Há detalhes de auditoria preservados. Não remova este histórico; avance com uma nova migration.',
    );
  }

  await knex.raw(`
    DROP TRIGGER IF EXISTS trg_proteger_autoria_abastecimento ON abastecimentos;
    DROP FUNCTION IF EXISTS proteger_autoria_abastecimento();
    DROP INDEX IF EXISTS idx_abastecimentos_registrado_por;
    ALTER TABLE abastecimentos
      DROP CONSTRAINT IF EXISTS fk_abastecimentos_registrado_por,
      DROP COLUMN IF EXISTS registrado_por_id;
    ALTER TABLE auditorias DROP COLUMN IF EXISTS detalhes;
  `);
};