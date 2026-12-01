import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';

const habilitado = process.env.PARADAS_ADM_POSTGRES_TESTS === '1';
const recursosOriginais = env.recursosOperacionais;
const chave = () => randomBytes(4).toString('hex');

async function criarUsuario(perfil: Perfil, unidadeId?: number) {
  const [u] = await db('usuarios')
    .insert({
      nome: `Teste 285 ${perfil}`,
      email: `scrum285-${perfil.toLowerCase()}-${chave()}@testes.invalid`,
      senha: 'hash-sintetico',
      perfil,
      tipo_usuario: tipoUsuarioDoPerfil(perfil),
    })
    .returning('*');
  if (unidadeId !== undefined && (perfil === PERFIS.GESTOR_FROTA || perfil === PERFIS.GESTOR_SVO)) {
    await db('gestores_unidades').insert({ unidade_id: unidadeId, usuario_id: u.id });
  }
  const token = jwt.sign(
    {
      typ: 'access',
      sid: randomUUID(),
      perfil,
      sv: u.versao_sessao,
      sessao_exp: Math.floor(Date.now() / 1000) + 3600,
    },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: 'fsph-frotas-api',
      audience: 'fsph-frotas-web',
      subject: String(u.id),
      expiresIn: 1800,
    },
  );
  return { ...u, token: `Bearer ${token}` };
}

describe.skipIf(!habilitado)('SCRUM-285 decisões manuais e permanência em paradas por HTTP com PostgreSQL e role restrita', () => {
  let unidadeId: number;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || !process.env.POSTGRES_DB?.endsWith('_teste')) {
      throw new Error('A suíte exige PostgreSQL local descartável com sufixo _teste');
    }
    const { rows: [papel] } = await db.raw('SELECT current_user AS nome, rolsuper FROM pg_roles WHERE rolname = current_user');
    expect(papel).toEqual({ nome: process.env.POSTGRES_APP_USER, rolsuper: false });
    const unidade = await db('unidades').where({ tipo: 'ADMINISTRATIVA' }).orderBy('id').first('id');
    unidadeId = unidade.id;
  });

  afterEach(() => {
    env.recursosOperacionais = recursosOriginais;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.destroy();
  });

  async function criarViagemComDuasParadas() {
    const gestor = await criarUsuario(PERFIS.GESTOR_FROTA, unidadeId);
    const motoristaUser = await criarUsuario(PERFIS.MOTORISTA_FROTA);
    const outroMotorista = await criarUsuario(PERFIS.MOTORISTA_FROTA);
    const [veiculo] = await db('veiculos').insert({
      placa: `P${chave().slice(0, 6).toUpperCase()}`,
      modelo: 'Sintético 285',
      tipo_frota: 'ADMINISTRATIVA',
      capacidade_maxima: 4,
      lotacao_cabine: 3,
      km_atual: 1000,
      status: 'EM_USO',
    }).returning('*');
    const [motorista] = await db('motoristas').insert({
      usuario_id: motoristaUser.id,
      numero_cnh: `8${Math.floor(Math.random() * 1e10).toString().padStart(10, '0')}`.slice(0, 11),
      categoria_cnh: 'B',
      validade_cnh: '2035-12-31',
      tipo_motorista: 'FROTA',
      status: 'EM_VIAGEM',
    }).returning('*');

    const [sol] = await db('solicitacoes_viagem').insert({
      solicitante_id: gestor.id,
      unidade_id: unidadeId,
      origem: 'Sede HEMOSE',
      origem_lat: -10.9095,
      origem_lng: -37.0748,
      destino: 'LACEN',
      destino_lat: -10.93,
      destino_lng: -37.06,
      finalidade: 'Teste 285',
      data_saida_desejada: new Date(Date.now() - 10 * 60_000),
      data_chegada_desejada: new Date(Date.now() + 60 * 60_000),
      status: 'AGENDADA',
    }).returning('*');

    const { p1, p2 } = await db.transaction(async (trx) => {
      const [parada1, parada2] = await trx('solicitacoes_viagem_paradas').insert([
        { solicitacao_id: sol.id, ordem: 1, endereco: 'Parada 1', latitude: -10.915, longitude: -37.07 },
        { solicitacao_id: sol.id, ordem: 2, endereco: 'Parada 2', latitude: -10.92, longitude: -37.065 },
      ]).returning('*');

      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: sol.id,
        versao: 1,
        justificativa: 'Roteiro inicial',
        autor_id: gestor.id,
        retornar_origem: false,
        origem: 'Sede HEMOSE',
        origem_lat: -10.9095,
        origem_lng: -37.0748,
        destino: 'LACEN',
        destino_lat: -10.93,
        destino_lng: -37.06,
      });

      return { p1: parada1, p2: parada2 };
    });

    const [viagemCriada] = await db('viagens_frota').insert({
      solicitacao_id: sol.id,
      veiculo_id: veiculo.id,
      motorista_id: motorista.id,
      status: 'AGENDADA',
      versao_roteiro_aprovada: 1,
    }).returning('*');

    const [viagem] = await db('viagens_frota')
      .where({ id: viagemCriada.id })
      .update({
        status: 'EM_ANDAMENTO',
        km_inicial: 1000,
        data_hora_efetiva_saida: new Date(Date.now() - 8 * 60_000),
        versao_roteiro_inicio: 1,
      })
      .returning('*');

    return { gestor, motoristaUser, outroMotorista, viagem, sol, p1, p2 };
  }

  it('valida decisão manual REALIZADA com checkpoint SCRUM-288, retry idempotente, NAO_REALIZADA e rollback atômico', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true' });
    const { motoristaUser, outroMotorista, viagem, p1, p2 } = await criarViagemComDuasParadas();
    const url = (pid: number) => `/api/viagens/administrativas/${viagem.id}/paradas/${pid}/decidir`;

    // Motorista alheio é negado (403).
    await request(app)
      .post(url(p1.id))
      .set('Authorization', outroMotorista.token)
      .send({ paradaId: p1.id, versaoRoteiro: 1, chaveIdempotencia: randomUUID(), decisao: 'NAO_REALIZADA', motivo: 'Alheio' })
      .expect(403);

    // Decidir parada 2 fora da ordem é negado (409).
    await request(app)
      .post(url(p2.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p2.id, versaoRoteiro: 1, chaveIdempotencia: randomUUID(), decisao: 'NAO_REALIZADA', motivo: 'Fora da ordem' })
      .expect(409);

    // Objeto JSON arbitrário em REALIZADA é rejeitado (400).
    await request(app)
      .post(url(p1.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p1.id, versaoRoteiro: 1, chaveIdempotencia: randomUUID(), decisao: 'REALIZADA', evidencia: { x: null } })
      .expect(400);

    // Falha de auditoria faz rollback de parada, checkpoint e pedido.
    // Captura GPS ocorre após gps_marco_disponivel_em carimbado na criação/início da viagem (SCRUM-288).
    const { rows: [{ agora: agoraP1 }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    vi.spyOn(auditoriaModel, 'registrar').mockRejectedValueOnce(new Error('Falha auditoria 285'));
    const chave1 = randomUUID();
    const payloadP1 = {
      paradaId: p1.id,
      versaoRoteiro: 1,
      chaveIdempotencia: chave1,
      decisao: 'REALIZADA',
      evidencia: {
        origem: 'GPS',
        gps: { latitude: -10.915, longitude: -37.07, precisaoMetros: 6, capturadoEm: agoraP1.toISOString() },
      },
    };
    await request(app).post(url(p1.id)).set('Authorization', motoristaUser.token).send(payloadP1).expect(500);
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('PENDENTE');
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(0);

    // Decisão válida REALIZADA persiste parada + checkpoint + pedido + auditoria; retry idêntico devolve mesmo recibo.
    const ok = await request(app).post(url(p1.id)).set('Authorization', motoristaUser.token).send(payloadP1).expect(200);
    expect(ok.body).toMatchObject({ paradaId: p1.id, estado: 'REALIZADA', origemDecisao: 'MANUAL', checkpointId: expect.any(Number) });
    const retry = await request(app).post(url(p1.id)).set('Authorization', motoristaUser.token).send(payloadP1).expect(200);
    expect(retry.body.checkpointId).toBe(ok.body.checkpointId);
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(1);

    // Mesma chave com decisão divergente -> 409.
    await request(app)
      .post(url(p1.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p1.id, versaoRoteiro: 1, chaveIdempotencia: chave1, decisao: 'NAO_REALIZADA', motivo: 'Divergente' })
      .expect(409);

    // Parada 2 como NAO_REALIZADA com motivo auditável.
    const naoReal = await request(app)
      .post(url(p2.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p2.id, versaoRoteiro: 1, chaveIdempotencia: randomUUID(), decisao: 'NAO_REALIZADA', motivo: 'Portão trancado' })
      .expect(200);
    expect(naoReal.body).toMatchObject({ paradaId: p2.id, estado: 'NAO_REALIZADA', checkpointId: null });
    expect((await db('solicitacoes_viagem_paradas').where({ id: p2.id }).first()).justificativa_decisao).toBe('Portão trancado');
  });

  it('mantém confirmação automática desligada por padrão e serializa corrida manual x automática garantindo única decisão persistida', async () => {
    // 1. Flag desligada por padrão -> 404.
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true' });
    const { motoristaUser, viagem, p1 } = await criarViagemComDuasParadas();
    const params = { intervaloMaximoMs: 15_000, precisaoMaximaMetros: 15, frescorMaximoMs: 30_000 };
    await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`)
      .set('Authorization', motoristaUser.token)
      .send(params)
      .expect(404);

    // 2. Habilita explicitamente em ambiente de teste (parâmetros sintéticos) e cria pedido persistido.
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true',
      PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true',
    });
    const pedido = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/solicitar-confirmacao`)
      .set('Authorization', motoristaUser.token)
      .expect(201);
    expect(pedido.body.parada_id).toBe(p1.id);

    // Sem 5 minutos de espera, ainda não confirma.
    const cedo = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`)
      .set('Authorization', motoristaUser.token)
      .send(params)
      .expect(200);
    expect(cedo.body.confirmada).toBe(false);

    // Simula amostras reais contínuas de 1 minuto dentro de 100 m e corrida entre decisão manual e avaliação automática.
    const [lote] = await db('lotes_percurso_gps').insert({
      viagem_frota_id: viagem.id,
      chave: randomUUID(),
      motorista_id: motoristaUser.id,
      hash_conteudo: Buffer.alloc(32, 1),
    }).returning('id');
    const geracao = randomUUID();
    const agoraMs = Date.now();
    await db('pontos_percurso_gps').insert(
      [65_000, 50_000, 35_000, 20_000, 5_000].map((offset, idx) => ({
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagem.id,
        tipo: 'PONTO',
        latitude: -10.915,
        longitude: -37.07,
        precisao_metros: 5,
        capturado_em: new Date(agoraMs - offset),
        lote_id: lote.id,
        geracao,
        sequencia: idx + 1,
      })),
    );

    const { rows: [{ agora: agoraCorrida }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const [resManual, resAuto] = await Promise.all([
      request(app)
        .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/decidir`)
        .set('Authorization', motoristaUser.token)
        .send({
          paradaId: p1.id,
          versaoRoteiro: 1,
          chaveIdempotencia: randomUUID(),
          decisao: 'REALIZADA',
          evidencia: {
            origem: 'GPS',
            gps: { latitude: -10.915, longitude: -37.07, precisaoMetros: 5, capturadoEm: agoraCorrida.toISOString() },
          },
        }),
      request(app)
        .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`)
        .set('Authorization', motoristaUser.token)
        .send(params),
    ]);
    expect([resManual.status, resAuto.status]).toContain(200);
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(1);
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('REALIZADA');
  });
});
