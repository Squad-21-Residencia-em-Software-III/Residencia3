import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve, sep } from 'node:path';

const [distArg, evidenciasArg] = process.argv.slice(2);
const dist = resolve(distArg || 'dist');
const evidencias = resolve(evidenciasArg || '../../docs/qa/scrum-273/evidencias');
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const mime = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.webmanifest', 'application/manifest+json'],
]);
const servidor = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  const arquivo = mime.has(extname(pathname)) ? resolve(dist, '.' + pathname) : join(dist, 'index.html');
  if (!arquivo.startsWith(dist + sep)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { 'Content-Type': mime.get(extname(arquivo)) || 'application/octet-stream' });
    res.end(await readFile(arquivo));
  } catch { res.writeHead(404).end(); }
});

let navegador;
let origem;
const chamadasBusca = [];
try {
  await mkdir(evidencias, { recursive: true });
  await new Promise((ok, fail) => servidor.once('error', fail).listen(0, '127.0.0.1', ok));
  origem = `http://127.0.0.1:${servidor.address().port}`;
  navegador = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-webgl', '--disable-webgl2'] });
  const contexto = await navegador.newContext({
    viewport: { width: 320, height: 800 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  });
  const pagina = await contexto.newPage();
  await pagina.route('**/api/portal-svo/mapas/buscar*', async (rota) => {
    chamadasBusca.push({ metodo: rota.request().method(), caminho: new URL(rota.request().url()).pathname, statusSimulado: 503 });
    await rota.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ erro: 'Serviço de busca indisponível', codigo: 'BUSCA_INDISPONIVEL' }) });
  });
  await pagina.goto(origem + '/solicitar-svo');
  await pagina.getByLabel(/nome completo/i).fill('Pessoa sintética QA');
  await pagina.getByLabel(/cpf/i).fill('52998224725');
  await pagina.getByLabel(/telefone/i).fill('79999990000');
  await pagina.getByLabel(/e-mail/i).fill('qa-svo@example.invalid');
  await pagina.getByRole('button', { name: /continuar/i }).click();
  await pagina.getByLabel(/nome do falecido/i).fill('Falecido sintético QA');
  const endereco = pagina.getByLabel(/endereço da ocorrência/i);
  await endereco.waitFor({ state: 'visible' });
  await pagina.getByText('Mapa indisponível no momento').waitFor({ timeout: 10000 });
  await pagina.getByRole('button', { name: /informar coordenadas manualmente/i }).waitFor({ state: 'visible' });
  await endereco.fill('49015-110');
  await pagina.getByRole('status').filter({ hasText: 'Serviço de busca temporariamente indisponível' }).waitFor({ timeout: 10000 });
  assert.equal(chamadasBusca.length, 1, 'A busca por CEP deve chegar ao endpoint público interceptado');
  await endereco.fill('Rua sintética de contingência, 10, Aracaju');
  assert.equal(await endereco.inputValue(), 'Rua sintética de contingência, 10, Aracaju');
  await pagina.screenshot({ path: join(evidencias, 'mapa-degradacao-sem-webgl-320.png'), fullPage: true });
  const resultado = {
    navegador: await navegador.version(),
    viewportCSS: { width: 320, height: 800 },
    modo: 'emulação móvel com toque; não representa aparelho físico',
    flagsBuild: { portalSvo: true, mapasSvo: true },
    webglDesativado: true,
    fallbackMapa: 'Mapa indisponível no momento; campos de coordenadas apresentados automaticamente',
    buscaCEP: chamadasBusca[0],
    mensagemBusca: 'Serviço de busca temporariamente indisponível. Continue informando manualmente.',
    enderecoManualEditavel: true,
    valorSinteticoRetido: await endereco.inputValue(),
    cadastroEnviado: false,
  };
  await writeFile(join(evidencias, 'mapa-degradacao.json'), JSON.stringify(resultado, null, 2) + '\n');
  console.log(JSON.stringify(resultado));
  await contexto.close();
} finally {
  await navegador?.close();
  await new Promise((ok) => servidor.close(ok));
}
