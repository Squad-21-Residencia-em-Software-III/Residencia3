import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

const [distArg, evidenciasArg] = process.argv.slice(2);
const dist = resolve(distArg || 'dist');
const evidencias = resolve(evidenciasArg || '../../docs/qa/scrum-273/evidencias');
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const tipos = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.webmanifest', 'application/manifest+json'],
]);
const servidor = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  const arquivo = tipos.has(extname(pathname)) ? resolve(dist, '.' + pathname) : join(dist, 'index.html');
  if (!arquivo.startsWith(dist + sep)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { 'Content-Type': tipos.get(extname(arquivo)) || 'application/octet-stream' });
    res.end(await readFile(arquivo));
  } catch { res.writeHead(404).end(); }
});

let browser;
let contexto;
try {
  await mkdir(evidencias, { recursive: true });
  await new Promise((ok, fail) => servidor.once('error', fail).listen(0, '127.0.0.1', ok));
  const origem = `http://127.0.0.1:${servidor.address().port}`;
  const perfil = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(tmpdir(), 'fsph-zoom-320-')));
  try {
    contexto = await chromium.launchPersistentContext(perfil, {
      channel: process.env.SVO_CHROMIUM_CHANNEL || 'chrome', viewport: null, args: ['--window-size=656,1000'],
    });
    const pagina = contexto.pages()[0];
    await pagina.goto(origem + '/solicitar-svo');
    const dprInicial = await pagina.evaluate(() => devicePixelRatio);
    const configuracoes = await contexto.newPage();
    await configuracoes.goto('chrome://settings/appearance');
    const seletorZoom = configuracoes.locator('select').filter({
      has: configuracoes.locator('option').filter({ hasText: /^\s*200%\s*$/ }),
    });
    const opcao200 = seletorZoom.locator('option').filter({ hasText: /^\s*200%\s*$/ });
    await seletorZoom.selectOption(await opcao200.getAttribute('value'));
    await pagina.waitForFunction((dpr) => devicePixelRatio === dpr * 2, dprInicial);
    const medirReflow = () => pagina.evaluate(() => {
      const seletor = 'header nav a, header nav button, main h1, main p, main label, main button, main input';
      const elementos = [...document.querySelectorAll(seletor)];
      return {
        rota: location.pathname,
        navegador: navigator.userAgent,
        viewportCSS: { width: innerWidth, height: innerHeight },
        devicePixelRatio,
        larguraDocumento: document.documentElement.scrollWidth,
        elementosCortados: elementos.flatMap((elemento) => {
          const rect = elemento.getBoundingClientRect();
          for (let ancestral = elemento; ancestral; ancestral = ancestral.parentElement) {
            const estilo = getComputedStyle(ancestral);
            if (estilo.display === 'none' || estilo.visibility === 'hidden' || Number(estilo.opacity) === 0) return [];
          }
          if (rect.width === 0 || rect.height === 0 || elemento.getAttribute('aria-hidden') === 'true') return [];
          const textoCortado = elemento.scrollWidth > elemento.clientWidth + 1;
          return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1 || textoCortado)
            ? [{ tag: elemento.tagName, texto: (elemento.innerText || elemento.getAttribute('aria-label') || '').trim().slice(0, 48),
                esquerda: Math.round(rect.left), direita: Math.round(rect.right),
                larguraConteudo: elemento.clientWidth, larguraRolavel: elemento.scrollWidth }]
            : [];
        }),
      };
    });
    const auditorias = [];
    for (const [rota, captura] of [
      ['/solicitar-svo', 'solicitacao-zoom-200-320.png'],
      ['/acompanhar', 'acompanhamento-form-zoom-200-320.png'],
    ]) {
      if (pagina.url() !== origem + rota) await pagina.goto(origem + rota);
      await pagina.getByRole('main').waitFor();
      const auditoria = await medirReflow();
      assert.ok(Math.abs(auditoria.viewportCSS.width - 320) <= 2,
        `Viewport efetivo esperado: 320 CSS px em ${rota}; medido ${auditoria.viewportCSS.width}`);
      assert.ok(auditoria.larguraDocumento <= auditoria.viewportCSS.width,
        `Documento excede o viewport efetivo em ${rota}`);
      assert.deepEqual(auditoria.elementosCortados, [],
        `Reflow cortou conteúdo em ${rota}: ${JSON.stringify(auditoria.elementosCortados)}`);
      await pagina.screenshot({ path: join(evidencias, captura), fullPage: true });
      auditorias.push(auditoria);
    }
    await (await import('node:fs/promises')).writeFile(
      join(evidencias, 'solicitacao-zoom-200-320.json'), JSON.stringify({
        canal: 'Chrome real com zoom nativo 200%, viewport efetivo 320 CSS px; páginas públicas servidas do build local, sem API ou dados de produção',
        auditorias,
        passou: true,
      }, null, 2) + '\n',
    );
    console.log(JSON.stringify({ auditorias, passou: true }));
  } finally {
    await contexto?.close();
    await rm(perfil, { recursive: true, force: true, maxRetries: 3 });
  }
} finally {
  await browser?.close();
  await new Promise((ok) => servidor.close(ok));
}
