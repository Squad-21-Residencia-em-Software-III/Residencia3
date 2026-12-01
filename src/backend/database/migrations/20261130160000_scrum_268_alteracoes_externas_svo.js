const TABELA = 'solicitacoes_svo_alteracoes_externas';

const {
  aplicarPrivilegiosAlteracoesExternasSvo,
} = require('../privilegiosSolicitacoesExternasSvo.cjs');

exports.up = async (knex) => {
  const appUser = process.env.POSTGRES_APP_USER;

  const bancoDescartavel =
    (
      process.env.SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL === '1' ||
      process.env.SCRUM263_DB_DESCARTAVEL === '1'
    ) &&
    ['127.0.0.1', 'localhost', '::1'].includes(
      process.env.POSTGRES_HOST,
    );

  if (
    (!appUser && !bancoDescartavel) ||
    (appUser && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(appUser))
  ) {
    throw new Error(
      'SCRUM-268: configure POSTGRES_APP_USER para uma role separada.',
    );
  }

  const {
    rows: [{ schema }],
  } = await knex.raw(
    'SELECT current_schema() AS schema',
  );

  if (appUser) {
    const {
      rows: [role],
    } = await knex.raw(`
      SELECT
        rolcanlogin,
        rolname = current_user AS executora,
        rolsuper OR rolcreatedb OR rolcreaterole
          OR rolreplication OR rolbypassrls AS admin,
        EXISTS (
          SELECT 1 FROM pg_auth_members
          WHERE member = r.oid
        ) AS membro,
        has_schema_privilege(r.oid, ?, 'CREATE')
          AS cria_no_schema
      FROM pg_roles r
      WHERE rolname = ?
    `, [schema, appUser]);

    if (
      !role ||
      !role.rolcanlogin ||
      role.executora ||
      role.admin ||
      role.membro ||
      role.cria_no_schema
    ) {
      throw new Error(
        'SCRUM-268: role de aplicação possui privilégios incompatíveis.',
      );
    }
  }

  await knex.raw(`
    CREATE TABLE solicitacoes_svo_alteracoes_externas (
      solicitacao_id INTEGER NOT NULL
        REFERENCES solicitacoes_svo_credenciais_externas(solicitacao_id)
        ON DELETE CASCADE,

      chave_digest CHAR(64) NOT NULL,
      payload_digest CHAR(64) NOT NULL,

      tipo VARCHAR(30) NOT NULL,

      versao_anterior INTEGER NOT NULL,
      versao_resultante INTEGER NOT NULL,
      versao_politica INTEGER NOT NULL,

      campos_alterados TEXT[] NOT NULL DEFAULT '{}',

      criado_em TIMESTAMPTZ NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

      PRIMARY KEY (solicitacao_id, chave_digest),

      UNIQUE (solicitacao_id, versao_resultante),

      CONSTRAINT chk_svo_alteracao_digests CHECK (
        chave_digest ~ '^[0-9a-f]{64}$'
        AND payload_digest ~ '^[0-9a-f]{64}$'
      ),

      CONSTRAINT chk_svo_alteracao_tipo CHECK (
        tipo IN ('CORRECAO', 'PEDIDO_CANCELAMENTO')
      ),

      CONSTRAINT chk_svo_alteracao_versoes CHECK (
        versao_anterior >= 1
        AND versao_resultante::bigint =
          versao_anterior::bigint + 1
        AND versao_politica >= 1
      ),

      CONSTRAINT chk_svo_alteracao_campos CHECK (
        array_position(campos_alterados, NULL::text) IS NULL
        AND campos_alterados <@ ARRAY[
          'telefone_solicitante',
          'email_solicitante',
          'local_ocorrencia',
          'numero_imovel',
          'sem_numero_imovel',
          'complemento_ocorrencia',
          'ponto_referencia'
        ]::TEXT[]
        AND (
          (
            tipo = 'CORRECAO'
            AND cardinality(campos_alterados) > 0
          )
          OR
          (
            tipo = 'PEDIDO_CANCELAMENTO'
            AND cardinality(campos_alterados) = 0
          )
        )
      )
    );
  `);

  await aplicarPrivilegiosAlteracoesExternasSvo(
  knex,
  schema,
  appUser,
);
}

exports.down = async (knex) => {
  await knex.raw(
    'LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE',
    [TABELA],
  );

  const registro = await knex(TABELA)
    .first('solicitacao_id');

  if (registro) {
    throw new Error(
      'SCRUM-268: rollback bloqueado para preservar o histórico das alterações externas.',
    );
  }

  await knex.schema.dropTable(TABELA);
};