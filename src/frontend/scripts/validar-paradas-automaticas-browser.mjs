import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';

const [backend, dist, evidencias] = process.argv.slice(2).map((pasta) => resolve(pasta));
const { POSTGRES_HOST, POSTGRES_DB, POSTGRES_APP_USER, DB_ROLE, NODE_ENV } = process.env;
if (!backend || !dist || !evidencias || POSTGRES_HOST !== '127.0.0.1' || POSTGRES_DB !== 'frotas_teste' ||
    !POSTGRES_APP_USER || DB_ROLE !== 'app' || NODE_ENV !== 'test' || process.env.PARADAS_BROWSER_DESCARTAVEL !== '1') {
  throw new Error('Informe backend compilado, dist e pasta de evidências. Use PostgreSQL descartável local, role app e SVO_BROWSER_DESCARTAVEL=1.');
}

const carregar = createRequire(join(backend, 'package.json'));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { app } = carregar('./dist/app.js');
const { db } = carregar('./dist/config/database.js');
const { env } = carregar('./dist/config/env.js');
const { carregarRecursosOperacionais } = carregar('./dist/config/recursosOperacionais.js');
const flags = { MULTIPLAS_PARADAS_ATIVAS: 'true', CAPTURA_PERIODICA_GPS_ATIVA: 'true', CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true', PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true' };
env.recursosOperacionais = carregarRecursosOperacionais(flags);
const knex = carregar('knex');
const admin = knex({
  client: 'pg',
  connection: {
    host: POSTGRES_HOST, database: POSTGRES_DB, port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
    password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
  },
});

const tipos = new Map(Object.entries({
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
}));
const servidor = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  if (pathname.startsWith('/api/')) {
    return app(req, res);
  }
  const arquivo = tipos.has(extname(pathname)) ? resolve(dist, '.' + pathname) : join(dist, 'index.html');
  if (!arquivo.startsWith(dist + sep)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { 'Content-Type': tipos.get(extname(arquivo)) });
    res.end(await readFile(arquivo));
  } catch { res.destroy(); }
});

const nonce = () => randomBytes(4).toString('hex');
const senha = randomBytes(24).toString('hex');
let origem;
async function usuario(perfil) {
  const email = `${nonce()}@testes.invalid`;
  const tipo_usuario = perfil === 'MOTORISTA_FROTA' ? 'MOTORISTA' : perfil;
  const [row] = await admin('usuarios').insert({ nome: `Conta sintetica ${perfil}`, email,
    senha: await carregar('bcryptjs').hash(senha, 4), perfil, ativo: true, tipo_usuario }).returning('*');
  return { ...row, email };
}
async function fixture() {
  const gestor = await usuario('GESTOR_FROTA');
  const motoristaUser = await usuario('MOTORISTA_FROTA');
  const unidade = await db('unidades').where({ tipo: 'ADMINISTRATIVA' }).first('id');
  const [veiculo] = await db('veiculos').insert({ placa: `P${nonce().slice(0, 6).toUpperCase()}`, modelo: 'Veiculo sintetico',
    tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, km_atual: 1000, status: 'EM_USO' }).returning('*');
  const [motorista] = await db('motoristas').insert({ usuario_id: motoristaUser.id,
    numero_cnh: `8${Math.floor(Math.random() * 1e10).toString().padStart(10, '0')}`.slice(0, 11), categoria_cnh: 'B',
    validade_cnh: '2035-12-31', tipo_motorista: 'FROTA', status: 'EM_VIAGEM' }).returning('*');
  const [sol] = await db('solicitacoes_viagem').insert({ solicitante_id: gestor.id, unidade_id: unidade.id, origem: 'Sede',
    origem_lat: -10.9095, origem_lng: -37.0748, destino: 'LACEN', destino_lat: -10.93, destino_lng: -37.06,
    finalidade: 'Teste sintetico', data_saida_desejada: new Date(Date.now() - 600_000),
    data_chegada_desejada: new Date(Date.now() + 3_600_000), status: 'AGENDADA' }).returning('*');
  const parada = await db.transaction(async (trx) => {
    const [registro] = await trx('solicitacoes_viagem_paradas').insert({ solicitacao_id: sol.id, ordem: 1,
      endereco: 'Parada sintetica', latitude: -10.915, longitude: -37.07 }).returning('*');
    await trx('solicitacoes_viagem_paradas').insert({ solicitacao_id: sol.id, ordem: 2,
      endereco: 'Parada manual sintetica', latitude: -10.915, longitude: -37.07 });
    await trx('solicitacoes_viagem_roteiro_versoes').insert({ solicitacao_id: sol.id, versao: 1, justificativa: 'Roteiro sintetico',
      autor_id: gestor.id, retornar_origem: false, origem: 'Sede', origem_lat: -10.9095, origem_lng: -37.0748,
      destino: 'LACEN', destino_lat: -10.93, destino_lng: -37.06 });
    return registro;
  });
  const [agendada] = await db('viagens_frota').insert({ solicitacao_id: sol.id, veiculo_id: veiculo.id,
    motorista_id: motorista.id, status: 'AGENDADA', versao_roteiro_aprovada: 1 }).returning('*');
  const [viagem] = await db('viagens_frota').where({ id: agendada.id }).update({ status: 'EM_ANDAMENTO', km_inicial: 1000,
    data_hora_efetiva_saida: new Date(Date.now() - 480_000), versao_roteiro_inicio: 1 }).returning('*');
  return { motoristaUser, viagem, parada };
}
let browser, geolocalizacao;
try {
  await mkdir(evidencias, { recursive: true });
  const papel = await db.raw('SELECT current_user');
  assert.equal(papel.rows[0].current_user, POSTGRES_APP_USER);
  await new Promise((ok, falha) => servidor.once('error', falha).listen(0, '127.0.0.1', ok));
  origem = `http://127.0.0.1:${servidor.address().port}`;
  env.corsOrigens.push(origem);
  assert.ok(env.recursosOperacionais.flags.confirmacaoAutomatica && env.confirmacaoAutomaticaParadas, 'Flags e parâmetros sintéticos não habilitados');
  const { motoristaUser, viagem, parada } = await fixture();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const contexto = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['geolocation'],
    geolocation: { latitude: -10.915, longitude: -37.07, accuracy: 5 } });
  const pagina = await contexto.newPage();
  if (process.env.PARADAS_BROWSER_GPS_REGULAR === '1') {
    await pagina.addInitScript(() => {
      const posicao = () => ({
        timestamp: Date.now(),
        coords: { latitude: -10.915, longitude: -37.07, accuracy: 5 },
      });
      navigator.geolocation.watchPosition = (ok) => setInterval(() => ok(posicao()), 7500);
      navigator.geolocation.clearWatch = (id) => clearInterval(id);
      navigator.geolocation.getCurrentPosition = (ok) => setTimeout(() => ok(posicao()), 0);
    });
  }
  const avaliacoes = {};
  pagina.on('response', async (r) => {
    if (!r.url().endsWith(`/paradas/${parada.id}/avaliar-permanencia`)) return;
    try {
      const resultado = await r.json();
      const chave = resultado.confirmada ? 'CONFIRMADA' : resultado.motivo ?? `HTTP_${r.status()}`;
      avaliacoes[chave] = (avaliacoes[chave] ?? 0) + 1;
    } catch { /* Resposta não JSON não constitui decisão. */ }
  });
  const solicitacao = pagina.waitForResponse(r => r.url().endsWith(`/paradas/${parada.id}/solicitar-confirmacao`) && r.request().method() === 'POST', { timeout: 90_000 });
  await pagina.goto(origem + '/login');
  await pagina.getByLabel('E-mail').fill(motoristaUser.email);
  await pagina.getByLabel('Senha', { exact: true }).fill(senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL('**/inicio');
  await pagina.getByRole('button', { name: /Cheguei na parada 1/ }).waitFor({ timeout: 30_000 });
  let deslocado = false;
  geolocalizacao = setInterval(() => {
    deslocado = !deslocado;
    void contexto.setGeolocation({ latitude: deslocado ? -10.91501 : -10.915, longitude: -37.07, accuracy: 5 });
  }, 8_000);
  await pagina.getByText(/Solicitação pendente/).waitFor({ timeout: 90_000 });
  const respostaPedido = await solicitacao;
  assert.equal(respostaPedido.status(), 201);
  assert.deepEqual(respostaPedido.request().postDataJSON(), { versaoRoteiro: 1 });
  const armazenado = await pagina.evaluate(() => JSON.stringify({ local: { ...localStorage }, sessao: { ...sessionStorage } }));
  assert.ok(!armazenado.includes('-10.915') && !armazenado.includes('-37.07'), 'Coordenadas não devem persistir no armazenamento do navegador');
  const pedido = await admin('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id, parada_id: parada.id }).whereNull('invalidado_em').first();
  assert.ok(pedido?.apresentado_em);
  const inicial = await admin('solicitacoes_viagem_paradas').where({ id: parada.id }).first();
  assert.equal(inicial.estado, 'PENDENTE');
  console.log('Solicitação apresentada; aguardando a janela de suspensão antes do prazo.');
  const prazo = new Date(pedido.apresentado_em).getTime() + 300_000;
  await esperar(Math.max(0, prazo - Date.now() - 8_000));
  let liberarEnvio;
  const suspensao = new Promise(resolve => { liberarEnvio = resolve; });
  const lotes = '**/api/percurso-gps/lotes';
  await pagina.route(lotes, async (route) => { await suspensao; await route.continue(); });
  await pagina.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await esperar(Math.max(0, prazo - Date.now() + 1_000));
  const { authorization } = await respostaPedido.request().allHeaders();
  const avaliacaoDuranteLacuna = await fetch(`${origem}/api/viagens/administrativas/${viagem.id}/paradas/${parada.id}/avaliar-permanencia`, {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(avaliacaoDuranteLacuna.status, 200);
  assert.deepEqual(await avaliacaoDuranteLacuna.json(), { confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });
  const antesDeRetomar = avaliacoes.CRITERIOS_NAO_ATENDIDOS;
  await pagina.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await esperar(3000);
  assert.equal(avaliacoes.CRITERIOS_NAO_ATENDIDOS, antesDeRetomar);
  assert.equal((await admin('solicitacoes_viagem_paradas').where({ id: parada.id }).first()).estado, 'PENDENTE');
  liberarEnvio();
  console.log('Servidor rejeitou a cadeia anterior ao prazo; retomada ficou pendente com sincronização retida.');
  await pagina.getByText('Parada confirmada pelo servidor após avaliação automática.').waitFor({ timeout: 540_000 });
  const final = await admin('solicitacoes_viagem_paradas').where({ id: parada.id }).first();
  const checkpoints = await admin('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: parada.id });
  const pedidos = await admin('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id, parada_id: parada.id });
  assert.equal(final.estado, 'REALIZADA');
  assert.equal(checkpoints.length, 1);
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].origem_decisao, 'AUTOMATICA');
  assert.ok(await admin('pontos_percurso_gps').where({ viagem_frota_id: viagem.id, tipo: 'LACUNA', lacuna_motivo: 'PWA_SUSPENSO' }).first());
  assert.ok(new Date(pedidos[0].respondido_em).getTime() - new Date(pedidos[0].apresentado_em).getTime() >= 300_000);
  const pontos = await admin('pontos_percurso_gps').where({ viagem_frota_id: viagem.id, tipo: 'PONTO' })
    .orderBy('capturado_em', 'asc').select('geracao', 'sequencia', 'capturado_em');
  let inicio = pontos.length - 1;
  while (inicio > 0 && pontos[inicio - 1].geracao === pontos[inicio].geracao &&
    pontos[inicio - 1].sequencia + 1 === pontos[inicio].sequencia &&
    new Date(pontos[inicio].capturado_em).getTime() - new Date(pontos[inicio - 1].capturado_em).getTime() <= 20_000) inicio--;
  assert.ok(new Date(pontos.at(-1).capturado_em).getTime() - new Date(pontos[inicio].capturado_em).getTime() >= 60_000);
  await pagina.getByRole('button', { name: /Cheguei na parada 2/ }).click();
  await pagina.getByText('Decisão manual', { exact: true }).waitFor();
  await pagina.reload();
  await pagina.getByText('Decisão automática', { exact: true }).waitFor();
  await pagina.getByText('Decisão manual', { exact: true }).waitFor();
  await writeFile(join(evidencias, 'reconciliacao-gps-sintetica.json'), JSON.stringify({ browser: browser.version(), role: papel.rows[0].current_user,
    geolocalizacao: 'emulada', esperaSemResposta: 'pelo menos 5 minutos reais', pontos: pontos.length, checkpoints: checkpoints.length,
    decisao: 'AUTOMATICA', resultado: 'REALIZADA', avaliacoes, lacunaSincronizada: true,
    origensAposRecarga: ['AUTOMATICA', 'MANUAL'] }, null, 2));
  console.log('Confirmação automática persistida com uma decisão e um checkpoint; GPS emulado.');
} finally {
  clearInterval(geolocalizacao);
  await browser?.close();
  servidor.close();
  servidor.closeAllConnections();
  await Promise.all([db.destroy(), admin.destroy()]);
}
