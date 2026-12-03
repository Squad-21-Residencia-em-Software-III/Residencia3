const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const knex = require('knex');
const { criarConfigKnex } = require('../knexfile');
const { criptografarPayloadBackup } = require('./backup-db.cjs');
const { clienteGitHub, executarOperacaoDiario, validarArquivoParaRestauracao } = require('./diario-retencao-github.cjs');

const POLITICAS = {
  gps_intermediarios: { tabela: 'pontos_percurso_gps', id: 'id' },
  gps_checkpoints: { tabela: 'checkpoints_gps', id: 'id' },
  externa: { tabela: 'solicitacoes_svo_dados_externos', id: 'solicitacao_id', marcador: 'expurgado_em' },
  externa_roteiro: { tabela: 'deslocamentos_svo_roteiros', id: 'deslocamento_id', marcador: 'local_descartado_em' },
};

async function noBanco(trabalho, credencialDiario = false) {
  const origem = { ...process.env, DB_ROLE: 'migration' };
  if (credencialDiario) {
    const { POSTGRES_RETENCAO_DIARIO_USER, POSTGRES_RETENCAO_DIARIO_PASSWORD } = process.env;
    if (!POSTGRES_RETENCAO_DIARIO_USER || !POSTGRES_RETENCAO_DIARIO_PASSWORD) throw new Error('Credencial dedicada obrigatória');
    Object.assign(origem, { DB_ROLE: 'app', POSTGRES_APP_USER: POSTGRES_RETENCAO_DIARIO_USER,
      POSTGRES_APP_PASSWORD: POSTGRES_RETENCAO_DIARIO_PASSWORD });
  }
  const db = knex({
    ...criarConfigKnex(origem),
    log: { warn() {}, error() {}, deprecate() {}, debug() {} },
  });
  try {
    return await db.transaction(async (trx) => {
      await trx.raw('SELECT pg_advisory_xact_lock(166, 182)');
      return trabalho(trx);
    });
  } finally {
    await db.destroy();
  }
}

function tab(trx, tabela) {
  return trx.withSchema('retencao_fase3').from(tabela);
}

async function exportar(trx, host) {
  if (await tab(trx, 'modo_restauracao').first()) throw new Error('Origem em recuperação');
  const { rows: [origem] } = await trx.raw('SELECT current_database() AS banco, clock_timestamp() AS registrado_em');
  return {
    formato: 'fsph-retencao-fase3-v1',
    origem: { ...origem, host },
    descartes: await tab(trx, 'descartes').select().orderBy(['politica', 'registro_id']),
    protecoes: {
      operacoes: await tab(trx, 'preservacoes').select('escopo', 'id'),
      roteiros: await trx('public.deslocamentos_svo_solicitacoes_correcao').where({ status: 'PENDENTE' })
        .distinct().pluck('deslocamento_id'),
      externas: await trx('public.solicitacoes_svo_dados_externos')
        .where('preservacao_legal', true).orWhere('cancelamento_status', 'PENDENTE').pluck('solicitacao_id'),
      checkpoints: await trx('public.checkpoints_gps')
        .where('preservacao_legal', true).orWhere('revisao_pendente', true).pluck('id'),
    },
  };
}

async function registrarAlvos(trx, descartes) {
  await tab(trx, 'reaplicar').del();
  for (let i = 0; i < descartes.length; i += 500) {
    await tab(trx, 'reaplicar').insert(descartes.slice(i, i + 500).map(({ politica, registro_id }) => ({
      politica, registro_id,
    })));
  }
}

async function recuperarProtecoes(trx, protecoes) {
  for (const { escopo, id } of [...protecoes.operacoes, ...protecoes.roteiros.map((id) => ({ escopo: 'SVO', id }))]) {
    const tabelas = {
      SVO: { tabela: 'deslocamentos_svo', chave: 'id' },
      ADMINISTRATIVA: { tabela: 'viagens_frota', chave: 'id' },
      CHECKPOINT: { tabela: 'checkpoints_gps', chave: 'id' },
      EXTERNA: { tabela: 'solicitacoes_svo_dados_externos', chave: 'solicitacao_id' },
    };
    const { tabela, chave } = tabelas[escopo];
    if (await trx.withSchema('public').from(tabela).where(chave, id).first(chave)) {
      await tab(trx, 'preservacoes').insert({ escopo, id }).onConflict().ignore();
    }
  }
  for (let i = 0; i < protecoes.externas.length; i += 500) {
    await trx('public.solicitacoes_svo_dados_externos').whereIn('solicitacao_id', protecoes.externas.slice(i, i + 500))
      .where({ preservacao_legal: false }).whereNull('expurgado_em').whereNull('anonimizado_em')
      .update({ preservacao_legal: true, preservacao_motivo: 'PRESERVACAO_RECUPERADA' });
  }
  for (let i = 0; i < protecoes.checkpoints.length; i += 500) {
    await trx('public.checkpoints_gps').whereIn('id', protecoes.checkpoints.slice(i, i + 500))
      .update({ preservacao_legal: true });
  }
}

async function concluir(trx, descartes, rodada) {
  for (const [politica, { tabela, id, marcador }] of Object.entries(POLITICAS)) {
    const pendente = trx({ alvo: 'retencao_fase3.reaplicar' })
      .join({ restaurado: `public.${tabela}` }, `restaurado.${id}`, 'alvo.registro_id')
      .where('alvo.politica', politica);
    if (marcador) pendente.whereNull(`restaurado.${marcador}`);
    if (await pendente.first('alvo.registro_id')) {
      throw new Error(`Reaplicação incompleta em ${politica}`);
    }
  }

  for (let i = 0; i < descartes.length; i += 500) {
    // Preserva a data original, inclusive quando o backup já não continha a linha descartada.
    await tab(trx, 'descartes').insert(descartes.slice(i, i + 500))
      .onConflict(['politica', 'registro_id']).merge(['descartado_em']);
  }

  // Um backup antigo pode anteceder a criação de registros presentes no diário.
  // Impede reutilizar seus IDs depois de recuperar as sequências.
  for (const [tabela, coluna, politica] of [
    ['pontos_percurso_gps', 'registro_id', 'gps_intermediarios'],
    ['checkpoints_gps', 'registro_id', 'gps_checkpoints'],
    ['solicitacoes_svo', 'registro_id', 'externa'],
    ['viagens_frota', 'viagem_frota_id', null],
    ['deslocamentos_svo', 'deslocamento_svo_id', null],
  ]) {
    await trx.raw(`
      SELECT setval(pg_get_serial_sequence(?, 'id'), maior, true)
      FROM (
        SELECT greatest(
          (SELECT max(id) FROM public.??),
          (SELECT max(??) FROM retencao_fase3.descartes WHERE ?::text IS NULL OR politica = ?),
          (SELECT max(registro_id) FROM retencao_fase3.descartes
            WHERE politica = 'externa_roteiro' AND ? = 'deslocamentos_svo'),
          (SELECT pg_sequence_last_value(pg_get_serial_sequence(?, 'id')::regclass))
        ) AS maior
      ) limites WHERE maior > 0
    `, [`public.${tabela}`, tabela, coluna, politica, politica, tabela, `public.${tabela}`]);
  }
  await tab(trx, 'reaplicar').del();
  await tab(trx, 'modo_restauracao').del();
  await tab(trx, 'janela_diario').insert({ rodada, aberta: false, aplicar: false })
    .onConflict('unica').merge();
}

async function executar(args = process.argv.slice(2), github) {
  const [acao, arquivo, arquivoCerca] = args;
  const { RETENCAO_DIARIO_CHAVE: chave, POSTGRES_HOST: host, POSTGRES_DB: banco } = process.env;
  const operacaoDiario = ['planejar', 'abrir', 'selar'].includes(acao);
  if ((!['exportar', 'preparar', 'concluir'].includes(acao) && !operacaoDiario) || !arquivo || !chave || chave.length < 32 || !host || !banco) {
    throw new Error('Comando ou configuração de recuperação inválidos');
  }
  const repositorio = process.env.RETENCAO_DIARIO_REPOSITORIO ?? process.env.GITHUB_REPOSITORY;
  if (operacaoDiario) {
    if (acao !== 'planejar' && !arquivoCerca && !github) throw new Error('Cerca publicada obrigatória');
    await executarOperacaoDiario({ acao, arquivo, arquivoCerca, chave, rodada: process.env.GITHUB_RUN_ID,
      github: github ?? clienteGitHub(repositorio), noBanco: (trabalho) => noBanco(trabalho, true) });
    return;
  }
  if (acao === 'exportar') {
    const payload = await noBanco((trx) => exportar(trx, host));
    const { buffer } = criptografarPayloadBackup(payload, chave);
    await fs.writeFile(arquivo, buffer, { flag: 'wx', mode: 0o600 });
    console.info(JSON.stringify({ evento: 'diario_retencao_exportado', total: payload.descartes.length }));
    return;
  }

  const conteudo = await fs.readFile(arquivo);
  const payload = await validarArquivoParaRestauracao(github ?? clienteGitHub(repositorio), conteudo, chave);
  const { origem, descartes, protecoes, rodada } = payload;
  if (!Array.isArray(descartes) || !origem?.banco
    || !['operacoes', 'roteiros', 'externas', 'checkpoints'].every((campo) => Array.isArray(protecoes?.[campo]))
    || !/^fsph_restore_[a-z0-9_]+$/.test(banco) || banco === origem.banco) {
    throw new Error('Destino de recuperação deve ser um banco isolado e distinto da origem');
  }
  const fingerprint = createHash('sha256').update(conteudo).digest('hex');
  await noBanco(async (trx) => {
    const { rows: [destino] } = await trx.raw('SELECT current_database() AS banco');
    if (destino.banco !== banco) throw new Error('Banco isolado não confirmado');
    const status = await tab(trx, 'modo_restauracao').first('fingerprint');
    if (acao === 'preparar') {
      if (status) throw new Error('Já existe uma recuperação preparada');
      await tab(trx, 'modo_restauracao').insert({ isolado: true, fingerprint });
      await registrarAlvos(trx, descartes);
      await recuperarProtecoes(trx, protecoes);
      return;
    }
    if (status?.fingerprint !== fingerprint) throw new Error('Diário divergente da preparação');
    await concluir(trx, descartes, rodada);
  });
  console.info(JSON.stringify({ evento: `diario_retencao_${acao}`, total: descartes.length }));
}

if (require.main === module) {
  executar().catch(() => {
    console.error('Recuperação do diário de retenção falhou. Mantenha o destino isolado.');
    process.exitCode = 1;
  });
}

module.exports = { executar };
