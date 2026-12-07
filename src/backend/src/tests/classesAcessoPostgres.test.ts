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

  async function esperarBloqueio(pid: number, quantidade = 1) {
    const limite = Date.now() + 5000;
    while (Date.now() < limite) {
      const { rows: [r] } = await owner.raw(
        `WITH RECURSIVE fila(pid) AS (
           SELECT ?::int
           UNION
           SELECT a.pid FROM pg_stat_activity a JOIN fila f ON f.pid = ANY(pg_blocking_pids(a.pid))
           WHERE a.datname = current_database()
         ) SELECT (count(*) - 1)::int AS total FROM fila`,
        [pid],
      );
      if (r.total >= quantidade) return;
      await esperar(20);
    }
    throw new Error('A disputa esperada não chegou ao lock PostgreSQL');
  }

  async function disputarClasse(primeira: request.Test, segunda: request.Test, contaId?: number) {
    const trx = await owner.transaction();
    const { rows: [{ pid }] } = await trx.raw('SELECT pg_backend_pid() AS pid');
    if (contaId === undefined) await trx('perfis_acesso').where({ id: legadas.ADMINISTRADOR }).forUpdate().first('id');
    else await trx('usuarios').where({ id: contaId }).forNoKeyUpdate().first('id');
    const respostas = [primeira.then((r) => r)];
    try {
      await esperarBloqueio(pid);
      respostas.push(segunda.then((r) => r));
      await esperarBloqueio(pid, 2);
      await trx.commit();
      return await Promise.all(respostas);
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
      await Promise.allSettled(respostas);
    }
  }

  beforeAll(async () => {
    const { POSTGRES_HOST, POSTGRES_DB, POSTGRES_SSL, POSTGRES_APP_USER, POSTGRES_USER, DB_ROLE } = process.env;
    if (POSTGRES_HOST !== '127.0.0.1' || POSTGRES_DB !== 'scrum417_qa_teste' || POSTGRES_SSL !== 'false' ||
        DB_ROLE !== 'app' || !POSTGRES_APP_USER || !POSTGRES_USER || POSTGRES_APP_USER === POSTGRES_USER) {
      throw new Error('Use somente o PostgreSQL descartável scrum417_qa_teste em loopback com role separada.');
    }
    ({ db } = await import('../config/database.js'));
    ({ authService: auth } = await import('../services/authService.js'));
    const [{ classesAcessoRoutes }, { usuarioRoutes }, { errorHandler }, { senhaService }, { viagemRoutes }, { authRoutes }, { auditoriaRoutes }, { documentoRoutes }, { notificacaoPushRoutes }, { veiculoRoutes }, { abastecimentoRoutes }, { capturaPeriodicaGpsRoutes }] = await Promise.all([
      import('../routes/classesAcessoRoutes.js'), import('../routes/usuarioRoutes.js'),
      import('../middlewares/errorHandler.js'), import('../services/senhaService.js'),
      import('../routes/viagemRoutes.js'), import('../routes/authRoutes.js'), import('../routes/auditoriaRoutes.js'),
      import('../routes/documentoRoutes.js'), import('../routes/notificacaoPushRoutes.js'), import('../routes/veiculoRoutes.js'),
      import('../routes/abastecimentoRoutes.js'), import('../routes/capturaPeriodicaGpsRoutes.js'),
    ]);
    api = request(express().use(express.json())
      .use('/api/auth', authRoutes).use(base, classesAcessoRoutes).use('/api/usuarios', usuarioRoutes).use('/api/viagens', viagemRoutes).use('/api/auditorias', auditoriaRoutes)
      .use('/api/documentos', documentoRoutes).use('/api/notificacoes', notificacaoPushRoutes)
      .use('/api/veiculos', veiculoRoutes).use('/api/abastecimentos', abastecimentoRoutes)
      .use('/api/percurso-gps', capturaPeriodicaGpsRoutes).use(errorHandler));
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

  it('serializa cadastro e atribuição com a desativação nas duas ordens', async () => {
    const id = legadas.INTEGRANTE_SVO;
    const cadastrar = (email: string) => api.post('/api/usuarios').auth(admin.token, { type: 'bearer' })
      .send({ email, nome: 'Cadastro em disputa', senha, perfil: 'INTEGRANTE_SVO' });
    const emailBloqueado = 'cadastro-bloqueado@testes.invalid';
    const [desativou, bloqueouCadastro] = await disputarClasse(estado(id, 'DESATIVADO'), cadastrar(emailBloqueado));
    expect([desativou.status, bloqueouCadastro.status, bloqueouCadastro.body.codigo]).toEqual([
      200, 409, 'CLASSE_INATIVA',
    ]);
    expect(await owner('usuarios').where({ email: emailBloqueado }).first()).toBeUndefined();
    await estado(id, 'ATIVO').expect(200);

    const email = 'cadastro-vencedor@testes.invalid';
    const [cadastrou, classeEmUso] = await disputarClasse(cadastrar(email), estado(id, 'DESATIVADO'));
    expect([cadastrou.status, classeEmUso.status, classeEmUso.body.codigo]).toEqual([201, 409, 'CLASSE_EM_USO']);
    const cadastrada = await owner('usuarios').where({ email }).first();
    expect(cadastrada).toMatchObject({ perfil_acesso_id: id, perfil: 'INTEGRANTE_SVO' });
    await atribuir(cadastrada.id, legadas.SOLICITANTE).expect(200);

    const alvo = await conta('SOLICITANTE', false);
    const [desativouAntes, recusou] = await disputarClasse(estado(id, 'DESATIVADO'), atribuir(alvo.id, id));
    expect([desativouAntes.status, recusou.status, recusou.body.codigo]).toEqual([200, 409, 'CLASSE_INATIVA']);
    expect(await registro(alvo.id)).toMatchObject({ perfil: 'SOLICITANTE', ativo: false });
    await estado(id, 'ATIVO').expect(200);
    const [atribuiu, recusouEstado] = await disputarClasse(atribuir(alvo.id, id), estado(id, 'ARQUIVADO'));
    expect([atribuiu.status, recusouEstado.status, recusouEstado.body.codigo]).toEqual([200, 409, 'CLASSE_EM_USO']);
    expect(await registro(alvo.id)).toMatchObject({ perfil_acesso_id: id, ativo: false });
    expect(await classe(id)).toMatchObject({ estado: 'ATIVO' });
    await atribuir(alvo.id, legadas.SOLICITANTE).expect(200);
  });

  it('restringe a consulta de abastecimentos à frota concedida e ao vínculo do motorista', async () => {
    const gestor = await conta('GESTOR_FROTA');
    const motorista = await conta('MOTORISTA_FROTA');
    const gestorToken = (await login(gestor.email)).resposta.token;
    const motoristaToken = (await login(motorista.email)).resposta.token;
    const dados = { modelo: 'Veículo sintético para abastecimentos', capacidade_maxima: 2, km_atual: 0 };
    const cadastro = (extras: object) => api.post('/api/veiculos').auth(admin.token, { type: 'bearer' })
      .send({ ...dados, ...extras }).expect(201);
    const adm = (await cadastro({ placa: 'QAW4A19', tipo_frota: 'ADMINISTRATIVA' })).body;
    const svo = (await cadastro({ placa: 'QAW4A20', tipo_frota: 'SVO', lotacao_cabine: 2 })).body;
    const capacidades = await api.get('/api/auth/autorizacao').auth(motoristaToken, { type: 'bearer' }).expect(200);
    expect(capacidades.body.condicionadas).toContainEqual({
      codigo: 'abastecimentos.consultar', modulo: 'abastecimentos', operacao: 'ADM',
      alcance: 'VINCULADO', reservada: false, motivo: 'CONTEXTO_DO_RECURSO',
    });
    const abastecimentos = (id: number, token: string) =>
      api.get('/api/abastecimentos/veiculo/' + id).auth(token, { type: 'bearer' });
    await abastecimentos(adm.id, gestorToken).expect(200, []);
    await abastecimentos(svo.id, gestorToken).expect(403);
    await abastecimentos(svo.id, admin.token).expect(200, []);
    await abastecimentos(adm.id, motoristaToken).expect(403);
    await owner('motoristas').insert({
      usuario_id: motorista.id, numero_cnh: '25864913704', categoria_cnh: 'B',
      validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
    });
    const semVinculo = await abastecimentos(adm.id, motoristaToken).expect(403);
    expect(semVinculo.body.erro).toContain('veículo não está vinculado');
  });

  it('revalida a capacidade GPS antes de aceitar replay duplicado', async () => {
    const { env } = await import('../config/env.js');
    const recursos = env.recursosOperacionais;
    const condutor = await conta('MOTORISTA_FROTA');
    const solicitante = await conta('SOLICITANTE');
    const [motorista] = await owner('motoristas').insert({
      usuario_id: condutor.id, numero_cnh: '38759104628', tipo_motorista: 'FROTA',
      status: 'DISPONIVEL', categoria_cnh: 'B', validade_cnh: '2099-12-31',
    }).returning('id');
    const [veiculo] = await owner('veiculos').insert({
      placa: 'QAW4A21', modelo: 'GPS sintético', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 2,
      status: 'DISPONIVEL', km_atual: 1000,
    }).returning('id');
    const saida = new Date(Date.now() - 15 * 60_000);
    const [solicitacao] = await owner('solicitacoes_viagem').insert({
      solicitante_id: solicitante.id, origem: 'Origem sintética', destino: 'Destino sintético',
      finalidade: 'Replay GPS', status: 'APROVADA', data_saida_desejada: saida,
    }).returning('id');
    const [viagem] = await owner('viagens_frota').insert({
      solicitacao_id: solicitacao.id, motorista_id: motorista.id, veiculo_id: veiculo.id,
      status: 'EM_ANDAMENTO', data_hora_efetiva_saida: saida, km_inicial: 1000,
    }).returning('id');
    const id = legadas.MOTORISTA_FROTA;
    const originais = await owner('perfil_permissoes as g').join('permissoes as p', 'p.id', 'g.permissao_id')
      .where({ 'g.perfil_acesso_id': id }).select('p.codigo', 'g.operacao', 'g.alcance');
    const versao = (await classe(id)).versao_permissoes;
    env.recursosOperacionais = { ...recursos, flags: { ...recursos.flags, capturaPeriodica: true } };
    try {
      const sessao = await login(condutor.email);
      const captura = await api.get('/api/percurso-gps/captura')
        .auth(sessao.resposta.token, { type: 'bearer' }).expect(200);
      expect(captura.body).toMatchObject({ operacao: 'ADMINISTRATIVA', viagemId: viagem.id });
      const lote = {
        operacao: 'ADMINISTRATIVA', viagemId: viagem.id, chaveLote: randomUUID(), geracao: randomUUID(),
        sessao: captura.body.sessao, amostras: [{
          tipo: 'PONTO', sequencia: 1, capturadoEm: new Date(Date.now() - 30_000).toISOString(),
          coordenadas: { latitude: -10.9, longitude: -37.1 }, precisaoMetros: 10,
        }],
      };
      const gravar = (token: string, dados = lote) => api.post('/api/percurso-gps/lotes').auth(token, { type: 'bearer' }).send(dados);
      await gravar(sessao.resposta.token).expect(201);
      const duplicado = await gravar(sessao.resposta.token).expect(200);
      expect(duplicado.body.duplicado).toBe(true);

      await editar(id, { concessoes: originais.filter((c) => c.codigo !== 'gps.sincronizar_posicoes'),
        versaoEsperada: versao }).expect(200);
      try {
        await gravar(sessao.resposta.token).expect(401);
        await expect(auth.renovarSessao(sessao.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
        const nova = await login(condutor.email);
        const atual = await api.get('/api/percurso-gps/captura').auth(nova.resposta.token, { type: 'bearer' }).expect(200);
        await gravar(nova.resposta.token, { ...lote, sessao: atual.body.sessao }).expect(403);
        expect(await owner('lotes_percurso_gps').where({ viagem_frota_id: viagem.id }).count('* as total').first())
          .toEqual({ total: '1' });
      } finally {
        await editar(id, { concessoes: originais, versaoEsperada: versao + 1 }).expect(200);
      }
    } finally {
      env.recursosOperacionais = recursos;
    }
  });

  it('reserva a reatribuição efetiva ao Administrador original mesmo em classes sem concessões', async () => {
    const origem = legadas.MOTORISTA_FROTA;
    const destino = legadas.MOTORISTA_SVO;
    const classeDelegada = legadas.GESTOR_FROTA;
    const alvo = await conta('MOTORISTA_FROTA');
    const delegado = await conta('GESTOR_FROTA');
    const versao = (await classe(classeDelegada)).versao_permissoes;
    for (const id of [origem, destino]) {
      await editar(id, { concessoes: [], versaoEsperada: (await classe(id)).versao_permissoes }).expect(200);
    }
    await delegar(classeDelegada, [
      'classes.atribuir', 'classes.consultar', 'classes.consultar_catalogo',
      'classes.editar', 'classes.duplicar', 'classes.arquivar',
    ], versao).expect(200);
    const token = (await login(delegado.email)).resposta.token;
    const antes = await registro(alvo.id);
    const totalAuditoria = () => owner('auditorias').where({ acao: 'REATRIBUIR_CLASSE_USUARIO' }).count('* as total').first();
    const auditoria = await totalAuditoria();
    // Delegado não pode escalar para Administrador original nem atribuir a usuário inexistente
    await atribuir(alvo.id, legadas.ADMINISTRADOR, token).expect(404);
    await atribuir(2_147_483_647, origem, token).expect(404);
    const noop = await atribuir(alvo.id, origem).expect(200);
    expect(noop.body.usuario.versao_autorizacao).toBe(antes.versao_autorizacao);
    expect(await registro(alvo.id)).toEqual(antes);
    expect(await totalAuditoria()).toEqual(auditoria);
    const rotaLegada = '/api/usuarios';
    await api.patch(rotaLegada + '/' + alvo.id).auth(token, { type: 'bearer' })
      .send({ perfil: 'MOTORISTA_SVO' }).expect(403);
    await api.post(rotaLegada).auth(token, { type: 'bearer' })
      .send({ nome: 'Conta negada', email: 'escalada@testes.invalid', senha, perfil: 'ADMINISTRADOR' }).expect(403);
    expect(await registro(alvo.id)).toEqual(antes);
    expect(await owner('usuarios').where({ email: 'escalada@testes.invalid' }).first()).toBeUndefined();
    const catalogo = await ler('/catalogo', token).expect(200);
    expect(catalogo.body.permissoes).toContainEqual(expect.objectContaining({
      codigo: 'classes.atribuir', disponivelParaOAtor: true,
    }));
    const lista = await ler('?limite=100', token).expect(200);
    // Classe padrão (codigo_legado !== null) não pode ser editada/arquivada por delegado, mas pode ser atribuída se dentro da autoridade
    expect(lista.body.dados).toContainEqual(expect.objectContaining({
      id: destino, concessoes_visiveis: false, acoes: expect.objectContaining({ editar: false, arquivar: false, atribuir: true }),
    }));
    await ler('/' + destino, token).expect(404);
    await ler('/' + destino + '/impacto', token).expect(404);
    const classeOculta = await classe(destino);
    await editar(destino, { nome: 'Alteração negada' }, token).expect(404);
    await api.post(base + '/' + destino + '/duplicar').auth(token, { type: 'bearer' })
      .send({ nome: 'Duplicação negada' }).expect(404);
    await api.patch(base + '/' + destino + '/estado').auth(token, { type: 'bearer' })
      .send({ estado: 'ARQUIVADO' }).expect(404);
    expect(await classe(destino)).toEqual(classeOculta);
    // Com destino dentro da autoridade (vazia), o delegado consegue atribuir com sucesso (D29/SCRUM-418)
    await atribuir(alvo.id, destino, token).expect(200);
    await delegar(classeDelegada, [], versao + 1).expect(200);
    await ler('/' + destino, token).expect(401);
  });

  it('serializa agendamento ADM e mudança de perfil nas duas ordens, preservando a viagem encerrada', async () => {
    const requisitante = await conta('SOLICITANTE');
    for (const agendarPrimeiro of [true, false]) {
      const condutor = await conta('MOTORISTA_FROTA');
      const [m] = await db('motoristas').insert({
        usuario_id: condutor.id, numero_cnh: String(10000000000 + condutor.id), tipo_motorista: 'FROTA',
        status: 'DISPONIVEL', categoria_cnh: 'B', validade_cnh: '2099-12-31',
      }).returning('id');
      const [v] = await db('veiculos').insert({
        placa: agendarPrimeiro ? 'QAA0A17' : 'QAB0A17', modelo: 'Sintético', tipo_frota: 'ADMINISTRATIVA',
        capacidade_maxima: 4, status: 'DISPONIVEL',
      }).returning('id');
      const [pedido] = await db('solicitacoes_viagem').insert({
        solicitante_id: requisitante.id, origem: 'Origem sintética', destino: 'Destino sintético',
        finalidade: 'Disputa de elegibilidade', status: 'APROVADA',
        data_saida_desejada: '2098-03-10T08:00:00-03:00', data_chegada_desejada: '2098-03-10T18:00:00-03:00',
      }).returning('id');
      const agendar = api.post('/api/viagens').auth(admin.token, { type: 'bearer' })
        .send({ tipo_operacao: 'ADMINISTRATIVA', solicitacao_id: pedido.id, veiculo_id: v.id, motorista_id: m.id });
      const mudar = atribuir(condutor.id, legadas.SOLICITANTE);
      const [vencedora, vencida] = await disputarClasse(
        agendarPrimeiro ? agendar : mudar, agendarPrimeiro ? mudar : agendar, condutor.id,
      );
      expect([vencedora.status, vencida.status, vencida.body.codigo]).toEqual(agendarPrimeiro
        ? [201, 409, 'VINCULO_OPERACIONAL_ATIVO'] : [200, 409, 'MOTORISTA_INELEGIVEL']);
      const viagem = await owner('viagens_frota').where({ solicitacao_id: pedido.id }).first();
      if (agendarPrimeiro) {
        expect(viagem).toMatchObject({ motorista_id: m.id, status: 'AGENDADA' });
        for (const reprogramarPrimeiro of [true, false]) {
          const atual = await owner('viagens_frota').where({ id: viagem.id }).first();
          const reprogramar = api.patch('/api/viagens/administrativas/' + viagem.id + '/reprogramar')
            .auth(admin.token, { type: 'bearer' }).send({
              tipo_operacao: 'ADMINISTRATIVA', versao_programacao: atual.versao_programacao, chave_idempotencia: randomUUID(),
              inicio_previsto: reprogramarPrimeiro ? '2098-03-11T08:00:00-03:00' : '2098-03-12T08:00:00-03:00',
              fim_previsto: reprogramarPrimeiro ? '2098-03-11T18:00:00-03:00' : '2098-03-12T18:00:00-03:00',
            });
          const mudarPerfil = atribuir(condutor.id, legadas.SOLICITANTE);
          const respostas = await disputarClasse(
            reprogramarPrimeiro ? reprogramar : mudarPerfil, reprogramarPrimeiro ? mudarPerfil : reprogramar, condutor.id,
          );
          expect(respostas.map((r) => r.status)).toEqual(reprogramarPrimeiro ? [200, 409] : [409, 200]);
          expect(respostas[reprogramarPrimeiro ? 1 : 0].body.codigo).toBe('VINCULO_OPERACIONAL_ATIVO');
        }
        await owner('viagens_frota').where({ id: viagem.id }).update({ status: 'CANCELADA' });
        await atribuir(condutor.id, legadas.SOLICITANTE).expect(200);
        expect(await owner('viagens_frota').where({ id: viagem.id }).first()).toMatchObject({ motorista_id: m.id });
      } else {
        expect(viagem).toBeUndefined();
      }
      expect(await owner('motoristas').where({ id: m.id }).first()).toMatchObject({ usuario_id: condutor.id });
    }
  });

  it('consulta concessões e detalhe no snapshot anterior à revogação, mas rejeita novas consultas', async () => {
    const gestor = await conta('GESTOR_SVO');
    const perfilId = legadas.GESTOR_SVO;
    const alvo = (await criar({ nome: 'Estado anterior à revogação' }).expect(201)).body.classe.id;
    await delegar(perfilId, ['classes.consultar'], (await classe(perfilId)).versao_permissoes).expect(200);
    const token = (await login(gestor.email)).resposta.token;
    const trx = await owner.transaction();
    const { rows: [{ pid }] } = await trx.raw('SELECT pg_backend_pid() AS pid');
    await trx.raw('LOCK TABLE perfis_acesso IN ACCESS EXCLUSIVE MODE');
    const iniciada = ler('/' + alvo, token).then((r) => r);
    try {
      await esperarBloqueio(pid);
      const permissao = await trx('permissoes').where({ codigo: 'classes.consultar' }).first('id');
      await trx('perfil_permissoes').where({ perfil_acesso_id: perfilId, permissao_id: permissao.id }).delete();
      await trx('perfis_acesso').where({ id: perfilId }).increment('versao_permissoes');
      await trx('usuarios').where({ perfil_acesso_id: perfilId }).increment('versao_sessao');
      await trx('perfis_acesso').where({ id: alvo }).update({ nome: 'Estado após revogação' });
      await trx.commit();
      const lida = await iniciada;
      expect(lida.status).toBe(200);
      expect(lida.body.classe.nome).toBe('Estado anterior à revogação');
      await ler('/' + alvo, token).expect(401);
      await ler('/' + alvo + '/impacto', (await login(gestor.email)).resposta.token).expect(403);
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
      await iniciada;
    }
  });

  it('serializa alocação SVO e mudança de perfil do integrante nas duas ordens', async () => {
    for (const alocarPrimeiro of [true, false]) {
      const integrante = await conta('INTEGRANTE_SVO');
      const condutor = await conta('MOTORISTA_SVO');
      const [m] = await db('motoristas').insert({
        usuario_id: condutor.id, numero_cnh: String(10000000000 + condutor.id), tipo_motorista: 'SVO',
        status: 'DISPONIVEL', categoria_cnh: 'B', validade_cnh: '2099-12-31',
      }).returning('id');
      const [v] = await db('veiculos').insert({
        placa: alocarPrimeiro ? 'QAC0A17' : 'QAD0A17', modelo: 'SVO sintético', tipo_frota: 'SVO',
        capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL',
      }).returning('id');
      const [equipe] = await db('equipes_svo').insert({ nome_equipe: 'Equipe ' + integrante.id }).returning('id');
      const data = (minutos: number) => new Date(Date.now() + minutos * 60000);
      await db('escalas_svo').insert({ equipe_id: equipe.id, data_inicio: data(-60), data_fim: data(600) });
      await db('equipes_svo_integrantes').insert({ equipe_id: equipe.id, usuario_id: integrante.id });
      const [pedido] = await db('solicitacoes_svo').insert({
        registrante_id: admin.id, dados_solicitante: 'Pessoa sintética', local_ocorrencia: 'Local sintético',
        material_sensivel: false, status: 'CONFIRMADA', confirmado_por: admin.id, confirmado_em: data(0),
      }).returning('id');
      const [ordem] = await db('ordens_svo').insert({
        solicitacao_id: pedido.id, status: 'AGUARDANDO_ALOCACAO', capacidade_utilizada: 1,
      }).returning('id');
      const alocar = api.post('/api/viagens').auth(admin.token, { type: 'bearer' }).send({
        tipo_operacao: 'SVO', solicitacao_id: pedido.id, veiculo_id: v.id, motorista_id: m.id,
        equipe_id: equipe.id, integrantes_ids: [integrante.id], inicio_previsto: data(120), fim_previsto: data(180),
      });
      const mudar = atribuir(integrante.id, legadas.SOLICITANTE);
      const [vencedora, vencida] = await disputarClasse(
        alocarPrimeiro ? alocar : mudar, alocarPrimeiro ? mudar : alocar, integrante.id,
      );
      expect([vencedora.status, vencida.status]).toEqual([200, 409]);
      const vinculo = await owner('ordens_svo_integrantes').where({ ordem_id: ordem.id, usuario_id: integrante.id }).first();
      if (alocarPrimeiro) {
        expect(vencida.body.codigo).toBe('VINCULO_OPERACIONAL_ATIVO');
        expect(vinculo).toMatchObject({ revogado_em: null });
        const impedirCondutor = await atribuir(condutor.id, legadas.SOLICITANTE).expect(409);
        expect(impedirCondutor.body.codigo).toBe('VINCULO_OPERACIONAL_ATIVO');

        for (const reprogramarPrimeiro of [false, true]) {
          const substituto = await conta('INTEGRANTE_SVO');
          await db('equipes_svo_integrantes').insert({ equipe_id: equipe.id, usuario_id: substituto.id });
          const reprogramar = api.post('/api/viagens/ordens-svo/' + ordem.id + '/reprogramar')
            .auth(admin.token, { type: 'bearer' }).send({
              tipo_operacao: 'SVO', solicitacao_id: pedido.id, veiculo_id: v.id, motorista_id: m.id,
              equipe_id: equipe.id, integrantes_ids: [integrante.id, substituto.id],
              inicio_previsto: data(200), fim_previsto: data(260),
            });
          const mudarPerfil = atribuir(substituto.id, legadas.SOLICITANTE);
          const [primeira, segunda] = await disputarClasse(
            reprogramarPrimeiro ? reprogramar : mudarPerfil, reprogramarPrimeiro ? mudarPerfil : reprogramar, substituto.id,
          );
          expect([primeira.status, segunda.status]).toEqual([200, 409]);
          if (reprogramarPrimeiro) expect(segunda.body.codigo).toBe('VINCULO_OPERACIONAL_ATIVO');
          else expect(segunda.body.erro).toMatch(/vínculo ativo/);
        }

        const [deslocamento] = await owner('deslocamentos_svo').insert({
          motorista_id: m.id, veiculo_id: v.id, iniciado_por: admin.id,
          status: 'EM_CURSO', km_inicial: 10, data_hora_saida: data(0),
        }).returning('id');
        await owner('deslocamentos_svo_ordens').insert({
          deslocamento_svo_id: deslocamento.id, ordem_svo_id: ordem.id, vinculado_por: admin.id,
        });
        await owner('ordens_svo').where({ id: ordem.id }).update({ status: 'CONCLUIDA', data_hora_saida: data(0), data_hora_conclusao: data(1), km_inicial: 10, km_final: 11 });
        const emCurso = await atribuir(integrante.id, legadas.SOLICITANTE).expect(409);
        expect(emCurso.body.codigo).toBe('VINCULO_OPERACIONAL_ATIVO');
        await owner('deslocamentos_svo').where({ id: deslocamento.id }).update({ status: 'CANCELADO' });
        await atribuir(integrante.id, legadas.SOLICITANTE).expect(200);
        expect(await owner('ordens_svo_integrantes').where({ id: vinculo.id }).first()).toEqual(vinculo);
      } else {
        expect(vencida.body.erro).toMatch(/vínculo ativo/);
        expect(vinculo).toBeUndefined();
        expect(await owner('ordens_svo').where({ id: ordem.id }).first()).toMatchObject({ status: 'AGUARDANDO_ALOCACAO' });
      }
    }
  });

  it('reverte todas as mutações administrativas adicionais se a auditoria rejeitar a gravação', async () => {
    const criada = await criar({ nome: 'Classe para rollback' }).expect(201);
    const id = criada.body.classe.id;
    const alvo = await conta('SOLICITANTE');
    const idAdmin = legadas.ADMINISTRADOR;
    const destino = legadas.GESTOR_SVO;
    const idDelegacao = legadas.GESTOR_FROTA;
    const criarCopia = () => api.post(base + '/' + id + '/duplicar').auth(admin.token, { type: 'bearer' })
      .send({ nome: 'Cópia para rollback' });
    const retrato = async () => ({
      classes: await owner('perfis_acesso').orderBy('id'),
      contas: await owner('usuarios').orderBy('id'),
      vinculos: await owner('gestores_unidades').orderBy(['usuario_id', 'unidade_id']),
      concessoes: await owner('perfil_permissoes').orderBy(['perfil_acesso_id', 'permissao_id', 'operacao']),
      auditorias: await owner('auditorias').count('* as total').first(),
    });
    const casos: Array<[string, () => request.Test | PromiseLike<request.Response>]> = [
      ['CRIAR_CLASSE_ACESSO', () => criar({ nome: 'Criação para rollback' })],
      ['DUPLICAR_CLASSE_ACESSO', criarCopia],
      ['REATRIBUIR_CLASSE_USUARIO', () => atribuir(alvo.id, destino)],
      ['REATRIBUIR_CLASSE_USUARIO', () => api.patch('/api/usuarios/' + alvo.id)
        .auth(admin.token, { type: 'bearer' }).send({ perfil: 'GESTOR_SVO' })],
      ['ALTERAR_DELEGACAO_CLASSES', async () => delegar(idDelegacao, ['classes.consultar'], (await classe(idDelegacao)).versao_permissoes)],
      ['DESATIVAR_CLASSE_ACESSO', () => estado(id, 'DESATIVADO')],
      ['REATIVAR_CLASSE_ACESSO', () => estado(id, 'ATIVO')],
      ['ARQUIVAR_CLASSE_ACESSO', () => estado(id, 'ARQUIVADO')],
      ['RENOMEAR_ADMINISTRADOR_ORIGINAL', () => editar(idAdmin, { nome: 'Nome para rollback' })],
    ];
    for (const [acao, executar] of casos) {
      if (acao === 'REATIVAR_CLASSE_ACESSO') await estado(id, 'DESATIVADO').expect(200);
      const antes = await retrato();
      await owner.raw(`ALTER TABLE auditorias ADD CONSTRAINT qa_bloquear_rbac CHECK (acao <> '${acao}') NOT VALID`);
      try {
        const resposta = await executar();
        expect(resposta.status, acao).toBe(resposta.request.url.includes('/api/usuarios/') ? 500 : 409);
        expect(await retrato(), acao).toEqual(antes);
      } finally {
        await owner.raw('ALTER TABLE auditorias DROP CONSTRAINT qa_bloquear_rbac');
      }
    }
    await api.patch('/api/usuarios/' + alvo.id).auth(admin.token, { type: 'bearer' })
      .send({ perfil: 'GESTOR_SVO' }).expect(200);
    const evento = await owner('auditorias').where({ acao: 'REATRIBUIR_CLASSE_USUARIO' }).orderBy('id', 'desc').first();
    expect(evento.detalhes_rbac).toMatchObject({
      ator: { id: admin.id, nome: (await registro(admin.id)).nome },
      usuario: { id: alvo.id, nome: alvo.nome },
      classe_antes: { id: legadas.SOLICITANTE },
      classe_depois: { id: destino },
    });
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
      expect.objectContaining({ codigo: 'usuarios.remover', reservada: true }),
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
    const contaParaArquivo = await conta('SOLICITANTE');
    const destinoArquivado = await atribuir(contaParaArquivo.id, id).expect(409);
    expect(destinoArquivado.body.codigo).toBe('CLASSE_INATIVA');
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
    const atribuida = await atribuir(usuario.id, personalizada.body.classe.id).expect(200);
    expect(atribuida.body.usuario).toMatchObject({
      perfil: 'PERSONALIZADO',
      perfil_acesso_id: personalizada.body.classe.id,
      versao_autorizacao: ++versao,
    });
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
    expect(paginas.flatMap((p) => p.body.usuarios)).toContainEqual(expect.objectContaining({ id: usuario.id, nome: usuario.nome, ativo: false }));
    await estado(legadas.SOLICITANTE, 'DESATIVADO').expect(409);
  });

  it('invalida o acesso anterior à reatribuição e preserva o prazo do refresh em D49', async () => {
    const usuario = await conta('SOLICITANTE');
    const antiga = await login(usuario.email);

    await atribuir(usuario.id, legadas.GESTOR_FROTA).expect(200);
    await expect(auth.usuarioDoToken(antiga.resposta.token)).rejects.toMatchObject({ statusCode: 401 });
    await expect(auth.sessaoDeCaptura(antiga.resposta.token)).rejects.toMatchObject({ statusCode: 401 });
    const renovada = await auth.renovarSessao(antiga.refreshToken);
    expect(renovada.sessaoExp).toBe(antiga.sessaoExp);
    await expect(auth.usuarioDoToken(renovada.resposta.token)).resolves.toMatchObject({ id: usuario.id, perfil: 'GESTOR_FROTA' });
    expect((await registro(usuario.id)).versao_sessao).toBe(usuario.versao_sessao);
    await api.get('/api/auth/autorizacao').auth(antiga.resposta.token, { type: 'bearer' }).expect(401);
    const atual = await api.get('/api/auth/autorizacao').auth(renovada.resposta.token, { type: 'bearer' }).expect(200);
    expect(atual.headers['cache-control']).toBe('private, no-store');
    expect(atual.body).toMatchObject({ modo: 'RBAC_DINAMICO', classe: { id: legadas.GESTOR_FROTA },
      capacidades: expect.arrayContaining([
        expect.objectContaining({ codigo: 'documentos.consultar_vencimentos', operacao: 'ADM', alcance: 'OPERACAO' }),
        expect.objectContaining({ codigo: 'veiculos.criar', operacao: 'ADM', alcance: 'OPERACAO' }),
      ]) });
    const protegido = await api.get('/api/auth/autorizacao').auth(admin.token, { type: 'bearer' }).expect(200);
    expect(protegido.body.classe.protegida).toBe(true);
    expect(protegido.body.capacidades).toContainEqual(expect.objectContaining({ codigo: 'classes.delegar', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: true }));
    expect(protegido.body.capacidades).toContainEqual(expect.objectContaining({ codigo: 'auditoria.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: false }));
    expect(protegido.body.capacidades).toContainEqual(expect.objectContaining({ codigo: 'notificacoes.consultar_metricas', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: true }));
    expect(protegido.body.capacidades).toContainEqual(expect.objectContaining({ codigo: 'documentos.consultar_vencimentos', operacao: 'SVO', alcance: 'OPERACAO', reservada: false }));
    expect(protegido.body.capacidades).toContainEqual(expect.objectContaining({ codigo: 'veiculos.editar', operacao: 'ADM', alcance: 'OPERACAO', reservada: false }));
    for (const caminho of ['/api/auditorias', '/api/notificacoes/metricas']) {
      await api.get(caminho).auth(renovada.resposta.token, { type: 'bearer' }).expect(403);
      await api.get(caminho).auth(admin.token, { type: 'bearer' }).expect(200);
    }
    await api.get('/api/documentos/vencimentos').auth(renovada.resposta.token, { type: 'bearer' }).expect(200);
  });

  it('usa a concessão de consulta sem delegar os dados de remoção de contas', async () => {
    const id = legadas.GESTOR_FROTA;
    const gestor = await conta('GESTOR_FROTA');
    const anterior = await login(gestor.email);
    const consulta = (token: string, caminho = '') => api.get('/api/usuarios' + caminho).auth(token, { type: 'bearer' });
    await consulta(anterior.resposta.token).expect(403);
    const concessao = { codigo: 'usuarios.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL' };
    const originais = await owner('perfil_permissoes as g').join('permissoes as p', 'p.id', 'g.permissao_id')
      .where({ 'g.perfil_acesso_id': id }).select('p.codigo', 'g.operacao', 'g.alcance');
    const versao = (await classe(id)).versao_permissoes;
    await editar(id, { concessoes: [...originais, concessao], versaoEsperada: versao }).expect(200);
    try {
      await consulta(anterior.resposta.token).expect(401);
      const { resposta: { token } } = await login(gestor.email);
      await consulta(token).expect(200);
      const detalhe = await consulta(token, '/' + gestor.id).expect(200);
      expect(detalhe.body).toMatchObject({ id: gestor.id, nome: gestor.nome });
      expect(detalhe.body).not.toHaveProperty('senha');
      expect(detalhe.body).not.toHaveProperty('motivo_remocao');
      await consulta(token, '?somente_removidos=true').expect(403);
      await consulta(admin.token, '?somente_removidos=true').expect(200);
      const { body } = await api.get('/api/auth/autorizacao').auth(token, { type: 'bearer' }).expect(200);
      expect(body.capacidades).toContainEqual(expect.objectContaining({ ...concessao, modulo: 'usuarios' }));
    } finally {
      await editar(id, { concessoes: originais, versaoEsperada: versao + 1 }).expect(200);
    }
  });

  it('revalida a associação SVO antes de agregar ocupação ou cadastrar veículo', async () => {
    const gestor = await conta('GESTOR_SVO');
    const { resposta: { token } } = await login(gestor.email);
    const dados = { placa: 'QAW4A18', modelo: 'Veículo sintético RBAC', tipo_frota: 'SVO',
      capacidade_maxima: 2, lotacao_cabine: 2, km_atual: 0 };
    const ocupacao = () => api.get('/api/veiculos/svo/ocupacao').auth(token, { type: 'bearer' });
    const cadastrar = () => api.post('/api/veiculos').auth(token, { type: 'bearer' }).send(dados);
    await ocupacao().expect(403);
    await cadastrar().expect(403);
    const unidade = await owner('unidades').where({ nome: 'SVO' }).first('id');
    await owner('gestores_unidades').insert({ unidade_id: unidade.id, usuario_id: gestor.id });
    const { body } = await cadastrar().expect(201);
    expect((await ocupacao().expect(200)).body).toContainEqual(expect.objectContaining({ id: body.id }));
    expect(await owner('auditorias').where({ usuario_id: gestor.id, modulo: 'VEICULOS' }).first()).toBeDefined();
    await owner('gestores_unidades').where({ unidade_id: unidade.id, usuario_id: gestor.id }).del();
    await ocupacao().expect(403);
  });

  it('revoga access e refresh na D50 e preserva outras classes, no-op e edições cosméticas', async () => {
    const classeId = legadas.SOLICITANTE;
    const ativos = await Promise.all([conta('SOLICITANTE'), conta('SOLICITANTE')]);
    const inativo = await conta('SOLICITANTE', false);
    const removido = await conta('SOLICITANTE');
    await api.delete('/api/usuarios/' + removido.id).auth(admin.token, { type: 'bearer' })
      .send({ motivo: 'Conta sintética arquivada para o teste D50', estrategia: 'ARQUIVAMENTO_DEFINITIVO' }).expect(200);
    const arquivado = await registro(removido.id);
    await atribuir(removido.id, legadas.GESTOR_FROTA).expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('USUARIO_REMOVIDO'));
    const sessoes = await Promise.all(ativos.map((u) => login(u.email)));
    const versao = (await classe(classeId)).versao_permissoes;
    await editar(classeId, { concessoes: [veiculosAdm], versaoEsperada: versao }).expect(200);
    expect((await classe(classeId)).versao_permissoes).toBe(versao + 1);
    expect(await registro(removido.id)).toEqual(arquivado);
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
    // Com SCRUM-418 ativa, delegado concede escopo ADM que já possui e segue bloqueado fora da autoridade (SVO)
    await criar({ nome: 'Escopo ADM dentro da autoridade', concessoes: [veiculosAdm] }, token).expect(201);
    await criar({
      nome: 'Escopo SVO fora da autoridade',
      concessoes: [{ codigo: 'veiculos.consultar', operacao: 'SVO', alcance: 'OPERACAO' }],
    }, token).expect(403);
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
    expect(trocas.every((r) => r.status === 200 || (r.status === 409 && r.body.codigo === 'ASSOCIACAO_DESATUALIZADA'))).toBe(true);
    const sucessos = trocas.filter((r) => r.status === 200).length;
    expect(sucessos).toBeGreaterThan(0);
    expect(await registro(contaConcorrente.id)).toMatchObject({
      versao_autorizacao: contaConcorrente.versao_autorizacao + sucessos,
      versao_sessao: contaConcorrente.versao_sessao,
    });
  });
});
