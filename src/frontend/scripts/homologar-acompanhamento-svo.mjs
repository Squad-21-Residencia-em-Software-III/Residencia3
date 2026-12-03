import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [backend, dist, evidencias] = process.argv.slice(2).map((pasta) => resolve(pasta));
const { POSTGRES_HOST, POSTGRES_DB, POSTGRES_APP_USER, DB_ROLE, NODE_ENV } = process.env;
if (!backend || !dist || !evidencias || POSTGRES_HOST !== '127.0.0.1' || POSTGRES_DB !== 'frotas_teste' ||
    !POSTGRES_APP_USER || DB_ROLE !== 'app' || NODE_ENV !== 'test' || process.env.SVO_BROWSER_DESCARTAVEL !== '1') {
  throw new Error('Informe backend compilado, dist e pasta de evidências. Use PostgreSQL descartável local, role app e SVO_BROWSER_DESCARTAVEL=1.');
}

const carregar = createRequire(join(backend, 'package.json'));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const axe = createRequire(join(dist, '..', 'package.json'))('axe-core');
const { app } = carregar('./dist/app.js');
const { db } = carregar('./dist/config/database.js');
const { env } = carregar('./dist/config/env.js');
const { acompanhamentoExternoSvoService } = carregar('./dist/services/acompanhamentoExternoSvoService.js');
const { carregarRecursosOperacionais } = carregar('./dist/config/recursosOperacionais.js');
const flags = { PORTAL_SVO_ATIVO: 'true', ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true' };
env.recursosOperacionais = carregarRecursosOperacionais(flags);
const consultarPublico = acompanhamentoExternoSvoService.consultarAcompanhamentoPublico;
let relogioConsulta;
acompanhamentoExternoSvoService.consultarAcompanhamentoPublico = function (protocolo, credencial, opcoes) {
  return consultarPublico.call(this, protocolo, credencial, relogioConsulta ? { ...opcoes, agora: relogioConsulta } : opcoes);
};
const knex = carregar('knex');
const admin = knex({
  client: 'pg',
  connection: {
    host: POSTGRES_HOST, database: POSTGRES_DB, port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
    password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
  },
});

const consulta = '/api/solicitacoes-svo/externas/acompanhamento';
const cadastro = '/api/solicitacoes-svo/externas';
const observadas = [];
const corposConsultaObservados = [];
const linhasLogObservadas = [];
const registros = [];
const auditoriasAxe = [];
let inventarioPrivacidade;
const consultarDepoisDe = new Map();
const pendentes = new Set();
const consoleLogOriginal = console.log;
const consoleErrorOriginal = console.error;
for (const [tipo, original] of [['stdout', consoleLogOriginal], ['stderr', consoleErrorOriginal]]) {
  console[tipo === 'stdout' ? 'log' : 'error'] = (...args) => {
    const linha = args.length === 1 && typeof args[0] === 'string' ? args[0] : null;
    try {
      const registro = linha && JSON.parse(linha);
      if (registro && typeof registro === 'object' && registro.requestId && registro.timestamp) {
        linhasLogObservadas.push({ tipo, linha });
        return;
      }
    } catch { /* Preserve logs that are not structured application records. */ }
    original(...args);
  };
}
const tipos = new Map(Object.entries({
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
}));
const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const { pathname } = url;
  if (pathname.startsWith('/api/')) {
    const item = {
      caminho: pathname, metodo: req.method, queryKeys: [...url.searchParams.keys()],
      authorization: !!req.headers.authorization, cookie: !!req.headers.cookie,
    };
    observadas.push(item);
    res.on('finish', () => {
      item.status = res.statusCode;
      item.headersResposta = {
        cacheControl: res.getHeader('cache-control') ?? null,
        pragma: res.getHeader('pragma') ?? null,
        expires: res.getHeader('expires') ?? null,
        contentType: res.getHeader('content-type') ?? null,
        setCookie: res.hasHeader('set-cookie'),
      };
    });
    const espera = consultarDepoisDe.get(pathname);
    consultarDepoisDe.delete(pathname);
    if (espera) await espera;
    return app(req, res);
  }
  const arquivo = tipos.has(extname(pathname)) ? resolve(dist, '.' + pathname) : join(dist, 'index.html');
  if (!arquivo.startsWith(dist + sep)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { 'Content-Type': tipos.get(extname(arquivo)) });
    res.end(await readFile(arquivo));
  } catch { res.destroy(); }
});

function pausarConsulta() {
  const bloqueio = Promise.withResolvers();
  consultarDepoisDe.set(consulta, bloqueio.promise);
  pendentes.add(bloqueio.resolve);
  return () => {
    pendentes.delete(bloqueio.resolve);
    bloqueio.resolve();
  };
}

const nonce = () => randomBytes(4).toString('hex');
const senha = randomBytes(24).toString('hex');
let origem;
async function auditarAxe(pagina, estado) {
  if (!(await pagina.evaluate(() => Boolean(window.axe)))) await pagina.addScriptTag({ content: axe.source });
  const resultado = await pagina.evaluate(async () => window.axe.run(document.querySelector('main') ?? document.body));
  const resumir = ({ id, impact, help, nodes }) => ({
    id, impact, help,
    alvos: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  });
  auditoriasAxe.push({
    estado,
    aprovadas: resultado.passes.length,
    incompletas: resultado.incomplete.map(resumir),
    violacoes: resultado.violations.map(resumir),
    diagnosticoCores: await pagina.evaluate(() => {
      const resumo = (elemento) => {
        const estilo = getComputedStyle(elemento);
        return {
          rotulo: elemento.getAttribute('aria-label') ?? elemento.innerText?.trim().replace(/\s+/g, ' ').slice(0, 80) ?? '',
          classes: String(elemento.className),
          cor: estilo.color,
          fundo: estilo.backgroundColor,
          borda: estilo.borderColor,
          opacidade: estilo.opacity,
          foco: elemento === document.activeElement,
          hover: elemento.matches(':hover'),
          desabilitado: 'disabled' in elemento ? elemento.disabled : undefined,
        };
      };
      const botoes = [...document.querySelectorAll('button')].filter((item) =>
        item.matches(':hover') || [...item.classList].some((nome) => nome.includes('primary-hover') || nome.includes('border-danger')));
      return {
        contraste: document.documentElement.dataset.contraste,
        paleta: document.documentElement.dataset.paleta,
        botoes: botoes.map(resumo),
        perigos: [...document.querySelectorAll('.border-danger')].map(resumo),
      };
    }),
  });
}
async function api(caminho, { metodo = 'POST', corpo, token, headers } = {}, status = 200) {
  const opcoes = {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Origin: origem, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  };
  let resposta = await fetch(origem + caminho, opcoes);
  if (resposta.status === 429 && status !== 429) {
    const aguardarSegundos = Math.max(1, Number(resposta.headers.get('retry-after')) || 1);
    registros.push(`HTTP 429 respeitado: espera Retry-After=${aguardarSegundos}s antes de repetir ${metodo} ${caminho}.`);
    await delay(aguardarSegundos * 1000 + 100);
    resposta = await fetch(origem + caminho, opcoes);
  }
  assert.equal(resposta.status, status, `${metodo} ${caminho}`);
  return resposta.status === 204 ? null : resposta.json();
}

async function conta(perfil) {
  const email = `${nonce()}@testes.invalid`;
  const [usuario] = await admin('usuarios').insert({
    nome: `Conta sintética ${perfil}`, email, senha: await carregar('bcryptjs').hash(senha, 4), perfil, ativo: true,
    tipo_usuario: perfil === 'MOTORISTA_SVO' ? 'MOTORISTA' : perfil,
  }).returning('id');
  if (perfil === 'GESTOR_SVO') {
    const unidade = await admin('unidades').where({ nome: 'SVO' }).first('id');
    await admin('gestores_unidades').insert({ unidade_id: unidade.id, usuario_id: usuario.id });
  }
  const { token } = await api('/api/auth/login', { corpo: { email, senha } });
  return { ...usuario, token, email };
}

const nomePrivado = 'Nome sintético reservado à triagem';
const justificativaInterna = 'Justificativa interna sintética';
async function criar() {
  const corpo = {
    tipo_solicitante: 'PESSOA_FISICA', nome_solicitante: nomePrivado, telefone_solicitante: '(79) 99999-0000',
    email_solicitante: 'qa@example.invalid', cpf_solicitante: '529.982.247-25', nome_falecido: 'Pessoa sintética',
    local_ocorrencia: 'Rua de teste', numero_imovel: '10', descricao_ocorrencia: 'Ocorrência sintética.',
    data_hora_ocorrencia: new Date(Date.now() - 60_000).toISOString(), ciencia_aviso_privacidade: true,
    versao_aviso_privacidade: '2026-11-v1',
  };
  const headers = { 'Idempotency-Key': `tentativa-${nonce()}${nonce()}`, 'X-Prova-Tentativa': randomBytes(32).toString('hex') };
  const comprovante = await api(cadastro, { corpo, headers }, 201);
  const solicitacao = await admin('solicitacoes_svo').where({ protocolo: comprovante.protocolo }).first('id');
  assert.ok(solicitacao);
  return { ...comprovante, ...solicitacao };
}

let browser;
try {
  await mkdir(evidencias, { recursive: true });
  const papel = await db.raw('SELECT current_user');
  assert.equal(papel.rows[0].current_user, POSTGRES_APP_USER);
  await new Promise((ok, falha) => servidor.once('error', falha).listen(0, '127.0.0.1', ok));
  origem = `http://127.0.0.1:${servidor.address().port}`;
  env.corsOrigens.push(origem);
  const gestor = await conta('GESTOR_SVO');
  const condutor = await conta('MOTORISTA_SVO');
  const integrante = await conta('INTEGRANTE_SVO');
  const atendimento = await criar();
  const recusada = await criar();
  const cancelada = await criar();
  const fluxo = (id, acao, corpo, status = 200) => api(`/api/solicitacoes-svo/${id}/${acao}`, {
    metodo: 'PATCH', token: gestor.token, corpo,
  }, status);
  const confirmar = async (id) => {
    await fluxo(id, 'confirmar', undefined, 201);
    return admin('ordens_svo').where({ solicitacao_id: id }).first('id');
  };

  browser = await chromium.launch({ channel: process.env.SVO_CHROMIUM_CHANNEL || 'chrome' });
  const context = await browser.newContext({ viewport: { width: 320, height: 800 }, isMobile: true, hasTouch: true });
  const pagina = await context.newPage();
  await pagina.goto(origem + '/acompanhar');
  const titulo = pagina.getByRole('heading', { name: 'Acompanhar solicitação' });
  await titulo.waitFor();
  await auditarAxe(pagina, 'acompanhamento inicial');
  const protocolo = pagina.getByLabel('Protocolo', { exact: true });
  const segredo = pagina.getByLabel('Segredo', { exact: true });
  const botao = pagina.getByRole('button', { name: 'Consultar', exact: true });
  const respostaConsulta = () => pagina.waitForResponse((resposta) => new URL(resposta.url()).pathname === consulta);
  async function preencher(dados, credencial = dados.credencial) {
    await protocolo.fill(dados.protocolo);
    await segredo.fill(credencial);
  }
  async function consultar(dados, status, credencial) {
    await preencher(dados, credencial);
    let resposta;
    for (let tentativa = 0; tentativa < 3; tentativa++) {
      const retorno = respostaConsulta();
      await segredo.press('Enter');
      resposta = await retorno;
      if (resposta.status() !== 429 || status === 429 || tentativa === 2) break;
      const aguardarSegundos = Math.max(1, Number(resposta.headers()['retry-after']) || 1);
      registros.push(`HTTP 429 respeitado: espera Retry-After=${aguardarSegundos}s antes de repetir consulta pública.`);
      await pagina.waitForFunction(() => [...document.querySelectorAll('button')].some((botao) =>
        botao.textContent?.trim() === 'Consultar' && !botao.disabled), undefined,
      { timeout: Math.max(30_000, aguardarSegundos * 1000 + 10_000) });
    }
    assert.equal(resposta.status(), status);
    assert.match(resposta.headers()['cache-control'], /no-store/);
    const dto = await resposta.json();
    corposConsultaObservados.push({ status: resposta.status(), campos: Object.keys(dto).sort() });
    return dto;
  }
  async function validarEstado(dados, estado, rotulo, atualizar = false) {
    let dto;
    if (atualizar) {
      const retorno = respostaConsulta();
      await pagina.getByRole('button', { name: 'Atualizar', exact: true }).press('Enter');
      const resposta = await retorno;
      assert.equal(resposta.status(), 200);
      dto = await resposta.json();
    } else {
      dto = await consultar(dados, 200);
    }
    assert.equal(dto.status, estado);
    await pagina.getByText(rotulo, { exact: true }).waitFor();
    await pagina.getByText(dto.mensagem_publica, { exact: true }).waitFor();
    await auditarAxe(pagina, `acompanhamento ${estado}`);
    const publico = await pagina.locator('main').innerText();
    for (const reservado of [nomePrivado, justificativaInterna, dados.credencial, 'Veículo sintético']) {
      assert.ok(!publico.includes(reservado) && !JSON.stringify(dto).includes(reservado));
    }
    assert.ok(await pagina.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    registros.push(estado);
    return dto;
  }

  await botao.press('Enter');
  await pagina.getByText('Informe o protocolo e o segredo para consultar.').waitFor();
  assert.ok(await protocolo.evaluate((campo) => campo === document.activeElement && campo.getAttribute('aria-invalid') === 'true'));
  assert.ok(await protocolo.getAttribute('aria-describedby'));
  await pagina.screenshot({ path: join(evidencias, 'acompanhamento-erros-320.png'), fullPage: true });
  await auditarAxe(pagina, 'erros de consulta pública');
  await pagina.keyboard.press('Tab');
  assert.ok(await segredo.evaluate((campo) => campo === document.activeElement));
  await validarEstado(atendimento, 'RECEBIDA', 'Recebida');
  for (const [rotulo, acao] of [
    ['hover primário do formulário público', pagina.getByRole('button', { name: 'Consultar', exact: true })],
    ['hover da ação destrutiva pública', pagina.getByRole('button', { name: 'Pedir cancelamento', exact: true })],
  ]) {
    await acao.hover();
    await pagina.waitForTimeout(250);
    const cores = await acao.evaluate((elemento) => {
      const css = getComputedStyle(elemento);
      const canais = (cor) => cor.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
      const luminancia = (cor) => {
        const [r, g, b] = canais(cor).map((canal) => {
          const srgb = canal / 255;
          return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const frente = luminancia(css.color);
      const fundo = luminancia(css.backgroundColor);
      return {
        foreground: css.color,
        background: css.backgroundColor,
        contraste: ((Math.max(frente, fundo) + 0.05) / (Math.min(frente, fundo) + 0.05)).toFixed(2),
        border: css.borderColor,
        hover: elemento.matches(':hover'),
        classes: String(elemento.className),
      };
    });
    assert.equal(cores.hover, true, `${rotulo}: o Chromium não manteve o estado :hover`);
    await auditarAxe(pagina, rotulo);
    const auditoria = auditoriasAxe.at(-1);
    assert.deepEqual(auditoria.violacoes, [], `${rotulo}: axe-core encontrou violações`);
    auditoria.coresDoControleHovered = cores;
    registros.push(`${rotulo}: axe sem violações; cores computadas ${JSON.stringify(cores)}.`);
  }
  await fluxo(atendimento.id, 'iniciar-analise');
  await validarEstado(atendimento, 'EM_ANALISE', 'Em análise', true);
  const ordem = await confirmar(atendimento.id);
  await validarEstado(atendimento, 'CONFIRMADA', 'Confirmada', true);

  const chave = nonce();
  const [veiculo] = await admin('veiculos').insert({
    placa: 'T' + chave, modelo: 'Veículo sintético', tipo_frota: 'SVO', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL',
  }).returning('id');
  const [motorista] = await admin('motoristas').insert({
    usuario_id: condutor.id, numero_cnh: chave, categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL',
  }).returning('id');
  const [equipe] = await admin('equipes_svo').insert({ nome_equipe: `Equipe sintética ${chave}` }).returning('id');
  await admin('equipes_svo_integrantes').insert({ equipe_id: equipe.id, usuario_id: integrante.id, vinculado_em: new Date() });
  await api('/api/viagens', { token: gestor.token, corpo: {
    tipo_operacao: 'SVO', solicitacao_id: atendimento.id, veiculo_id: veiculo.id, motorista_id: motorista.id,
    equipe_id: equipe.id, integrantes_ids: [integrante.id], inicio_previsto: new Date(Date.now() + 60_000).toISOString(),
    fim_previsto: new Date(Date.now() + 3_600_000).toISOString(),
  } });
  await validarEstado(atendimento, 'CONFIRMADA', 'Confirmada', true);
  await admin('ordens_svo').where({ id: ordem.id }).update({ inicio_previsto: new Date(Date.now() - 60_000) });
  const executar = (acao, corpo) => api(`/api/viagens/${acao}`, { metodo: 'PATCH', token: condutor.token, corpo });
  await executar(`${ordem.id}/iniciar`, { tipo_operacao: 'SVO', km_inicial: 10 });
  await validarEstado(atendimento, 'EM_ANDAMENTO', 'Em andamento', true);
  await executar(`ordens-svo/${ordem.id}/chegar-local`);
  await executar(`${ordem.id}/finalizar`, { tipo_operacao: 'SVO', km_final: 20 });
  const encerrada = await validarEstado(atendimento, 'CONCLUIDA', 'Concluída', true);
  assert.equal(Date.parse(encerrada.consulta_disponivel_ate) - Date.parse(encerrada.encerrada_em), 30 * 86_400_000);
  await pagina.getByText(/Consulta disponível até/).waitFor();

  await fluxo(recusada.id, 'recusar', { motivo_recusa: justificativaInterna, motivo_recusa_publico: 'Atendimento não acolhido após análise.' });
  await validarEstado(recusada, 'NAO_ACOLHIDA', 'Não acolhida');
  const ordemCancelada = await confirmar(cancelada.id);
  await api(`/api/viagens/${ordemCancelada.id}/cancelar`, {
    metodo: 'PATCH', token: gestor.token, corpo: { tipo_operacao: 'SVO', cancelar_solicitacao: true },
  });
  await validarEstado(cancelada, 'CANCELADA', 'Cancelada');
  await pagina.screenshot({ path: join(evidencias, 'acompanhamento-320.png'), fullPage: true, mask: [protocolo, segredo] });

  const errada = randomBytes(32).toString('base64url');
  const uniforme = await consultar(atendimento, 401, errada);
  assert.deepEqual(await consultar(atendimento, 401, cancelada.credencial), uniforme);
  assert.deepEqual(await consultar({ protocolo: 'SVO-20261128-ABCDEFGHJKLM' }, 401, errada), uniforme);
  assert.deepEqual(await api(consulta, { corpo: { protocolo: atendimento.protocolo } }, 401), uniforme);
  const credenciais = () => admin('solicitacoes_svo_credenciais_externas');
  await credenciais().where({ solicitacao_id: cancelada.id }).update({
    revogada_em: admin.fn.now(), revogada_motivo: 'Revogação sintética', atualizado_em: admin.fn.now(),
  });
  assert.deepEqual(await consultar(cancelada, 401), uniforme);
  const limite = Date.parse(encerrada.consulta_disponivel_ate);
  relogioConsulta = new Date(limite - 1);
  assert.equal((await consultar(atendimento, 200)).status, 'CONCLUIDA');
  relogioConsulta = new Date(limite);
  assert.deepEqual(await consultar(atendimento, 401), uniforme);
  relogioConsulta = undefined;
  registros.push('401 uniforme: protocolo isolado, inexistente, credencial incorreta, cruzada, revogada e expirada');
  registros.push('consulta válida 1 ms antes da expiração e negada no limite de 30 dias, com relógio injetado no serviço real');

  const editar = pausarConsulta();
  await preencher(recusada);
  const qtd = observadas.length;
  await segredo.press('Enter');
  await pagina.getByRole('status').filter({ hasText: 'Consultando solicitação…' }).waitFor({ state: 'attached' });
  await segredo.press('Enter');
  await delay(150);
  assert.equal(observadas.length, qtd + 1);
  await preencher(cancelada);
  await consultar(cancelada, 401);
  editar();
  await pagina.getByText(/Confira o protocolo e o segredo/).waitFor();
  assert.equal(await pagina.getByText('Não acolhida', { exact: true }).count(), 0);
  registros.push('carregamento, duplo envio e troca de dados com consulta pendente');

  const liberar = pausarConsulta();
  await pagina.clock.install();
  await preencher(recusada);
  await segredo.press('Enter');
  await pagina.clock.fastForward(20_001);
  await pagina.getByText('A consulta demorou demais. Tente novamente.').waitFor();
  liberar();
  await context.setOffline(true);
  await pagina.getByText(/Você está sem conexão/).waitFor();
  assert.ok(await botao.isDisabled());
  await context.setOffline(false);
  await consultar(recusada, 200);
  registros.push('timeout, offline e reconexão');

  inventarioPrivacidade = await pagina.evaluate(async (reservado) => {
    let credencialEncontrada = false;
    const verificar = (valor) => {
      if (String(valor).includes(reservado)) credencialEncontrada = true;
    };
    verificar(location.href + JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
    const nomesCaches = [];
    let entradasCache = 0;
    let respostasApiEmCache = 0;
    for (const nome of await caches.keys()) {
      const cache = await caches.open(nome);
      const pedidos = await cache.keys();
      entradasCache += pedidos.length;
      for (const pedido of pedidos) {
        verificar(pedido.url);
        if (new URL(pedido.url).pathname.startsWith('/api/')) respostasApiEmCache += 1;
        verificar(await (await cache.match(pedido)).text());
      }
      nomesCaches.push(nome);
    }
    const bancos = [];
    for (const { name } of await indexedDB.databases()) {
      const banco = await new Promise((ok, erro) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => ok(req.result);
        req.onerror = () => erro(req.error);
      });
      const nomes = Array.from(banco.objectStoreNames);
      const dados = await Promise.all(nomes.map((store) => new Promise((ok, erro) => {
        const req = banco.transaction(store).objectStore(store).getAll();
        req.onsuccess = () => ok(req.result);
        req.onerror = () => erro(req.error);
      })));
      verificar(JSON.stringify(dados));
      bancos.push({ nome: name, stores: nomes.length });
      banco.close();
    }
    const registrations = await navigator.serviceWorker.getRegistrations();
    return {
      rota: location.pathname,
      chavesQuery: [...new URL(location.href).searchParams.keys()],
      chavesLocalStorage: Object.keys(localStorage).sort(),
      chavesSessionStorage: Object.keys(sessionStorage).sort(),
      indexedDB: bancos,
      pwa: {
        registrations: registrations.length,
        controllerActive: Boolean(navigator.serviceWorker.controller),
        scriptPaths: registrations.map(({ active }) => active ? new URL(active.scriptURL).pathname : null),
        cacheNames: nomesCaches,
        cachedEntries: entradasCache,
        cachedApiResponses: respostasApiEmCache,
      },
      credencialEncontrada,
    };
  }, recusada.credencial);
  assert.equal(inventarioPrivacidade.credencialEncontrada, false);
  assert.equal(observadas.filter((item) => item.caminho === '/api/auth/refresh').length, 0);
  assert.ok(observadas.filter((item) => item.caminho === consulta).every((item) => !item.authorization && !item.cookie));
  registros.push('consulta anônima sem refresh, Authorization, cookies ou credencial persistida');

  env.recursosOperacionais = carregarRecursosOperacionais({ PORTAL_SVO_ATIVO: 'true' });
  await consultar(recusada, 404);
  await pagina.getByText('O acompanhamento público está desativado no momento.').waitFor();
  registros.push('flag backend desativada');
  env.recursosOperacionais = carregarRecursosOperacionais(flags);

  const entrarNoSistema = async (paginaInterna, usuario) => {
    await paginaInterna.goto(origem + '/login');
    await paginaInterna.getByLabel('E-mail').fill(usuario.email);
    await paginaInterna.getByLabel('Senha', { exact: true }).fill(senha);
    await paginaInterna.getByRole('button', { name: 'Entrar', exact: true }).press('Enter');
    await paginaInterna.waitForURL('**/inicio');
  };
  const interna = await context.newPage();
  await interna.setViewportSize({ width: 1100, height: 800 });
  await entrarNoSistema(interna, gestor);
  assert.ok((await context.cookies()).some((cookie) => cookie.httpOnly && cookie.name === 'refreshToken'));
  const antesDeAbrirAcompanhamento = observadas.length;
  await pagina.goto(origem + '/acompanhar');
  await consultar(recusada, 200);
  const chamadasComSessao = observadas.slice(antesDeAbrirAcompanhamento);
  assert.ok(chamadasComSessao.every((item) => item.caminho !== '/api/auth/refresh'));
  assert.ok(chamadasComSessao.some((item) => item.caminho === consulta && !item.authorization && !item.cookie));
  await pagina.evaluate(() => {
    history.pushState({}, '', '/inicio');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await pagina.waitForURL('**/inicio');
  const prazoSessao = Date.now() + 8000;
  while (!observadas.slice(antesDeAbrirAcompanhamento).some((item) => item.caminho === '/api/auth/refresh' && item.status === 200)) {
    assert.ok(Date.now() < prazoSessao, 'A sessão não foi restaurada na rota interna');
    await delay(40);
  }
  await pagina.getByRole('main').waitFor();
  assert.ok(observadas.slice(antesDeAbrirAcompanhamento).some((item) => item.authorization));
  await context.clearCookies({ name: 'refreshToken' });
  await pagina.reload();
  await pagina.waitForURL('**/login');
  registros.push('login real, abertura direta da rota pública sem enviar sessão, restauração na protegida e redirecionamento quando o cookie falta');

  await pagina.setViewportSize({ width: 1200, height: 850 });
  await entrarNoSistema(pagina, gestor);
  await interna.goto(origem + '/inicio');
  await interna.getByRole('main').waitFor();
  await context.setOffline(true);
  await pagina.getByRole('button', { name: 'Sair da conta' }).press('Enter');
  await Promise.all([pagina.waitForURL('**/login'), interna.waitForURL('**/login')]);
  const chaveLogout = 'fsph.auth.logout-pendente';
  assert.match(await pagina.evaluate((chave) => localStorage.getItem(chave), chaveLogout) ?? '', /^g_[\w-]{1,80}$/);
  const reconciliacao = pagina.waitForResponse((resposta) => resposta.url().endsWith('/api/auth/logout') && resposta.ok());
  await context.setOffline(false);
  await reconciliacao;
  await pagina.waitForFunction((chave) => localStorage.getItem(chave) === null, chaveLogout);
  assert.ok((await context.cookies()).every((cookie) => cookie.name !== 'refreshToken'));
  await entrarNoSistema(pagina, condutor);
  const novaConta = interna.waitForResponse((resposta) => resposta.url().endsWith('/api/auth/refresh') && resposta.ok());
  await interna.goto(origem + '/inicio');
  assert.equal((await (await novaConta).json()).usuario.id, condutor.id);
  await interna.getByRole('main').waitFor();
  registros.push('logout pendente offline, sincronização de abas, reconciliação após reconexão e troca de conta');

  const perfilZoom = await mkdtemp(join(tmpdir(), 'fsph-zoom-'));
  let contextoZoom;
  try {
    contextoZoom = await chromium.launchPersistentContext(perfilZoom, {
        channel: process.env.SVO_CHROMIUM_CHANNEL || 'chrome', viewport: null, args: ['--window-size=656,1000'],
    });
    const ampliada = contextoZoom.pages()[0];
    await ampliada.goto(origem + '/acompanhar');
    const escalaInicial = await ampliada.evaluate(() => devicePixelRatio);
    const ajustes = await contextoZoom.newPage();
    await ajustes.goto('chrome://settings/appearance');
    const zoom = ajustes.locator('select').filter({ has: ajustes.locator('option').filter({ hasText: /^\s*200%\s*$/ }) });
    const opcao = zoom.locator('option').filter({ hasText: /^\s*200%\s*$/ });
    await zoom.selectOption(await opcao.getAttribute('value'));
    await ampliada.waitForFunction((escala) => devicePixelRatio === escala * 2, escalaInicial);
    await ampliada.getByLabel('Protocolo').fill(recusada.protocolo);
    await ampliada.getByLabel('Segredo', { exact: true }).fill(recusada.credencial);
    let respostaZoom;
    for (let tentativa = 0; tentativa < 3; tentativa++) {
      const retornoZoom = ampliada.waitForResponse((resposta) => new URL(resposta.url()).pathname === consulta);
      await ampliada.getByRole('button', { name: 'Consultar', exact: true }).press('Enter');
      respostaZoom = await retornoZoom;
      if (respostaZoom.status() !== 429 || tentativa === 2) break;
      const aguardarSegundos = Math.max(1, Number(respostaZoom.headers()['retry-after']) || 1);
      registros.push(`HTTP 429 respeitado na tela em zoom: espera Retry-After=${aguardarSegundos}s.`);
      await ampliada.waitForFunction(() => [...document.querySelectorAll('button')].some((botao) =>
        botao.textContent?.trim() === 'Consultar' && !botao.disabled), undefined,
      { timeout: Math.max(30_000, aguardarSegundos * 1000 + 10_000) });
    }
    assert.equal(respostaZoom.status(), 200, 'Consulta em zoom nativo deve aguardar e respeitar limite público');
    await ampliada.getByText('Não acolhida', { exact: true }).waitFor();
    const reflowZoom = await ampliada.evaluate(() => {
      const elementos = [...document.querySelectorAll('header nav a, header nav button, main h1, main p, main label, main button, main input')];
      return {
        viewportCss: { width: innerWidth, height: innerHeight },
        devicePixelRatio,
        scrollWidth: document.documentElement.scrollWidth,
        cortes: elementos.flatMap((elemento) => {
          const rect = elemento.getBoundingClientRect();
          const textoSemQuebra = elemento.scrollWidth > elemento.clientWidth + 1;
          return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1 || textoSemQuebra)
            ? [{ tag: elemento.tagName, texto: (elemento.innerText || elemento.getAttribute('aria-label') || '').trim().slice(0, 48),
                esquerda: Math.round(rect.left), direita: Math.round(rect.right), larguraConteudo: elemento.clientWidth,
                larguraRolavel: elemento.scrollWidth }]
            : [];
        }),
      };
    });
    assert.ok(Math.abs(reflowZoom.viewportCss.width - 320) <= 2,
      `O zoom nativo deve produzir viewport efetivo de 320 CSS px; medido ${reflowZoom.viewportCss.width}px`);
    assert.ok(reflowZoom.scrollWidth <= reflowZoom.viewportCss.width,
      `A tela ampliada excedeu a largura: ${JSON.stringify(reflowZoom)}`);
    assert.deepEqual(reflowZoom.cortes, [], `Conteúdo foi cortado no reflow 320 CSS px: ${JSON.stringify(reflowZoom.cortes)}`);
    await auditarAxe(ampliada, 'acompanhamento com zoom nativo 200%');
    await ampliada.screenshot({ path: join(evidencias, 'acompanhamento-zoom-200.png'), fullPage: true,
      mask: [ampliada.getByLabel('Protocolo'), ampliada.getByLabel('Segredo', { exact: true })] });
    registros.push(`zoom nativo de 200% do Chrome, consulta por teclado, viewport efetivo 320 CSS px sem conteúdo cortado (${JSON.stringify(reflowZoom.viewportCss)})`);
  } finally {
    await contextoZoom?.close();
    await rm(perfilZoom, { recursive: true, force: true, maxRetries: 3 });
  }

  let acimaDaCota = false;
  for (let i = 0; i < 16; i++) {
    const resposta = await fetch(origem + consulta, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolo: recusada.protocolo, credencial: errada }),
    });
    await resposta.text();
    if (resposta.status === 429) {
      acimaDaCota = true;
      break;
    }
    assert.equal(resposta.status, 401);
  }
  assert.ok(acimaDaCota);
  await pagina.goto(origem + '/acompanhar');
  await preencher(recusada);
  const retorno429 = respostaConsulta();
  await segredo.press('Enter');
  const resposta429 = await retorno429;
  assert.equal(resposta429.status(), 429);
  assert.ok(Number(resposta429.headers()['retry-after']) > 0);
  await pagina.getByRole('button', { name: /Aguarde \d+s/ }).waitFor();
  registros.push('429 real, Retry-After e espera anunciada na interface');

  const marcadoresPrivados = [
    atendimento.protocolo, atendimento.credencial, recusada.protocolo, recusada.credencial,
    cancelada.protocolo, cancelada.credencial, nomePrivado, justificativaInterna, senha,
  ].filter(Boolean);
  const logsSanitizados = linhasLogObservadas.map(({ tipo, linha }) => {
    const registro = JSON.parse(linha);
    return {
      tipo, nivel: registro.level, campos: Object.keys(registro).sort(), metodo: registro.method,
      rota: registro.route, status: registro.statusCode, contemMarcadorPrivado: marcadoresPrivados.some((valor) => linha.includes(valor)),
    };
  });
  assert.ok(logsSanitizados.every((registro) => !registro.contemMarcadorPrivado), 'Log local contém marcador sintético reservado');

  await writeFile(join(evidencias, 'acompanhamento.json'), JSON.stringify({
    browser: browser.version(), larguraCss: 320, role: papel.rows[0].current_user,
    cenarios: registros,
    requisicoes: observadas,
    respostasConsultaPublica: corposConsultaObservados,
    armazenamentoPwa: inventarioPrivacidade,
    logsObservados: {
      total: logsSanitizados.length,
      formas: [...new Set(logsSanitizados.map(({ campos }) => campos.join(',')))],
      semMarcadoresSinteticosReservados: true,
    },
    axePortalReal: auditoriasAxe,
  }, null, 2));
  console.log(registros.join('\n'));
} finally {
  for (const liberar of pendentes) liberar();
  await browser?.close();
  servidor.close();
  servidor.closeAllConnections();
  await Promise.all([db.destroy(), admin.destroy()]);
  console.log = consoleLogOriginal;
  console.error = consoleErrorOriginal;
}
