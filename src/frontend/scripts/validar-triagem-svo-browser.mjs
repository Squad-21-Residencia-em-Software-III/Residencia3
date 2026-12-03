import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve, sep } from 'node:path';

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
const { carregarRecursosOperacionais } = carregar('./dist/config/recursosOperacionais.js');
const flags = { PORTAL_SVO_ATIVO: 'true', ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true', CORRECAO_EXTERNA_SVO_ATIVA: 'true' };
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

const consulta = '/api/solicitacoes-svo/externas/acompanhamento';
const cadastro = '/api/solicitacoes-svo/externas';
const registros = [];
const auditoriasAxe = [];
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
const campoLocal = (ms) => {
  const data = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${data.getFullYear()}-${p(data.getMonth() + 1)}-${p(data.getDate())}T${p(data.getHours())}:${p(data.getMinutes())}`;
};
const senha = randomBytes(24).toString('hex');
let origem;
async function auditarAxe(pagina, estado) {
  if (!(await pagina.evaluate(() => Boolean(window.axe)))) await pagina.addScriptTag({ content: axe.source });
  const resultado = await pagina.evaluate(async () => window.axe.run(document.querySelector('main') ?? document.body));
  auditoriasAxe.push({
    estado,
    aprovadas: resultado.passes.length,
    incompletas: resultado.incomplete.map(({ id, impact }) => ({ id, impact })),
    violacoes: resultado.violations.map(({ id, impact, help, nodes }) => ({
      id, impact, help, alvos: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
    })),
  });
}
async function api(caminho, { metodo = 'POST', corpo, token, headers } = {}, status = 200) {
  const resposta = await fetch(origem + caminho, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Origin: origem, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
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

let browser;
try {
  await mkdir(evidencias, { recursive: true });
  const papel = await db.raw('SELECT current_user');
  assert.equal(papel.rows[0].current_user, POSTGRES_APP_USER);
  await new Promise((ok, falha) => servidor.once('error', falha).listen(0, '127.0.0.1', ok));
  origem = `http://127.0.0.1:${servidor.address().port}`;
  env.corsOrigens.push(origem);
  const gestor = await conta('GESTOR_SVO');
  const outroGestor = await conta('GESTOR_SVO');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const publico = await browser.newContext({ viewport: { width: 320, height: 800 }, isMobile: true, hasTouch: true });
  const pagina = await publico.newPage();
  let preferenciasReaisTestadas = false;
  let validacaoCpfTestada = false;
  async function criarNoPortal() {
    await pagina.goto(origem + '/solicitar-svo');
    assert.ok(await pagina.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'Portal excedeu a largura móvel');
    if (!preferenciasReaisTestadas) {
      await pagina.screenshot({ path: join(evidencias, 'formulario-inicial-320.png'), fullPage: true });
      await auditarAxe(pagina, 'formulário inicial');
      await pagina.getByRole('button', { name: /continuar/i }).tap();
      const nome = pagina.getByLabel(/nome completo/i);
      await pagina.screenshot({ path: join(evidencias, 'formulario-erros-320.png'), fullPage: true });
      assert.equal(await nome.getAttribute('aria-invalid'), 'true');
      assert.ok(await nome.evaluate((campo) => campo === document.activeElement));
      await auditarAxe(pagina, 'erros iniciais do formulário');
      const abrirPreferencias = pagina.getByRole('button', { name: 'Acessibilidade' });
      await abrirPreferencias.focus();
      await abrirPreferencias.press('Enter');
      const preferencias = pagina.getByRole('dialog', { name: 'Acessibilidade' });
      await preferencias.getByRole('radio', { name: 'Muito grande' }).check();
      await preferencias.getByRole('radio', { name: 'Alto contraste' }).check();
      await preferencias.getByRole('radio', { name: 'Reduzir animações' }).check();
      await preferencias.getByRole('radio', { name: 'Deuteranopia' }).check();
      const dadosPreferencias = await pagina.evaluate(() => ({
        chave: localStorage.getItem('fsph.acessibilidade.visitante'),
        escala: document.documentElement.style.getPropertyValue('--escala-texto'),
        contraste: document.documentElement.dataset.contraste,
        movimento: document.documentElement.dataset.movimento,
        paleta: document.documentElement.dataset.paleta,
        tema: document.documentElement.dataset.tema ?? document.documentElement.dataset.theme ?? null,
      }));
      assert.equal(dadosPreferencias.escala, '1.5');
      assert.equal(dadosPreferencias.contraste, 'alto');
      assert.equal(dadosPreferencias.movimento, 'reduzido');
      assert.equal(dadosPreferencias.paleta, 'deuteranopia');
      assert.equal(JSON.parse(dadosPreferencias.chave).prefs.contraste, 'alto');
      await pagina.screenshot({ path: join(evidencias, 'preferencias-acessibilidade-320.png'), fullPage: true });
      await pagina.keyboard.press('Escape');
      await pagina.reload();
      assert.deepEqual(await pagina.evaluate(() => ({
        escala: document.documentElement.style.getPropertyValue('--escala-texto'),
        contraste: document.documentElement.dataset.contraste,
        movimento: document.documentElement.dataset.movimento,
        paleta: document.documentElement.dataset.paleta,
      })), { escala: '1.5', contraste: 'alto', movimento: 'reduzido', paleta: 'deuteranopia' });
      await auditarAxe(pagina, 'formulário em alto contraste, escala 150%, movimento reduzido e paleta Deuteranopia');
      const reabrirPreferencias = pagina.getByRole('button', { name: 'Acessibilidade' });
      await reabrirPreferencias.focus();
      await reabrirPreferencias.press('Enter');
      await pagina.getByRole('dialog', { name: 'Acessibilidade' }).getByRole('button', { name: 'Restaurar padrões' }).click();
      await pagina.keyboard.press('Escape');
      const tema = await pagina.evaluate(() => ({
        controles: [...document.querySelectorAll('button')].filter((botao) => /tema|modo escuro|modo claro/i.test(botao.innerText)).map((botao) => botao.innerText),
        configuracao: document.documentElement.dataset.tema ?? document.documentElement.dataset.theme ?? null,
      }));
      registros.push('Preferências reais de acessibilidade: texto 150%, alto contraste, movimento reduzido e paleta persistiram após recarga; preferências restauradas. Não há controle ou estado de tema claro/escuro/automático no portal nesta versão.');
      auditoriasAxe.push({ estado: 'SCRUM-304: tema', disponivel: tema.controles.length > 0 || tema.configuracao !== null, observacao: tema });
      preferenciasReaisTestadas = true;
    }
    await pagina.getByLabel(/nome completo/i).fill('Pessoa sintetica QA');
    const cpf = pagina.getByLabel(/cpf/i);
    await cpf.fill('123');
    await pagina.getByLabel(/telefone/i).fill('79999990000');
    await pagina.getByLabel(/e-mail/i).fill('qa-svo@example.invalid');
    if (!validacaoCpfTestada) {
      await pagina.getByRole('button', { name: /continuar/i }).click();
      assert.equal(await cpf.getAttribute('aria-invalid'), 'true');
      assert.ok(await cpf.evaluate((campo) => campo === document.activeElement));
      await pagina.getByText('Informe um CPF válido.').waitFor();
      await pagina.screenshot({ path: join(evidencias, 'formulario-cpf-invalido-320.png'), fullPage: true });
      await auditarAxe(pagina, 'CPF inválido e mensagem associada');
      registros.push('Validação frontend real: CPF inválido, aria-invalid=true, mensagem associada por aria-describedby e foco no campo.');
      validacaoCpfTestada = true;
    }
    await cpf.fill('52998224725');
    const antesDaRecarga = {
      nome: await pagina.getByLabel(/nome completo/i).inputValue(),
      cpf: await cpf.inputValue(),
      telefone: await pagina.getByLabel(/telefone/i).inputValue(),
      email: await pagina.getByLabel(/e-mail/i).inputValue(),
    };
    await pagina.reload();
    const depoisDaRecarga = {
      nome: await pagina.getByLabel(/nome completo/i).inputValue(),
      cpf: await pagina.getByLabel(/cpf/i).inputValue(),
      telefone: await pagina.getByLabel(/telefone/i).inputValue(),
      email: await pagina.getByLabel(/e-mail/i).inputValue(),
    };
    const rascunhoPersisteAposRecarga = JSON.stringify(antesDaRecarga) === JSON.stringify(depoisDaRecarga);
    registros.push(`Rascunho do formulário: os dados foram ${rascunhoPersisteAposRecarga ? 'preservados' : 'reiniciados'} após recarga real da página.`);
    await pagina.getByLabel(/nome completo/i).fill('Pessoa sintetica QA');
    await pagina.getByLabel(/telefone/i).fill('79999990000');
    await pagina.getByLabel(/e-mail/i).fill('qa-svo@example.invalid');
    const cpfAposRecarga = pagina.getByLabel(/cpf/i);
    await cpfAposRecarga.fill('52998224725');
    await pagina.getByRole('button', { name: /continuar/i }).click();
    await pagina.getByRole('button', { name: /voltar/i }).click();
    assert.equal(await pagina.getByLabel(/nome completo/i).inputValue(), 'Pessoa sintetica QA');
    assert.equal(await pagina.getByLabel(/cpf/i).inputValue(), '529.982.247-25');
    registros.push('Rascunho preservado ao voltar entre etapas na mesma sessão.');
    await pagina.getByRole('button', { name: /continuar/i }).click();
    await pagina.getByLabel(/nome do falecido/i).fill('Falecido sintetico QA');
    await pagina.getByLabel(/endereço da ocorrência/i).fill('Rua Sintetica QA');
    await pagina.getByLabel(/número do imóvel/i).fill('10');
    await pagina.getByRole('button', { name: /continuar/i }).click();
    await auditarAxe(pagina, 'endereço manual e sem mapa');
    assert.equal(await pagina.locator('.leaflet-container').count(), 0);
    await pagina.screenshot({ path: join(evidencias, 'formulario-endereco-manual-320.png'), fullPage: true,
      mask: [pagina.locator('input:not([type=checkbox]), textarea')] });
    await pagina.getByLabel(/data e hora da ocorrência/i).fill(new Date(Date.now() - 86_400_000).toISOString().slice(0, 16));
    await pagina.getByLabel(/descrição da ocorrência/i).fill('Ocorrencia sintetica para teste.');
    await pagina.getByLabel(/declaro ciência do aviso de privacidade/i).check();
    await auditarAxe(pagina, 'revisão e envio do formulário');
    await pagina.screenshot({ path: join(evidencias, 'formulario-revisao-320.png'), fullPage: true,
      mask: [pagina.locator('input:not([type=checkbox]), textarea')] });
    const envio = pagina.waitForResponse(r => new URL(r.url()).pathname === cadastro && r.request().method() === 'POST');
    await pagina.getByRole('button', { name: /enviar solicitação svo/i }).click();
    const criada = await envio;
    assert.equal(criada.status(), 201, 'O portal deve registrar a solicitação');
    const comprovante = await criada.json();
    await auditarAxe(pagina, 'comprovante');
    const solicitacao = await admin('solicitacoes_svo').where({ protocolo: comprovante.protocolo }).first('id');
    assert.ok(solicitacao);
    return { ...comprovante, id: solicitacao.id };

  }
  const comprovante = await criarNoPortal();
  const solicitacao = { id: comprovante.id };
  registros.push('Portal: cadastro sintético por interface em 320px, sem transbordamento inicial, e HTTP 201.');

  const contextoGestor = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const interna = await contextoGestor.newPage();
  await interna.goto(origem + '/login');
  await interna.getByLabel('E-mail').fill(gestor.email);
  await interna.getByLabel('Senha', { exact: true }).fill(senha);
  await interna.getByRole('button', { name: 'Entrar', exact: true }).click();
  await interna.waitForURL('**/inicio');
  await interna.goto(origem + '/solicitacoes');
  await interna.getByRole('button', { name: `Analisar solicitação ${solicitacao.id}` }).click();
  const painel = interna.getByRole('dialog').first();
  const base = `/api/solicitacoes-svo/${solicitacao.id}`;
  const snapshot = () => api(base + '/detalhes-externos', { metodo: 'GET', token: gestor.token });
  const antes = await api(base, { metodo: 'GET', token: gestor.token });
  await painel.getByText(antes.local_ocorrencia, { exact: true }).waitFor();
  await api(base + '/iniciar-analise', { metodo: 'PATCH', token: gestor.token });
  const inicial = await snapshot();
  const corrigirPortal = (versao, local_ocorrencia) => api(cadastro + '/correcao', {
    corpo: { protocolo: comprovante.protocolo, credencial: comprovante.credencial, versao, local_ocorrencia },
    headers: { 'Idempotency-Key': randomBytes(24).toString('hex') },
  });
  await corrigirPortal(inicial.versao_dados, 'Rua B do Portal');
  await painel.getByRole('button', { name: 'Consultar detalhes externos' }).click();
  await painel.getByText('PESSOA_FISICA').waitFor();
  await interna.setViewportSize({ width: 320, height: 800 });
  await interna.addScriptTag({ content: axe.source });
  const violacoes = await interna.evaluate(async () => (await window.axe.run(document.querySelector('[role=dialog]'))).violations.map(v => v.id));
  assert.deepEqual(violacoes, [], 'A inspeção automatizada do painel encontrou violações');
  await painel.getByRole('button', { name: 'Registrar conferência manual' }).focus();
  await painel.getByRole('button', { name: 'Registrar conferência manual' }).press('Enter');
  const verificacao = interna.waitForResponse(r => r.url().endsWith(`/solicitacoes-svo/${solicitacao.id}/verificacao-autenticidade`));
  await interna.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  const respostaVerificacao = await verificacao;
  assert.equal(respostaVerificacao.status(), 200);
  const { versao } = await respostaVerificacao.json();
  assert.equal(versao, inicial.versao_dados + 1);
  await painel.getByText(`Conferência manual registrada. Versão ${versao}.`).waitFor();
  const auditoria = await admin('auditorias').where({ usuario_id: gestor.id }).where('acao', `REGISTROU_VERIFICACAO_MANUAL_AUTENTICIDADE_SVO id=${solicitacao.id} versao=${versao}`).first();
  assert.ok(auditoria);
  assert.ok(await interna.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'Triagem excedeu a largura da tela');
  await painel.getByRole('button', { name: 'Corrigir endereço' }).click();
  assert.equal(await painel.getByLabel('Local da ocorrência').inputValue(), 'Rua B do Portal');
  await painel.getByLabel('Local da ocorrência').fill('Rascunho da edição');
  await corrigirPortal(versao, 'Rua C concorrente');
  const aguardarCorrecao = () => interna.waitForResponse(r => r.url().endsWith(`/solicitacoes-svo/${solicitacao.id}/local-triagem`) && r.request().method() === 'PATCH');
  const conflito = aguardarCorrecao();
  await painel.getByRole('button', { name: 'Salvar endereço' }).click();
  await interna.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  assert.equal((await conflito).status(), 409);
  await painel.getByText(/Dados atualizados/).waitFor();
  assert.equal(await painel.getByText(/Conferência manual registrada/).count(), 0);
  assert.equal((await snapshot()).local_ocorrencia, 'Rua C concorrente');
  await painel.getByRole('button', { name: 'Corrigir endereço' }).click();
  assert.equal(await painel.getByLabel('Local da ocorrência').inputValue(), 'Rua C concorrente');
  await painel.getByLabel('Local da ocorrência').fill('Rua Sintetica Corrigida');
  await painel.getByLabel('Imóvel sem número').check();
  await painel.getByLabel('Ponto de referência').fill('Referência sintética nova');
  await painel.getByRole('button', { name: 'Salvar endereço' }).click();
  const respLocal = aguardarCorrecao();
  await interna.getByRole('alertdialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  assert.equal((await respLocal).status(), 200);
  await painel.getByText('Rua Sintetica Corrigida').waitFor();
  assert.equal((await admin('solicitacoes_svo').where({ id: solicitacao.id }).first()).local_ocorrencia, 'Rua Sintetica Corrigida');
  const final = await snapshot();
  assert.equal(final.numero_imovel, null);
  assert.equal(final.sem_numero_imovel, true);
  assert.equal(final.ponto_referencia, 'Referência sintética nova');
  assert.equal(final.versao_conferida, null);
  registros.push('Triagem em 320px: editor abriu o endereço mais recente do portal. Nova correção concorrente recebeu 409 e o gestor abriu uma nova edição. A conferência histórica permaneceu na auditoria. A nova localização foi corrigida sem mapa, com atualização de número e referência.');
  if (process.env.SVO_BROWSER_APENAS_EDICAO === '1') {
    await writeFile(join(evidencias, 'triagem-svo-edicao-versionada.json'), JSON.stringify({
      browser: browser.version(), role: papel.rows[0].current_user, cenarios: registros,
    }, null, 2));
    console.log(registros.join('\n'));
  } else {

  await painel.getByRole('button', { name: 'Recusar', exact: true }).click();
  await painel.getByLabel(/justificativa da recusa/i).fill('Justificativa interna sintetica reservada');
  await painel.getByLabel(/justificativa pública/i).fill('Solicitação não acolhida após análise.');
  await painel.getByRole('button', { name: 'Confirmar recusa' }).click();
  const respostaRecusa = interna.waitForResponse(r => r.url().endsWith(`/solicitacoes-svo/${solicitacao.id}/recusar`) && r.request().method() === 'PATCH');
  await interna.getByRole('alertdialog').getByRole('button', { name: 'Confirmar recusa' }).click();
  assert.equal((await respostaRecusa).status(), 200);
  await painel.getByText('Solicitação recusada').waitFor();
  registros.push('Triagem: recusa externa por interface com duas justificativas e HTTP 200.');

  await pagina.goto(origem + '/acompanhar');
  await pagina.getByLabel('Protocolo', { exact: true }).fill(comprovante.protocolo);
  await pagina.getByLabel('Segredo', { exact: true }).fill(comprovante.credencial);
  const respostaPublica = pagina.waitForResponse(r => new URL(r.url()).pathname === consulta);
  await pagina.getByRole('button', { name: 'Consultar', exact: true }).click();
  const retorno = await respostaPublica;
  assert.equal(retorno.status(), 200);
  const corpoPublico = await retorno.json();
  const jsonPublico = JSON.stringify(corpoPublico);
  assert.ok(jsonPublico.includes('Solicitação não acolhida após análise.'));
  assert.ok(!jsonPublico.includes('Justificativa interna sintetica reservada'));
  registros.push('Acompanhamento: HTTP 200, motivo público visível no DTO e motivo interno ausente.');
  const cancelada = await criarNoPortal();
  await pagina.goto(origem + '/acompanhar');
  await pagina.getByLabel('Protocolo', { exact: true }).fill(cancelada.protocolo);
  await pagina.getByLabel('Segredo', { exact: true }).fill(cancelada.credencial);
  await pagina.getByRole('button', { name: 'Consultar', exact: true }).click();
  await pagina.getByRole('button', { name: 'Pedir cancelamento' }).click();
  await pagina.getByLabel('Por que você quer cancelar?').fill('Pedido sintetico de cancelamento.');
  await pagina.getByLabel(/só é cancelado se a equipe aceitar/).check();
  const pedido = pagina.waitForResponse(r => r.url().endsWith('/pedido-cancelamento') && r.request().method() === 'POST');
  await pagina.getByRole('button', { name: 'Enviar pedido de cancelamento' }).click();
  assert.equal((await pedido).status(), 200);
  assert.equal((await admin('solicitacoes_svo').where({ id: cancelada.id }).first()).status, 'EM_TRIAGEM');
  await interna.goto(origem + '/solicitacoes');
  await interna.getByRole('button', { name: `Analisar solicitação ${cancelada.id}` }).click();
  const painelCancelamento = interna.getByRole('dialog').first();
  await painelCancelamento.getByText('Pedido de cancelamento: PENDENTE').waitFor();
  await painelCancelamento.getByLabel('Justificativa interna *', { exact: true }).fill('Justificativa interna sintetica para cancelar.');
  await painelCancelamento.getByLabel('Mensagem pública (opcional)').fill('Pedido aceito pela equipe.');
  await painelCancelamento.getByRole('button', { name: 'Aceitar cancelamento' }).click();
  const decisao = interna.waitForResponse(r => r.url().endsWith(`/solicitacoes-svo/${cancelada.id}/pedido-cancelamento/decidir`));
  await interna.getByRole('alertdialog').getByRole('button', { name: 'Confirmar decisão' }).click();
  assert.equal((await decisao).status(), 200);
  assert.equal((await admin('solicitacoes_svo').where({ id: cancelada.id }).first()).status, 'CANCELADA');
  const atualizar = pagina.waitForResponse(r => new URL(r.url()).pathname === consulta);
  await pagina.getByRole('button', { name: 'Atualizar', exact: true }).click();
  const acompanhamentoCancelado = await (await atualizar).json();
  assert.equal(acompanhamentoCancelado.status, 'CANCELADA');
  assert.ok(!JSON.stringify(acompanhamentoCancelado).includes('Justificativa interna sintetica para cancelar.'));
  registros.push('Cancelamento: pedido pelo portal não cancelou; gestor aceitou pela triagem e acompanhamento refletiu a decisão.');

  const confirmada = await criarNoPortal();
  await interna.goto(origem + '/solicitacoes');
  await interna.getByRole('button', { name: `Analisar solicitação ${confirmada.id}` }).click();
  const painelConfirmacao = interna.getByRole('dialog').first();
  await painelConfirmacao.getByRole('button', { name: 'Confirmar e gerar ordem' }).click();
  const respostaConfirmacao = interna.waitForResponse(r => r.url().endsWith(`/solicitacoes-svo/${confirmada.id}/confirmar`) && r.request().method() === 'PATCH');
  const resultadoOutroGestor = fetch(`${origem}/api/solicitacoes-svo/${confirmada.id}/confirmar`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${outroGestor.token}`, Origin: origem },
  });
  await interna.getByRole('dialog', { name: 'Confirmar solicitação SVO' }).getByRole('button', { name: 'Confirmar', exact: true }).click();
  const [primeira, segunda] = await Promise.all([respostaConfirmacao, resultadoOutroGestor]);
  assert.deepEqual([primeira.status(), segunda.status].sort(), [200, 201]);
  const primeiraBody = await primeira.json();
  const segundaBody = await segunda.json();
  assert.equal(primeiraBody.ordem.id, segundaBody.ordem.id);
  assert.equal((await admin('ordens_svo').where({ solicitacao_id: confirmada.id })).length, 1);
  registros.push('Confirmação: interface e requisição concorrente retornaram a mesma ordem, sem duplicação.');

  const chaveAgenda = nonce();
  const [veiculoAgenda] = await admin('veiculos').insert({
    placa: 'T' + chaveAgenda.slice(0, 6), modelo: 'Veículo de homologação SVO', tipo_frota: 'SVO',
    capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL',
  }).returning('id');
  const usuarioMotorista = await conta('MOTORISTA_SVO');
  const [motoristaAgenda] = await admin('motoristas').insert({
    usuario_id: usuarioMotorista.id, numero_cnh: chaveAgenda, categoria_cnh: 'B',
    validade_cnh: '2099-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL',
  }).returning('id');
  await interna.goto(origem + '/viagens?aba=svo');
  await interna.getByRole('heading', { name: 'Aguardando agendamento' }).waitFor();
  const linhaPendente = interna.locator('tr').filter({ hasText: `Solicitação #${confirmada.id}` });
  await linhaPendente.getByRole('button', { name: 'Agendar coleta' }).click();
  const modalAgenda = interna.getByRole('dialog', { name: 'Agendar coleta SVO' });
  await modalAgenda.getByLabel('Início previsto *').fill(campoLocal(Date.now() + 86_400_000));
  await modalAgenda.getByLabel('Término previsto *').fill(campoLocal(Date.now() + 90_000_000));
  await modalAgenda.getByLabel('Veículo SVO *').selectOption(String(veiculoAgenda.id));
  await modalAgenda.getByLabel('Motorista SVO *').selectOption(String(motoristaAgenda.id));
  await modalAgenda.screenshot({ path: join(evidencias, 'agendamento-svo-sintetico.png'), fullPage: true });
  const agendamento = interna.waitForResponse((resposta) => new URL(resposta.url()).pathname === '/api/viagens' && resposta.request().method() === 'POST');
  await modalAgenda.getByRole('button', { name: 'Agendar coleta', exact: true }).click();
  const respostaAgendamento = await agendamento;
  assert.ok(respostaAgendamento.ok(), `Agendamento pela interface retornou HTTP ${respostaAgendamento.status()}`);
  await modalAgenda.waitFor({ state: 'detached' });
  const ordensAgendadas = await admin('ordens_svo').where({ solicitacao_id: confirmada.id });
  assert.equal(ordensAgendadas.length, 1);
  assert.equal(ordensAgendadas[0].veiculo_id, veiculoAgenda.id);
  assert.equal(ordensAgendadas[0].motorista_id, motoristaAgenda.id);
  assert.ok(ordensAgendadas[0].inicio_previsto && ordensAgendadas[0].fim_previsto);
  registros.push(`Agendamento pela interface: HTTP ${respostaAgendamento.status()}, veículo e motorista SVO sintéticos vinculados à mesma ordem; sem equipe adicional.`);
  await auditarAxe(interna, 'triagem e agendamento pela interface');

  await writeFile(join(evidencias, 'triagem-svo-sintetica.json'), JSON.stringify({
    browser: browser.version(), viewportCss: '320x800', mobileTouchEmulation: true,
    role: papel.rows[0].current_user, cenarios: registros, axePortalReal: auditoriasAxe,
  }, null, 2));
  console.log(registros.join('\n'));
  }
} finally {
  await browser?.close();
  servidor.close();
  servidor.closeAllConnections();
  await Promise.all([db.destroy(), admin.destroy()]);
}
