const anterior295 = require('./20261129060000_scrum_295_retencao_fase3');
const {
  aplicarPrivilegiosSolicitacoesExternasSvo,
  DADOS,
  CREDENCIAIS,
} = require('../privilegiosSolicitacoesExternasSvo.cjs');
const { DEFINER } = require('../privilegiosRetencaoFase3.cjs');

const SOLICITACOES = 'solicitacoes_svo';

async function bloquearEscritas(knex) {
  await knex.raw('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    SOLICITACOES,
    DADOS,
    CREDENCIAIS,
  ]);
}

function sqlAplicarBase(s, r, incluirCnpj) {
  const base = anterior295.sqlAplicar(s, r, true);
  const assinaturaOriginal = `CREATE OR REPLACE FUNCTION ${r}.aplicar(`;
  const assinaturaBase = `CREATE OR REPLACE FUNCTION ${r}.aplicar_base(`;
  if (!base.includes(assinaturaOriginal)) {
    throw new Error('SCRUM-411: definição inesperada de retencao_fase3.aplicar.');
  }
  let sql = base.replace(assinaturaOriginal, assinaturaBase);
  if (incluirCnpj) {
    const marcador = 'cpf_solicitante = NULL,';
    if (!sql.includes(marcador)) {
      throw new Error('SCRUM-411: marcador cpf_solicitante ausente em retencao_fase3.aplicar_base.');
    }
    sql = sql.replace(marcador, 'cpf_solicitante = NULL, cnpj_solicitante = NULL,');
  }
  return sql;
}

exports.up = async (knex) => {
  const { schema: s, schemaRetencao: r } = await anterior295.resolverSchemas(knex);
  const appUser = process.env.POSTGRES_APP_USER;
  const bancoDescartavel =
    (process.env.SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL === '1' ||
      process.env.SCRUM263_DB_DESCARTAVEL === '1') &&
    ['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST);

  if (
    (!appUser && !bancoDescartavel) ||
    (appUser && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(appUser))
  ) {
    throw new Error(
      'SCRUM-411: configure POSTGRES_APP_USER para uma role de aplicação separada.',
    );
  }

  await bloquearEscritas(knex);

  await knex.raw(`
    ALTER TABLE solicitacoes_svo_dados_externos
      DROP CONSTRAINT chk_svo_externa_ciclo_pessoal,
      ADD COLUMN cnpj_solicitante char(14) NULL DEFAULT NULL,
      ADD CONSTRAINT chk_svo_externa_ciclo_pessoal CHECK (
        (anonimizado_em IS NULL AND expurgado_em IS NULL
          AND nome_solicitante IS NOT NULL AND length(btrim(nome_solicitante)) >= 2
          AND telefone_solicitante IS NOT NULL AND telefone_solicitante ~ '^[0-9+() -]{8,30}$'
          AND length(btrim(telefone_solicitante)) >= 8 AND telefone_solicitante = btrim(telefone_solicitante)
          AND email_solicitante IS NOT NULL AND length(email_solicitante) >= 5
          AND email_solicitante !~ '[[:space:][:cntrl:]]' AND position('@' in email_solicitante) > 1
          AND (
            (
              tipo_solicitante = 'PESSOA_FISICA'
              AND cpf_solicitante IS NOT NULL
              AND cpf_solicitante ~ '^[0-9]{11}$'
              AND cpf_solicitante !~ '^([0-9])\\1{10}$'
              AND cnpj_solicitante IS NULL
            )
            OR (
              tipo_solicitante = 'INSTITUICAO'
              AND (
                (
                  cpf_solicitante IS NOT NULL
                  AND cnpj_solicitante IS NULL
                  AND cpf_solicitante ~ '^[0-9]{11}$'
                  AND cpf_solicitante !~ '^([0-9])\\1{10}$'
                )
                OR (
                  cnpj_solicitante IS NOT NULL
                  AND cpf_solicitante IS NULL
                  AND cnpj_solicitante ~ '^[0-9A-Z]{12}[0-9]{2}$'
                  AND cnpj_solicitante !~ '^([0-9])\\1{13}$'
                  AND cnpj_solicitante !~ '^0{12}'
                )
              )
            )
          )
          AND nome_falecido IS NOT NULL AND length(btrim(nome_falecido)) >= 2
          AND descricao_ocorrencia IS NOT NULL AND length(btrim(descricao_ocorrencia)) >= 5
          AND data_hora_ocorrencia IS NOT NULL)
        OR
        ((anonimizado_em IS NOT NULL OR expurgado_em IS NOT NULL)
          AND nome_solicitante IS NULL AND telefone_solicitante IS NULL AND email_solicitante IS NULL
          AND cpf_solicitante IS NULL AND cnpj_solicitante IS NULL
          AND nome_instituicao IS NULL AND nome_falecido IS NULL
          AND documento_falecido IS NULL AND numero_imovel IS NULL AND complemento_ocorrencia IS NULL
          AND ponto_referencia IS NULL AND latitude_ocorrencia IS NULL AND longitude_ocorrencia IS NULL
          AND descricao_ocorrencia IS NULL AND informacoes_medicas IS NULL AND data_hora_ocorrencia IS NULL
          AND motivo_recusa_publico IS NULL AND analise_iniciada_em IS NULL AND analise_iniciada_por IS NULL
          AND cancelamento_status IS NULL AND cancelamento_solicitado_em IS NULL
          AND cancelamento_motivo IS NULL AND cancelamento_decidido_em IS NULL AND cancelamento_decidido_por IS NULL
          AND cancelamento_justificativa_decisao IS NULL AND cancelamento_mensagem_publica IS NULL)
      );
  `);

  const assinaturaBase = `${r}.aplicar_base(text,integer,text,integer)`;
  const { rows: [funcaoBase] } = await knex.raw(
    'SELECT pg_get_userbyid(proowner) AS dono FROM pg_proc WHERE oid = to_regprocedure(?)',
    [assinaturaBase],
  );
  if (funcaoBase) {
    if (funcaoBase.dono === DEFINER) {
      await knex.raw(
        'GRANT UPDATE (cnpj_solicitante) ON TABLE ??.?? TO ??',
        [s, DADOS, DEFINER],
      );
    }
    await knex.raw(`
      ${sqlAplicarBase(s, r, true)}
      REVOKE ALL ON FUNCTION ${r}.aplicar_base(text, integer, text, integer) FROM PUBLIC;
    `);
  }

  await aplicarPrivilegiosSolicitacoesExternasSvo(knex, s, appUser);
};

exports.down = async (knex) => {
  const { schema: s, schemaRetencao: r } = await anterior295.resolverSchemas(knex);
  const appUser = process.env.POSTGRES_APP_USER;

  await bloquearEscritas(knex);

  if (await knex(DADOS).whereNotNull('cnpj_solicitante').first('solicitacao_id')) {
    throw new Error(
      'SCRUM-411: rollback bloqueado porque existem solicitações externas com CNPJ. Utilize roll-forward.',
    );
  }

  const assinaturaBase = `${r}.aplicar_base(text,integer,text,integer)`;
  const { rows: [funcaoBase] } = await knex.raw(
    'SELECT pg_get_userbyid(proowner) AS dono FROM pg_proc WHERE oid = to_regprocedure(?)',
    [assinaturaBase],
  );
  if (funcaoBase) {
    await knex.raw(`
      ${sqlAplicarBase(s, r, false)}
      REVOKE ALL ON FUNCTION ${r}.aplicar_base(text, integer, text, integer) FROM PUBLIC;
    `);
    const { rows: [roleDefiner] } = await knex.raw(
      'SELECT 1 FROM pg_roles WHERE rolname = ?',
      [DEFINER],
    );
    if (roleDefiner) {
      await knex.raw(
        'REVOKE UPDATE (cnpj_solicitante) ON TABLE ??.?? FROM ??',
        [s, DADOS, DEFINER],
      );
    }
  }

  await knex.raw(`
    ALTER TABLE solicitacoes_svo_dados_externos
      DROP CONSTRAINT chk_svo_externa_ciclo_pessoal,
      DROP COLUMN cnpj_solicitante,
      ADD CONSTRAINT chk_svo_externa_ciclo_pessoal CHECK (
        (anonimizado_em IS NULL AND expurgado_em IS NULL
          AND nome_solicitante IS NOT NULL AND length(btrim(nome_solicitante)) >= 2
          AND telefone_solicitante IS NOT NULL AND telefone_solicitante ~ '^[0-9+() -]{8,30}$'
          AND length(btrim(telefone_solicitante)) >= 8 AND telefone_solicitante = btrim(telefone_solicitante)
          AND email_solicitante IS NOT NULL AND length(email_solicitante) >= 5
          AND email_solicitante !~ '[[:space:][:cntrl:]]' AND position('@' in email_solicitante) > 1
          AND cpf_solicitante IS NOT NULL AND cpf_solicitante ~ '^[0-9]{11}$'
          AND cpf_solicitante !~ '^([0-9])\\1{10}$'
          AND nome_falecido IS NOT NULL AND length(btrim(nome_falecido)) >= 2
          AND descricao_ocorrencia IS NOT NULL AND length(btrim(descricao_ocorrencia)) >= 5
          AND data_hora_ocorrencia IS NOT NULL)
        OR
        ((anonimizado_em IS NOT NULL OR expurgado_em IS NOT NULL)
          AND nome_solicitante IS NULL AND telefone_solicitante IS NULL AND email_solicitante IS NULL
          AND cpf_solicitante IS NULL AND nome_instituicao IS NULL AND nome_falecido IS NULL
          AND documento_falecido IS NULL AND numero_imovel IS NULL AND complemento_ocorrencia IS NULL
          AND ponto_referencia IS NULL AND latitude_ocorrencia IS NULL AND longitude_ocorrencia IS NULL
          AND descricao_ocorrencia IS NULL AND informacoes_medicas IS NULL AND data_hora_ocorrencia IS NULL
          AND motivo_recusa_publico IS NULL AND analise_iniciada_em IS NULL AND analise_iniciada_por IS NULL
          AND cancelamento_status IS NULL AND cancelamento_solicitado_em IS NULL
          AND cancelamento_motivo IS NULL AND cancelamento_decidido_em IS NULL AND cancelamento_decidido_por IS NULL
          AND cancelamento_justificativa_decisao IS NULL AND cancelamento_mensagem_publica IS NULL)
      );
  `);

  await aplicarPrivilegiosSolicitacoesExternasSvo(knex, s, appUser);
};
