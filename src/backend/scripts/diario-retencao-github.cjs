const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { criptografarPayloadBackup, descriptografarPayloadBackup } = require('./backup-db.cjs');

const WORKFLOW = 'retencao-fase3.yml';
const ETAPA_ABERTURA = 'Abrir janela de descarte';
const CERCA = 'retencao-fase3-cerca';
const SELO = 'retencao-fase3-selado';
const FORMATO = 'fsph-retencao-fase3-v2';
const hash = (buffer) => createHash('sha256').update(buffer).digest('hex');

function verificarCerca(buffer, chave, rodada) {
  const { payload } = descriptografarPayloadBackup(buffer, chave);
  if (payload.formato !== FORMATO || payload.tipo !== 'cerca' || payload.rodada !== String(rodada)
    || !(payload.anterior === null || /^[0-9]{1,20}$/.test(payload.anterior)) || typeof payload.aplicar !== 'boolean') {
    throw new Error('Cerca independente divergente');
  }
  return payload;
}

function verificarSelo(buffer, cercaBuffer, chave, rodada) {
  verificarCerca(cercaBuffer, chave, rodada);
  const { payload } = descriptografarPayloadBackup(buffer, chave);
  if (payload.formato !== FORMATO || payload.tipo !== 'selado' || payload.rodada !== String(rodada)
    || payload.cercaHash !== hash(cercaBuffer) || !Array.isArray(payload.descartes)
    || payload.total !== payload.descartes.length) throw new Error('Diário independente incompleto ou divergente');
  return payload;
}

async function arquivoDaRodada(repo, rodada, nome, arquivo) {
  const pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'fsph-diario-'));
  try {
    execFileSync('gh', ['run', 'download', String(rodada), '--repo', repo, '--name', nome, '--dir', pasta],
      { stdio: 'ignore', timeout: 30000 });
    return await fs.readFile(path.join(pasta, arquivo));
  } finally {
    await fs.rm(pasta, { recursive: true, force: true });
  }
}

function clienteGitHub(repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('Configure o repositório do diário');
  const api = (recurso) => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/actions/${recurso}`], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 8 * 1024 * 1024,
  }));
  return {
    rodadas: () => api(`workflows/${WORKFLOW}/runs?branch=main&per_page=100`),
    artefatos: (nome) => api(`artifacts?name=${nome}&per_page=100`).artifacts,
    abriu: (rodada) => api(`runs/${rodada}/jobs?filter=all&per_page=100`).jobs.some((job) =>
      job.steps?.some((step) => step.name === ETAPA_ABERTURA && step.started_at && step.conclusion !== 'skipped')),
    baixarCerca: (rodada) => arquivoDaRodada(repo, rodada, CERCA, 'cerca.backup.enc'),
    baixarSelo: (rodada) => arquivoDaRodada(repo, rodada, SELO, 'diario.backup.enc'),
  };
}

async function obterCobertura(github, chave) {
  const { workflow_runs: rodadas, total_count: total } = github.rodadas();
  const cercas = new Map(github.artefatos(CERCA).map((artefato) => [artefato.workflow_run?.id, artefato]));
  const selos = new Map(github.artefatos(SELO).map((artefato) => [artefato.workflow_run?.id, artefato]));
  for (const rodada of rodadas.sort((a, b) => b.run_number - a.run_number)) {
    const temCerca = cercas.get(rodada.id);
    if (!temCerca) {
      if (selos.has(rodada.id) || github.abriu(rodada.id)) throw new Error('Falta evidência da janela mais recente');
      continue;
    }
    if (temCerca.expired) throw new Error('Cerca independente expirada');
    const cercaBuffer = await github.baixarCerca(rodada.id);
    const cerca = verificarCerca(cercaBuffer, chave, rodada.id);
    const temSelo = selos.get(rodada.id);
    if (temSelo?.expired) throw new Error('Selo independente expirado');
    const seloBuffer = temSelo && await github.baixarSelo(rodada.id);
    if (seloBuffer) verificarSelo(seloBuffer, cercaBuffer, chave, rodada.id);
    return { cerca, cercaBuffer, seloBuffer, abriu: github.abriu(rodada.id) };
  }
  if (total !== rodadas.length) throw new Error('Histórico de execução insuficiente para inicializar o diário');
  return null;
}

function planejarJanela(estado, cobertura, rodada) {
  const anterior = estado?.rodada ?? null;
  if (rodada === anterior || rodada === cobertura?.cerca.rodada) throw new Error('Abra uma nova execução do workflow');
  if (!cobertura) {
    if (estado) throw new Error('A cerca da origem não está disponível');
    return { anterior, aplicar: true };
  }
  if (anterior !== cobertura.cerca.rodada) {
    if (cobertura.abriu || cobertura.seloBuffer || cobertura.cerca.anterior !== anterior) {
      throw new Error('Origem diverge da cerca publicada');
    }
    return { anterior, aplicar: false };
  }
  if (cobertura.seloBuffer && estado.aberta) throw new Error('Origem foi revertida após a publicação do selo');
  return { anterior, aplicar: Boolean(cobertura.seloBuffer) };
}

async function escrever(arquivo, payload, chave) {
  await fs.writeFile(arquivo, criptografarPayloadBackup(payload, chave).buffer, { flag: 'wx', mode: 0o600 });
}

async function executarOperacaoDiario({ acao, arquivo, arquivoCerca, chave, rodada, github, noBanco }) {
  if (!/^[0-9]{1,20}$/.test(rodada ?? '') || process.env.GITHUB_RUN_ATTEMPT !== '1') {
    throw new Error('Use a primeira tentativa de uma nova execução do workflow');
  }
  if (acao === 'planejar') {
    const cobertura = await obterCobertura(github, chave);
    const { rows: [estado] } = await noBanco((trx) => trx.raw('SELECT * FROM retencao_fase3.estado_diario()'));
    const dados = planejarJanela(estado, cobertura, rodada);
    await escrever(arquivo, { formato: FORMATO, tipo: 'cerca', rodada, ...dados }, chave);
    if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `aplicar=${dados.aplicar}\n`);
    return;
  }

  const cercaBuffer = arquivoCerca ? await fs.readFile(arquivoCerca) : await github.baixarCerca(rodada);
  const cerca = verificarCerca(cercaBuffer, chave, rodada);
  if (acao === 'abrir') {
    if (hash(await fs.readFile(arquivo)) !== hash(cercaBuffer)) throw new Error('Upload da cerca divergente');
    await noBanco((trx) => trx.raw('SELECT retencao_fase3.abrir_diario(?, ?, ?)', [
      rodada, cerca.anterior, cerca.aplicar,
    ]));
    return;
  }
  const dados = await noBanco(async (trx) => {
    await trx.raw('SELECT retencao_fase3.fechar_diario(?)', [rodada]);
    const { rows: [{ diario }] } = await trx.raw('SELECT retencao_fase3.exportar_diario() AS diario');
    return diario;
  });
  await escrever(arquivo, {
    ...dados, formato: FORMATO, tipo: 'selado', rodada, cercaHash: hash(cercaBuffer), total: dados.descartes.length,
  }, chave);
}

async function validarArquivoParaRestauracao(github, arquivoBuffer, chave) {
  const cobertura = await obterCobertura(github, chave);
  if (!cobertura?.seloBuffer || hash(arquivoBuffer) !== hash(cobertura.seloBuffer)) {
    throw new Error('Use o diário selado mais recente, sem janela de descarte pendente');
  }
  return verificarSelo(arquivoBuffer, cobertura.cercaBuffer, chave, cobertura.cerca.rodada);
}

module.exports = {
  clienteGitHub, executarOperacaoDiario, obterCobertura, planejarJanela, validarArquivoParaRestauracao,
};
