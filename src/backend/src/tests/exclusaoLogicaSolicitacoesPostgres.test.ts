import { randomBytes } from 'node:crypto';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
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
      pool: { min: 0, max: 2 },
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
    const usuarioMotorista = await criarUsuario(PERFIS.MOTORISTA_FROTA, 'MOTORISTA');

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
        usuario_id: usuarioMotorista,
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
          await trx('auditorias').whereIn('usuario_id', idsUsuarios).del();
          await trx('notificacoes').whereIn('usuario_id', idsUsuarios).del();
          await trx('gestores_unidades').whereIn('usuario_id', idsUsuarios).del();
          await trx('usuarios').whereIn('id', idsUsuarios).del();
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

    await expect(
      adminDb('solicitacoes_viagem')
        .where({ id: comViagem.id })
        .update({ excluida_em: adminDb.fn.now(), excluida_por: adminId, motivo_exclusao: 'Via SQL direto' }),
    ).rejects.toMatchObject({ code: '23514' });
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
