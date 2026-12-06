const DEFINER = 'fsph_retencao_fase3_definer';
const FUNCAO = 'retencao_fase3.aplicar(text, integer, text, integer)';

const DADOS_A_REMOVER = [
  'nome_solicitante', 'telefone_solicitante', 'email_solicitante', 'cpf_solicitante', 'nome_instituicao',
  'nome_falecido', 'documento_falecido', 'numero_imovel', 'complemento_ocorrencia', 'ponto_referencia',
  'latitude_ocorrencia', 'longitude_ocorrencia', 'descricao_ocorrencia', 'informacoes_medicas',
  'data_hora_ocorrencia', 'motivo_recusa_publico', 'analise_iniciada_em', 'analise_iniciada_por',
  'cancelamento_status', 'cancelamento_solicitado_em',
  'cancelamento_motivo', 'cancelamento_decidido_em', 'cancelamento_decidido_por',
  'cancelamento_justificativa_decisao', 'cancelamento_mensagem_publica',
];
const ATUALIZACAO_DADOS = ['retencao_ate', 'expurgado_em', 'expurgado_por', 'expurgo_motivo',
  'atualizado_em', ...DADOS_A_REMOVER];
const DADOS_A_REMOVER_SCRUM_411 = [...DADOS_A_REMOVER, 'cnpj_solicitante'];
const ATUALIZACAO_DADOS_SCRUM_411 = [...ATUALIZACAO_DADOS, 'cnpj_solicitante'];
const CAMPOS_GEOS_SOLICITACAO = [
  'observacoes', 'motivo_recusa',
  'local_lat', 'local_lng', 'destino', 'destino_lat', 'destino_lng',
];

async function concederColunas(trx, operacao, tabela, colunas, schema = 'public') {
  await trx.raw(`GRANT ${operacao} (${colunas.map(() => '??').join(', ')}) ON ??.?? TO ??`,
    [...colunas, schema, tabela, DEFINER]);
}

const ACL_COMPLEMENTO = [
  ['SELECT', 'auditorias', ['acao', 'modulo']],
  ['UPDATE', 'auditorias', ['acao']],
  ['SELECT', 'pontos_percurso_gps', ['id', 'viagem_frota_id', 'deslocamento_svo_id']],
  ['SELECT', 'deslocamentos_svo_roteiros', ['local_descartado_em']],
  ['UPDATE', 'deslocamentos_svo_roteiros', [
    'origem_endereco', 'destino_final_endereco', 'origem_lat', 'origem_lng', 'destino_final_lat', 'destino_final_lng',
    'geometria_roteiro', 'distancia_estimada_metros', 'metodo_calculo_distancia', 'local_descartado_em',
  ]],
  ['SELECT', 'deslocamentos_svo_roteiro_etapas', ['deslocamento_id']],
  ['UPDATE', 'deslocamentos_svo_roteiro_etapas', ['endereco', 'latitude', 'longitude']],
  ['SELECT', 'deslocamentos_svo_roteiro_versoes', ['deslocamento_id', 'versao', 'snapshot']],
  ['UPDATE', 'deslocamentos_svo_roteiro_versoes', ['justificativa', 'snapshot']],
  ['SELECT', 'deslocamentos_svo_solicitacoes_correcao', ['deslocamento_id']],
  ['UPDATE', 'deslocamentos_svo_solicitacoes_correcao', ['motivo', 'justificativa_decisao']],
];

async function concederComplemento(trx, schema, retencao) {
  await trx.raw('GRANT USAGE ON SCHEMA ?? TO ??', [retencao, DEFINER]);
  await trx.raw('GRANT SELECT ON ??.retencao_fase3_intermediarios, ??.retencao_fase3_externa_base TO ??',
    [schema, schema, DEFINER]);
  await trx.raw('GRANT INSERT, SELECT ON ??.descartes TO ??', [retencao, DEFINER]);
  await trx.raw('GRANT DELETE ON ??.pontos_percurso_gps TO ??', [schema, DEFINER]);
  await trx.raw('GRANT EXECUTE ON FUNCTION ??.descartar_pontos(integer) TO ??', [retencao, DEFINER]);
  for (const [operacao, tabela, colunas] of ACL_COMPLEMENTO) {
    await concederColunas(trx, operacao, tabela, colunas, schema);
  }
}

async function revogarComplemento(trx, schema) {
  await trx.raw('REVOKE DELETE ON ??.pontos_percurso_gps FROM ??', [schema, DEFINER]);
  for (const [operacao, tabela, colunas] of ACL_COMPLEMENTO) {
    await trx.raw(`REVOKE ${operacao} (${colunas.map(() => '??').join(', ')}) ON ??.?? FROM ??`,
      [...colunas, schema, tabela, DEFINER]);
  }
}

async function concederRevisaoFinal(trx, schema, retencao) {
  await trx.raw(
    'GRANT SELECT ON ??.retencao_fase3_ordens_roteiro, ??.retencao_fase3_externa_individual, ??.retencao_fase3_residuos_roteiro, ??.janela_diario, ??.modo_restauracao TO ??',
    [schema, schema, schema, retencao, retencao, DEFINER],
  );
  await concederColunas(trx, 'SELECT', 'deslocamentos_svo_roteiro_etapas', ['ordem_id', 'endereco', 'latitude', 'longitude'], schema);
  await trx.raw('GRANT EXECUTE ON FUNCTION ??.sanear_residuos_roteiro(integer,integer) TO ??', [retencao, DEFINER]);
  await trx.raw('GRANT CREATE ON SCHEMA ?? TO ??', [retencao, DEFINER]);
  await trx.raw('ALTER FUNCTION ??.aplicar_base(text,integer,text,integer) OWNER TO ??', [retencao, DEFINER]);
  await trx.raw('ALTER FUNCTION ??.aplicar(text,integer,text,integer) OWNER TO ??', [retencao, DEFINER]);
  await trx.raw('REVOKE CREATE ON SCHEMA ?? FROM ??', [retencao, DEFINER]);
}

async function provisionarDiario(trx, login) {
  const { rows: [papel] } = await trx.raw(`
    SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT EXISTS (SELECT FROM pg_class WHERE relowner = r.oid)
      AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
      AND NOT has_function_privilege(r.oid, 'retencao_fase3.aplicar(text,integer,text,integer)', 'EXECUTE')
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'retencao_fase3') AND c.relkind IN ('r','p','v')
          AND (has_table_privilege(r.oid, c.oid, 'DELETE,TRUNCATE,TRIGGER,REFERENCES')
            OR has_any_column_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))) AS valido
      FROM pg_roles r WHERE rolname = ?
  `, [login]);
  if (!papel?.valido || login === process.env.POSTGRES_RETENCAO_FASE3_USER || login === process.env.POSTGRES_APP_USER) {
    throw new Error('O diário requer login exclusivo sem acesso direto às tabelas');
  }
  await trx.raw('GRANT USAGE ON SCHEMA retencao_fase3 TO ??', [login]);
  await trx.raw(`GRANT EXECUTE ON FUNCTION retencao_fase3.abrir_diario(text,text,boolean), retencao_fase3.fechar_diario(text),
    retencao_fase3.estado_diario(), retencao_fase3.exportar_diario() TO ??`, [login]);
}

/** Executar com a conta de administração do schema, somente para um login exclusivo do job. */
async function provisionarRetencaoFase3(trx, login) {
  const { rows: papeis } = await trx.raw(`
    SELECT r.rolname, r.rolcanlogin,
      r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
        OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid)
        OR EXISTS (SELECT FROM pg_class c WHERE c.relowner = r.oid)
        OR has_schema_privilege(r.oid, 'public', 'CREATE') AS excessivo,
      EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'p')
          AND (has_table_privilege(r.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER, REFERENCES')
            OR has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))) AS acesso_direto
    FROM pg_roles r WHERE r.rolname IN (?, ?)
  `, [DEFINER, login]);
  const definer = papeis.find((r) => r.rolname === DEFINER);
  const executor = papeis.find((r) => r.rolname === login);
  if (!definer || definer.rolcanlogin || definer.excessivo || !executor?.rolcanlogin || executor.excessivo
    || executor.acesso_direto || login === process.env.POSTGRES_APP_USER) {
    throw new Error('Retenção requer roles dedicadas de menor privilégio');
  }
  const { rows: [banco] } = await trx.raw('SELECT current_database() AS nome');
  await trx.raw('GRANT CONNECT ON DATABASE ?? TO ??', [banco.nome, login]);
  await trx.raw('GRANT USAGE ON SCHEMA public TO ??', [DEFINER]);
  await trx.raw('GRANT USAGE ON SCHEMA retencao_fase3 TO ??, ??', [DEFINER, login]);
  await trx.raw('GRANT SELECT, UPDATE (autorizada_ate) ON retencao_fase3.autorizacoes TO ??', [DEFINER]);

  await trx.raw(`GRANT SELECT ON public.retencao_fase3_checkpoints, public.retencao_fase3_externa,
    public.solicitacoes_svo, public.solicitacoes_svo_dados_externos TO ??`, [DEFINER]);
  await concederColunas(trx, 'SELECT', 'usuarios', ['id', 'ativo', 'perfil']);
  await concederColunas(trx, 'SELECT', 'checkpoints_gps', ['id', 'viagem_frota_id', 'deslocamento_svo_id']);
  await concederColunas(trx, 'SELECT', 'viagens_frota', ['id']);
  await concederColunas(trx, 'SELECT', 'deslocamentos_svo', ['id']);
  await concederColunas(trx, 'SELECT', 'deslocamentos_svo_ordens', ['deslocamento_svo_id', 'ordem_svo_id']);
  await concederColunas(trx, 'SELECT', 'ordens_svo', ['id', 'solicitacao_id']);
  await concederColunas(trx, 'SELECT', 'solicitacoes_svo_recuperacoes_tentativa', ['solicitacao_id']);
  await concederColunas(trx, 'SELECT', 'solicitacoes_svo_credenciais_externas', ['solicitacao_id']);
  // PostgreSQL exige UPDATE em pelo menos uma coluna para obter bloqueios de linha.
  await concederColunas(trx, 'UPDATE', 'usuarios', ['ativo']);
  await concederColunas(trx, 'UPDATE', 'viagens_frota', ['id']);
  await concederColunas(trx, 'UPDATE', 'deslocamentos_svo', ['id']);
  await concederColunas(trx, 'UPDATE', 'checkpoints_gps', ['preservacao_legal']);
  await concederColunas(trx, 'UPDATE', 'solicitacoes_svo',
    ['local_ocorrencia', 'dados_solicitante', ...CAMPOS_GEOS_SOLICITACAO]);
  const temCnpjSolicitante = await trx.schema
    .withSchema('public')
    .hasColumn('solicitacoes_svo_dados_externos', 'cnpj_solicitante');
  await concederColunas(trx, 'UPDATE', 'solicitacoes_svo_dados_externos',
    temCnpjSolicitante ? ATUALIZACAO_DADOS_SCRUM_411 : ATUALIZACAO_DADOS);

  if (await trx.schema.withSchema('public').hasTable('deslocamentos_svo_roteiros')) {
    await concederColunas(trx, 'SELECT', 'deslocamentos_svo_roteiros', ['deslocamento_id']);
  }
  await trx.raw(`GRANT DELETE ON public.checkpoints_gps, public.solicitacoes_svo_credenciais_externas,
    public.solicitacoes_svo_recuperacoes_tentativa TO ??`, [DEFINER]);
  await concederColunas(trx, 'INSERT', 'auditorias', ['usuario_id', 'acao', 'modulo']);
  const { rows: [sequencia] } = await trx.raw(`
    SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.oid = pg_get_serial_sequence('public.auditorias', 'id')::regclass
  `);
  await trx.raw('GRANT USAGE ON SEQUENCE ??.?? TO ??', [sequencia.nspname, sequencia.relname, DEFINER]);
  await trx.raw('GRANT CREATE ON SCHEMA retencao_fase3 TO ??', [DEFINER]);
  await trx.raw(`ALTER FUNCTION ${FUNCAO} OWNER TO ??`, [DEFINER]);
  await trx.raw('REVOKE CREATE ON SCHEMA retencao_fase3 FROM ??', [DEFINER]);
  await trx.raw(`GRANT EXECUTE ON FUNCTION ${FUNCAO} TO ??`, [login]);
  if (await trx.schema.withSchema('retencao_fase3').hasTable('descartes')) {
    await concederComplemento(trx, 'public', 'retencao_fase3');
    await trx.raw('GRANT EXECUTE ON FUNCTION retencao_fase3.simular(text) TO ??', [login]);
    if (await trx.schema.withSchema('retencao_fase3').hasTable('janela_diario')) {
      await trx.raw('REVOKE ALL ON FUNCTION retencao_fase3.aplicar_base(text,integer,text,integer) FROM ??', [login]);
      await concederRevisaoFinal(trx, 'public', 'retencao_fase3');
    }
  }
}

module.exports = {
  provisionarRetencaoFase3,
  concederComplemento,
  revogarComplemento,
  concederRevisaoFinal,
  provisionarDiario,
  DEFINER,
  ATUALIZACAO_DADOS,
  ATUALIZACAO_DADOS_SCRUM_411,
  DADOS_A_REMOVER,
  DADOS_A_REMOVER_SCRUM_411,
  CAMPOS_GEOS_SOLICITACAO,
};
