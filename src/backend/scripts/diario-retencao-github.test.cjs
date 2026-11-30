const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { criptografarPayloadBackup } = require('./backup-db.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { executarOperacaoDiario, obterCobertura, planejarJanela, validarArquivoParaRestauracao } = require('./diario-retencao-github.cjs');

const chave = 'segredo-sintetico-testes-diario-fase3';
const formato = 'fsph-retencao-fase3-v2';
const cifrar = (payload) => criptografarPayloadBackup({ formato, ...payload }, chave).buffer;

function montarRodada(id, { anterior = null, aberto = true, comSelo = true, comCerca = true } = {}) {
  const cerca = cifrar({ tipo: 'cerca', rodada: String(id), anterior, aplicar: true });
  const descartes = [{ politica: 'gps_intermediarios', registro_id: '1' }];
  const selo = cifrar({
    tipo: 'selado', rodada: String(id), cercaHash: createHash('sha256').update(cerca).digest('hex'),
    total: descartes.length, descartes,
  });
  return { id, aberto, cerca: comCerca ? cerca : null, selo: comSelo ? selo : null };
}

const github = (...rodadas) => ({
  rodadas: () => ({
    total_count: rodadas.length,
    workflow_runs: rodadas.map(({ id }) => ({ id, run_number: id })),
  }),
  artefatos: (nome) => rodadas.filter((r) => nome.endsWith('cerca') ? r.cerca : r.selo)
    .map(({ id }) => ({ workflow_run: { id }, expired: false })),
  abriu: (id) => rodadas.find((r) => r.id === id).aberto,
  baixarCerca: async (id) => rodadas.find((r) => r.id === id).cerca,
  baixarSelo: async (id) => rodadas.find((r) => r.id === id).selo,
});

test('falha posterior ao início bloqueia restauração e exige reconciliação sem novos descartes', async () => {
  const antiga = montarRodada(1);
  const falhou = montarRodada(2, { anterior: '1', comSelo: false });
  const remoto = github(antiga, falhou);
  const cobertura = await obterCobertura(remoto, chave);
  assert.deepEqual(planejarJanela({ rodada: '2', aberta: true }, cobertura, '3'), { anterior: '2', aplicar: false });
  assert.throws(() => planejarJanela({ rodada: '1', aberta: false }, cobertura, '3'), /diverge/);
  await assert.rejects(() => validarArquivoParaRestauracao(remoto, antiga.selo, chave), /mais recente/);
});

test('falha antes da abertura permite selar a origem anterior após reconciliação', async () => {
  const interrupcao = montarRodada(2, { anterior: '1', aberto: false, comSelo: false });
  const cobertura = await obterCobertura(github(montarRodada(1), interrupcao), chave);
  assert.deepEqual(planejarJanela({ rodada: '1', aberta: false }, cobertura, '3'), { anterior: '1', aplicar: false });
});

test('rejeita ausência, divergência e diário desatualizado, e ignora uma execução de simulação', async () => {
  const antiga = montarRodada(1);
  const atual = montarRodada(2, { anterior: '1' });
  const simulacao = montarRodada(3, { aberto: false, comCerca: false, comSelo: false });
  const remoto = github(antiga, atual, simulacao);
  assert.equal((await validarArquivoParaRestauracao(remoto, atual.selo, chave)).rodada, '2');
  await assert.rejects(() => validarArquivoParaRestauracao(remoto, antiga.selo, chave), /mais recente/);
  await assert.rejects(() => obterCobertura(github(antiga, { ...atual, selo: antiga.selo }), chave), /divergente/);
  await assert.rejects(() => obterCobertura(github(antiga, { ...atual, cerca: null }), chave), /Falta evidência/);
  await assert.rejects(() => validarArquivoParaRestauracao(github(), antiga.selo, chave), /mais recente/);
});

test('abre a janela somente quando o artefato relido corresponde à cerca preparada', async () => {
  const pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'fsph-teste-diario-'));
  const tentativa = process.env.GITHUB_RUN_ATTEMPT;
  process.env.GITHUB_RUN_ATTEMPT = '1';
  try {
    const arquivo = path.join(pasta, 'cerca-local.enc');
    const arquivoCerca = path.join(pasta, 'cerca-remota.enc');
    const rodada = '1';
    const { cerca } = montarRodada(1);
    await fs.writeFile(arquivo, cerca);
    await fs.writeFile(arquivoCerca, montarRodada(1).cerca);
    const comandos = [];
    const noBanco = (trabalho) => trabalho({ raw: (sql, args) => comandos.push({ sql, args }) });
    const opcoes = { acao: 'abrir', arquivo, arquivoCerca, chave, rodada, noBanco };
    await assert.rejects(() => executarOperacaoDiario(opcoes), /Upload da cerca divergente/);
    assert.equal(comandos.length, 0);
    await fs.writeFile(arquivoCerca, cerca);
    await executarOperacaoDiario(opcoes);
    assert.deepEqual(comandos, [{ sql: 'SELECT retencao_fase3.abrir_diario(?, ?, ?)', args: ['1', null, true] }]);
  } finally {
    if (tentativa === undefined) delete process.env.GITHUB_RUN_ATTEMPT;
    else process.env.GITHUB_RUN_ATTEMPT = tentativa;
    await fs.rm(pasta, { recursive: true, force: true });
  }
});
