import { randomBytes } from 'node:crypto';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { configNotificacoes } from '../config/notificacoes';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import { auditoriaModel } from '../models/auditoriaModel';
import { notificacaoModel } from '../models/notificacaoModel';
import { notificacaoOutboxModel } from '../models/notificacaoOutboxModel';
import { escopoDasNotificacoes } from '../services/notificacaoService';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

const habilitado = process.env.EXCLUSAO_LOGICA_POSTGRES_TESTS === '1';
const sufixo = () => randomBytes(5).toString('hex');

const assinar = (id: number, perfil: Perfil, versaoSessao = 1) => {
  const agora = Math.floor(Date.now() / 1000);
  return jwt.sign({ typ: 'access', perfil, sv: versaoSessao, sessao_exp: agora + 3600 }, env.jwtSecret, {
    algorithm: 'HS256',
    issuer: 'fsph-frotas-api',
    audience: 'fsph-frotas-web',
    subject: String(id),
    expiresIn: 1800,
  });
};

describe.skipIf(!habilitado)('SCRUM-317 — Exclusão lógica em PostgreSQL descartável (HTTP + DB)', () => {
  usarBancoComExclusividade();
  let adminDb: Knex;
  let adminId: number;
  let solicitanteId: number;
  let outroSolicitanteId: number;
  let gestorSvoId: number;
  let gestorSvoSemUnidadeId: number;
  let motoristaUsuarioId: number;
  let unidadeAdmId: number;
  let veiculoId: number;
  let motoristaId: number;

  const idsUsuarios: number[] = [];
  const idsSolicitacoesAdm: number[] = [];
  const idsSolicitacoesSvo: number[] = [];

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
      pool: { min: 0, max: 4 },
    });

    // Garante que o app está conectado com a role restrita quando configurada
    if (process.env.POSTGRES_APP_USER) {
      const { rows: [ident] } = await db.raw('SELECT current_user AS role');
      expect(ident.role).toBe(process.env.POSTGRES_APP_USER);
    }

    const criarUsuario = async (perfil: Perfil, tipo: string = perfil) => {
      const [u] = await adminDb('usuarios')
        .insert({
          nome: `Usuário Sintético ${sufixo()}`,
          email: `scrum317-${sufixo()}@exemplo.invalid`,
          senha: 'hash-sintetico-teste',
          perfil,
          tipo_usuario: tipo,
          ativo: true,
        })
        .returning('id');
      idsUsuarios.push(u.id);
      return u.id as number;
    };

    adminId = await criarUsuario(PERFIS.ADMINISTRADOR);
    solicitanteId = await criarUsuario(PERFIS.SOLICITANTE);
    outroSolicitanteId = await criarUsuario(PERFIS.SOLICITANTE);
    gestorSvoId = await criarUsuario(PERFIS.GESTOR_SVO);
    gestorSvoSemUnidadeId = await criarUsuario(PERFIS.GESTOR_SVO);
    motoristaUsuarioId = await criarUsuario(PERFIS.MOTORISTA_FROTA, 'MOTORISTA');

    let unidadeAdm = await adminDb('unidades').where({ nome: UNIDADES.HEMOSE }).first('id');
    if (!unidadeAdm) {
      [unidadeAdm] = await adminDb('unidades').insert({ nome: UNIDADES.HEMOSE }).returning('id');
    }
    unidadeAdmId = unidadeAdm.id;

    let unidadeSvo = await adminDb('unidades').where({ nome: UNIDADES.SVO }).first('id');
    if (!unidadeSvo) {
      [unidadeSvo] = await adminDb('unidades').insert({ nome: UNIDADES.SVO }).returning('id');
    }
    await adminDb('gestores_unidades')
      .insert({ usuario_id: gestorSvoId, unidade_id: unidadeSvo.id })
      .onConflict(['usuario_id', 'unidade_id'])
      .ignore();

    const [v] = await adminDb('veiculos')
      .insert({
        placa: `T317${randomBytes(2).toString('hex').slice(0, 3).toUpperCase()}`,
        modelo: 'Veículo Sintético 317',
        tipo_frota: 'ADMINISTRATIVA',
        capacidade_maxima: 4,
        lotacao_cabine: 4,
        status: 'DISPONIVEL',
      })
      .returning('id');
    veiculoId = v.id;

    const [m] = await adminDb('motoristas')
      .insert({
        usuario_id: motoristaUsuarioId,
        numero_cnh: String(Math.floor(10000000000 + Math.random() * 89999999999)),
        categoria_cnh: 'B',
        validade_cnh: '2030-12-31',
        tipo_motorista: 'FROTA',
      })
      .returning('id');
    motoristaId = m.id;
  });

  afterAll(async () => {
    if (adminDb) {
      await adminDb.transaction(async (trx) => {
        if (idsSolicitacoesAdm.length) {
          await trx('notificacao_outbox')
            .where({ referencia_tipo: 'SOLICITACAO_VIAGEM' })
            .whereIn('referencia_id', idsSolicitacoesAdm)
            .del();
          await trx('notificacoes')
            .where({ referencia_tipo: 'SOLICITACAO_VIAGEM' })
            .whereIn('referencia_id', idsSolicitacoesAdm)
            .del();
          await trx('viagens_frota').whereIn('solicitacao_id', idsSolicitacoesAdm).del();
          await trx('solicitacoes_viagem').whereIn('id', idsSolicitacoesAdm).del();
        }
        if (idsSolicitacoesSvo.length) {
          await trx('notificacao_outbox')
            .where({ referencia_tipo: 'SOLICITACAO_SVO' })
            .whereIn('referencia_id', idsSolicitacoesSvo)
            .del();
          await trx('notificacoes')
            .where({ referencia_tipo: 'SOLICITACAO_SVO' })
            .whereIn('referencia_id', idsSolicitacoesSvo)
            .del();
          await trx('ordens_svo').whereIn('solicitacao_id', idsSolicitacoesSvo).del();
          await trx('solicitacoes_svo_recuperacoes_tentativa').whereIn('solicitacao_id', idsSolicitacoesSvo).del();
          await trx('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', idsSolicitacoesSvo).del();
          await trx('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', idsSolicitacoesSvo).del();
          await trx('solicitacoes_svo').whereIn('id', idsSolicitacoesSvo).del();
        }
        await trx('motoristas').where({ id: motoristaId }).del();
        await trx('veiculos').where({ id: veiculoId }).del();
        if (idsUsuarios.length) {
          await trx('notificacao_outbox').whereIn('usuario_id', idsUsuarios).del();
          await trx('notificacoes').whereIn('usuario_id', idsUsuarios).del();
          await trx('preferencias_notificacao').whereIn('usuario_id', idsUsuarios).del();
          await trx('push_subscriptions').whereIn('usuario_id', idsUsuarios).del();
          await trx('auditorias').whereIn('usuario_id', idsUsuarios).del();
          await trx('gestores_unidades').whereIn('usuario_id', idsUsuarios).del();
          await trx('usuarios').whereIn('id', idsUsuarios).whereNot({ id: adminId }).del();
          await trx('usuarios').where({ id: adminId }).whereExists(
            trx('usuarios').where({ perfil: PERFIS.ADMINISTRADOR, ativo: true }).whereNot({ id: adminId }),
          ).del();
        }
      });
      await adminDb.destroy();
    }
    await db.destroy();
  });

  it('exclui logicamente solicitação ADM, atualiza listagens e dashboard, preserva banco/auditoria e protege vínculos/triggers', async () => {
    const tokenAdmin = assinar(adminId, PERFIS.ADMINISTRADOR);
    const tokenSol = assinar(solicitanteId, PERFIS.SOLICITANTE);
    const tokenOutro = assinar(outroSolicitanteId, PERFIS.SOLICITANTE);

    const saida = new Date(Date.now() + 2 * 86400_000).toISOString();
    const criada = await request(app)
      .post('/api/solicitacoes-viagem')
      .set('Authorization', `Bearer ${tokenSol}`)
      .send({
        unidade_id: unidadeAdmId,
        origem: 'HEMOSE Sintético',
        destino: 'LACEN Sintético',
        finalidade: 'Transporte sintético para teste SCRUM-317',
        data_saida_desejada: saida,
      });
    expect(criada.status).toBe(201);
    const idAdm = criada.body.id as number;
    idsSolicitacoesAdm.push(idAdm);

    const dashAntes = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(dashAntes.status).toBe(200);
    const pendentesAntes = dashAntes.body.solicitacoes_pendentes as number;

    // Outro solicitante não pode excluir
    const negadoTerceiro = await request(app)
      .delete(`/api/solicitacoes-viagem/${idAdm}`)
      .set('Authorization', `Bearer ${tokenOutro}`)
      .send({ motivo: 'Tentativa por outro solicitante' });
    expect(negadoTerceiro.status).toBe(403);

    // Próprio solicitante exclui logicamente
    const excluida = await request(app)
      .delete(`/api/solicitacoes-viagem/${idAdm}`)
      .set('Authorization', `Bearer ${tokenSol}`)
      .send({ motivo: 'Solicitação criada por engano em teste sintético' });
    expect(excluida.status).toBe(200);
    expect(excluida.body).toMatchObject({ id: idAdm, excluida: true, excluida_por: solicitanteId });

    // Tentativa duplicada -> 409
    const duplicada = await request(app)
      .delete(`/api/solicitacoes-viagem/${idAdm}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Segunda exclusão duplicada' });
    expect(duplicada.status).toBe(409);

    // Some das listagens (/ e /minhas), da disponibilidade e do contador do dashboard
    const listaGestor = await request(app)
      .get('/api/solicitacoes-viagem?limite=100')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(listaGestor.body.dados.some((s: { id: number }) => s.id === idAdm)).toBe(false);

    const listaMinhas = await request(app)
      .get('/api/solicitacoes-viagem/minhas?limite=100')
      .set('Authorization', `Bearer ${tokenSol}`);
    expect(listaMinhas.body.dados.some((s: { id: number }) => s.id === idAdm)).toBe(false);

    const disp = await request(app)
      .get(`/api/solicitacoes-viagem/${idAdm}/disponibilidade`)
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(disp.status).toBe(404);

    const aprovarExcluida = await request(app)
      .patch(`/api/solicitacoes-viagem/${idAdm}/aprovar`)
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(aprovarExcluida.status).toBe(404);

    const dashDepois = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(dashDepois.body.solicitacoes_pendentes).toBe(pendentesAntes - 1);

    // Linha preservada fisicamente no PostgreSQL + auditoria gravada (restrita ao Admin)
    const linhaDb = await adminDb('solicitacoes_viagem').where({ id: idAdm }).first();
    expect(linhaDb).toMatchObject({
      id: idAdm,
      status: 'PENDENTE_APROVACAO',
      excluida_por: solicitanteId,
      motivo_exclusao: 'Solicitação criada por engano em teste sintético',
    });
    expect(linhaDb.excluida_em).toBeTruthy();

    const auditAdmin = await request(app)
      .get('/api/auditorias?limite=50')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(auditAdmin.status).toBe(200);
    expect(
      auditAdmin.body.dados.some(
        (a: { acao: string; usuario_id: number }) =>
          a.usuario_id === solicitanteId && a.acao.includes(`EXCLUIU_LOGICAMENTE_SOLICITACAO_VIAGEM id=${idAdm}`),
      ),
    ).toBe(true);

    const auditSol = await request(app)
      .get('/api/auditorias')
      .set('Authorization', `Bearer ${tokenSol}`);
    expect(auditSol.status).toBe(403);

    // Trigger no banco impede reativar ou vincular viagem à solicitação excluída
    await expect(
      adminDb('solicitacoes_viagem').where({ id: idAdm }).update({ excluida_em: null, excluida_por: null, motivo_exclusao: null }),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      adminDb('viagens_frota').insert({
        solicitacao_id: idAdm,
        veiculo_id: veiculoId,
        motorista_id: motoristaId,
        status: 'AGENDADA',
      }),
    ).rejects.toMatchObject({ code: '23514' });

    // Solicitação com viagem vinculada não pode ser excluída (API 409 e trigger 23514)
    const [comViagem] = await adminDb('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitanteId,
        unidade_id: unidadeAdmId,
        origem: 'Origem Vinculada',
        destino: 'Destino Vinculado',
        finalidade: 'Teste com viagem',
        data_saida_desejada: saida,
        status: 'CANCELADA',
      })
      .returning('id');
    idsSolicitacoesAdm.push(comViagem.id);
    await adminDb('viagens_frota').insert({
      solicitacao_id: comViagem.id,
      veiculo_id: veiculoId,
      motorista_id: motoristaId,
      status: 'CANCELADA',
    });

    const bloqueioViagem = await request(app)
      .delete(`/api/solicitacoes-viagem/${comViagem.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Tentativa em solicitação com viagem vinculada' });
    expect(bloqueioViagem.status).toBe(409);
    expect(bloqueioViagem.body.codigo).toBe('SOLICITACAO_COM_VIAGEM_VINCULADA');

    // 3. DTO possui_vinculo_operacional distingue vínculo histórico/cancelado de ausência real de vínculo
    const listaGestorVinculo = await request(app)
      .get('/api/solicitacoes-viagem?limite=100')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    const itemComViagemCancelada = listaGestorVinculo.body.dados.find(
      (s: { id: number }) => s.id === comViagem.id,
    );
    expect(itemComViagemCancelada).toMatchObject({ id: comViagem.id, possui_vinculo_operacional: true });

    const listaMinhasVinculo = await request(app)
      .get('/api/solicitacoes-viagem/minhas?limite=100')
      .set('Authorization', `Bearer ${tokenSol}`);
    const meuItemComViagemCancelada = listaMinhasVinculo.body.dados.find(
      (s: { id: number }) => s.id === comViagem.id,
    );
    expect(meuItemComViagemCancelada).toMatchObject({
      id: comViagem.id,
      viagem_id: null,
      possui_vinculo_operacional: true,
    });
  });

  it('garante integridade concorrente real (ambas as ordens DB e HTTP, sem 40P01), rollback de auditoria e autorização negativa', async () => {
    const tokenAdmin = assinar(adminId, PERFIS.ADMINISTRADOR);
    const tokenSol = assinar(solicitanteId, PERFIS.SOLICITANTE);
    const tokenGestor = assinar(gestorSvoId, PERFIS.GESTOR_SVO);
    const tokenGestorSemUnidade = assinar(gestorSvoSemUnidadeId, PERFIS.GESTOR_SVO);
    const tokenMotorista = assinar(motoristaUsuarioId, PERFIS.MOTORISTA_FROTA);
    const saida = new Date(Date.now() + 3 * 86400_000).toISOString();

    const criarAdmLimpa = async (status = 'PENDENTE_APROVACAO') => {
      const [s] = await adminDb('solicitacoes_viagem')
        .insert({
          solicitante_id: solicitanteId,
          unidade_id: unidadeAdmId,
          origem: 'Origem Concorrência',
          destino: 'Destino Concorrência',
          finalidade: 'Teste concorrência SCRUM-317',
          data_saida_desejada: saida,
          status,
        })
        .returning('id');
      idsSolicitacoesAdm.push(s.id);
      return s.id as number;
    };

    const criarSvoLimpa = async (status = 'EM_TRIAGEM') => {
      const [s] = await adminDb('solicitacoes_svo')
        .insert({
          canal_origem: 'INTERNA',
          registrante_id: gestorSvoId,
          dados_solicitante: 'Solicitante Interno Concorrência 317',
          local_ocorrencia: 'Rua Concorrência 317',
          status,
        })
        .returning('id');
      idsSolicitacoesSvo.push(s.id);
      return s.id as number;
    };

    // Helper: executa disputa controlada em 2 conexões com barreira explícita (sem sleeps arbitrários)
    const executarDisputaDuasConexoes = async (
      primeiraAcao: (trx: Knex.Transaction) => Promise<void>,
      segundaAcao: (trx: Knex.Transaction) => Promise<void>,
    ) => {
      let liberarPrimeira!: () => void;
      const primeiraExecutou = new Promise<void>((r) => { liberarPrimeira = r; });
      let sinalizarCommit!: () => void;
      const aguardarCommit = new Promise<void>((r) => { sinalizarCommit = r; });

      const p1 = adminDb.transaction(async (trx) => {
        await trx.raw("SET LOCAL lock_timeout = '4s'");
        await primeiraAcao(trx);
        liberarPrimeira();
        await aguardarCommit;
      });

      await primeiraExecutou;

      let erroSegunda: unknown = null;
      const p2 = adminDb.transaction(async (trx) => {
        await trx.raw("SET LOCAL lock_timeout = '4s'");
        try {
          await segundaAcao(trx);
        } catch (err) {
          erroSegunda = err;
          throw err;
        }
      }).catch(() => undefined);

      // Aguarda a segunda conexão efetivamente entrar em fila de lock no pg_locks antes de confirmar a primeira
      const inicioEspera = Date.now();
      while (Date.now() - inicioEspera < 1500) {
        const { rows } = await adminDb.raw(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' LIMIT 1",
        );
        if (rows.length > 0) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      sinalizarCommit();
      await Promise.all([p1, p2]);
      return erroSegunda as { code?: string } | null;
    };

    // 1A. ADM DB Ordem 1: Exclusão inicia primeiro -> INSERT viagem aguarda FOR SHARE e falha com 23514 (sem 40P01)
    const idAdmOrd1 = await criarAdmLimpa('CANCELADA');
    const errAdm1 = await executarDisputaDuasConexoes(
      async (trx) => {
        await trx('solicitacoes_viagem')
          .where({ id: idAdmOrd1 })
          .update({ excluida_em: trx.fn.now(), excluida_por: adminId, motivo_exclusao: 'Exclusão vence ordem 1' });
      },
      async (trx) => {
        await trx('viagens_frota').insert({
          solicitacao_id: idAdmOrd1,
          veiculo_id: veiculoId,
          motorista_id: motoristaId,
          status: 'AGENDADA',
        });
      },
    );
    expect(errAdm1?.code).toBe('23514');
    expect((await adminDb('solicitacoes_viagem').where({ id: idAdmOrd1 }).first()).excluida_em).toBeTruthy();
    expect(await adminDb('viagens_frota').where({ solicitacao_id: idAdmOrd1 })).toHaveLength(0);

    // 1B. ADM DB Ordem 2: INSERT viagem inicia primeiro (adquire FOR SHARE) -> UPDATE exclusão aguarda e falha com 23514
    const idAdmOrd2 = await criarAdmLimpa('CANCELADA');
    const errAdm2 = await executarDisputaDuasConexoes(
      async (trx) => {
        await trx('viagens_frota').insert({
          solicitacao_id: idAdmOrd2,
          veiculo_id: veiculoId,
          motorista_id: motoristaId,
          status: 'AGENDADA',
        });
      },
      async (trx) => {
        await trx('solicitacoes_viagem')
          .where({ id: idAdmOrd2 })
          .update({ excluida_em: trx.fn.now(), excluida_por: adminId, motivo_exclusao: 'Exclusão perde ordem 2' });
      },
    );
    expect(errAdm2?.code).toBe('23514');
    expect((await adminDb('solicitacoes_viagem').where({ id: idAdmOrd2 }).first()).excluida_em).toBeNull();
    expect(await adminDb('viagens_frota').where({ solicitacao_id: idAdmOrd2 })).toHaveLength(1);

    // 1C. SVO DB Ordem 1: Exclusão inicia primeiro -> INSERT ordem SVO aguarda FOR SHARE e falha com 23514
    const idSvoOrd1 = await criarSvoLimpa('EM_TRIAGEM');
    const errSvo1 = await executarDisputaDuasConexoes(
      async (trx) => {
        await trx('solicitacoes_svo')
          .where({ id: idSvoOrd1 })
          .update({ excluida_em: trx.fn.now(), excluida_por: gestorSvoId, motivo_exclusao: 'Exclusão SVO ordem 1' });
      },
      async (trx) => {
        await trx('ordens_svo').insert({ solicitacao_id: idSvoOrd1, status: 'AGUARDANDO_ALOCACAO', capacidade_utilizada: 1 });
      },
    );
    expect(errSvo1?.code).toBe('23514');
    expect((await adminDb('solicitacoes_svo').where({ id: idSvoOrd1 }).first()).excluida_em).toBeTruthy();
    expect(await adminDb('ordens_svo').where({ solicitacao_id: idSvoOrd1 })).toHaveLength(0);

    // 1D. SVO DB Ordem 2: INSERT ordem SVO inicia primeiro (adquire FOR SHARE) -> UPDATE exclusão falha com 23514
    const idSvoOrd2 = await criarSvoLimpa('EM_TRIAGEM');
    const errSvo2 = await executarDisputaDuasConexoes(
      async (trx) => {
        await trx('ordens_svo').insert({ solicitacao_id: idSvoOrd2, status: 'AGUARDANDO_ALOCACAO', capacidade_utilizada: 1 });
      },
      async (trx) => {
        await trx('solicitacoes_svo')
          .where({ id: idSvoOrd2 })
          .update({ excluida_em: trx.fn.now(), excluida_por: gestorSvoId, motivo_exclusao: 'Exclusão SVO ordem 2' });
      },
    );
    expect(errSvo2?.code).toBe('23514');
    expect((await adminDb('solicitacoes_svo').where({ id: idSvoOrd2 }).first()).excluida_em).toBeNull();
    expect(await adminDb('ordens_svo').where({ solicitacao_id: idSvoOrd2 })).toHaveLength(1);

    // 2. Concorrência HTTP real: exclusão vs aprovação (ADM) e exclusão vs confirmação (SVO) e exclusão duplicada
    const idAdmHttp = await criarAdmLimpa('PENDENTE_APROVACAO');
    const [resExcAdm, resAprAdm] = await Promise.all([
      request(app)
        .delete(`/api/solicitacoes-viagem/${idAdmHttp}`)
        .set('Authorization', `Bearer ${tokenSol}`)
        .send({ motivo: 'Disputa HTTP exclusão vs aprovação' }),
      request(app)
        .patch(`/api/solicitacoes-viagem/${idAdmHttp}/aprovar`)
        .set('Authorization', `Bearer ${tokenAdmin}`),
    ]);
    expect([resExcAdm.status, resAprAdm.status].sort()).toEqual(
      resExcAdm.status === 200 ? [200, 404] : [200, 409],
    );
    const linhaAdmHttp = await adminDb('solicitacoes_viagem').where({ id: idAdmHttp }).first();
    expect(Boolean(linhaAdmHttp.excluida_em) && linhaAdmHttp.status === 'APROVADA').toBe(false);

    const idSvoHttp = await criarSvoLimpa('EM_TRIAGEM');
    const [resExcSvo, resConfSvo] = await Promise.all([
      request(app)
        .delete(`/api/solicitacoes-svo/${idSvoHttp}`)
        .set('Authorization', `Bearer ${tokenGestor}`)
        .send({ motivo: 'Disputa HTTP exclusão vs confirmação SVO' }),
      request(app)
        .patch(`/api/solicitacoes-svo/${idSvoHttp}/confirmar`)
        .set('Authorization', `Bearer ${tokenGestor}`),
    ]);
    const exclusaoVenceu = resExcSvo.status === 200;
    expect([resExcSvo.status, resConfSvo.status]).toEqual(exclusaoVenceu ? [200, 404] : [409, 201]);
    const linhaSvoHttp = await adminDb('solicitacoes_svo').where({ id: idSvoHttp }).first();
    const ordensSvoHttp = await adminDb('ordens_svo').where({ solicitacao_id: idSvoHttp });
    expect(Boolean(linhaSvoHttp.excluida_em)).toBe(exclusaoVenceu);
    expect(ordensSvoHttp).toHaveLength(exclusaoVenceu ? 0 : 1);

    const idAdmDup = await criarAdmLimpa('PENDENTE_APROVACAO');
    const [dup1, dup2] = await Promise.all([
      request(app)
        .delete(`/api/solicitacoes-viagem/${idAdmDup}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ motivo: 'Exclusão duplicada concorrente 1' }),
      request(app)
        .delete(`/api/solicitacoes-viagem/${idAdmDup}`)
        .set('Authorization', `Bearer ${tokenSol}`)
        .send({ motivo: 'Exclusão duplicada concorrente 2' }),
    ]);
    expect([dup1.status, dup2.status].sort()).toEqual([200, 409]);
    const auditsDup = await adminDb('auditorias')
      .where('acao', 'like', `EXCLUIU_LOGICAMENTE_SOLICITACAO_VIAGEM id=${idAdmDup} %`);
    expect(auditsDup).toHaveLength(1);

    // 3. Falha na auditoria desfaz integralmente a exclusão (sem marcador persistido)
    const idAuditFail = await criarAdmLimpa('PENDENTE_APROVACAO');
    const spyAudit = vi.spyOn(auditoriaModel, 'registrar').mockRejectedValueOnce(new Error('Falha sintética auditoria'));
    const resAuditFail = await request(app)
      .delete(`/api/solicitacoes-viagem/${idAuditFail}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Rollback se auditoria falhar' });
    spyAudit.mockRestore();
    expect(resAuditFail.status).toBe(500);
    expect((await adminDb('solicitacoes_viagem').where({ id: idAuditFail }).first()).excluida_em).toBeNull();

    // 4. Autorização negativa e status inelegíveis
    const idSvoSemAssoc = await criarSvoLimpa('EM_TRIAGEM');
    expect(
      (
        await request(app)
          .delete(`/api/solicitacoes-svo/${idSvoSemAssoc}`)
          .set('Authorization', `Bearer ${tokenGestorSemUnidade}`)
          .send({ motivo: 'Gestor SVO sem associação à unidade' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/solicitacoes-viagem/${idAuditFail}`)
          .set('Authorization', `Bearer ${tokenMotorista}`)
          .send({ motivo: 'Motorista sem permissão de excluir' })
      ).status,
    ).toBe(403);

    const idAdmAprovada = await criarAdmLimpa('APROVADA');
    const resStatusInelegivel = await request(app)
      .delete(`/api/solicitacoes-viagem/${idAdmAprovada}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Tentativa em solicitação aprovada' });
    expect(resStatusInelegivel.status).toBe(409);
    expect(resStatusInelegivel.body.codigo).toBe('STATUS_NAO_PERMITIDO_EXCLUSAO');

    // 5. Detalhe SVO reporta possui_vinculo_operacional=true mesmo quando a ordem existente está CANCELADA
    const idSvoOrdemCancelada = await criarSvoLimpa('CANCELADA');
    await adminDb('ordens_svo').insert({
      solicitacao_id: idSvoOrdemCancelada,
      status: 'CANCELADA',
      capacidade_utilizada: 1,
    });
    const detalheCancelada = await request(app)
      .get(`/api/solicitacoes-svo/${idSvoOrdemCancelada}`)
      .set('Authorization', `Bearer ${tokenGestor}`);
    expect(detalheCancelada.status).toBe(200);
    expect(detalheCancelada.body).toMatchObject({
      id: idSvoOrdemCancelada,
      ordem: null,
      possui_vinculo_operacional: true,
    });
  });

  it('integra exclusão lógica a notificações, badge e fila push para ADM e SVO sem afetar avisos sem origem', async () => {
    const tokenAdmin = assinar(adminId, PERFIS.ADMINISTRADOR);
    const tokenSol = assinar(solicitanteId, PERFIS.SOLICITANTE);
    const tokenGestor = assinar(gestorSvoId, PERFIS.GESTOR_SVO);
    const saida = new Date(Date.now() + 4 * 86400_000).toISOString();

    const [adm] = await adminDb('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitanteId,
        unidade_id: unidadeAdmId,
        origem: 'Origem Notif',
        destino: 'Destino Notif',
        finalidade: 'Teste notificação SCRUM-317',
        data_saida_desejada: saida,
        status: 'PENDENTE_APROVACAO',
      })
      .returning('id');
    idsSolicitacoesAdm.push(adm.id);

    const [svo] = await adminDb('solicitacoes_svo')
      .insert({
        canal_origem: 'INTERNA',
        registrante_id: gestorSvoId,
        dados_solicitante: 'Notificação SVO 317',
        local_ocorrencia: 'Rua Notificação 317',
        status: 'EM_TRIAGEM',
      })
      .returning('id');
    idsSolicitacoesSvo.push(svo.id);

    const inserirAvisoEOutbox = async (
      usuarioId: number,
      operacao: 'Administrativo' | 'SVO',
      referenciaTipo: 'SOLICITACAO_VIAGEM' | 'SOLICITACAO_SVO' | null,
      referenciaId: number | null,
      categoria: 'SOLICITACOES' | 'SVO',
    ) => {
      const chave = `scrum317-${sufixo()}`;
      const [notif] = await adminDb('notificacoes')
        .insert({
          usuario_id: usuarioId,
          tipo: 'SOLICITACAO_CRIADA',
          titulo: `Aviso sensível ${chave}`,
          mensagem: `Conteúdo protegido ${chave}`,
          severidade: 'info',
          operacao,
          referencia_tipo: referenciaTipo,
          referencia_id: referenciaId,
          url_destino: operacao === 'SVO' ? '/triagem-svo' : '/solicitacoes',
          chave_idempotencia: chave,
        })
        .returning('id');
      const [outbox] = await adminDb('notificacao_outbox')
        .insert({
          notificacao_id: notif.id,
          usuario_id: usuarioId,
          evento_tipo: 'SOLICITACAO_CRIADA',
          categoria,
          operacao,
          referencia_tipo: referenciaTipo,
          referencia_id: referenciaId,
          ocorrencia_versao: 1,
          chave_idempotencia: chave,
          payload_push: { notificacao_id: notif.id, titulo: 'Teste', mensagem: 'Teste', url_destino: '/' },
        })
        .returning('*');
      return { notifId: notif.id as number, outbox };
    };

    const avisoSolAdm = await inserirAvisoEOutbox(solicitanteId, 'Administrativo', 'SOLICITACAO_VIAGEM', adm.id, 'SOLICITACOES');
    const avisoGestorAdm = await inserirAvisoEOutbox(adminId, 'Administrativo', 'SOLICITACAO_VIAGEM', adm.id, 'SOLICITACOES');
    const avisoSemOrigem = await inserirAvisoEOutbox(solicitanteId, 'Administrativo', null, null, 'SOLICITACOES');
    const avisoGestorSvo = await inserirAvisoEOutbox(gestorSvoId, 'SVO', 'SOLICITACAO_SVO', svo.id, 'SVO');

    const anteriorAtivas = configNotificacoes.ativas;
    configNotificacoes.ativas = true;
    try {
      // Antes da exclusão: avisos acessíveis e elegíveis
      expect((await request(app).get(`/api/notificacoes/${avisoSolAdm.notifId}`).set('Authorization', `Bearer ${tokenSol}`)).status).toBe(200);
      expect((await request(app).get(`/api/notificacoes/${avisoGestorSvo.notifId}`).set('Authorization', `Bearer ${tokenGestor}`)).status).toBe(200);

      // Exclui logicamente ADM e SVO interna
      expect(
        (
          await request(app)
            .delete(`/api/solicitacoes-viagem/${adm.id}`)
            .set('Authorization', `Bearer ${tokenSol}`)
            .send({ motivo: 'Exclusão com aviso pendente ADM' })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .delete(`/api/solicitacoes-svo/${svo.id}`)
            .set('Authorization', `Bearer ${tokenGestor}`)
            .send({ motivo: 'Exclusão com aviso pendente SVO' })
        ).status,
      ).toBe(200);

      // Abertura direta dos avisos de registros excluídos -> 404 (mas aviso sem origem continua 200)
      expect((await request(app).get(`/api/notificacoes/${avisoSolAdm.notifId}`).set('Authorization', `Bearer ${tokenSol}`)).status).toBe(404);
      expect((await request(app).get(`/api/notificacoes/${avisoGestorAdm.notifId}`).set('Authorization', `Bearer ${tokenAdmin}`)).status).toBe(404);
      expect((await request(app).get(`/api/notificacoes/${avisoGestorSvo.notifId}`).set('Authorization', `Bearer ${tokenGestor}`)).status).toBe(404);
      expect((await request(app).get(`/api/notificacoes/${avisoSemOrigem.notifId}`).set('Authorization', `Bearer ${tokenSol}`)).status).toBe(200);

      // Listagem mantém histórico sem conteúdo protegido (acesso_revogado: true) e sem URL da solicitação
      const listaSol = await request(app).get('/api/notificacoes?limit=50').set('Authorization', `Bearer ${tokenSol}`);
      const itemAdmRevogado = listaSol.body.itens.find((i: { id: number }) => i.id === avisoSolAdm.notifId);
      const itemLivre = listaSol.body.itens.find((i: { id: number }) => i.id === avisoSemOrigem.notifId);
      expect(itemAdmRevogado).toMatchObject({
        id: avisoSolAdm.notifId,
        titulo: 'Registro indisponível',
        url_destino: '/',
        referencia_tipo: null,
        referencia_id: null,
        acesso_revogado: true,
      });
      expect(itemLivre).toMatchObject({ id: avisoSemOrigem.notifId, acesso_revogado: false });

      const listaSvo = await request(app).get('/api/notificacoes?limit=50').set('Authorization', `Bearer ${tokenGestor}`);
      const itemSvoRevogado = listaSvo.body.itens.find((i: { id: number }) => i.id === avisoGestorSvo.notifId);
      expect(itemSvoRevogado).toMatchObject({
        id: avisoGestorSvo.notifId,
        titulo: 'Registro indisponível',
        url_destino: '/',
        acesso_revogado: true,
      });

      // Badge operacional exclui os avisos de registros excluídos (mantendo o aviso sem origem)
      const escopoSol = await escopoDasNotificacoes({ id: solicitanteId, perfil: PERFIS.SOLICITANTE });
      expect(await notificacaoModel.contarElegiveisParaBadge(escopoSol, ['SOLICITACOES'])).toBe(1);
      const escopoSvo = await escopoDasNotificacoes({ id: gestorSvoId, perfil: PERFIS.GESTOR_SVO });
      expect(await notificacaoModel.contarElegiveisParaBadge(escopoSvo, ['SVO'])).toBe(0);

      // Outbox push pendente é ignorado com ACESSO_REVOGADO antes da entrega
      expect(await notificacaoOutboxModel.destino(avisoSolAdm.outbox)).toBe('ACESSO_REVOGADO');
      expect(await notificacaoOutboxModel.destino(avisoGestorAdm.outbox)).toBe('ACESSO_REVOGADO');
      expect(await notificacaoOutboxModel.destino(avisoGestorSvo.outbox)).toBe('ACESSO_REVOGADO');
    } finally {
      configNotificacoes.ativas = anteriorAtivas;
    }
  });

  it('exclui logicamente SVO interna sem ordem, bloqueia SVO externa e SVO com ordem, e bloqueia rollback da migration', async () => {
    const tokenGestor = assinar(gestorSvoId, PERFIS.GESTOR_SVO);
    const tokenAdmin = assinar(adminId, PERFIS.ADMINISTRADOR);

    // 1. SVO interna sem ordem -> exclui logicamente
    const criadaSvo = await request(app)
      .post('/api/solicitacoes-svo')
      .set('Authorization', `Bearer ${tokenGestor}`)
      .send({
        dados_solicitante: 'Registro interno sintético 317',
        local_ocorrencia: 'Rua Sintética 317, Aracaju/SE',
        material_sensivel: false,
      });
    expect(criadaSvo.status).toBe(201);
    const idSvo = criadaSvo.body.id as number;
    idsSolicitacoesSvo.push(idSvo);

    const excSvo = await request(app)
      .delete(`/api/solicitacoes-svo/${idSvo}`)
      .set('Authorization', `Bearer ${tokenGestor}`)
      .send({ motivo: 'Chamado SVO interno aberto por engano' });
    expect(excSvo.status).toBe(200);

    const detalheSvo = await request(app)
      .get(`/api/solicitacoes-svo/${idSvo}`)
      .set('Authorization', `Bearer ${tokenGestor}`);
    expect(detalheSvo.status).toBe(404);

    const listaSvo = await request(app)
      .get('/api/solicitacoes-svo?limite=100')
      .set('Authorization', `Bearer ${tokenGestor}`);
    expect(listaSvo.body.dados.some((s: { id: number }) => s.id === idSvo)).toBe(false);

    // Linha preservada no banco + trigger bloqueia vincular ordem à excluída
    const linhaSvo = await adminDb('solicitacoes_svo').where({ id: idSvo }).first();
    expect(linhaSvo).toMatchObject({
      id: idSvo,
      status: 'EM_TRIAGEM',
      excluida_por: gestorSvoId,
      motivo_exclusao: 'Chamado SVO interno aberto por engano',
    });
    await expect(
      adminDb('ordens_svo').insert({ solicitacao_id: idSvo, status: 'AGUARDANDO_ALOCACAO', capacidade_utilizada: 1 }),
    ).rejects.toMatchObject({ code: '23514' });

    // 2. SVO externa nunca pode ser excluída (API 409 e constraint 23514)
    const idExt = await adminDb.transaction(async (trx) => {
      const [s] = await trx('solicitacoes_svo')
        .insert({
          canal_origem: 'EXTERNA',
          registrante_id: null,
          protocolo: `SVO-317-${sufixo().toUpperCase()}`,
          dados_solicitante: 'Solicitação externa',
          local_ocorrencia: 'Av. Sintética 317',
          status: 'EM_TRIAGEM',
        })
        .returning('id');
      await trx('solicitacoes_svo_dados_externos').insert({
        solicitacao_id: s.id,
        nome_solicitante: 'Pessoa Sintética',
        telefone_solicitante: '79999990000',
        email_solicitante: 'ext317@exemplo.invalid',
        cpf_solicitante: '52998224725',
        tipo_solicitante: 'PESSOA_FISICA',
        nome_falecido: 'Falecido Sintético',
        numero_imovel: '10',
        descricao_ocorrencia: 'Ocorrência sintética 317',
        data_hora_ocorrencia: new Date(Date.now() - 3600_000),
        ciencia_aviso_privacidade: true,
        versao_aviso_privacidade: '2026-11-v1',
      });
      await trx('solicitacoes_svo_credenciais_externas').insert({
        solicitacao_id: s.id,
        segredo_digest: 'a'.repeat(64),
        chave_idempotencia_criacao: `idem-317-${sufixo()}`,
        payload_criacao_digest: 'b'.repeat(64),
      });
      return s.id as number;
    });
    idsSolicitacoesSvo.push(idExt);

    const bloqExt = await request(app)
      .delete(`/api/solicitacoes-svo/${idExt}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ motivo: 'Tentativa indevida em externa' });
    expect(bloqExt.status).toBe(409);
    expect(bloqExt.body.codigo).toBe('EXCLUSAO_EXTERNA_PROIBIDA');

    await expect(
      adminDb('solicitacoes_svo')
        .where({ id: idExt })
        .update({ excluida_em: adminDb.fn.now(), excluida_por: adminId, motivo_exclusao: 'Via SQL em externa' }),
    ).rejects.toMatchObject({ code: '23514' });

    // 3. Rollback da migration 317 bloqueado enquanto existir registro excluído logicamente
    await expect(
      adminDb.migrate.down({
        directory: path.resolve(process.cwd(), 'database/migrations'),
        name: '20261206120000_scrum_317_exclusao_logica_solicitacoes.js',
      }),
    ).rejects.toThrow(/SCRUM-317: rollback bloqueado/);
  });
});
