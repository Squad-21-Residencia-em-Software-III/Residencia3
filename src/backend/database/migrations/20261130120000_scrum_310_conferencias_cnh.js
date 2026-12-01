// SCRUM-310: histórico de conferências da CNH, só de acréscimo.
// - motoristas.revisao_cnh sobe a cada edição de número, categoria ou validade. A conferência guarda a
//   revisão a que se refere; não guarda o número nem um hash dele (11 dígitos são triviais de reverter).
// - Só o modo MANUAL é aceito. Integração oficial exige comprovação de custo zero, autorização e
//   homologação, e entra por migration própria (docs/scrum-310-conferencia-cnh.md).
// - UPDATE é bloqueado por trigger; UPDATE e DELETE também são revogados da role da aplicação em
//   scripts/provisionar-usuario-app.cjs. Não há expurgo: a retenção depende de definição da FSPH.
// - motoristas.cnh_revisada_em guarda quando a revisão atual começou (só para edições feitas depois desta
//   migration; não há data inventada para o passado). Impede registrar para a revisão atual uma
//   observação sabidamente anterior a ela.
// Não altera linhas existentes. O down recusa rodar se houver qualquer conferência gravada: com histórico,
// o rollback é desligar CONFERENCIA_CNH_ATIVA e reverter o código, preservando tabela e trilha.

const TABELA = 'conferencias_cnh';

exports.up = async (knex) => {
  await knex.raw(`
    ALTER TABLE motoristas ADD COLUMN revisao_cnh integer NOT NULL DEFAULT 1;
    ALTER TABLE motoristas ADD CONSTRAINT chk_motoristas_revisao_cnh CHECK (revisao_cnh >= 1);
    ALTER TABLE motoristas ADD COLUMN cnh_revisada_em timestamptz;
    -- Toda revisão posterior à primeira nasce de uma edição feita por esta versão do sistema, que grava a data.
    ALTER TABLE motoristas ADD CONSTRAINT chk_motoristas_cnh_revisada_em
      CHECK (revisao_cnh = 1 OR cnh_revisada_em IS NOT NULL);

    CREATE TABLE conferencias_cnh (
      id bigserial PRIMARY KEY,
      motorista_id integer NOT NULL REFERENCES motoristas(id) ON DELETE RESTRICT,
      revisao_cnh integer NOT NULL CHECK (revisao_cnh >= 1),
      modo varchar(20) NOT NULL CONSTRAINT chk_conferencias_cnh_modo CHECK (modo = 'MANUAL'),
      fonte varchar(40) NOT NULL CONSTRAINT chk_conferencias_cnh_fonte
        CHECK (fonte IN ('PORTAL_SENATRAN', 'CNH_DIGITAL_APRESENTADA', 'DOCUMENTO_FISICO_APRESENTADO')),
      resultado varchar(30) NOT NULL CONSTRAINT chk_conferencias_cnh_resultado
        CHECK (resultado IN ('CONFERE', 'DIVERGENTE', 'INCONCLUSIVA', 'FONTE_INDISPONIVEL')),
      data_conferencia date NOT NULL CONSTRAINT chk_conferencias_cnh_data CHECK (data_conferencia >= DATE '2000-01-01'),
      registrado_em timestamptz NOT NULL DEFAULT now(),
      autor_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      justificativa varchar(280),
      chave_idempotencia uuid NOT NULL CONSTRAINT uq_conferencias_cnh_chave UNIQUE,
      CONSTRAINT chk_conferencias_cnh_justificativa
        CHECK (resultado = 'CONFERE' OR length(btrim(coalesce(justificativa, ''))) > 0)
    );
    CREATE INDEX idx_conferencias_cnh_motorista ON conferencias_cnh (motorista_id, id DESC);

    CREATE FUNCTION conferencias_cnh_imutavel() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'conferencias_cnh é só de acréscimo (SCRUM-310)';
    END;
    $$;
    CREATE TRIGGER trg_conferencias_cnh_imutavel BEFORE UPDATE ON conferencias_cnh
      FOR EACH ROW EXECUTE FUNCTION conferencias_cnh_imutavel();
    -- Grants herdados de default privileges não podem reabrir alteração do histórico.
    REVOKE UPDATE, DELETE, TRUNCATE ON conferencias_cnh FROM PUBLIC;
  `);
};

exports.down = async (knex) => {
  // Mesma transação do DDL (knex envolve a migration): o lock impede gravações entre a checagem e o DROP.
  await knex.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', [TABELA]);
  if (await knex(TABELA).first('id')) {
    throw new Error(
      'SCRUM-310: rollback bloqueado para preservar o histórico das conferências da CNH. ' +
        'Desligue CONFERENCIA_CNH_ATIVA e reverta o código; a tabela e a trilha ficam preservadas.',
    );
  }
  await knex.raw(`
    DROP TABLE conferencias_cnh;
    DROP FUNCTION IF EXISTS conferencias_cnh_imutavel();
    ALTER TABLE motoristas DROP CONSTRAINT IF EXISTS chk_motoristas_cnh_revisada_em;
    ALTER TABLE motoristas DROP COLUMN IF EXISTS cnh_revisada_em;
    ALTER TABLE motoristas DROP CONSTRAINT IF EXISTS chk_motoristas_revisao_cnh;
    ALTER TABLE motoristas DROP COLUMN IF EXISTS revisao_cnh;
  `);
};
