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
  let adminId: number;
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
    adminId = admin.id;
    adminToken = (await login(admin.email)).resposta.token;
  }, 30_000);

  afterAll(async () => {
    if (dbApp) await dbApp.destroy();
    if (owner) await owner.destroy();
  });

  it('Cenário A: classe combinada ADM + SVO (com nome semelhante a Administrador) executa escrita nas duas frotas, respeita unidade SVO e auditoria sem privilégios implícitos', async () => {
    const criada = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({
        nome: 'Administrador Auxiliar Combinado ' + randomUUID().slice(0, 6),
        descricao: 'Combina consulta e escrita gerencial ADM e SVO por unidade, sem auditoria ou administração global',
        concessoes: [
          { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'veiculos.consultar', operacao: 'SVO', alcance: 'UNIDADES' },
          { codigo: 'dashboard.indicadores', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'dashboard.indicadores', operacao: 'SVO', alcance: 'UNIDADES' },
          { codigo: 'solicitacoes_adm.aprovar', operacao: 'ADM', alcance: 'OPERACAO' },
          { codigo: 'solicitacoes_svo.consultar', operacao: 'SVO', alcance: 'UNIDADES' },
          { codigo: 'solicitacoes_svo.iniciar_analise', operacao: 'SVO', alcance: 'UNIDADES' },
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

    // Prepara registros ADM e SVO para comprovar operações gerenciais de escrita nas duas frotas
    const solicitanteBase = await criarContaLegada('SOLICITANTE', 'Solicitante Combinado');
    const [solAdm] = await owner('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitanteBase.id,
        origem: 'Sede FSPH',
        destino: 'Unidade Regional Combinada',
        finalidade: 'Comprovação escrita ADM do gestor combinado',
        data_saida_desejada: new Date(Date.now() + 3_600_000),
        data_chegada_desejada: new Date(Date.now() + 7_200_000),
        status: 'PENDENTE_APROVACAO',
      })
      .returning('id');
    const solAdmId = Number(solAdm.id);

    const solSvoId = await owner.transaction(async (trx) => {
      const [solSvo] = await trx('solicitacoes_svo')
        .insert({
          registrante_id: null,
          canal_origem: 'EXTERNA',
          protocolo: `SVO-COMB-${randomUUID().slice(0, 8).toUpperCase()}`,
          dados_solicitante: 'Solicitação externa',
          local_ocorrencia: 'Rua Combinada Sintetica, Aracaju',
          material_sensivel: false,
          status: 'EM_TRIAGEM',
        })
        .returning('id');
      await trx('solicitacoes_svo_dados_externos').insert({
        solicitacao_id: Number(solSvo.id),
        nome_solicitante: 'Titular Combinado Sintetico',
        cpf_solicitante: '52998224725',
        tipo_solicitante: 'PESSOA_FISICA',
        nome_falecido: 'Falecido Combinado Sintetico',
        telefone_solicitante: '79999990000',
        email_solicitante: 'combinado-externo@rbac420.invalid',
        numero_imovel: '100',
        descricao_ocorrencia: 'Comprovação escrita SVO do gestor combinado.',
        data_hora_ocorrencia: new Date('2026-12-06T10:00:00-03:00'),
        ciencia_aviso_privacidade: true,
        versao_aviso_privacidade: '2026-11-v1',
      });
      await trx('solicitacoes_svo_credenciais_externas').insert({
        solicitacao_id: Number(solSvo.id),
        segredo_digest: 'a'.repeat(64),
        algoritmo_digest: 'HMAC-SHA-256',
        versao_credencial: 1,
        chave_idempotencia_criacao: randomUUID(),
        payload_criacao_digest: 'b'.repeat(64),
      });
      return Number(solSvo.id);
    });

    // Escrita ADM autorizada funciona e persiste autoria e auditoria; escrita SVO permanece bloqueada sem associação
    await api().patch(`/api/solicitacoes-viagem/${solAdmId}/aprovar`).auth(token, { type: 'bearer' }).expect(200);
    expect((await owner('solicitacoes_viagem').where({ id: solAdmId }).first('status'))?.status).toBe('APROVADA');
    expect(await owner('auditorias').where({ usuario_id: usuarioId, modulo: 'SOLICITACOES_VIAGEM' })
      .whereLike('acao', `APROVOU_SOLICITACAO_VIAGEM id=${solAdmId}%`)).toHaveLength(1);

    await api().patch(`/api/solicitacoes-viagem/${solAdmId}/recusar`).auth(token, { type: 'bearer' })
      .send({ motivo_recusa: 'Sem permissão' }).expect(403);
    await api().patch(`/api/solicitacoes-svo/${solSvoId}/iniciar-analise`).auth(token, { type: 'bearer' }).expect(403);
    expect((await owner('solicitacoes_svo_dados_externos').where({ solicitacao_id: solSvoId })
      .first('analise_iniciada_em'))?.analise_iniciada_em).toBeNull();

    // Associa a conta personalizada à unidade SVO via API oficial
    await api()
      .post(`/api/unidades/${unidadeSvoId}/gestores`)
      .auth(adminToken, { type: 'bearer' })
      .send({ gestor_id: usuarioId })
      .expect(201);

    // Agora consulta e escrita gerencial SVO passam a funcionar com persistência e autoria corretas
    const authDepois = await api().get('/api/auth/autorizacao').auth(token, { type: 'bearer' }).expect(200);
    expect(authDepois.body.associado_svo).toBe(true);
    await api().get('/api/solicitacoes-svo').auth(token, { type: 'bearer' }).expect(200);
    await api().patch(`/api/solicitacoes-svo/${solSvoId}/iniciar-analise`).auth(token, { type: 'bearer' }).expect(200);

    const dadosSvo = await owner('solicitacoes_svo_dados_externos')
      .where({ solicitacao_id: solSvoId }).first('analise_iniciada_em', 'analise_iniciada_por');
    expect(dadosSvo?.analise_iniciada_em).not.toBeNull();
    expect(Number(dadosSvo?.analise_iniciada_por)).toBe(usuarioId);
    expect(await owner('auditorias').where({ usuario_id: usuarioId, modulo: 'SOLICITACOES_SVO' })
      .whereLike('acao', `INICIOU_ANALISE_SOLICITACAO_EXTERNA_SVO id=${solSvoId}%`)).toHaveLength(1);

    // Ações não concedidas permanecem bloqueadas e classe personalizada não gera identidade de motorista
    await api().patch(`/api/solicitacoes-svo/${solSvoId}/confirmar`).auth(token, { type: 'bearer' }).expect(403);
    expect(await owner('motoristas').where({ usuario_id: usuarioId })).toHaveLength(0);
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

    // Subdelegação indireta proibida (D28/D31): delegado não pode atribuir classe que contenha módulo classes
    await api()
      .patch(`/api/classes-acesso/usuarios/${alvo.id}/classe`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ perfil_acesso_id: delegadaId })
      .expect(403);

    // Impacto nominal de classe fora da autoridade do delegado (Administrador original) é bloqueado (404)
    await api()
      .get(`/api/classes-acesso/${legadas.ADMINISTRADOR}/impacto`)
      .auth(tokenDelegado, { type: 'bearer' })
      .expect(404);
  });

  it('Cenário F: blindagem contra escalada indireta por identidade operacional (API + trigger SQL) e parâmetros contraditórios', async () => {
    const limitada = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({ nome: 'Limitada Sem Acesso ' + randomUUID().slice(0, 6), concessoes: [] })
      .expect(201);
    const limitadaId = limitada.body.classe.id as number;

    const conta = await criarContaLegada('SOLICITANTE', 'Conta Identidade Personalizada');
    await api()
      .patch(`/api/classes-acesso/usuarios/${conta.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: limitadaId })
      .expect(200);

    const antes = await owner('usuarios').where({ id: conta.id }).first('perfil', 'perfil_acesso_id', 'versao_autorizacao');
    expect(Number(antes.perfil_acesso_id)).toBe(limitadaId);

    // 1. Altera identidade operacional mantendo perfil_acesso_id -> classe personalizada preservada, sem escalada
    await api()
      .patch(`/api/usuarios/${conta.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil: 'MOTORISTA_FROTA', perfil_acesso_id: limitadaId })
      .expect(200);
    const aposComId = await owner('usuarios').where({ id: conta.id }).first('perfil', 'perfil_acesso_id', 'versao_autorizacao');
    expect(aposComId.perfil).toBe('MOTORISTA_FROTA');
    expect(Number(aposComId.perfil_acesso_id)).toBe(limitadaId);
    expect(Number(aposComId.versao_autorizacao)).toBe(Number(antes.versao_autorizacao));

    // 2. Altera identidade operacional SEM informar perfil_acesso_id -> jamais substitui por classe predefinida
    await api()
      .patch(`/api/usuarios/${conta.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil: 'SOLICITANTE' })
      .expect(200);
    const aposSemId = await owner('usuarios').where({ id: conta.id }).first('perfil', 'perfil_acesso_id', 'versao_autorizacao');
    expect(aposSemId.perfil).toBe('SOLICITANTE');
    expect(Number(aposSemId.perfil_acesso_id)).toBe(limitadaId);
    expect(Number(aposSemId.versao_autorizacao)).toBe(Number(antes.versao_autorizacao));

    // Conta continua sem acesso a criação de solicitações (pois a classe personalizada está vazia)
    const tokenLimitada = (await login(conta.email)).resposta.token;
    await api().get('/api/veiculos').auth(tokenLimitada, { type: 'bearer' }).expect(403);

    // 3. Rejeita perfil gerencial legado em classe personalizada (422)
    await api()
      .patch(`/api/usuarios/${conta.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil: 'GESTOR_FROTA', perfil_acesso_id: limitadaId })
      .expect(422);
    await api()
      .patch(`/api/usuarios/${conta.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil: 'ADMINISTRADOR' })
      .expect(422);

    // 4. Rejeita combinação contraditória de perfil + perfil_acesso_id de classe padrão (422)
    await api()
      .patch(`/api/usuarios/${conta.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil: 'GESTOR_FROTA', perfil_acesso_id: legadas.SOLICITANTE })
      .expect(422);

    // 5. Rejeita perfil PERSONALIZADO sem perfil_acesso_id em conta padrão (422)
    const padrao = await criarContaLegada('SOLICITANTE', 'Conta Padrao Sem Classe');
    await api()
      .patch(`/api/usuarios/${padrao.id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil: 'PERSONALIZADO' })
      .expect(422);

    // 6. Mesmo via UPDATE SQL direto com role app restrita, trigger não troca perfil_acesso_id de conta personalizada e bloqueia perfil gerencial (23514)
    await dbApp('usuarios').where({ id: conta.id }).update({ perfil: 'MOTORISTA_SVO', tipo_usuario: 'MOTORISTA' });
    const aposSql = await owner('usuarios').where({ id: conta.id }).first('perfil', 'perfil_acesso_id');
    expect(aposSql.perfil).toBe('MOTORISTA_SVO');
    expect(Number(aposSql.perfil_acesso_id)).toBe(limitadaId);
    await expect(
      dbApp('usuarios').where({ id: conta.id }).update({ perfil: 'ADMINISTRADOR', tipo_usuario: 'ADMINISTRADOR' }),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('Cenário G: delegado com gestão de usuários não consegue redefinir senha de conta superior ou subdelegar via edição', async () => {
    const classeDelegadaUsers = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({
        nome: 'Delegado Usuarios ' + randomUUID().slice(0, 6),
        concessoes: [
          { codigo: 'usuarios.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL' },
          { codigo: 'usuarios.editar', operacao: 'GLOBAL', alcance: 'GLOBAL' },
          { codigo: 'usuarios.redefinir_senha', operacao: 'GLOBAL', alcance: 'GLOBAL' },
          { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
        ],
      })
      .expect(201);
    const idDelegada = classeDelegadaUsers.body.classe.id as number;
    await api()
      .put(`/api/classes-acesso/${idDelegada}/delegacao`)
      .auth(adminToken, { type: 'bearer' })
      .send({ versaoEsperada: 1, capacidades: ['classes.consultar', 'classes.atribuir'] })
      .expect(200);

    const delegado = await criarContaLegada('SOLICITANTE', 'Delegado Senhas');
    await api()
      .patch(`/api/classes-acesso/usuarios/${delegado.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: idDelegada })
      .expect(200);
    const tokenDelegado = (await login(delegado.email)).resposta.token;

    // Bloqueia redefinição de senha do Administrador original
    await api()
      .patch(`/api/usuarios/${adminId}/senha`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ senha: 'NovaSenha!123456' })
      .expect(403);

    // Bloqueia subdelegação via PATCH /api/usuarios/:id
    const alvo = await criarContaLegada('SOLICITANTE', 'Alvo Subdelegacao');
    const vazia = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({ nome: 'Base Subdeleg ' + randomUUID().slice(0, 6) })
      .expect(201);
    await api()
      .patch(`/api/classes-acesso/usuarios/${alvo.id}/classe`)
      .auth(adminToken, { type: 'bearer' })
      .send({ perfil_acesso_id: vazia.body.classe.id })
      .expect(200);
    await api()
      .patch(`/api/usuarios/${alvo.id}`)
      .auth(tokenDelegado, { type: 'bearer' })
      .send({ perfil_acesso_id: idDelegada })
      .expect(403);
  });

  it('Cenário I: revalidação transacional (carregarAutorizacaoTravada) bloqueia com 409 quando a classe muda durante aquisição de locks', async () => {
    const { carregarAutorizacaoTravada } = await import('../services/autorizacaoService.js');
    const conta = await criarContaLegada('SOLICITANTE', 'Conta Concorrente Lock');
    const classeB = await api()
      .post('/api/classes-acesso')
      .auth(adminToken, { type: 'bearer' })
      .send({ nome: 'Classe Concorrente ' + randomUUID().slice(0, 6) })
      .expect(201);
    const classeBId = classeB.body.classe.id as number;

    // Simula outra transação segurando lock exclusivo na classe antiga enquanto reatribui a conta
    const trxReatribuicao = await owner.transaction();
    try {
      await trxReatribuicao('perfis_acesso').where({ id: legadas.SOLICITANTE }).forUpdate().first('id');
      // A operação concorrente lê perfil_acesso_id = legadas.SOLICITANTE e fica aguardando FOR SHARE em perfis_acesso
      const promessaAutorizacao = dbApp.transaction((trx: Knex.Transaction) => carregarAutorizacaoTravada(conta.id, trx));
      await new Promise((resolve) => setTimeout(resolve, 150));
      // Antes de liberar o lock, reatribui a conta para classeB e commita
      await trxReatribuicao('usuarios')
        .where({ id: conta.id })
        .update({ perfil: 'PERSONALIZADO', tipo_usuario: 'PERSONALIZADO', perfil_acesso_id: classeBId });
      await trxReatribuicao.commit();

      await expect(promessaAutorizacao).rejects.toMatchObject({
        statusCode: 409,
        codigo: 'AUTORIZACAO_CONCORRENTE',
      });
    } catch (erro) {
      if (!trxReatribuicao.isCompleted()) await trxReatribuicao.rollback();
      throw erro;
    }
  });

  it('Cenário J: requisição HTTP cuja sessão foi revogada concorrentemente é bloqueada sob trava (401) mesmo mantendo classe e permissões', async () => {
    const gestor = await criarContaLegada('GESTOR_FROTA', 'Gestor Sessao Concorrente');
    const solicitante = await criarContaLegada('SOLICITANTE', 'Solicitante Sessao Concorrente');
    const [solicitacao] = await owner('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        origem: 'Sede FSPH',
        destino: 'Hospital Concorrente',
        finalidade: 'Teste de revogação concorrente de sessão',
        data_saida_desejada: new Date(Date.now() + 3_600_000),
        data_chegada_desejada: new Date(Date.now() + 7_200_000),
        status: 'PENDENTE_APROVACAO',
      })
      .returning('id');
    const solId = Number(solicitacao.id);
    const token = (await login(gestor.email)).resposta.token;

    // Segura lock exclusivo no registro alvo para interceptar a requisição HTTP após autenticar e antes de autorizarNaTransacao
    const trxTravaAlvo = await owner.transaction();
    try {
      await trxTravaAlvo('solicitacoes_viagem').where({ id: solId }).forUpdate().first('id');
      const [{ pid: pidTrava }] = (
        await trxTravaAlvo.raw<{ rows: Array<{ pid: number }> }>('SELECT pg_backend_pid() AS pid')
      ).rows;

      let respostaPrematura: { status: number; body: unknown } | undefined;
      const promessaAprovacao = api()
        .patch(`/api/solicitacoes-viagem/${solId}/aprovar`)
        .auth(token, { type: 'bearer' })
        .then((r) => {
          respostaPrematura = { status: r.status, body: r.body };
          return r;
        });

      // Sincronização determinística: confirma no PostgreSQL que a requisição HTTP superou autenticar e bloqueou em solicitacoes_viagem FOR UPDATE
      const limite = Date.now() + 5000;
      let bloqueadaNoBanco = false;
      while (Date.now() < limite) {
        if (respostaPrematura) {
          throw new Error(`Aprovação concluiu antes do lock esperado: ${JSON.stringify(respostaPrematura)}`);
        }
        const { rows } = await owner.raw<{ rows: Array<{ pid: number }> }>(
          `SELECT a.pid
           FROM pg_stat_activity a
           WHERE a.datname = current_database()
             AND a.wait_event_type = 'Lock'
             AND ? = ANY(pg_blocking_pids(a.pid))
             AND a.query ILIKE '%solicitacoes_viagem%'
           LIMIT 1`,
          [pidTrava],
        );
        if (rows.length > 0) {
          bloqueadaNoBanco = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(bloqueadaNoBanco).toBe(true);

      // Troca a senha mantendo exatamente a mesma classe e permissões, incrementando versao_sessao enquanto a aprovação aguarda trava
      await auth.alterarPropriaSenha(gestor.id, { senhaAtual: senha, novaSenha: 'NovaSenhaForte!2026' });
      await trxTravaAlvo.commit();

      const resp = await promessaAprovacao;
      expect(resp.status).toBe(401);
      expect((await owner('solicitacoes_viagem').where({ id: solId }).first('status'))?.status).toBe('PENDENTE_APROVACAO');
      expect(await owner('auditorias').where({ usuario_id: gestor.id, modulo: 'SOLICITACOES_VIAGEM' })
        .whereLike('acao', `APROVOU_SOLICITACAO_VIAGEM id=${solId}%`)).toHaveLength(0);
    } catch (erro) {
      if (!trxTravaAlvo.isCompleted()) await trxTravaAlvo.rollback();
      throw erro;
    }
  });

  it('Cenário K: abastecimentos — classes personalizadas (vazia, somente leitura, edição sem exclusão, combinada ADM+SVO) e revogação de sessão', async () => {
    const [vAdm] = await owner('veiculos').insert({
      placa: ('RA' + randomUUID().slice(0, 5)).toUpperCase(),
      modelo: 'Fiorino RBAC', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 2, lotacao_cabine: 2, status: 'DISPONIVEL', km_atual: 100,
    }).returning('id');
    const [vSvo] = await owner('veiculos').insert({
      placa: ('RS' + randomUUID().slice(0, 5)).toUpperCase(),
      modelo: 'Rabecão RBAC', tipo_frota: 'SVO', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 200,
    }).returning('id');
    const motAdmUser = await criarContaLegada('MOTORISTA_FROTA', 'Mot ADM K');
    const motSvoUser = await criarContaLegada('MOTORISTA_SVO', 'Mot SVO K');
    const [motAdm] = await owner('motoristas').insert({
      usuario_id: motAdmUser.id, numero_cnh: String(Math.floor(Math.random() * 1e11)).padStart(11, '0'),
      categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
    }).returning('id');
    const [motSvo] = await owner('motoristas').insert({
      usuario_id: motSvoUser.id, numero_cnh: String(Math.floor(Math.random() * 1e11)).padStart(11, '0'),
      categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL',
    }).returning('id');
    const [absAdm] = await owner('abastecimentos').insert({
      veiculo_id: vAdm.id, motorista_id: motAdm.id, registrado_por_id: adminId,
      data_abastecimento: '2026-12-01', quilometragem: 150, litros: 20, valor_total: 120, posto_combustivel: 'Posto ADM',
    }).returning('id');
    const [absSvo] = await owner('abastecimentos').insert({
      veiculo_id: vSvo.id, motorista_id: motSvo.id, registrado_por_id: adminId,
      data_abastecimento: '2026-12-01', quilometragem: 250, litros: 30, valor_total: 180, posto_combustivel: 'Posto SVO',
    }).returning('id');

    const criarClasse = async (nome: string, concessoes: Array<{ codigo: string; operacao: string; alcance: string }>) => {
      const resp = await api().post('/api/classes-acesso').auth(adminToken, { type: 'bearer' })
        .send({ nome: `${nome} ${randomUUID().slice(0, 6)}`, descricao: nome, concessoes }).expect(201);
      return resp.body.classe;
    };
    const criarUsuarioNaClasse = async (classeId: number, prefixo: string) => {
      const email = `${prefixo}.${randomUUID().slice(0, 8)}@rbac420.invalid`;
      const resp = await api().post('/api/usuarios').auth(adminToken, { type: 'bearer' })
        .send({ nome: prefixo, email, senha, perfil_acesso_id: classeId }).expect(201);
      return { id: resp.body.id as number, token: (await login(email)).resposta.token };
    };

    // 1. Classe vazia: negada em consulta, criação, edição e exclusão
    const classeVazia = await criarClasse('Vazia Abast', []);
    const userVazio = await criarUsuarioNaClasse(classeVazia.id, 'vazio-abast');
    await api().get('/api/abastecimentos').auth(userVazio.token, { type: 'bearer' }).expect(403);
    await api().patch(`/api/abastecimentos/${absAdm.id}`).auth(userVazio.token, { type: 'bearer' }).send({ litros: 21 }).expect(403);
    await api().delete(`/api/abastecimentos/${absAdm.id}`).auth(userVazio.token, { type: 'bearer' }).send({ motivo: 'Sem permissão' }).expect(403);

    // 2. Classe somente leitura: consulta vê pode_alterar=false; mutações respondem 403
    const classeLeitura = await criarClasse('Leitura Abast', [
      { codigo: 'abastecimentos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
    ]);
    const userLeitura = await criarUsuarioNaClasse(classeLeitura.id, 'leitura-abast');
    const listaLeitura = await api().get(`/api/abastecimentos?veiculo_id=${vAdm.id}`).auth(userLeitura.token, { type: 'bearer' }).expect(200);
    expect(listaLeitura.body.dados[0]).toMatchObject({ id: absAdm.id, pode_alterar: false, pode_editar: false, pode_excluir: false });
    await api().patch(`/api/abastecimentos/${absAdm.id}`).auth(userLeitura.token, { type: 'bearer' }).send({ litros: 22 }).expect(403);
    await api().delete(`/api/abastecimentos/${absAdm.id}`).auth(userLeitura.token, { type: 'bearer' }).send({ motivo: 'Somente leitura' }).expect(403);

    // 3. Classe combinada ADM+SVO com edição ADM/OPERACAO e SVO/UNIDADES (sem exclusão): exige vínculo SVO e nega DELETE
    const classeCombinada = await criarClasse('Edita Abast Combinado', [
      { codigo: 'abastecimentos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
      { codigo: 'abastecimentos.consultar', operacao: 'SVO', alcance: 'UNIDADES' },
      { codigo: 'abastecimentos.editar', operacao: 'ADM', alcance: 'OPERACAO' },
      { codigo: 'abastecimentos.editar', operacao: 'SVO', alcance: 'UNIDADES' },
    ]);
    const userCombinado = await criarUsuarioNaClasse(classeCombinada.id, 'comb-abast');

    const listaAntes = await api().get(`/api/abastecimentos?veiculo_id=${vAdm.id}`).auth(userCombinado.token, { type: 'bearer' }).expect(200);
    expect(listaAntes.body.dados[0]).toMatchObject({ id: absAdm.id, pode_editar: true, pode_excluir: false, pode_alterar: true });
    await api().patch(`/api/abastecimentos/${absAdm.id}`).auth(userCombinado.token, { type: 'bearer' }).send({ litros: 23 }).expect(200);
    await api().delete(`/api/abastecimentos/${absAdm.id}`).auth(userCombinado.token, { type: 'bearer' }).send({ motivo: 'Sem capacidade excluir' }).expect(403);
    // Sem associação à unidade SVO: 403 em SVO
    await api().patch(`/api/abastecimentos/${absSvo.id}`).auth(userCombinado.token, { type: 'bearer' }).send({ litros: 31 }).expect(403);

    // Associa à unidade SVO -> libera edição SVO; depois edita classe removendo permissão -> revoga sessão antiga (401)
    await api().post(`/api/unidades/${unidadeSvoId}/gestores`).auth(adminToken, { type: 'bearer' })
      .send({ gestor_id: userCombinado.id }).expect(201);
    await api().patch(`/api/abastecimentos/${absSvo.id}`).auth(userCombinado.token, { type: 'bearer' }).send({ litros: 32 }).expect(200);

    await api().patch(`/api/classes-acesso/${classeCombinada.id}`).auth(adminToken, { type: 'bearer' }).send({
      versaoEsperada: classeCombinada.versao_permissoes,
      concessoes: [{ codigo: 'abastecimentos.consultar', operacao: 'ADM', alcance: 'OPERACAO' }],
    }).expect(200);
    await api().patch(`/api/abastecimentos/${absAdm.id}`).auth(userCombinado.token, { type: 'bearer' }).send({ litros: 24 }).expect(401);
  });
});
