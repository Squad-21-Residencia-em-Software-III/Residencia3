import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';
import express from 'express';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const habilitada = process.env.SCRUM417_POSTGRES_TESTS === '1';

describe.skipIf(!habilitada)('SCRUM-417 por HTTP com PostgreSQL e role restrita', { timeout: 30_000 }, () => {
  let db: Knex;
  let owner: Knex;
  let api: ReturnType<typeof request>;
  let auth: typeof import('../services/authService.js').authService;
  let admin: { id: number; token: string };
  let legadas: Record<string, number>;
  let hash: string;
  const senha = 'ContaSintetica@417';
  const base = '/api/classes-acesso';
  const veiculosAdm = { codigo: 'veiculos.editar', operacao: 'ADM', alcance: 'OPERACAO' };
  const veiculosSvo = { codigo: 'veiculos.editar', operacao: 'SVO', alcance: 'OPERACAO' };

  async function conta(perfil: import('../constants/perfis.js').Perfil, ativo = true) {
    const { tipoUsuarioDoPerfil } = await import('../constants/perfis.js');
    const email = randomUUID() + '@testes.invalid';
    const [usuario] = await db('usuarios').insert({
      nome: 'Pessoa sintética ' + email.slice(0, 8), email, senha: hash, perfil, ativo,
      tipo_usuario: tipoUsuarioDoPerfil(perfil),
    }).returning(['id', 'nome', 'versao_sessao', 'versao_autorizacao']);
    return { ...usuario, email };
  }

  const login = (email: string) => auth.login({ email, senha });
  const ler = (rota: string, token = admin.token) => api.get(base + rota).auth(token, { type: 'bearer' });
  const criar = (dados: object, token = admin.token) => api.post(base).auth(token, { type: 'bearer' }).send(dados);
  const editar = (id: number, dados: object, token = admin.token) =>
    api.patch(base + '/' + id).auth(token, { type: 'bearer' }).send(dados);
  const atribuir = (id: number, classe: number, token = admin.token) =>
    api.patch(base + '/usuarios/' + id + '/classe').auth(token, { type: 'bearer' }).send({ perfil_acesso_id: classe });
  const estado = (id: number, valor: string) => api.patch(base + '/' + id + '/estado')
    .auth(admin.token, { type: 'bearer' }).send({ estado: valor });
  const delegar = (id: number, capacidades: string[], versaoEsperada: number, token = admin.token) =>
    api.put(base + '/' + id + '/delegacao').auth(token, { type: 'bearer' }).send({ capacidades, versaoEsperada });
  const registro = (id: number) => owner('usuarios').where({ id }).first();
  const classe = (id: number) => owner('perfis_acesso').where({ id }).first();

  beforeAll(async () => {
    const { POSTGRES_HOST, POSTGRES_DB, POSTGRES_SSL, POSTGRES_APP_USER, POSTGRES_USER, DB_ROLE } = process.env;
    if (POSTGRES_HOST !== '127.0.0.1' || POSTGRES_DB !== 'scrum417_qa_teste' || POSTGRES_SSL !== 'false' ||
        DB_ROLE !== 'app' || !POSTGRES_APP_USER || !POSTGRES_USER || POSTGRES_APP_USER === POSTGRES_USER) {
      throw new Error('Use somente o PostgreSQL descartável scrum417_qa_teste em loopback com role separada.');
    }
    ({ db } = await import('../config/database.js'));
    ({ authService: auth } = await import('../services/authService.js'));
    const [{ classesAcessoRoutes }, { usuarioRoutes }, { errorHandler }, { senhaService }] = await Promise.all([
      import('../routes/classesAcessoRoutes.js'), import('../routes/usuarioRoutes.js'),
      import('../middlewares/errorHandler.js'), import('../services/senhaService.js'),
    ]);
    api = request(express().use(express.json())
      .use(base, classesAcessoRoutes).use('/api/usuarios', usuarioRoutes).use(errorHandler));
    owner = knex({ client: 'pg', connection: {
      host: POSTGRES_HOST, database: POSTGRES_DB, port: Number(process.env.POSTGRES_PORT ?? 5432),
      user: POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
    } });
    const { rows: [role] } = await db.raw('SELECT current_user AS nome, rolsuper FROM pg_roles WHERE rolname = current_user');
    expect(role).toEqual({ nome: POSTGRES_APP_USER, rolsuper: false });
    expect(await owner('knex_migrations').whereLike('name', '%scrum_417%').count('* as total').first())
      .toEqual({ total: '2' });
    expect(await owner('usuarios').count('* as total').first()).toEqual({ total: '0' });
    const perfis = await owner('perfis_acesso').whereNotNull('codigo_legado').select('id', 'codigo_legado');
    legadas = Object.fromEntries(perfis.map((p) => [p.codigo_legado, p.id]));
    hash = await senhaService.gerarHash(senha);
    const usuario = await conta('ADMINISTRADOR');
    admin = { id: usuario.id, token: (await login(usuario.email)).resposta.token };
  });

  afterAll(async () => {
    await db?.destroy();
    await owner?.destroy();
  });

  it('nega DDL, escrita no catálogo e alterações da identidade técnica à role da aplicação', async () => {
    const id = legadas.ADMINISTRADOR;
    await expect(db.raw('CREATE TABLE qa_rbac_proibida (id int)')).rejects.toMatchObject({ code: '42501' });
    await expect(db('permissoes').update({ sensivel: true })).rejects.toMatchObject({ code: '42501' });
    await expect(db('permissao_escopos').delete()).rejects.toMatchObject({ code: '42501' });
    await expect(db('perfis_acesso').where({ id }).update({ codigo_legado: null })).rejects.toMatchObject({ code: '42501' });
    await expect(db('perfis_acesso').where({ id }).delete()).rejects.toMatchObject({ code: '42501' });
    await expect(db('perfil_permissoes').where({ perfil_acesso_id: id }).delete()).rejects.toMatchObject({ code: '23514' });
    await expect(db.raw("SELECT nextval('permissoes_id_seq')")).rejects.toMatchObject({ code: '42501' });
    await expect(db('perfis_acesso').where({ id }).update({ descricao: 'Proibida' })).rejects.toMatchObject({ code: '23514' });
  });

  it('autentica os sete perfis e restringe catálogo, detalhe e rotas legadas', async () => {
    await api.get(base).expect(401);
    await ler('', 'inválido').expect(401);
    const catalogo = await ler('/catalogo').expect(200);
    expect(catalogo.body.permissoes).toEqual(expect.arrayContaining([
      expect.objectContaining({ codigo: 'classes.delegar', reservada: true }),
      expect.objectContaining({ bloqueada: true }),
    ]));
    for (const perfil of Object.keys(legadas) as import('../constants/perfis.js').Perfil[]) {
      const usuario = await conta(perfil);
      const sessao = await login(usuario.email);
      expect(sessao.resposta.usuario.id).toBe(usuario.id);
      await ler('', sessao.resposta.token).expect(perfil === 'ADMINISTRADOR' ? 200 : 403);
    }
    const inativo = await conta('SOLICITANTE', false);
    await expect(login(inativo.email)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('cria, valida, busca, duplica e arquiva classes com as proteções do catálogo', async () => {
    const { body } = await criar({ nome: 'Gestão combinada', concessoes: [veiculosAdm, veiculosSvo] }).expect(201);
    const id = body.classe.id;
    expect(body.classe.concessoes).toHaveLength(2);
    await criar({ nome: '  gestão combinada  ' }).expect(409);
    await criar({ nome: 'Inválida', concessoes: [veiculosAdm, { ...veiculosAdm, alcance: 'PROPRIO' }] }).expect(400);
    await criar({ nome: 'Inválida', concessoes: [{ ...veiculosAdm, codigo: 'tecnica.inexistente' }] }).expect(422);
    const lista = await ler('?busca=combinada&estado=ATIVO&limite=1').expect(200);
    expect(lista.body.paginacao.total).toBe(1);
    await ler('/' + id).expect(200);
    const copia = await api.post(base + '/' + legadas.ADMINISTRADOR + '/duplicar')
      .auth(admin.token, { type: 'bearer' }).send({ nome: 'Cópia protegida' }).expect(201);
    expect(copia.body.classe.concessoes.every((c: { codigo: string }) => !c.codigo.startsWith('classes.'))).toBe(true);
    expect(copia.body.capacidades_omitidas).toContainEqual(expect.objectContaining({ codigo: 'classes.delegar' }));
    await estado(id, 'DESATIVADO').expect(200);
    await editar(id, { nome: 'Inativa' }).expect(409);
    await estado(id, 'ATIVO').expect(200);
    await estado(id, 'ARQUIVADO').expect(200);
    const eventos = await owner('auditorias').where({ acao: 'ARQUIVAR_CLASSE_ACESSO' }).count('* as total').first();
    await estado(id, 'ARQUIVADO').expect(200);
    expect(await owner('auditorias').where({ acao: 'ARQUIVAR_CLASSE_ACESSO' }).count('* as total').first()).toEqual(eventos);
    await estado(id, 'ATIVO').expect(409);
    await expect(db('perfis_acesso').where({ id }).update({ estado: 'ATIVO' })).rejects.toMatchObject({ code: '23514' });
    await estado(legadas.ADMINISTRADOR, 'DESATIVADO').expect(422);
  });

  it('realoca conta inativa, corrige tipo e vínculos e preserva as versões da D49', async () => {
    const usuario = await conta('SOLICITANTE', false);
    const inicial = await registro(usuario.id);
    const { tipoUsuarioDoPerfil, PERFIS } = await import('../constants/perfis.js');
    const caminho = [
      PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO, PERFIS.SOLICITANTE, PERFIS.MOTORISTA_FROTA,
      PERFIS.MOTORISTA_SVO, PERFIS.ADMINISTRADOR, PERFIS.SOLICITANTE,
    ];
    let versao = inicial.versao_autorizacao;
    for (const perfil of caminho) {
      await atribuir(usuario.id, legadas[perfil]).expect(200);
      expect(await registro(usuario.id)).toMatchObject({
        perfil, tipo_usuario: tipoUsuarioDoPerfil(perfil), perfil_acesso_id: legadas[perfil],
        ativo: false, email: inicial.email, senha: inicial.senha,
        versao_sessao: inicial.versao_sessao, versao_autorizacao: ++versao,
      });
    }
    const antes = await owner('auditorias').where({ acao: 'REATRIBUIR_CLASSE_USUARIO' }).count('* as total').first();
    await atribuir(usuario.id, legadas.SOLICITANTE).expect(200);
    expect(await owner('auditorias').where({ acao: 'REATRIBUIR_CLASSE_USUARIO' }).count('* as total').first()).toEqual(antes);
    expect(await registro(usuario.id)).toMatchObject({ versao_autorizacao: versao });
    await atribuir(admin.id, legadas.SOLICITANTE).expect(422);
    const personalizada = await criar({ nome: 'Classe vazia' }).expect(201);
    const bloqueada = await atribuir(usuario.id, personalizada.body.classe.id).expect(409);
    expect(bloqueada.body.codigo).toBe('COMPATIBILIDADE_LEGADA_ATIVA');
    const unidade = await owner('unidades').where({ nome: 'HEMOSE' }).first('id');
    expect(unidade).toBeDefined();
    await atribuir(usuario.id, legadas.GESTOR_FROTA).expect(200);
    await owner('gestores_unidades').insert({ usuario_id: usuario.id, unidade_id: unidade.id });
    await atribuir(usuario.id, legadas.SOLICITANTE).expect(200);
    expect(await owner('gestores_unidades').where({ usuario_id: usuario.id })).toEqual([]);
    expect(await owner('motoristas').where({ usuario_id: usuario.id })).toEqual([]);
    const impacto = await ler('/' + legadas.SOLICITANTE + '/impacto?limite=1').expect(200);
    const paginas = await Promise.all(Array.from({ length: impacto.body.paginacao.totalPaginas }, (_, i) =>
      ler('/' + legadas.SOLICITANTE + '/impacto?limite=1&pagina=' + (i + 1)).expect(200)));
    expect(paginas.flatMap((p) => p.body.usuarios)).toContainEqual({ id: usuario.id, nome: usuario.nome, ativo: false });
    await estado(legadas.SOLICITANTE, 'DESATIVADO').expect(409);
  });

  it('revoga access e refresh na D50 e preserva outras classes, no-op e edições cosméticas', async () => {
    const classeId = legadas.SOLICITANTE;
    const ativos = await Promise.all([conta('SOLICITANTE'), conta('SOLICITANTE')]);
    const inativo = await conta('SOLICITANTE', false);
    const sessoes = await Promise.all(ativos.map((u) => login(u.email)));
    const versao = (await classe(classeId)).versao_permissoes;
    await editar(classeId, { concessoes: [veiculosAdm], versaoEsperada: versao }).expect(200);
    expect((await classe(classeId)).versao_permissoes).toBe(versao + 1);
    for (const usuario of [...ativos, inativo]) {
      expect((await registro(usuario.id)).versao_sessao).toBe(usuario.versao_sessao + 1);
    }
    for (const antiga of sessoes) {
      await ler('', antiga.resposta.token).expect(401);
      await expect(auth.renovarSessao(antiga.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    }
    const nova = await login(ativos[0].email);
    await editar(classeId, { descricao: 'Descrição cosmética' }).expect(200);
    await editar(classeId, { concessoes: [veiculosAdm], versaoEsperada: versao + 1 }).expect(200);
    expect((await classe(classeId)).versao_permissoes).toBe(versao + 1);
    await expect(auth.renovarSessao(nova.refreshToken)).resolves.toHaveProperty('refreshToken');
    await ler('').expect(200);
    await editar(classeId, { concessoes: [], versaoEsperada: versao }).expect(409);
    const auditoria = await owner('auditorias').where({ acao: 'EDITAR_CLASSE_ACESSO' }).orderBy('id', 'desc').first();
    expect(auditoria.detalhes_rbac.ator.id).toBe(admin.id);
    expect(JSON.stringify(auditoria.detalhes_rbac)).not.toMatch(/senha|refreshToken|hash/i);
  });

  it('testa delegação explícita, resposta limitada e bloqueio dos caminhos legados', async () => {
    const id = legadas.GESTOR_FROTA;
    const gestor = await conta('GESTOR_FROTA');
    const dados = ['classes.consultar_catalogo', 'classes.consultar', 'classes.criar', 'classes.editar'];
    const versao = (await classe(id)).versao_permissoes;
    await delegar(id, dados, versao).expect(200);
    const sessao = await login(gestor.email);
    const token = sessao.resposta.token;
    await ler('/catalogo', token).expect(200);
    const { body } = await ler('?busca=Administrador', token).expect(200);
    expect(body.dados[0]).toMatchObject({ concessoes_visiveis: false, acoes: { consultar: false, editar: false } });
    expect(body.dados[0]).not.toHaveProperty('usuarios_vinculados');
    await ler('/' + legadas.ADMINISTRADOR, token).expect(404);
    await ler('/' + legadas.ADMINISTRADOR + '/impacto', token).expect(404);
    await criar({ nome: 'Vazia pelo delegado' }, token).expect(201);
    await criar({ nome: 'Escopo sem prova de vínculo', concessoes: [veiculosAdm] }, token).expect(403);
    await editar(id, { concessoes: [], versaoEsperada: versao + 1 }, token).expect(403);
    await delegar(id, [], versao + 1, token).expect(403);
    await api.patch('/api/usuarios/' + admin.id + '/senha').auth(token, { type: 'bearer' })
      .send({ senha: 'NovaSenha@417' }).expect(403);
    await delegar(id, [], versao + 1).expect(200);
    await ler('/catalogo', token).expect(401);
    const novo = await login(gestor.email);
    await ler('/catalogo', novo.resposta.token).expect(403);
  });

  it('recusa uma sessão invalidada enquanto o HTTP aguarda um lock de classe', async () => {
    const outro = await conta('ADMINISTRADOR');
    const sessao = await login(outro.email);
    const nome = 'Criação com sessão antiga';
    const trx = await owner.transaction();
    const { rows: [{ pid }] } = await trx.raw('SELECT pg_backend_pid() AS pid');
    await trx('perfis_acesso').where({ id: legadas.ADMINISTRADOR }).forUpdate();
    const pendente = criar({ nome }, sessao.resposta.token).then((res) => res);
    try {
      const limite = Date.now() + 5000;
      let bloqueado = false;
      while (!bloqueado && Date.now() < limite) {
        const { rows: [r] } = await owner.raw(
          'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND ? = ANY(pg_blocking_pids(pid))) AS bloqueado',
          [pid],
        );
        bloqueado = r.bloqueado;
        if (!bloqueado) await esperar(20);
      }
      expect(bloqueado).toBe(true);
      await trx('usuarios').where({ id: outro.id }).increment('versao_sessao');
      await trx.commit();
      expect((await pendente).status).toBe(401);
      expect(await owner('perfis_acesso').where({ nome }).first()).toBeUndefined();
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
      await pendente;
    }
  });

  it('serializa dois editores e reverte as versões e concessões se a auditoria falhar', async () => {
    const id = legadas.GESTOR_SVO;
    const versao = (await classe(id)).versao_permissoes;
    const respostas = await Promise.all([
      editar(id, { concessoes: [veiculosAdm], versaoEsperada: versao }),
      editar(id, { concessoes: [veiculosSvo], versaoEsperada: versao }),
    ]);
    expect(respostas.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(respostas.find((r) => r.status === 409)?.body.codigo).toBe('VERSAO_DESATUALIZADA');
    const usuario = await conta('GESTOR_SVO');
    const antes = await classe(id);
    const grants = await owner('perfil_permissoes').where({ perfil_acesso_id: id }).orderBy('permissao_id');
    await owner.raw("ALTER TABLE auditorias ADD CONSTRAINT qa_bloquear_rbac CHECK (acao <> 'EDITAR_CLASSE_ACESSO') NOT VALID");
    try {
      await editar(id, { concessoes: [], versaoEsperada: antes.versao_permissoes }).expect(409);
      expect(await classe(id)).toEqual(antes);
      expect(await registro(usuario.id)).toMatchObject({ versao_sessao: usuario.versao_sessao });
      expect(await owner('perfil_permissoes').where({ perfil_acesso_id: id }).orderBy('permissao_id')).toEqual(grants);
    } finally {
      await owner.raw('ALTER TABLE auditorias DROP CONSTRAINT qa_bloquear_rbac');
    }
  });

  it('serializa atualização legada, realocação e mudança de concessões em contas compartilhadas', async () => {
    const operador = await conta('ADMINISTRADOR');
    const contaAlvo = await conta('SOLICITANTE');
    const classeId = legadas.MOTORISTA_FROTA;
    const antes = await classe(classeId);
    const desativar = api.patch('/api/usuarios/' + operador.id).auth(admin.token, { type: 'bearer' })
      .send({ ativo: false });
    const [desativacao, alteracao, reatribuicao] = await Promise.all([
      desativar, editar(classeId, { concessoes: [veiculosAdm], versaoEsperada: antes.versao_permissoes }),
      atribuir(contaAlvo.id, classeId),
    ]);
    expect([desativacao.status, alteracao.status, reatribuicao.status]).toEqual([200, 200, 200]);
    expect(await registro(operador.id)).toMatchObject({ ativo: false });
    expect(await classe(classeId)).toMatchObject({ versao_permissoes: antes.versao_permissoes + 1 });
    expect(await registro(contaAlvo.id)).toMatchObject({
      perfil_acesso_id: classeId, versao_autorizacao: contaAlvo.versao_autorizacao + 1,
    });

    const contaConcorrente = await conta('SOLICITANTE');
    const trocas = await Promise.all([
      atribuir(contaConcorrente.id, legadas.MOTORISTA_SVO),
      atribuir(contaConcorrente.id, legadas.INTEGRANTE_SVO),
    ]);
    expect(trocas.every((r) => r.status === 200 || (r.status === 409 && r.body.codigo === 'CONFLITO_RBAC'))).toBe(true);
    const sucessos = trocas.filter((r) => r.status === 200).length;
    expect(sucessos).toBeGreaterThan(0);
    expect(await registro(contaConcorrente.id)).toMatchObject({
      versao_autorizacao: contaConcorrente.versao_autorizacao + sucessos,
      versao_sessao: contaConcorrente.versao_sessao,
    });
  });
});
