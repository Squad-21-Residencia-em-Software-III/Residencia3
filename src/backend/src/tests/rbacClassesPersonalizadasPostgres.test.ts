import request from 'supertest';
import knex, { type Knex } from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { randomUUID } from 'node:crypto';

const habilitar = process.env.SCRUM417_POSTGRES_TESTS === '1';

function configOwner(): Knex.Config {
  const ssl = process.env.POSTGRES_SSL === 'true';
  return {
    client: 'pg',
    connection: {
      host: process.env.POSTGRES_HOST || '127.0.0.1',
      port: Number(process.env.POSTGRES_PORT || '5432'),
      user: process.env.POSTGRES_USER || 'postgres',
      password: process.env.POSTGRES_PASSWORD || 'postgres',
      database: process.env.POSTGRES_DB || 'frotas',
      ssl: ssl ? { rejectUnauthorized: false } : false,
    },
    pool: { min: 1, max: 5 },
  };
}

describe.skipIf(!habilitar)('RBAC dinâmico — cenários completos de classes personalizadas em PostgreSQL restrito (SCRUM-418/420)', () => {
  let owner: Knex;
  let dbApp: Knex;
  let app: Express;
  let auth: typeof import('../services/authService').authService;
  let senhaHash: string;
  let adminToken: string;
  let legadas: Record<string, number>;
  let unidadeSvoId: number;
  const senha = 'SenhaForte!2026';

  const api = () => request(app);

  async function criarContaLegada(perfil: string, nome = 'Conta ' + perfil) {
    const email = `${perfil.toLowerCase()}.${randomUUID().slice(0, 8)}@rbac420.invalid`;
    const tipo_usuario = perfil === 'MOTORISTA_FROTA' || perfil === 'MOTORISTA_SVO' ? 'MOTORISTA' : perfil;
    const [row] = await owner('usuarios')
      .insert({ nome, email, senha: senhaHash, perfil, tipo_usuario, ativo: true })
      .returning(['id', 'nome', 'email', 'perfil', 'perfil_acesso_id']);
    return { ...row, id: Number(row.id), perfil_acesso_id: Number(row.perfil_acesso_id) };
  }

  async function login(email: string) {
    return auth.login({ email, senha });
  }

  beforeAll(async () => {
    owner = knex(configOwner());
    const [{ senhaService }, { db }, { app: appMod }, { authService }] = await Promise.all([
      import('../services/senhaService.js'),
      import('../config/database.js'),
      import('../app.js'),
      import('../services/authService.js'),
    ]);
    dbApp = db;
    app = appMod;
    auth = authService;
    senhaHash = await senhaService.gerarHash(senha);

    const perfisRows = await owner('perfis_acesso').whereNotNull('codigo_legado').select('id', 'codigo_legado');
    legadas = Object.fromEntries(perfisRows.map((r) => [r.codigo_legado, Number(r.id)]));

    let svo = await owner('unidades').where({ nome: 'SVO' }).first('id');
    if (!svo) {
      [svo] = await owner('unidades').insert({ nome: 'SVO', tipo: 'SVO' }).returning('id');
    }
    unidadeSvoId = Number(svo.id);

    const admin = await criarContaLegada('ADMINISTRADOR', 'Admin RBAC 420');
    adminToken = (await login(admin.email)).resposta.token;
  }, 30_000);

  afterAll(async () => {
    if (dbApp) await dbApp.destroy();
    if (owner) await owner.destroy();
  });

  it('Cenário A: classe combinada ADM + SVO (com nome semelhante a Administrador) respeita unidade SVO e não concede privilégios implícitos', async () => {
    const criada = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({
        nome: 'Administrador Auxiliar Combinado ' + randomUUID().slice(0, 6),
        descricao: 'Combina consulta ADM e consulta SVO por unidade, sem escrita nem auditoria',
        concessoes: [
          { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'veiculos.consultar', operacao: 'SVO', alcance: 'UNIDADES' },
          { codigo: 'dashboard.indicadores', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'dashboard.indicadores', operacao: 'SVO', alcance: 'UNIDADES' },
          { codigo: 'solicitacoes_svo.consultar', operacao: 'SVO', alcance: 'UNIDADES' },
          { codigo: 'multas.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
        ],
      })
      .expect(201);

    const classeId = criada.body.classe.id as number;
    const email = `combinado.${randomUUID().slice(0, 8)}@rbac420.invalid`;
    // Cria diretamente via POST /api/usuarios com perfil_acesso_id (D58)
    const usuarioResp = await api()
      .post('/api/usuarios')
      .auth(adminToken, { type: 'bearer' })
      .send({ nome: 'Gestor Combinado', email, senha, perfil_acesso_id: classeId })
      .expect(201);

    expect(usuarioResp.body).toMatchObject({
      perfil: 'PERSONALIZADO',
      perfil_acesso_id: classeId,
      classe_nome: criada.body.classe.nome,
    });
    const usuarioId = usuarioResp.body.id as number;

    const sessao = await login(email);
    const token = sessao.resposta.token;

    // Contrato /api/auth/autorizacao reflete modo RBAC_DINAMICO e associação SVO pendente
    const authResp = await api().get('/api/auth/autorizacao').auth(token, { type: 'bearer' }).expect(200);
    expect(authResp.body.modo).toBe('RBAC_DINAMICO');
    expect(authResp.body.associado_svo).toBe(false);
    expect(authResp.body.classe).toMatchObject({ id: classeId, codigo_legado: null, protegida: false });

    // ADM liberado; SVO bloqueado sem associação à unidade SVO
    await api().get('/api/veiculos').auth(token, { type: 'bearer' }).expect(200);
    await api().get('/api/multas').auth(token, { type: 'bearer' }).expect(200);
    await api().get('/api/dashboard').auth(token, { type: 'bearer' }).expect(200);
    await api().get('/api/solicitacoes-svo').auth(token, { type: 'bearer' }).expect(403);

    // Nome "Administrador..." NÃO concede nenhum privilégio administrativo
    await api().get('/api/auditorias').auth(token, { type: 'bearer' }).expect(403);
    await api().get('/api/usuarios').auth(token, { type: 'bearer' }).expect(403);
    await api().get('/api/notificacoes/metricas').auth(token, { type: 'bearer' }).expect(403);
    await api().post('/api/veiculos').auth(token, { type: 'bearer' }).send({}).expect(403);

    // Associa a conta personalizada à unidade SVO via API oficial
    await api()
      .post(`/api/unidades/${unidadeSvoId}/gestores`)
      .auth(adminToken, { type: 'bearer' })
      .send({ gestor_id: usuarioId })
      .expect(201);

    // Agora SVO passa a responder 200 com a mesma conta personalizada
    const authDepois = await api().get('/api/auth/autorizacao').auth(token, { type: 'bearer' }).expect(200);
    expect(authDepois.body.associado_svo).toBe(true);
    await api().get('/api/solicitacoes-svo').auth(token, { type: 'bearer' }).expect(200);
  });

  it('Cenários B e C: classe somente leitura bloqueia mutações e classe vazia nega tudo por padrão (deny-by-default)', async () => {
    const somenteLeitura = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({
        nome: 'Somente Leitura ' + randomUUID().slice(0, 6),
        concessoes: [
          { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'manutencoes.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
        ],
      })
      .expect(201);

    const contaLeitor = await criarContaLegada('SOLICITANTE', 'Leitor Teste');
    await api()
      .patch(`/api/classes-acesso/usuarios/${contaLeitor.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: somenteLeitura.body.classe.id })
      .expect(200);

    const tokenLeitor = (await login(contaLeitor.email)).resposta.token;
    await api().get('/api/veiculos').auth(tokenLeitor, { type: 'bearer' }).expect(200);
    await api().get('/api/manutencoes').auth(tokenLeitor, { type: 'bearer' }).expect(200);
    await api().post('/api/veiculos').auth(tokenLeitor, { type: 'bearer' }).send({}).expect(403);
    await api().post('/api/manutencoes').auth(tokenLeitor, { type: 'bearer' }).send({}).expect(403);
    await api().get('/api/multas').auth(tokenLeitor, { type: 'bearer' }).expect(403);

    // Cenário C: classe vazia (zero concessões)
    const classeVazia = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({ nome: 'Classe Vazia ' + randomUUID().slice(0, 6) })
      .expect(201);

    const sessaoAntes = await login(contaLeitor.email);
    await api()
      .patch(`/api/classes-acesso/usuarios/${contaLeitor.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: classeVazia.body.classe.id })
      .expect(200);

    // D49: access token antigo rejeitado (401), refresh preserva sessaoExp e aplica classe vazia
    await api().get('/api/veiculos').auth(sessaoAntes.resposta.token, { type: 'bearer' }).expect(401);
    const renovada = await auth.renovarSessao(sessaoAntes.refreshToken);
    expect(renovada.sessaoExp).toBe(sessaoAntes.sessaoExp);
    const tokenVazio = renovada.resposta.token;

    const authVazio = await api().get('/api/auth/autorizacao').auth(tokenVazio, { type: 'bearer' }).expect(200);
    expect(authVazio.body.capacidades).toEqual([]);
    for (const rota of [
      '/api/veiculos',
      '/api/viagens',
      '/api/solicitacoes-viagem',
      '/api/solicitacoes-svo',
      '/api/usuarios',
      '/api/auditorias',
      '/api/dashboard',
    ]) {
      await api().get(rota).auth(tokenVazio, { type: 'bearer' }).expect(403);
    }
  });

  it('Cenário D: edição de classe predefinida aplica novas permissões e revoga access e refresh tokens imediatamente (D50)', async () => {
    const solicitante = await criarContaLegada('SOLICITANTE', 'Solicitante D50');
    const sessaoAntiga = await login(solicitante.email);
    await api().get('/api/veiculos').auth(sessaoAntiga.resposta.token, { type: 'bearer' }).expect(403);

    const detalhe = await api()
      .get(`/api/classes-acesso/${legadas.SOLICITANTE}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    const originais = (detalhe.body.classe.concessoes as Array<{ codigo: string; operacao: string; alcance: string }>)
      .map(({ codigo, operacao, alcance }) => ({ codigo, operacao, alcance }));

    try {
      const editada = await api()
        .patch(`/api/classes-acesso/${legadas.SOLICITANTE}`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          versaoEsperada: detalhe.body.classe.versao_permissoes,
          concessoes: [...originais, { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' }],
        })
        .expect(200);

      expect(editada.body.sessoes_revogadas).toBeGreaterThanOrEqual(1);
      // D50: access token e refresh token antigos ambos rejeitados
      await api().get('/api/veiculos').auth(sessaoAntiga.resposta.token, { type: 'bearer' }).expect(401);
      await expect(auth.renovarSessao(sessaoAntiga.refreshToken)).rejects.toMatchObject({ statusCode: 401 });

      // Novo login reflete imediatamente a nova capacidade
      const novaSessao = await login(solicitante.email);
      await api().get('/api/veiculos').auth(novaSessao.resposta.token, { type: 'bearer' }).expect(200);
    } finally {
      // Restaura classe predefinida SOLICITANTE ao estado original
      const atual = await api()
        .get(`/api/classes-acesso/${legadas.SOLICITANTE}`)
        .auth(adminToken, { type: 'bearer' })
        .expect(200);
      await api()
        .patch(`/api/classes-acesso/${legadas.SOLICITANTE}`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          versaoEsperada: atual.body.classe.versao_permissoes,
          concessoes: originais,
        })
        .expect(200);
    }
  });

  it('Cenários E e H: administração delegada cria/atribui dentro da autoridade, bloqueia escalada/subdelegação e valida ciclo de inativação/arquivamento', async () => {
    const classeDelegada = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({
        nome: 'Delegado ADM ' + randomUUID().slice(0, 6),
        concessoes: [
          { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'veiculos.criar', operacao: 'ADM', alcance: 'OPERACAO' },
        ],
      })
      .expect(201);

    const delegadaId = classeDelegada.body.classe.id as number;
    await api()
      .put(`/api/classes-acesso/${delegadaId}/delegacao`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        versaoEsperada: classeDelegada.body.classe.versao_permissoes,
        capacidades: [
          'classes.consultar_catalogo',
          'classes.consultar',
          'classes.criar',
          'classes.duplicar',
          'classes.editar',
          'classes.arquivar',
          'classes.atribuir',
        ],
      })
      .expect(200);

    const delegado = await criarContaLegada('SOLICITANTE', 'Operador Delegado');
    await api()
      .patch(`/api/classes-acesso/usuarios/${delegado.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: delegadaId })
      .expect(200);
    const tokenDelegado = (await login(delegado.email)).resposta.token;

    // Delegado cria classe filha dentro da sua autoridade (ADM)
    const filha = await api()
      .post('/api/classes-acesso')
      .auth(tokenDelegado, { type: 'bearer' })
      .send({
        nome: 'Filha Leitura ADM ' + randomUUID().slice(0, 6),
        concessoes: [{ codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' }],
      })
      .expect(201);
    const filhaId = filha.body.classe.id as number;

    // Escalada de privilégio bloqueada
    await api()
      .post('/api/classes-acesso')
      .auth(tokenDelegado, { type: 'bearer' })
      .send({
        nome: 'Tentativa Escalada ' + randomUUID().slice(0, 6),
        concessoes: [{ codigo: 'auditoria.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL' }],
      })
      .expect(403);

    // Subdelegação bloqueada
    await api()
      .put(`/api/classes-acesso/${filhaId}/delegacao`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ versaoEsperada: 1, capacidades: ['classes.consultar'] })
      .expect(403);

    // Auto-edição de concessões da própria classe bloqueada
    const detalheDelegada = await api()
      .get(`/api/classes-acesso/${delegadaId}`)
      .auth(tokenDelegado, { type: 'bearer' })
      .expect(200);
    await api()
      .patch(`/api/classes-acesso/${delegadaId}`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ versaoEsperada: detalheDelegada.body.classe.versao_permissoes, concessoes: [] })
      .expect(403);

    // Delegado atribui classe filha a usuário elegível (classe vazia dentro da autoridade)
    const alvo = await criarContaLegada('SOLICITANTE', 'Alvo Delegado');
    const vazia = await api()
      .post('/api/classes-acesso')
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ nome: 'Base Vazia ' + randomUUID().slice(0, 6) })
      .expect(201);
    await api()
      .patch(`/api/classes-acesso/usuarios/${alvo.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: vazia.body.classe.id })
      .expect(200);
    await api()
      .patch(`/api/classes-acesso/usuarios/${alvo.id}/classe`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ perfil_acesso_id: filhaId })
      .expect(200);

    // Cenário H: desativação/arquivamento bloqueados enquanto houver usuário vinculado (409 CLASSE_EM_USO)
    const emUso = await api()
      .patch(`/api/classes-acesso/${filhaId}/estado`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ estado: 'DESATIVADO' })
      .expect(409);
    expect(emUso.body.codigo).toBe('CLASSE_EM_USO');
    expect(emUso.body.contexto.usuarios).toContainEqual(expect.objectContaining({ id: alvo.id, nome: alvo.nome }));

    // Realoca usuário e desativa -> bloqueia nova atribuição -> arquiva definitivamente
    await api()
      .patch(`/api/classes-acesso/usuarios/${alvo.id}/classe`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ perfil_acesso_id: vazia.body.classe.id })
      .expect(200);
    await api()
      .patch(`/api/classes-acesso/${filhaId}/estado`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ estado: 'DESATIVADO' })
      .expect(200);
    await api()
      .patch(`/api/classes-acesso/usuarios/${alvo.id}/classe`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ perfil_acesso_id: filhaId })
      .expect(409);
    await api()
      .patch(`/api/classes-acesso/${filhaId}/estado`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ estado: 'ARQUIVADO' })
      .expect(200);
    await api()
      .patch(`/api/classes-acesso/${filhaId}/estado`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ estado: 'ATIVO' })
      .expect(409);
  });
});
