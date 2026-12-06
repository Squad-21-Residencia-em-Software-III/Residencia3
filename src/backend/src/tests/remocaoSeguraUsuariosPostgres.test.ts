import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import { auditoriaModel } from '../models/auditoriaModel';
import { usuarioModel } from '../models/usuarioModel';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

const habilitado = process.env.REMOCAO_SEGURA_USUARIOS_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(5).toString('hex');

const assinar = (id: number, perfil: Perfil, versaoSessao = 1) => {
  const agora = Math.floor(Date.now() / 1000);
  return jwt.sign({ typ: 'access', sid: randomUUID(), perfil, sv: versaoSessao, sessao_exp: agora + 3600 }, env.jwtSecret, {
    algorithm: 'HS256',
    issuer: 'fsph-frotas-api',
    audience: 'fsph-frotas-web',
    subject: String(id),
    expiresIn: 1800,
  });
};

describe.skipIf(!habilitado)('SCRUM-408 — Remoção segura de usuários em PostgreSQL 18 (HTTP + DB)', () => {
  usarBancoComExclusividade();

  let adminDb: Knex;
  let adminPrincipalId: number;
  let tokenAdmin: string;
  let unidadeAdmId: number;
  let equipeSvoId: number;
  const idsUsuariosCriados: number[] = [];
  const idsSolicitacoes: number[] = [];

  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST ?? '')) {
      throw new Error('Execute exclusivamente em PostgreSQL descartável em loopback.');
    }
    adminDb = knex({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT || 5432),
        database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
        password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
        ssl: false,
      },
      pool: { min: 0, max: 2 },
    });

    if (process.env.POSTGRES_APP_USER) {
      const { rows: [ident] } = await db.raw('SELECT current_user AS role');
      expect(ident.role).toBe(process.env.POSTGRES_APP_USER);
    }

    const senhaHash = await bcrypt.hash('SenhaForte@408', 4);
    const [admin] = await adminDb('usuarios')
      .insert({
        nome: `Admin Principal 408 ${nonce()}`,
        email: `admin408-${nonce()}@exemplo.invalid`,
        senha: senhaHash,
        perfil: PERFIS.ADMINISTRADOR,
        tipo_usuario: PERFIS.ADMINISTRADOR,
        ativo: true,
      })
      .returning(['id', 'versao_sessao']);
    adminPrincipalId = admin.id;
    idsUsuariosCriados.push(adminPrincipalId);
    tokenAdmin = assinar(adminPrincipalId, PERFIS.ADMINISTRADOR, admin.versao_sessao);

    let uAdm = await adminDb('unidades').where({ nome: UNIDADES.HEMOSE }).first('id');
    if (!uAdm) [uAdm] = await adminDb('unidades').insert({ nome: UNIDADES.HEMOSE }).returning('id');
    unidadeAdmId = uAdm.id;

    const [eq] = await adminDb('equipes_svo')
      .insert({ nome_equipe: `Equipe Sintética 408 ${nonce()}` })
      .returning('id');
    equipeSvoId = eq.id;
  });

  afterAll(async () => {
    if (adminDb) {
      await adminDb.transaction(async (trx) => {
        if (idsSolicitacoes.length) {
          await trx('solicitacoes_viagem').whereIn('id', idsSolicitacoes).del();
        }
        await trx('equipes_svo_integrantes').where({ equipe_id: equipeSvoId }).del();
        await trx('equipes_svo').where({ id: equipeSvoId }).del();
        if (idsUsuariosCriados.length) {
          await trx('push_subscriptions').whereIn('usuario_id', idsUsuariosCriados).del();
          await trx('gestores_unidades').whereIn('usuario_id', idsUsuariosCriados).del();
          await trx('auditorias').whereIn('usuario_id', idsUsuariosCriados).del();
          await trx('notificacoes').whereIn('usuario_id', idsUsuariosCriados).del();
          const demaisIds = idsUsuariosCriados.filter((uid) => uid !== adminPrincipalId);
          if (demaisIds.length) {
            await trx('usuarios').whereIn('id', demaisIds).del();
          }
          // O banco descartável conserva o último administrador, inclusive após a limpeza.
          await trx('usuarios').where({ id: adminPrincipalId }).whereExists(
            trx('usuarios').select('id').where({ perfil: PERFIS.ADMINISTRADOR, ativo: true })
              .whereNot({ id: adminPrincipalId }),
          ).del();
        }
      });
      await adminDb.destroy();
    }
    await db.destroy();
  });

  async function criarUsuarioBanco(perfil: Perfil, email: string, senhaPlano = 'SenhaForte@408') {
    const hash = await bcrypt.hash(senhaPlano, 4);
    const [u] = await adminDb('usuarios')
      .insert({
        nome: `Usuário Sintético ${nonce()}`,
        email,
        senha: hash,
        perfil,
        tipo_usuario: perfil === PERFIS.MOTORISTA_FROTA || perfil === PERFIS.MOTORISTA_SVO ? 'MOTORISTA' : perfil,
        ativo: true,
      })
      .returning(['id', 'versao_sessao']);
    idsUsuariosCriados.push(u.id);
    return { id: u.id as number, versao: u.versao_sessao as number };
  }

  it('remove fisicamente conta sem vínculos, revoga sessão/push e impede exclusão física de conta com histórico (arquivamento seguro + reuso de e-mail)', async () => {
    // 1. Conta sem nenhum vínculo + assinatura push -> EXCLUSAO_FISICA
    const emailLimpo = `sem-vinculo-${nonce()}@exemplo.invalid`;
    const contaLimpa = await criarUsuarioBanco(PERFIS.SOLICITANTE, emailLimpo);
    const tokenLimpa = assinar(contaLimpa.id, PERFIS.SOLICITANTE, contaLimpa.versao);

    await adminDb('push_subscriptions').insert({
      usuario_id: contaLimpa.id,
      endpoint: `https://push.exemplo.invalid/sub/${nonce()}`,
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      auth: 'tBHItJI5svbpez7KI4CCXg',
      status: 'ATIVA',
      ativa: true,
    });

    const elegLimpa = await request(app)
      .get(`/api/usuarios/${contaLimpa.id}/elegibilidade-remocao`)
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(elegLimpa.status).toBe(200);
    expect(elegLimpa.body).toMatchObject({
      pode_remover: true,
      estrategia_permitida: 'EXCLUSAO_FISICA',
      possui_assinaturas_push: 1,
    });

    const delLimpa = await request(app)
      .delete(`/api/usuarios/${contaLimpa.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Conta cadastrada por engano sem uso operacional', estrategia: 'EXCLUSAO_FISICA' });
    expect(delLimpa.status).toBe(200);
    expect(delLimpa.body).toMatchObject({ id: contaLimpa.id, estrategia: 'EXCLUSAO_FISICA', push_removidos: 1 });

    // Linha apagada fisicamente, push removido e sessão antiga recusada (401)
    expect(await adminDb('usuarios').where({ id: contaLimpa.id }).first()).toBeUndefined();
    expect(await adminDb('push_subscriptions').where({ usuario_id: contaLimpa.id })).toHaveLength(0);
    const meAposFisica = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenLimpa}`);
    expect(meAposFisica.status).toBe(401);

    // 2. Conta com histórico (login real + solicitação concluída + push)
    const emailHist = `historico-${nonce()}@exemplo.invalid`;
    const contaHist = await criarUsuarioBanco(PERFIS.SOLICITANTE, emailHist, 'SenhaHist@408');

    const loginHist = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: emailHist, senha: 'SenhaHist@408' });
    expect(loginHist.status).toBe(200);
    const tokenHist = loginHist.body.token as string;
    const cookiesHist = (loginHist.headers['set-cookie'] ?? []) as unknown as string[];
    const csrfMatch = cookiesHist.join('; ').match(/(?:__Host-)?csrfToken=([^;]+)/);
    const csrfHist = csrfMatch?.[1] ?? '';

    const [sol] = await adminDb('solicitacoes_viagem')
      .insert({
        solicitante_id: contaHist.id,
        unidade_id: unidadeAdmId,
        origem: 'Origem Histórica',
        destino: 'Destino Histórico',
        finalidade: 'Finalidade histórica preservada',
        data_saida_desejada: new Date(Date.now() - 86400_000),
        status: 'CONCLUIDA',
      })
      .returning('id');
    idsSolicitacoes.push(sol.id);

    await adminDb('push_subscriptions').insert({
      usuario_id: contaHist.id,
      endpoint: `https://push.exemplo.invalid/sub/${nonce()}`,
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      auth: 'tBHItJI5svbpez7KI4CCXg',
      status: 'ATIVA',
      ativa: true,
    });

    // Tentativa de exclusão física -> 409 EXCLUSAO_FISICA_BLOQUEADA
    const bloqFisica = await request(app)
      .delete(`/api/usuarios/${contaHist.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Tentativa física indevida em conta com histórico', estrategia: 'EXCLUSAO_FISICA' });
    expect(bloqFisica.status).toBe(409);
    expect(bloqFisica.body.codigo).toBe('EXCLUSAO_FISICA_BLOQUEADA');

    // Arquivamento definitivo seguro -> 200
    const arq = await request(app)
      .delete(`/api/usuarios/${contaHist.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Desligamento definitivo do servidor mantendo auditoria', estrategia: 'ARQUIVAMENTO_DEFINITIVO' });
    expect(arq.status).toBe(200);
    expect(arq.body).toMatchObject({ id: contaHist.id, estrategia: 'ARQUIVAMENTO_DEFINITIVO', push_removidos: 1 });

    // Histórico e auditoria preservados intactos; push removido
    expect(await adminDb('solicitacoes_viagem').where({ id: sol.id, solicitante_id: contaHist.id }).first()).toBeTruthy();
    expect(await adminDb('push_subscriptions').where({ usuario_id: contaHist.id })).toHaveLength(0);

    // Sessão antiga (access e refresh com CSRF válido) e novo login imediatamente recusados (401)
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenHist}`)).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/auth/refresh')
          .set('Origin', 'http://localhost:5173')
          .set('X-CSRF-Token', csrfHist)
          .set('Cookie', cookiesHist)
      ).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/auth/login')
          .set('Origin', 'http://localhost:5173')
          .send({ email: emailHist, senha: 'SenhaHist@408' })
      ).status,
    ).toBe(401);

    const emailReservado = `removido+${contaHist.id}@arquivado.fsph.invalid`;
    const loginArquivado = await request(app).post('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: emailReservado, senha: 'SenhaHist@408' });
    expect(loginArquivado.status).toBe(401);
    const cadastroReservado = await request(app).post('/api/usuarios')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ nome: 'Cadastro reservado', email: emailReservado, senha: 'SenhaForte@408', perfil: PERFIS.SOLICITANTE });
    expect(cadastroReservado.status).toBe(400);

    // Reativação via API (409) e via SQL direto (trigger 23514) bloqueadas
    const reativar = await request(app)
      .patch(`/api/usuarios/${contaHist.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ ativo: true });
    expect(reativar.status).toBe(409);
    expect(reativar.body.codigo).toBe('USUARIO_REMOVIDO');
    await expect(
      adminDb('usuarios').where({ id: contaHist.id }).update({ ativo: true, removido_em: null }),
    ).rejects.toMatchObject({ code: '23514' });

    // Some da listagem padrão e aparece em somente_removidos=true
    const listaPadrao = await request(app).get('/api/usuarios?limite=100').set('Authorization', `Bearer ${tokenAdmin}`);
    expect(listaPadrao.body.dados.some((u: { id: number }) => u.id === contaHist.id)).toBe(false);
    const listaRemovidos = await request(app)
      .get('/api/usuarios?somente_removidos=true&limite=100')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(listaRemovidos.body.dados.some((u: { id: number }) => u.id === contaHist.id)).toBe(true);

    // Reuso do mesmo e-mail cria NOVA identidade sem misturar com o histórico da conta antiga!
    const novoMesmoEmail = await request(app)
      .post('/api/usuarios')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        nome: 'Novo Usuário Mesmo E-mail',
        email: emailHist,
        senha: 'NovaSenha@408',
        perfil: PERFIS.SOLICITANTE,
      });
    expect(novoMesmoEmail.status).toBe(201);
    const novoId = novoMesmoEmail.body.id as number;
    idsUsuariosCriados.push(novoId);
    expect(novoId).not.toBe(contaHist.id);
    const solPreservada = await adminDb('solicitacoes_viagem').where({ id: sol.id }).first();
    expect(solPreservada.solicitante_id).toBe(contaHist.id);
  });

  it('protege último admin, gestor/integrante ativo, serializa concorrência de vínculo/remoção e bloqueia rollback da migration', async () => {
    // 1. Própria conta -> 422; último administrador ativo protegido na API (409) e no banco (trigger 23514)
    const propria = await request(app)
      .delete(`/api/usuarios/${adminPrincipalId}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Tentativa própria' });
    expect(propria.status).toBe(422);

    const elegUltimoAdmin = await request(app)
      .get(`/api/usuarios/${adminPrincipalId}/elegibilidade-remocao`)
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(elegUltimoAdmin.status).toBe(200);
    expect(elegUltimoAdmin.body.pode_remover).toBe(false);
    expect(elegUltimoAdmin.body.bloqueios.map((b: { codigo: string }) => b.codigo)).toEqual(
      expect.arrayContaining(['AUTO_REMOCAO_PROIBIDA', 'ULTIMO_ADMINISTRADOR_ATIVO']),
    );

    const desativarPropria = await request(app)
      .patch(`/api/usuarios/${adminPrincipalId}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ ativo: false });
    expect(desativarPropria.status).toBe(422);

    // 2. Perfil sem autorização -> 403
    const sol = await criarUsuarioBanco(PERFIS.SOLICITANTE, `sol408-${nonce()}@exemplo.invalid`);
    const tokenSol = assinar(sol.id, PERFIS.SOLICITANTE, sol.versao);
    const semPerm = await request(app)
      .delete(`/api/usuarios/${adminPrincipalId}`)
      .set('Authorization', `Bearer ${tokenSol}`)
      .send({ motivo: 'Tentativa sem permissão' });
    expect(semPerm.status).toBe(403);

    // Trigger no PostgreSQL impede arquivar o último administrador ativo mesmo via SQL direto (23514)
    await expect(
      adminDb('usuarios')
        .where({ id: adminPrincipalId })
        .update({
          ativo: false,
          removido_em: adminDb.fn.now(),
          removido_por: sol.id,
          motivo_remocao: 'Tentativa SQL de arquivar último admin ativo',
          email_removido_sha256: 'a'.repeat(64),
          email: `removido+${adminPrincipalId}@arquivado.fsph.invalid`,
        }),
    ).rejects.toMatchObject({ code: '23514' });

    // 3. Integrante ativo em equipe SVO -> bloqueado com 409 COMPROMISSO_OPERACIONAL_ATIVO
    const integrante = await criarUsuarioBanco(PERFIS.INTEGRANTE_SVO, `int408-${nonce()}@exemplo.invalid`);
    await adminDb('equipes_svo_integrantes').insert({
      equipe_id: equipeSvoId,
      usuario_id: integrante.id,
      vinculado_em: adminDb.fn.now(),
    });
    const bloqInt = await request(app)
      .delete(`/api/usuarios/${integrante.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Tentativa com equipe SVO ativa' });
    expect(bloqInt.status).toBe(409);
    expect(bloqInt.body.codigo).toBe('COMPROMISSO_OPERACIONAL_ATIVO');

    // 4. Concorrência: associar gestor à unidade vs remover o mesmo usuário simultaneamente!
    const gestorConcorrente = await criarUsuarioBanco(PERFIS.GESTOR_FROTA, `conc408-${nonce()}@exemplo.invalid`);
    const [resAssoc, resRem] = await Promise.all([
      request(app)
        .post(`/api/unidades/${unidadeAdmId}/gestores`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ usuario_id: gestorConcorrente.id }),
      request(app)
        .delete(`/api/usuarios/${gestorConcorrente.id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ motivo: 'Remoção concorrente com associação de unidade' }),
    ]);

    // Nunca podem ambos suceder: um bloqueia o outro de forma determinística
    const assocVenceu = resAssoc.status === 200 || resAssoc.status === 201;
    const remVenceu = resRem.status === 200;
    expect(assocVenceu && remVenceu).toBe(false);
    expect(assocVenceu || remVenceu).toBe(true);
    if (assocVenceu) {
      expect(resRem.status).toBe(409);
      expect(resRem.body.codigo).toBe('COMPROMISSO_OPERACIONAL_ATIVO');
    } else {
      expect([400, 404]).toContain(resAssoc.status);
    }

    // 5. Auditoria sem e-mail/nome sensível
    const audits = await adminDb('auditorias')
      .where({ usuario_id: adminPrincipalId, modulo: 'USUARIOS' })
      .where((w) =>
        w.where('acao', 'like', 'REMOVEU_USUARIO_FISICAMENTE%').orWhere('acao', 'like', 'ARQUIVOU_USUARIO_DEFINITIVAMENTE%'),
      );
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audits)).not.toContain('@exemplo.invalid');

    // 6. Rollback da migration 408 bloqueado enquanto existir conta arquivada
    await expect(
      adminDb.migrate.down({
        directory: path.resolve(process.cwd(), 'database/migrations'),
        name: '20261206160000_scrum_408_remocao_segura_usuarios.js',
      }),
    ).rejects.toThrow(/SCRUM-408: rollback bloqueado/);
  });
  it('protege o último administrador também em transações SQL com snapshot antigo', async () => {
    const segundo = await criarUsuarioBanco(PERFIS.ADMINISTRADOR, `adm-snapshot-${nonce()}@exemplo.invalid`);
    const antigo = await db.transaction({ isolationLevel: 'repeatable read' });
    try {
      expect(await antigo('usuarios').where({ perfil: PERFIS.ADMINISTRADOR, ativo: true })).toHaveLength(2);
      expect(await adminDb('usuarios').where({ id: segundo.id }).update({ ativo: false })).toBe(1);
      await expect(antigo('usuarios').where({ id: adminPrincipalId }).update({ ativo: false }))
        .rejects.toMatchObject({ code: '40001' });
    } finally {
      await antigo.rollback();
    }
    expect(await adminDb('usuarios').where({ perfil: PERFIS.ADMINISTRADOR, ativo: true }))
      .toEqual([expect.objectContaining({ id: adminPrincipalId })]);
  });

  it('serializa desativações cruzadas e revalida a autoridade da requisição que esperou', async () => {
    const a = await criarUsuarioBanco(PERFIS.ADMINISTRADOR, `adm-a-${nonce()}@exemplo.invalid`);
    const b = await criarUsuarioBanco(PERFIS.ADMINISTRADOR, `adm-b-${nonce()}@exemplo.invalid`);
    const desativar = (ator: typeof a, alvo: typeof a) => request(app).patch(`/api/usuarios/${alvo.id}`)
      .set('Authorization', `Bearer ${assinar(ator.id, PERFIS.ADMINISTRADOR, ator.versao)}`)
      .send({ ativo: false });
    const respostas = await Promise.all([desativar(a, b), desativar(b, a)]);
    expect(respostas.map(({ status }) => status).sort()).toEqual([200, 403]);
    expect(await adminDb('usuarios').whereIn('id', [a.id, b.id]).where({ ativo: true })).toHaveLength(1);
  });

  it('protege motorista reservado e designação em ordem terminal vinculada a deslocamento vigente', async () => {
    const condutor = await criarUsuarioBanco(PERFIS.MOTORISTA_SVO, `motorista-${nonce()}@exemplo.invalid`);
    const integrante = await criarUsuarioBanco(PERFIS.INTEGRANTE_SVO, `designado-${nonce()}@exemplo.invalid`);
    const trx = await db.transaction();
    try {
      const [veiculo] = await trx('veiculos').insert({
        placa: nonce().slice(0, 7).toUpperCase(), modelo: 'Teste SCRUM-408', tipo_frota: 'SVO',
        capacidade_maxima: 4, lotacao_cabine: 3, km_atual: 1000, status: 'EM_USO',
      }).returning('id');
      const [motorista] = await trx('motoristas').insert({
        usuario_id: condutor.id, numero_cnh: nonce(), categoria_cnh: 'B', validade_cnh: '2099-12-31',
        tipo_motorista: 'SVO', status: 'DISPONIVEL',
      }).returning('id');
      const recursos = { motorista_id: motorista.id, veiculo_id: veiculo.id };
      const agora = new Date();
      const ordens: number[] = [];
      for (const status of ['CANCELADA', 'ALOCADA']) {
        const [solicitacao] = await trx('solicitacoes_svo').insert({
          registrante_id: adminPrincipalId, dados_solicitante: 'Dados sintéticos', local_ocorrencia: 'Local de teste',
          status: 'CONFIRMADA', confirmado_por: adminPrincipalId, confirmado_em: agora,
        }).returning('id');
        const [ordem] = await trx('ordens_svo').insert({ solicitacao_id: solicitacao.id, status, ...recursos })
          .returning('id');
        ordens.push(ordem.id);
      }
      await trx('ordens_svo_integrantes').insert({
        ordem_id: ordens[0], equipe_id: equipeSvoId, usuario_id: integrante.id, designado_por: adminPrincipalId,
      });
      const bloqueios = async (id: number) => (await usuarioModel.inspecionarDependenciasRemocao(id, trx))
        .bloqueios.map(({ codigo }) => codigo);

      expect(await bloqueios(condutor.id)).toContain('OPERACAO_SVO_MOTORISTA_ATIVA');
      expect(await bloqueios(integrante.id)).toEqual([]);
      const [deslocamento] = await trx('deslocamentos_svo').insert({
        ...recursos, status: 'EM_CURSO', km_inicial: 1000, iniciado_por: condutor.id, data_hora_saida: agora,
      }).returning('id');
      await trx('deslocamentos_svo_ordens').insert(ordens.map((ordem_svo_id) => ({
        ordem_svo_id, deslocamento_svo_id: deslocamento.id, vinculado_por: adminPrincipalId,
      })));
      await trx('ordens_svo').where({ id: ordens[1] }).update({ status: 'CANCELADA' });

      expect(await bloqueios(integrante.id)).toEqual(['DESIGNACAO_ORDEM_SVO_ATIVA']);
      expect(await bloqueios(condutor.id)).toContain('OPERACAO_SVO_MOTORISTA_ATIVA');
      await trx('deslocamentos_svo').where({ id: deslocamento.id }).update({ status: 'CANCELADO' });
      expect(await bloqueios(integrante.id)).toEqual([]);
      expect(await bloqueios(condutor.id)).toEqual([]);
      expect((await usuarioModel.inspecionarDependenciasRemocao(integrante.id, trx)).dependencias_historicas)
        .toEqual(expect.arrayContaining([expect.objectContaining({ categoria: 'EQUIPES_E_DESIGNACOES_SVO' })]));
    } finally {
      await trx.rollback();
    }
  });

  it('reverte exclusão física e remoção de push quando a gravação de auditoria falha', async () => {
    const alvo = await criarUsuarioBanco(PERFIS.SOLICITANTE, `rollback-${nonce()}@exemplo.invalid`);
    await adminDb('push_subscriptions').insert({
      usuario_id: alvo.id,
      endpoint: `https://push.exemplo.invalid/sub/${nonce()}`,
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      auth: 'tBHItJI5svbpez7KI4CCXg',
      status: 'ATIVA',
      ativa: true,
    });
    const auditoria = vi.spyOn(auditoriaModel, 'registrar').mockRejectedValueOnce(new Error('Falha de auditoria sintética'));
    try {
      const resposta = await request(app).delete(`/api/usuarios/${alvo.id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ motivo: 'Testar atomicidade da auditoria', estrategia: 'EXCLUSAO_FISICA' });
      expect(resposta.status).toBe(500);
      expect(auditoria).toHaveBeenCalledOnce();
      expect(await adminDb('usuarios').where({ id: alvo.id }).first()).toMatchObject({ ativo: true, removido_em: null });
      expect(await adminDb('push_subscriptions').where({ usuario_id: alvo.id })).toHaveLength(1);
    } finally {
      auditoria.mockRestore();
    }
  });

});
