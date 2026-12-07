const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const { DADOS, CREDENCIAIS } = require('../database/privilegiosSolicitacoesExternasSvo.cjs');

const ORIGINAL = '20261127130000_scrum_263_solicitacoes_externas_svo.js';
const CORRECAO = '20261127140000_scrum_263_integridade_svo_externo.js';
// A 295 cria view sobre solicitacoes_svo_dados_externos, a 274 adiciona colunas em solicitacoes_svo e a 266 cria FK para a credencial: revertem antes da 263
const INTEGRIDADE_408 = '20261206170000_scrum_408_integridade_operacional.js';
const ADMINISTRADOR_418 = '20261206180000_scrum_418_proteger_administrador_original.js';
const USUARIOS_408 = '20261206160000_scrum_408_remocao_segura_usuarios.js';
const RECUPERACAO_322 = '20261206140000_scrum_322_recuperacao_acesso_svo_externo.js';
const EXCLUSAO_317 = '20261206120000_scrum_317_exclusao_logica_solicitacoes.js';
const CNPJ_411 = '20261206000000_scrum_411_cnpj_portal_svo.js';
const ALTERACOES_268 = '20261130160000_scrum_268_alteracoes_externas_svo.js';
const SANEAMENTO_295 = '20261129100000_scrum_295_saneamento_diario.js';
const CONFERENCIAS_310 = '20261130120000_scrum_310_conferencias_cnh.js';
const COMPLEMENTO_295 = '20261129090000_scrum_295_complemento_retencao.js';
const RETENCAO_295 = '20261129060000_scrum_295_retencao_fase3.js';
const COORDENADAS_274 = '20261129010000_scrum_274_coordenadas_enderecos.js';
const DESCARTE_RECUPERACAO = '20261128110000_descartar_envelopes_portal_svo.js';
const ACOMPANHAMENTO_266 = '20261128100000_scrum_266_acompanhamento_e_recuperacao_svo.js';
const LIMITES_271 = '20261127150000_scrum_271_limites_portal_svo.js';
const SVO = 'solicitacoes_svo';
const BASE = ['usuarios', SVO, 'ordens_svo', 'veiculos', 'motoristas', 'equipes_svo', 'notificacoes'];
const externalRoot = {
  canal_origem: 'EXTERNA', registrante_id: null, status: 'EM_TRIAGEM',
  local_ocorrencia: 'Rua Sintética, 42', dados_solicitante: 'Solicitação externa',
};
const externalDetails = {
  nome_solicitante: 'Pessoa Sintética', telefone_solicitante: '7900000000',
  email_solicitante: 'sintetico@example.invalid', cpf_solicitante: '01234567890',
  tipo_solicitante: 'PESSOA_FISICA', nome_falecido: 'Nome Sintético',
  numero_imovel: '42', descricao_ocorrencia: 'Ocorrência de teste automatizado',
  data_hora_ocorrencia: '2026-11-27T11:00:00Z', ciencia_aviso_privacidade: true,
  versao_aviso_privacidade: 'v1-teste',
};
const externalCredentials = {
  segredo_digest: 'a'.repeat(64), payload_criacao_digest: 'b'.repeat(64),
};

function executarNpm(env, script) {
  const saida = execFileSync(process.execPath, [process.env.npm_execpath, 'run', script], {
    cwd: path.resolve(__dirname, '..'), env, encoding: 'utf8',
  });
  for (const linha of saida.split(/\r?\n/)) {
    if (/migrate:|Migration file| Batch |^Batch/.test(linha)) console.log(linha);
  }
}

async function comBanco(admin, env, rotulo, validar) {
  const nome = `svo_externo_${rotulo}_${randomBytes(6).toString('hex')}`;
  await admin.raw('CREATE DATABASE ??', [nome]);
  const contexto = { ...env, POSTGRES_DB: nome, DB_ROLE: 'migration' };
  const db = knex(criarConfigKnex(contexto));
  try {
    console.log(`solicitacoes externas svo / ${rotulo}`);
    await validar(db, contexto);
  } finally {
    await db.destroy();
    await admin.raw('DROP DATABASE ??', [nome]);
  }
}

async function inserirLegado(db) {
  async function usuario(perfil, tipo = perfil) {
    const [id] = await db('usuarios').insert({
      nome: perfil, email: `${perfil.toLowerCase()}@example.invalid`,
      senha: 'hash-sintetico', perfil, tipo_usuario: tipo,
    }).returning('id');
    return id.id;
  }

  const administrador = await usuario('ADMINISTRADOR');
  const gestor = await usuario('GESTOR_SVO');
  const usuarioMotorista = await usuario('MOTORISTA_SVO', 'MOTORISTA');
  const [{ id: veiculo }] = await db('veiculos').insert({
    placa: 'TST1A01', modelo: 'Veículo sintético', tipo_frota: 'SVO',
    capacidade_maxima: 2, lotacao_cabine: 3, status: 'DISPONIVEL',
  }).returning('id');
  const [{ id: motorista }] = await db('motoristas').insert({
    usuario_id: usuarioMotorista, numero_cnh: '00000000001', categoria_cnh: 'B',
    validade_cnh: '2030-01-01', tipo_motorista: 'SVO',
  }).returning('id');
  const [{ id: equipe }] = await db('equipes_svo').insert({
    nome_equipe: 'Equipe sintética',
  }).returning('id');
  const solicitacoes = await db(SVO).insert([
    { registrante_id: administrador, dados_solicitante: 'Legado em triagem', local_ocorrencia: 'Rua A',
      material_sensivel: true, status: 'EM_TRIAGEM' },
    { registrante_id: administrador, dados_solicitante: 'Legado confirmado', local_ocorrencia: 'Rua B',
      material_sensivel: false, status: 'CONFIRMADA', confirmado_por: gestor, confirmado_em: db.fn.now() },
    { registrante_id: gestor, dados_solicitante: 'Legado concluído', local_ocorrencia: 'Rua C',
      material_sensivel: false, status: 'CONCLUIDA' },
  ]).returning('id');
  await db('ordens_svo').insert([
    { solicitacao_id: solicitacoes[1].id, status: 'AGUARDANDO_ALOCACAO', capacidade_utilizada: 1 },
    { solicitacao_id: solicitacoes[2].id, status: 'CONCLUIDA', veiculo_id: veiculo, motorista_id: motorista,
      equipe_id: equipe, capacidade_utilizada: 1, km_inicial: 10, km_final: 20 },
  ]);
  await db('notificacoes').insert({
    usuario_id: gestor, tipo: 'S1', titulo: 'Notificação de teste', mensagem: 'Nova solicitação',
    operacao: 'SVO', referencia_tipo: 'solicitacao_svo', referencia_id: solicitacoes[0].id,
    url_destino: '/triagem-svo', chave_idempotencia: 'fixture-svo-externo-s1',
  });
}

async function snapshot(db, migrado) {
  const dados = {};
  for (const tabela of BASE) {
    const consulta = db(tabela).orderBy('id');
    if (tabela === 'usuarios') {
      consulta.select('id', 'nome', 'email', 'senha', 'tipo_usuario', 'perfil', 'ativo', 'versao_sessao');
    }
    dados[tabela] = await consulta;
    if (tabela === 'ordens_svo') {
      for (const linha of dados[tabela]) {
        if ('gps_marco_disponivel_em' in linha) {
          assert.equal(linha.gps_marco_disponivel_em, null);
          delete linha.gps_marco_disponivel_em;
        }
      }
    }
    if (migrado && tabela === 'usuarios') {
      for (const linha of dados[tabela]) {
        for (const col of ['removido_em', 'removido_por', 'motivo_remocao', 'email_removido_sha256']) {
          if (col in linha) {
            assert.equal(linha[col], null);
            delete linha[col];
          }
        }
      }
    }
    if (migrado && tabela === SVO) {
      for (const linha of dados[tabela]) {
        assert.equal(linha.canal_origem, 'INTERNA');
        assert.equal(linha.protocolo, null);
        delete linha.canal_origem;
        delete linha.protocolo;
        for (const col of [
          'local_lat', 'local_lng', 'destino', 'destino_lat', 'destino_lng',
          'excluida_em', 'excluida_por', 'motivo_exclusao',
        ]) {
          if (col in linha) {
            assert.equal(linha[col], null);
            delete linha[col];
          }
        }
      }
    }
    // SCRUM-310: a coluna posterior nasce com o default em todas as linhas legadas.
    if (migrado && tabela === 'motoristas') {
      for (const linha of dados[tabela]) {
        if ('revisao_cnh' in linha) {
          assert.equal(linha.revisao_cnh, 1);
          delete linha.revisao_cnh;
        }
        // Sem data inventada para o passado: a revisão 1 dos registros legados fica sem início conhecido.
        if ('cnh_revisada_em' in linha) {
          assert.equal(linha.cnh_revisada_em, null);
          delete linha.cnh_revisada_em;
        }
      }
    }
  }
  return dados;
}

async function inserirExterna(db, protocolo, chave, opcoes = {}) {
  return db.transaction(async (trx) => {
    const [{ id }] = await trx(SVO).insert({ ...externalRoot, protocolo }).returning('id');
    if (opcoes.semDados) return id;
    await trx(DADOS).insert({ solicitacao_id: id, ...externalDetails, ...opcoes.dados });
    if (opcoes.semCredencial) return id;
    await trx(CREDENCIAIS).insert({ solicitacao_id: id, ...externalCredentials,
      chave_idempotencia_criacao: chave, ...opcoes.credenciais });
    return id;
  });
}

async function validarOperacao(db, app) {
  const falha = (fn, code = '23514') => assert.rejects(fn, { code });
  await falha(() => inserirExterna(app, 'SVO-TESTE-INCOMPLETO-01', 'teste-incompleto-01', { semDados: true }));
  await falha(() => inserirExterna(app, 'SVO-TESTE-INCOMPLETO-02', 'teste-incompleto-02', { semCredencial: true }));
  assert.equal(await app(SVO).whereIn('protocolo', ['SVO-TESTE-INCOMPLETO-01', 'SVO-TESTE-INCOMPLETO-02']).first(), undefined);
  await falha(() => inserirExterna(app, 'SVO-TESTE-SEM-CHAVE', null), '23502');
  await falha(() => inserirExterna(app, 'SVO-TESTE-SEM-PAYLOAD', 'sem-payload', { credenciais: { payload_criacao_digest: null } }), '23502');
  await falha(() => inserirExterna(app, 'SVO-TESTE-COORDENADA', 'teste-coord', { dados: { latitude_ocorrencia: -10.9 } }));
  await falha(() => inserirExterna(app, 'SVO-TESTE-METADADOS', 'teste-meta', { dados: { preservacao_legal: true } }), '42501');

  const id = await inserirExterna(app, 'SVO-TESTE-VALIDO-01', 'tentativa-valida-01');
  assert.equal((await app.raw('SELECT current_user AS role')).rows[0].role, process.env.POSTGRES_APP_USER);
  const mudarDados = (valores) => app(DADOS).where({ solicitacao_id: id }).update(valores);
  const mudarCredencial = (valores) => app(CREDENCIAIS).where({ solicitacao_id: id }).update(valores);
  await app.transaction(async (trx) => {
    await trx(SVO).where({ id }).update({ local_ocorrencia: 'Rua Sintética corrigida, 12' });
    await trx(DADOS).where({ solicitacao_id: id }).update({
      numero_imovel: '12', telefone_solicitante: '7900000001', versao_dados: 2,
    });
  });
  assert.equal((await app(SVO).where({ id }).first()).local_ocorrencia, 'Rua Sintética corrigida, 12');
  assert.equal(await db.schema.hasColumn(DADOS, 'endereco_ocorrencia'), false);
  assert.equal(await db.schema.hasColumn(CREDENCIAIS, 'envelope_recuperacao'), false);

  for (const coluna of ['cpf_solicitante', 'cnpj_solicitante', 'nome_solicitante', 'nome_falecido', 'retencao_ate',
    'preservacao_legal', 'anonimizado_em', 'expurgado_em', 'ciencia_registrada_em']) {
    await falha(() => mudarDados({ [coluna]: null }), '42501');
  }

  // SCRUM-411: PF rejeita CNPJ; INSTITUICAO aceita CPF OU CNPJ (numérico ou alfanumérico, com zeros iniciais), nunca ambos nem nenhum.
  await falha(() => inserirExterna(app, 'SVO-TESTE-PF-CNPJ-01', 'teste-pf-cnpj-01', {
    dados: { cpf_solicitante: null, cnpj_solicitante: '12ABC34501DE35' },
  }));
  await falha(() => inserirExterna(app, 'SVO-TESTE-INST-SEM-DOC-01', 'teste-inst-sem-doc-01', {
    dados: { tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Sintético', cpf_solicitante: null, cnpj_solicitante: null },
  }));
  await falha(() => inserirExterna(app, 'SVO-TESTE-INST-AMBOS-01', 'teste-inst-ambos-01', {
    dados: { tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Sintético', cnpj_solicitante: '12ABC34501DE35' },
  }));
  await falha(() => inserirExterna(app, 'SVO-TESTE-INST-CNPJ-INV-01', 'teste-inst-cnpj-inv-01', {
    dados: { tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Sintético', cpf_solicitante: null, cnpj_solicitante: '12ABC34501DE3A' },
  }));
  await falha(() => inserirExterna(app, 'SVO-TESTE-INST-CNPJ-ZERO-01', 'teste-inst-cnpj-zero-01', {
    dados: { tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Sintético', cpf_solicitante: null, cnpj_solicitante: '00000000000000' },
  }));
  const idInstCnpjNum = await inserirExterna(app, 'SVO-TESTE-INST-CNPJ-NUM-01', 'teste-inst-cnpj-num-01', {
    dados: { tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Sintético', cpf_solicitante: null, cnpj_solicitante: '00394460005887' },
  });
  const idInstCnpjAlfa = await inserirExterna(app, 'SVO-TESTE-INST-CNPJ-ALFA-01', 'teste-inst-cnpj-alfa-01', {
    dados: { tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Clínica Sintética', cpf_solicitante: null, cnpj_solicitante: '12ABC34501DE35' },
  });
  assert.equal((await app(DADOS).where({ solicitacao_id: idInstCnpjNum }).first()).cnpj_solicitante, '00394460005887');
  assert.equal((await app(DADOS).where({ solicitacao_id: idInstCnpjAlfa }).first()).cnpj_solicitante, '12ABC34501DE35');
  assert.equal((await app(DADOS).where({ solicitacao_id: idInstCnpjAlfa }).first()).cpf_solicitante, null);
  await falha(() => app(DADOS).where({ solicitacao_id: idInstCnpjAlfa }).update({ cnpj_solicitante: null }), '42501');
  for (const coluna of ['segredo_digest', 'chave_idempotencia_criacao', 'payload_criacao_digest',
    'prova_tentativa_digest', 'emitida_em', 'versao_credencial']) {
    await falha(() => mudarCredencial({ [coluna]: null }), '42501');
  }
  for (const tabela of [DADOS, CREDENCIAIS]) {
    await falha(() => app(tabela).where({ solicitacao_id: id }).del(), '42501');
    await falha(() => app.raw('TRUNCATE TABLE ??', [tabela]), '42501');
  }
  await falha(() => db(CREDENCIAIS).where({ solicitacao_id: id }).del());
  await falha(() => app(SVO).where({ id }).update({ protocolo: 'SVO-TESTE-TROCA-01' }));
  await falha(() => mudarDados({ encerrado_operacional_em: app.fn.now() }));
  await falha(() => mudarDados({ cancelamento_motivo: 'Pedido sem estado sintético' }));
  await falha(() => mudarDados({ consulta_publica_expira_em: app.fn.now() }), '428C9');

  await app.transaction(async (trx) => {
    await trx(SVO).where({ id }).update({ status: 'RECUSADA', motivo_recusa: 'Razão interna sintética' });
    await trx(DADOS).where({ solicitacao_id: id }).update({
      encerrado_operacional_em: trx.fn.now(), motivo_recusa_publico: 'Justificativa pública sintética',
    });
  });
  const fechado = await app(DADOS).where({ solicitacao_id: id }).first();
  assert.equal(fechado.consulta_publica_expira_em - fechado.encerrado_operacional_em, 30 * 86400_000);
  await falha(() => mudarDados({ encerrado_operacional_em: null }));
  await falha(() => db(DADOS).where({ solicitacao_id: id }).update({ anonimizado_em: db.fn.now() }));
  await mudarCredencial({ revogada_em: app.fn.now(), revogada_motivo: 'Revogação sintética' });
  await falha(() => mudarCredencial({ revogada_em: null, revogada_motivo: null }));
  assert.ok((await app(CREDENCIAIS).where({ solicitacao_id: id }).first()).revogada_em);

  for (const disputa of ['protocolo', 'chave']) {
    const resultados = await Promise.allSettled([1, 2].map((indice) =>
      inserirExterna(app, `SVO-CONCORRENCIA-${disputa.toUpperCase()}-${disputa === 'protocolo' ? 'A' : indice}`,
        `concorrencia-${disputa}-${disputa === 'chave' ? 'A' : indice}`)));
    assert.equal(resultados.filter((resultado) => resultado.status === 'fulfilled').length, 1);
    assert.equal(resultados.find((resultado) => resultado.status === 'rejected').reason.code, '23505');
  }
  console.log('Integridade e role real: criação atômica, alteração permitida, grants negativos, 30 dias, retenção, revogação e concorrência de protocolo e idempotência OK.');
}

async function validarSchemaSolicitacoesExternasSvo() {
  const env = process.env;
  if (env.SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL !== '1' || !['127.0.0.1', 'localhost', '::1'].includes(env.POSTGRES_HOST) ||
      !env.POSTGRES_APP_USER || !env.POSTGRES_APP_PASSWORD || !env.npm_execpath) {
    throw new Error('Use npm run db:validar-solicitacoes-externas-svo em PostgreSQL local descartável com SOLICITACOES_EXTERNAS_SVO_DB_DESCARTAVEL=1 e role de aplicação provisionada.');
  }
  const admin = knex(criarConfigKnex({ ...env, DB_ROLE: 'migration' }));
  try {
    require('tsx/cjs');
    const { VIAGENS_UNIFICADAS_SQL } = require('../src/models/viagemModel.ts');
    const { rows: [servidor] } = await admin.raw("SELECT current_user AS migration_role, current_setting('server_version') AS versao");
    console.log(`PostgreSQL ${servidor.versao} em loopback; migration: ${servidor.migration_role}; aplicação: ${env.POSTGRES_APP_USER}.`);

    await comBanco(admin, env, 'vazio', async (db, contexto) => {
      executarNpm(contexto, 'migrate:status');
      executarNpm(contexto, 'migrate');
      executarNpm(contexto, 'migrate:status');
      const [, pendentes] = await db.migrate.list();
      assert.deepEqual(pendentes, []);
      for (const tabela of BASE) assert.equal((await db(tabela).count('* as n').first()).n, '0');
    });

    await comBanco(admin, env, 'upgrade', async (db, contexto) => {
      const [, pendentes] = await db.migrate.list();
      const inicioHistorico = pendentes.findIndex(({ file }) => file === ORIGINAL);
      const fimHistorico = pendentes.findIndex(({ file }) => file === INTEGRIDADE_408);
      assert.ok(inicioHistorico > 0 && fimHistorico >= inicioHistorico, 'Intervalo histórico SVO inválido');
      const anteriores = pendentes.slice(0, inicioHistorico);
      for (const { file } of anteriores) await db.migrate.up({ name: file });
      await inserirLegado(db);
      const antes = await snapshot(db, false);
      const viagens = async () => (await db.raw(`SELECT * FROM (${VIAGENS_UNIFICADAS_SQL}) AS resultado ORDER BY tipo_operacao, id`)).rows;
      const viagensAntes = await viagens();
      assert.ok(viagensAntes.some((viagem) => viagem.tipo_operacao === 'SVO'));
      await db.migrate.up({ name: ORIGINAL });

      // As duas estruturas adulteradas passam pelas verificações nominais do catálogo histórico.
      await db.raw('ALTER TABLE solicitacoes_svo DISABLE TRIGGER trg_proteger_integridade_canal_solicitacao_svo');
      await assert.rejects(() => db.migrate.up({ name: CORRECAO }), /catálogo anterior incompatível/);
      await db.raw('ALTER TABLE solicitacoes_svo ENABLE TRIGGER trg_proteger_integridade_canal_solicitacao_svo');
      await db.raw("ALTER TABLE solicitacoes_svo ALTER COLUMN canal_origem SET DEFAULT 'EXTERNA'");
      await assert.rejects(() => db.migrate.up({ name: CORRECAO }), /catálogo anterior incompatível/);
      await db.raw("ALTER TABLE solicitacoes_svo ALTER COLUMN canal_origem SET DEFAULT 'INTERNA'");

      const roleAnterior = env.POSTGRES_APP_USER;
      try {
        env.POSTGRES_APP_USER = 'role_inexistente_svo_externo_qa';
        await assert.rejects(() => db.migrate.up({ name: CORRECAO }), /role de login separada/);
      } finally {
        env.POSTGRES_APP_USER = roleAnterior;
      }

      await db.raw('GRANT pg_read_all_data TO ??', [env.POSTGRES_APP_USER]);
      try {
        await assert.rejects(() => db.migrate.up({ name: CORRECAO }), /role de login separada/);
      } finally {
        await db.raw('REVOKE pg_read_all_data FROM ??', [env.POSTGRES_APP_USER]);
      }

      await db.migrate.down({ name: ORIGINAL });
      // A migration deve remover os grants que as novas tabelas herdam dos default privileges.
      await db.raw('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT UPDATE, DELETE ON TABLES TO PUBLIC');
      // O rollback histórico termina na SCRUM-408. O schema atual é validado após reaplicar.
      for (const { file } of pendentes.slice(inicioHistorico, fimHistorico + 1)) {
        await db.migrate.up({ name: file });
      }
      assert.deepEqual(await snapshot(db, true), antes);
      assert.deepEqual(await viagens(), viagensAntes);
      console.log('Legado antes/depois: ' + BASE.map((tabela) => `${tabela}=${antes[tabela].length}/${antes[tabela].length}`).join(', '));

      const reg = antes.usuarios[0].id;
      await assert.rejects(() => db(SVO).insert({ ...externalRoot, canal_origem: 'INTERNA' }), { code: '23514' });
      await assert.rejects(() => db(SVO).insert({ ...externalRoot, canal_origem: 'INTERNA', registrante_id: -1 }), { code: '23503' });
      await assert.rejects(() => db(SVO).where({ registrante_id: reg }).update({ material_sensivel: null }), { code: '23502' });
      await assert.rejects(() => db(SVO).where({ registrante_id: reg }).update({ status: 'INVALIDO' }), { code: '23514' });
      await assert.rejects(() => db('usuarios').where({ id: reg }).del(),
        (erro) => ['23001', '23503'].includes(erro.code));

      await db.migrate.down({ name: INTEGRIDADE_408 });
      await db.migrate.down({ name: USUARIOS_408 });
      await db.migrate.down({ name: RECUPERACAO_322 });
      await db.migrate.down({ name: EXCLUSAO_317 });
      await db.migrate.down({ name: CNPJ_411 });
      await db.migrate.down({ name: ALTERACOES_268 });
      await db.migrate.down({ name: CONFERENCIAS_310 });
      await db.migrate.down({ name: SANEAMENTO_295 });
      await db.migrate.down({ name: COMPLEMENTO_295 });
      await db.migrate.down({ name: RETENCAO_295 });
      await db.migrate.down({ name: COORDENADAS_274 });
      await db.migrate.down({ name: DESCARTE_RECUPERACAO });
      await db.migrate.down({ name: ACOMPANHAMENTO_266 });
      await db.migrate.down({ name: LIMITES_271 });
      await db.migrate.down({ name: CORRECAO });
      await db.migrate.down({ name: ORIGINAL });
      assert.deepEqual(await snapshot(db, false), antes);
      await db.migrate.up({ name: ORIGINAL });
      executarNpm(contexto, 'migrate');
      // Um grant por coluna anterior precisa ser removido também no reprovisionamento.
      await db.raw('GRANT UPDATE (cpf_solicitante, cnpj_solicitante) ON ?? TO ??', [DADOS, env.POSTGRES_APP_USER]);
      executarNpm(contexto, 'db:provisionar-app-user');
      console.log('Rollback das migrations de acompanhamento e cadastro com somente legado e reaplicação: OK.');

      const app = knex(criarConfigKnex({ ...contexto, DB_ROLE: 'app' }));
      try {
        await validarOperacao(db, app);
        // O cenário de rollback limpo acima já reverteu e reaplicou a SCRUM-268.
        // Agora comprova que a nova migration recusa rollback com histórico persistido.
        const { id } = await app(SVO).where({ protocolo: 'SVO-TESTE-VALIDO-01' }).first('id');
        const historico = 'solicitacoes_svo_alteracoes_externas';
        await app(historico).insert({ solicitacao_id: id, chave_digest: 'c'.repeat(64), payload_digest: 'd'.repeat(64), tipo: 'CORRECAO', versao_anterior: 1, versao_resultante: 2, versao_politica: 1, campos_alterados: ['telefone_solicitante'] });
        await assert.rejects(() => db.migrate.down({ name: ALTERACOES_268 }), /SCRUM-268: rollback bloqueado/);
        assert.equal((await app(historico).where({ solicitacao_id: id }).count('* as n').first()).n, '1');
        assert.ok(await db('knex_migrations').where({ name: ALTERACOES_268 }).first());
        console.log('SCRUM-268: rollback com histórico protegido bloqueado; registro e migration preservados.');

        // SCRUM-310: o rollback limpo acima (sem conferências) reverteu e reaplicou a migration.
        // Com uma conferência gravada pela role da aplicação, o down recusa e preserva tabela, coluna e trilha.
        const motoristaId = antes.motoristas[0].id;
        await app('conferencias_cnh').insert({ motorista_id: motoristaId, revisao_cnh: 1, modo: 'MANUAL', fonte: 'DOCUMENTO_FISICO_APRESENTADO',
          resultado: 'CONFERE', data_conferencia: '2026-11-30', autor_id: reg, chave_idempotencia: '0b9f5a3e-6c1d-4e2f-8a7b-9c0d1e2f3a4b' });
        await assert.rejects(() => db.migrate.down({ name: CONFERENCIAS_310 }), /SCRUM-310: rollback bloqueado/);
        assert.equal((await db('conferencias_cnh').where({ motorista_id: motoristaId }).count('* as n').first()).n, '1');
        assert.ok(await db('knex_migrations').where({ name: CONFERENCIAS_310 }).first());
        assert.ok(await db.schema.hasColumn('motoristas', 'revisao_cnh'));
        console.log('SCRUM-310: rollback com conferências bloqueado; histórico, coluna e migration preservados.');
      } finally {
        await app.destroy();
      }
      await assert.rejects(() => db.migrate.down({ name: ADMINISTRADOR_418 }), /SCRUM-418: preserve a proteção/);
      assert.ok(await db('knex_migrations').where({ name: ADMINISTRADOR_418 }).first());
      await assert.rejects(() => db('usuarios').where({ id: reg }).update({ ativo: false }), { code: '23514' });

      await assert.rejects(() => db.migrate.down({ name: CNPJ_411 }), /SCRUM-411: rollback bloqueado/);
      assert.ok(await db.schema.hasColumn(DADOS, 'cnpj_solicitante'));
      assert.ok(await db('knex_migrations').where({ name: CNPJ_411 }).first());
      console.log('SCRUM-411: rollback com CNPJ persistido bloqueado; coluna, registros e migration preservados.');

      await assert.rejects(() => db.migrate.down({ name: CORRECAO }), /Rollback bloqueado/);
      console.log('Rollback com registros externos: bloqueado.');
    });
  } finally {
    await admin.destroy();
  }
}

module.exports = { validarSchemaSolicitacoesExternasSvo };
