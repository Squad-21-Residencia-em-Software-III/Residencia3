import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { carregarParametrosConfirmacaoParadas, env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';

const habilitado = process.env.PARADAS_ADM_POSTGRES_TESTS === '1';
const recursosOriginais = env.recursosOperacionais;
const parametrosOriginais = env.confirmacaoAutomaticaParadas;
const chave = () => randomBytes(4).toString('hex');

function assinarTokenSessao(
  usuarioId: number,
  perfil: Perfil,
  versaoSessao: number,
  opcoes?: { sid?: string; sessaoExpSegundos?: number },
) {
  const sid = opcoes?.sid ?? randomUUID();
  const sessaoExp = opcoes?.sessaoExpSegundos ?? Math.floor(Date.now() / 1000) + 3600;
  const restante = Math.max(60, sessaoExp - Math.floor(Date.now() / 1000));
  const token = jwt.sign(
    {
      typ: 'access',
      sid,
      perfil,
      sv: versaoSessao,
      sessao_exp: sessaoExp,
    },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: 'fsph-frotas-api',
      audience: 'fsph-frotas-web',
      subject: String(usuarioId),
      expiresIn: Math.min(1800, restante),
    },
  );
  return { sid, sessaoExp, token: `Bearer ${token}` };
}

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
  const sessao = assinarTokenSessao(u.id, perfil, u.versao_sessao);
  return { ...u, sid: sessao.sid, sessaoExp: sessao.sessaoExp, token: sessao.token };
}

describe.skipIf(!habilitado)('SCRUM-285 decisões manuais e permanência em paradas por HTTP com PostgreSQL e role restrita', () => {
  let unidadeId: number;
  let owner: Knex;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || !process.env.POSTGRES_DB?.endsWith('_teste')) {
      throw new Error('A suíte exige PostgreSQL local descartável com sufixo _teste');
    }
    const { rows: [papel] } = await db.raw('SELECT current_user AS nome, rolsuper FROM pg_roles WHERE rolname = current_user');
    expect(papel).toEqual({ nome: process.env.POSTGRES_APP_USER, rolsuper: false });
    const unidade = await db('unidades').where({ tipo: 'ADMINISTRATIVA' }).orderBy('id').first('id');
    unidadeId = unidade.id;
    owner = knex({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT || 5432),
        database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
      },
    });
  });

  afterEach(() => {
    env.recursosOperacionais = recursosOriginais;
    env.confirmacaoAutomaticaParadas = parametrosOriginais;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (owner) await owner.destroy();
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

  /**
   * Ajusta timestamps sintéticos de viagem/versão/pedido para simular 6 min decorridos sem dormir
   * nem enfraquecer triggers/privilégios da role restrita da aplicação.
   */
  async function retrocederLinhaDoTempoFixture(
    viagemId: number,
    solicitacaoId: number,
    versao: number,
    pedidoId: number,
    minutosPedido = 6,
  ) {
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE solicitacoes_viagem_roteiro_versoes DISABLE TRIGGER USER');
      await trx.raw('ALTER TABLE viagens_frota DISABLE TRIGGER USER');
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm DISABLE TRIGGER USER');
      await trx('solicitacoes_viagem_roteiro_versoes')
        .where({ solicitacao_id: solicitacaoId, versao })
        .update({ criado_em: trx.raw(`clock_timestamp() - interval '${minutosPedido + 4} minutes'`) });
      await trx('viagens_frota')
        .where({ id: viagemId })
        .update({
          gps_marco_disponivel_em: trx.raw(`clock_timestamp() - interval '${minutosPedido + 4} minutes'`),
          data_hora_efetiva_saida: trx.raw(`clock_timestamp() - interval '${minutosPedido + 2} minutes'`),
        });
      await trx('pedidos_confirmacao_parada_adm')
        .where({ id: pedidoId })
        .update({
          registrado_em: trx.raw(`now() - interval '${minutosPedido} minutes'`),
          apresentado_em: trx.raw(
            `CASE WHEN apresentado_em IS NOT NULL THEN now() - interval '${minutosPedido} minutes' ELSE NULL END`,
          ),
        });
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm ENABLE TRIGGER USER');
      await trx.raw('ALTER TABLE viagens_frota ENABLE TRIGGER USER');
      await trx.raw('ALTER TABLE solicitacoes_viagem_roteiro_versoes ENABLE TRIGGER USER');
    });
  }

  async function inserirAmostrasContinuas(
    viagemId: number,
    autorUsuarioId: number,
    latitude: number,
    longitude: number,
    offsetsMs: number[] = [65_000, 50_000, 35_000, 20_000, 5_000],
    precisao = 5,
  ) {
    const [lote] = await db('lotes_percurso_gps').insert({
      viagem_frota_id: viagemId,
      chave: randomUUID(),
      motorista_id: autorUsuarioId,
      hash_conteudo: Buffer.alloc(32, 1),
    }).returning('id');
    const geracao = randomUUID();
    const { rows: [{ agora }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const baseMs = new Date(agora).getTime();
    const timestamps = offsetsMs.map((offset) => new Date(baseMs - offset));
    await db('pontos_percurso_gps').insert(
      timestamps.map((capturadoEm, idx) => ({
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemId,
        tipo: 'PONTO',
        latitude,
        longitude,
        precisao_metros: precisao,
        capturado_em: capturadoEm,
        lote_id: lote.id,
        geracao,
        sequencia: idx + 1,
      })),
    );
    return { loteId: lote.id as number, geracao, timestamps };
  }

  // A apresentação precisa de ponto válido; a fixture é removida antes dos cenários temporais seguintes.
  async function solicitarComAproximacao(viagemId: number, paradaId: number, motorista: { id: number; token: string }, latitude: number, longitude: number) {
    const { loteId } = await inserirAmostrasContinuas(viagemId, motorista.id, latitude, longitude, [0]);
    const { versao_roteiro } = await db('solicitacoes_viagem as s').join('viagens_frota as v', 'v.solicitacao_id', 's.id')
      .where('v.id', viagemId).first('s.versao_roteiro');
    const resposta = await request(app).post(`/api/viagens/administrativas/${viagemId}/paradas/${paradaId}/solicitar-confirmacao`)
      .set('Authorization', motorista.token).send({ versaoRoteiro: versao_roteiro }).expect(201);
    await owner('pontos_percurso_gps').where({ lote_id: loteId }).del();
    await owner('lotes_percurso_gps').where({ id: loteId }).del();
    return resposta;
  }

  it('valida decisão manual REALIZADA com checkpoint SCRUM-288, retry idempotente estrito, NAO_REALIZADA com sinal operacional e rollback atômico', async () => {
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

    // Decisão válida REALIZADA persiste parada + checkpoint + recibo + pedido + auditoria; retry idêntico devolve mesmo recibo.
    const ok = await request(app).post(url(p1.id)).set('Authorization', motoristaUser.token).send(payloadP1).expect(200);
    expect(ok.body).toMatchObject({ paradaId: p1.id, estado: 'REALIZADA', origemDecisao: 'MANUAL', checkpointId: expect.any(Number) });
    const retry = await request(app).post(url(p1.id)).set('Authorization', motoristaUser.token).send(payloadP1).expect(200);
    expect(retry.body.checkpointId).toBe(ok.body.checkpointId);
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(1);

    // Mesma chave com decisão divergente, GPS divergente, versão divergente ou parada divergente -> 409 PARADA_REENVIO_CONFLITO.
    await request(app)
      .post(url(p1.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p1.id, versaoRoteiro: 1, chaveIdempotencia: chave1, decisao: 'NAO_REALIZADA', motivo: 'Divergente' })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('PARADA_REENVIO_CONFLITO'));

    await request(app)
      .post(url(p1.id))
      .set('Authorization', motoristaUser.token)
      .send({
        ...payloadP1,
        evidencia: {
          origem: 'GPS',
          gps: { latitude: -10.916, longitude: -37.071, precisaoMetros: 6, capturadoEm: agoraP1.toISOString() },
        },
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('PARADA_REENVIO_CONFLITO'));

    await request(app)
      .post(url(p1.id))
      .set('Authorization', motoristaUser.token)
      .send({ ...payloadP1, versaoRoteiro: 2 })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('PARADA_REENVIO_CONFLITO'));

    await request(app)
      .post(url(p2.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p2.id, versaoRoteiro: 1, chaveIdempotencia: chave1, decisao: 'NAO_REALIZADA', motivo: 'Chave reusada' })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('PARADA_REENVIO_CONFLITO'));

    // Parada 2 como NAO_REALIZADA registra justificativa persistente e sinal operacional auditável ao gestor.
    const naoReal = await request(app)
      .post(url(p2.id))
      .set('Authorization', motoristaUser.token)
      .send({ paradaId: p2.id, versaoRoteiro: 1, chaveIdempotencia: randomUUID(), decisao: 'NAO_REALIZADA', motivo: 'Portão trancado' })
      .expect(200);
    expect(naoReal.body).toMatchObject({ paradaId: p2.id, estado: 'NAO_REALIZADA', checkpointId: null, sinalOperacionalGestor: true });
    expect((await db('solicitacoes_viagem_paradas').where({ id: p2.id }).first()).justificativa_decisao).toBe('Portão trancado');
    const trilhaGestor = await db('auditorias')
      .where('acao', 'like', `%DECIDIU_PARADA_ADM viagem=${viagem.id} parada=${p2.id}%alerta_gestor=true%`)
      .first('id');
    expect(trilhaGestor).toBeDefined();

    // Role restrita não pode deletar pedidos nem adulterar colunas imutáveis.
    await expect(db('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id }).del()).rejects.toThrow();
    await expect(
      db('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id }).update({ registrado_em: new Date(0) }),
    ).rejects.toThrow();
  });

  it('SCRUM-286 exige ponto real recente e preciso antes da apresentação, sem confirmar pela aproximação', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true', CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true', PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true' });
    env.confirmacaoAutomaticaParadas = carregarParametrosConfirmacaoParadas({ CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '20000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15', CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '25000', CONFIRMACAO_PARADAS_TOLERANCIA_RELOGIO_MS: '5000' });
    const { motoristaUser, outroMotorista, viagem, p1, p2 } = await criarViagemComDuasParadas();
    const base = `/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}`;
    const consulta = () => request(app).get(`${base}/proximidade`).set('Authorization', motoristaUser.token);
    const solicitar = () => request(app).post(`${base}/solicitar-confirmacao`).set('Authorization', motoristaUser.token).send({ versaoRoteiro: 1 });
    expect((await consulta().expect(200)).body).toMatchObject({ proximidade: false, apresentado: false });
    await solicitar().expect(409).expect(({ body }) => expect(body.codigo).toBe('PARADA_PROXIMIDADE_NAO_COMPROVADA'));
    await request(app).get(`${base}/proximidade`).set('Authorization', outroMotorista.token).expect(403);
    await request(app).post(`${base}/solicitar-confirmacao`).set('Authorization', outroMotorista.token).send({ versaoRoteiro: 1 }).expect(403);
    await inserirAmostrasContinuas(viagem.id, outroMotorista.id, -10.915, -37.07, [0]);
    expect((await consulta().expect(200)).body.proximidade).toBe(false);
    await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.92, -37.065, [0]);
    expect((await consulta().expect(200)).body.proximidade).toBe(false);
    await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.915, -37.07, [0], 16);
    expect((await consulta().expect(200)).body.proximidade).toBe(false);
    await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.915, -37.07, [0]);
    expect((await consulta().expect(200)).body).toMatchObject({ paradaId: p1.id, versaoRoteiro: 1, proximidade: true, apresentado: false });
    await request(app).get(`/api/viagens/administrativas/${viagem.id}/paradas/${p2.id}/proximidade`).set('Authorization', motoristaUser.token)
      .expect(200).expect(({ body }) => expect(body.proximidade).toBe(false));
    await request(app).post(`${base}/solicitar-confirmacao`).set('Authorization', motoristaUser.token)
      .send({ versaoRoteiro: 2 }).expect(409).expect(({ body }) => expect(body.codigo).toBe('PARADA_ESTADO_DESATUALIZADO'));
    const [aba1, aba2] = await Promise.all([solicitar(), solicitar()]);
    expect([aba1.status, aba2.status]).toEqual([201, 201]);
    expect(aba1.body.id).toBe(aba2.body.id);
    expect(await db('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(1);
    expect((await consulta().expect(200)).body.apresentado).toBe(true);
    const resultado = await request(app).post(`${base}/avaliar-permanencia`).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(resultado.body).toEqual({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('PENDENTE');
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(0);
  });

  it('SCRUM-286 recupera apresentação após perda da resposta sem criar outro pedido', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true', CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true', PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true' });
    env.confirmacaoAutomaticaParadas = carregarParametrosConfirmacaoParadas({ CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '20000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15', CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '25000' });
    const { motoristaUser, viagem, p1 } = await criarViagemComDuasParadas();
    const resposta = await solicitarComAproximacao(viagem.id, p1.id, motoristaUser, -10.915, -37.07);
    const consulta = await request(app).get(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/proximidade`)
      .set('Authorization', motoristaUser.token).expect(200);
    expect(consulta.body).toMatchObject({ apresentado: true, proximidade: false });
    const repeticao = await request(app).post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/solicitar-confirmacao`)
      .set('Authorization', motoristaUser.token).send({ versaoRoteiro: 1 }).expect(201);
    expect(repeticao.body.id).toBe(resposta.body.id);
    expect(await db('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(1);
  });

  it('rejeita limiares enviados pelo cliente, falha fechado sem config, exige apresentação verificável, autoria persistida, lacunas e regras SCRUM-288 no automático', async () => {
    const { gestor, motoristaUser, outroMotorista, viagem, sol, p1 } = await criarViagemComDuasParadas();
    const urlAvaliar = `/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`;
    const urlSolicitar = `/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/solicitar-confirmacao`;

    // 1. Flag desligada -> 404 RECURSO_DESATIVADO.
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'false',
    });
    await request(app).post(urlAvaliar).set('Authorization', motoristaUser.token).send({}).expect(404);

    // 2. Flag ligada SEM parâmetros homologados configurados no servidor -> falha fechado (503).
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true',
      PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true',
    });
    env.confirmacaoAutomaticaParadas = null;
    await request(app)
      .post(urlAvaliar)
      .set('Authorization', motoristaUser.token)
      .send({})
      .expect(503)
      .expect(({ body }) => expect(body.codigo).toBe('CONFIRMACAO_AUTOMATICA_NAO_CONFIGURADA'));

    // 3. Configura parâmetros homologados sintéticos no SERVIDOR; tentativa do cliente de sobrescrever limiares -> 400.
    env.confirmacaoAutomaticaParadas = carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '20000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15',
      CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '25000',
      CONFIRMACAO_PARADAS_TOLERANCIA_RELOGIO_MS: '5000',
    });
    await request(app)
      .post(urlAvaliar)
      .set('Authorization', motoristaUser.token)
      .send({ precisaoMaximaMetros: 100, intervaloMaximoMs: 59_000, frescorMaximoMs: 300_000, toleranciaRelogioMs: 30_000 })
      .expect(400);

    // 4. Pedido aberto pelo GESTOR não inicia relógio até apresentação verificável na sessão do motorista.
    const pedidoGestor = await request(app).post(urlSolicitar).set('Authorization', gestor.token).expect(201);
    expect(pedidoGestor.body.apresentado_em).toBeNull();
    await retrocederLinhaDoTempoFixture(viagem.id, sol.id, 1, pedidoGestor.body.id, 6);
    await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.915, -37.07);
    const semApresentacao = await request(app).post(urlAvaliar).set('Authorization', gestor.token).send({}).expect(200);
    expect(semApresentacao.body).toEqual({ confirmada: false, motivo: 'PEDIDO_NAO_APRESENTADO' });

    // Motorista confirma apresentação (mesma linha, carimba apresentado_em/sessao_apresentacao imutáveis).
    const apresentado = await request(app).post(urlSolicitar).set('Authorization', motoristaUser.token).send({ versaoRoteiro: 1 }).expect(201);
    expect(apresentado.body.id).toBe(pedidoGestor.body.id);
    expect(apresentado.body.apresentado_em).not.toBeNull();

    // Antes de 5 minutos após apresentação, não confirma.
    const muitoCedo = await request(app).post(urlAvaliar).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(muitoCedo.body).toEqual({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });

    // 5. Amostras de OUTRO motorista (autoria persistida em lotes_percurso_gps) nunca confirmam a parada.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    await owner('lotes_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    await retrocederLinhaDoTempoFixture(viagem.id, sol.id, 1, pedidoGestor.body.id, 6);
    await inserirAmostrasContinuas(viagem.id, outroMotorista.id, -10.915, -37.07);
    const outroAutor = await request(app).post(urlAvaliar).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(outroAutor.body).toEqual({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });

    // 6. LACUNA (suspensão PWA / perda GPS) no meio da permanência impede confirmação automática.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    await owner('lotes_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    const { loteId, geracao, timestamps } = await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.915, -37.07);
    await db('pontos_percurso_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagem.id,
      tipo: 'LACUNA',
      lacuna_inicio_em: new Date(timestamps[2]!.getTime() - 2_000),
      lacuna_fim_em: new Date(timestamps[2]!.getTime() + 1_000),
      lacuna_motivo: 'PWA_SUSPENSO',
      capturado_em: new Date(timestamps[2]!.getTime() + 1_000),
      lote_id: loteId,
      geracao,
      sequencia: 99,
    });
    const comLacuna = await request(app).post(urlAvaliar).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(comLacuna.body).toEqual({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });

    // 7. Validação SCRUM-288 no checkpoint automático: captura já usada em marco anterior -> 409 GPS_CAPTURA_REUTILIZADA com rollback atômico.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id, tipo: 'LACUNA' }).del();
    const ultimaCaptura = timestamps[timestamps.length - 1]!;
    await owner('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagem.id,
      solicitacao_id: sol.id,
      versao_roteiro: 1,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.9095,
      longitude: -37.0748,
      precisao_metros: 5,
      autor_id: motoristaUser.id,
      capturado_em: ultimaCaptura,
      ocorrido_em: ultimaCaptura,
    });
    await request(app)
      .post(urlAvaliar)
      .set('Authorization', motoristaUser.token)
      .send({})
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('GPS_CAPTURA_REUTILIZADA'));
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('PENDENTE');
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, etapa: 'PARADA', parada_id: p1.id })).toHaveLength(0);
  });

  it('renova pedido na revisão v1->v2 preservando histórico imutável, confirma via SCRUM-288 com ator correto, serializa corrida real manual x automática e /decidir x /finalizar sem deadlock', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true',
      PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true',
    });
    env.confirmacaoAutomaticaParadas = carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '20000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15',
      CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '25000',
      CONFIRMACAO_PARADAS_TOLERANCIA_RELOGIO_MS: '5000',
    });

    const { gestor, motoristaUser, viagem, sol, p1, p2 } = await criarViagemComDuasParadas();

    // 1. Abre pedido em v1.
    const pedidoV1 = await solicitarComAproximacao(viagem.id, p1.id, motoristaUser, -10.915, -37.07);
    expect(pedidoV1.body.versao_roteiro).toBe(1);

    // 2. Publica v2 preservando p1 e p2 pendentes.
    await db('solicitacoes_viagem_roteiro_versoes').insert({
      solicitacao_id: sol.id,
      versao: 2,
      justificativa: 'Revisão v2 durante execução',
      autor_id: gestor.id,
      retornar_origem: false,
      origem: 'Sede HEMOSE',
      origem_lat: -10.9095,
      origem_lng: -37.0748,
      destino: 'LACEN',
      destino_lat: -10.93,
      destino_lng: -37.06,
      viagem_frota_id: viagem.id,
    });

    // Avaliação com pedido v1 obsoleto retorna PEDIDO_DESATUALIZADO.
    const obsoleto = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`)
      .set('Authorization', motoristaUser.token)
      .send({})
      .expect(200);
    expect(obsoleto.body).toEqual({ confirmada: false, motivo: 'PEDIDO_DESATUALIZADO' });

    // Novo solicitar-confirmacao em v2 invalida v1 (preservando histórico) e cria pedido v2.
    const pedidoV2 = await solicitarComAproximacao(viagem.id, p1.id, motoristaUser, -10.915, -37.07);
    expect(pedidoV2.body.id).not.toBe(pedidoV1.body.id);
    expect(pedidoV2.body.versao_roteiro).toBe(2);
    const v1Persistido = await db('pedidos_confirmacao_parada_adm').where({ id: pedidoV1.body.id }).first();
    expect(v1Persistido.invalidado_em).not.toBeNull();
    expect(v1Persistido.motivo_invalidacao).toBe('VERSAO_ROTEIRO_SUPERADA');

    // 3. Gestor dispara confirmação automática em p1 após 6 min e 1 min contínuo em v2:
    //    passa por SCRUM-288 (checkpoint + recibo), registra decidido_por = gestor.id e autor_id = motoristaUser.id.
    await retrocederLinhaDoTempoFixture(viagem.id, sol.id, 2, pedidoV2.body.id, 6);
    await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.915, -37.07);
    const autoP1 = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`)
      .set('Authorization', gestor.token)
      .send({})
      .expect(200);
    expect(autoP1.body).toMatchObject({
      confirmada: true,
      paradaId: p1.id,
      estado: 'REALIZADA',
      origemDecisao: 'AUTOMATICA',
      checkpointId: expect.any(Number),
    });
    const p1Db = await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first();
    expect(p1Db.estado).toBe('REALIZADA');
    expect(p1Db.decidido_por).toBe(gestor.id);
    const cp1 = await db('checkpoints_gps').where({ id: autoP1.body.checkpointId }).first();
    expect(cp1).toMatchObject({
      viagem_frota_id: viagem.id,
      parada_id: p1.id,
      versao_roteiro: 2,
      autor_id: motoristaUser.id,
    });
    const reciboAuto = await db('recibos_marcos_gps').where({ checkpoint_id: autoP1.body.checkpointId }).first();
    expect(reciboAuto).toBeDefined();

    // 4. Corrida REAL manual x automática em p2 (ambos prontos para confirmar simultaneamente após 6 min + 1 min contínuo).
    const pedidoP2 = await solicitarComAproximacao(viagem.id, p2.id, motoristaUser, -10.92, -37.065);
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm DISABLE TRIGGER USER');
      await trx('pedidos_confirmacao_parada_adm')
        .where({ id: pedidoP2.body.id })
        .update({
          registrado_em: trx.raw("now() - interval '6 minutes'"),
          apresentado_em: trx.raw("now() - interval '6 minutes'"),
        });
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm ENABLE TRIGGER USER');
    });
    // Remove amostras antigas de p1 e recua o timestamp do checkpoint de p1 (apenas na fixture) para testar p2 após p1.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE checkpoints_gps DISABLE TRIGGER USER');
      await trx('checkpoints_gps')
        .where({ id: autoP1.body.checkpointId })
        .update({
          capturado_em: trx.raw("now() - interval '3 minutes'"),
          ocorrido_em: trx.raw("now() - interval '3 minutes'"),
        });
      await trx.raw('ALTER TABLE checkpoints_gps ENABLE TRIGGER USER');
    });
    await inserirAmostrasContinuas(viagem.id, motoristaUser.id, -10.92, -37.065, [64_000, 49_000, 34_000, 19_000, 4_000]);
    const { rows: [{ agora: agoraManualP2 }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');

    const [resManual, resAuto] = await Promise.all([
      request(app)
        .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p2.id}/decidir`)
        .set('Authorization', motoristaUser.token)
        .send({
          paradaId: p2.id,
          versaoRoteiro: 2,
          chaveIdempotencia: randomUUID(),
          decisao: 'REALIZADA',
          evidencia: {
            origem: 'GPS',
            gps: { latitude: -10.92, longitude: -37.065, precisaoMetros: 5, capturadoEm: agoraManualP2.toISOString() },
          },
        }),
      request(app)
        .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p2.id}/avaliar-permanencia`)
        .set('Authorization', motoristaUser.token)
        .send({}),
    ]);
    expect(resManual.status).not.toBe(500);
    expect(resAuto.status).not.toBe(500);
    const manualGanhou = resManual.status === 200;
    const autoGanhou = resAuto.status === 200 && resAuto.body.confirmada === true;
    expect(manualGanhou !== autoGanhou).toBe(true);
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p2.id })).toHaveLength(1);
    expect((await db('solicitacoes_viagem_paradas').where({ id: p2.id }).first()).estado).toBe('REALIZADA');

    // 5. Concorrência /decidir x /finalizar em outra viagem: ordem canônica de locks impede deadlock (40P01 / 500).
    const c2 = await criarViagemComDuasParadas();
    const { rows: [{ agora: agoraC2 }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const [resDec, resFin] = await Promise.all([
      request(app)
        .post(`/api/viagens/administrativas/${c2.viagem.id}/paradas/${c2.p1.id}/decidir`)
        .set('Authorization', c2.motoristaUser.token)
        .send({
          paradaId: c2.p1.id,
          versaoRoteiro: 1,
          chaveIdempotencia: randomUUID(),
          decisao: 'REALIZADA',
          evidencia: {
            origem: 'GPS',
            gps: { latitude: -10.915, longitude: -37.07, precisaoMetros: 5, capturadoEm: agoraC2.toISOString() },
          },
        }),
      request(app)
        .patch(`/api/viagens/${c2.viagem.id}/finalizar`)
        .set('Authorization', c2.motoristaUser.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', km_final: 1020 }),
    ]);
    expect(resDec.status).not.toBe(500);
    expect(resFin.status, JSON.stringify(resFin.body)).toBe(200);
    expect([200, 409]).toContain(resDec.status);
  });

  it('bloqueia confirmação automática quando a cadeia de geração/sequência é interrompida e mantém decisão manual disponível', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true',
      PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true',
    });
    env.confirmacaoAutomaticaParadas = carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '30000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15',
      CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '30000',
      CONFIRMACAO_PARADAS_TOLERANCIA_RELOGIO_MS: '5000',
    });

    const { motoristaUser, viagem, sol, p1, p2 } = await criarViagemComDuasParadas();
    const urlAvaliar = (pid: number) => `/api/viagens/administrativas/${viagem.id}/paradas/${pid}/avaliar-permanencia`;
    const urlDecidir = (pid: number) => `/api/viagens/administrativas/${viagem.id}/paradas/${pid}/decidir`;

    const pedidoP1 = await solicitarComAproximacao(viagem.id, p1.id, motoristaUser, -10.915, -37.07);
    await retrocederLinhaDoTempoFixture(viagem.id, sol.id, 1, pedidoP1.body.id, 6);

    const { rows: [{ agora }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const baseMs = new Date(agora).getTime();

    // 1. Sequência faltante (1, 3, 4 sem a 2) em -60s, -30s, -2s dentro do intervalo de 30s -> não cria checkpoint nem muda estado.
    const [loteFaltante] = await db('lotes_percurso_gps').insert({
      viagem_frota_id: viagem.id,
      chave: randomUUID(),
      motorista_id: motoristaUser.id,
      hash_conteudo: Buffer.alloc(32, 2),
    }).returning('id');
    const genFaltante = randomUUID();
    await db('pontos_percurso_gps').insert([
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.915, longitude: -37.07, precisao_metros: 5,
        capturado_em: new Date(baseMs - 62_000), lote_id: loteFaltante.id, geracao: genFaltante, sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.915, longitude: -37.07, precisao_metros: 5,
        capturado_em: new Date(baseMs - 32_000), lote_id: loteFaltante.id, geracao: genFaltante, sequencia: 3,
      },
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.915, longitude: -37.07, precisao_metros: 5,
        capturado_em: new Date(baseMs - 2_000), lote_id: loteFaltante.id, geracao: genFaltante, sequencia: 4,
      },
    ]);
    const resFaltante = await request(app).post(urlAvaliar(p1.id)).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(resFaltante.body).toEqual({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('PENDENTE');
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(0);

    // 2. Troca de geração no meio da permanência (genA -> genB) -> não cria checkpoint nem muda estado.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    const [loteTroca] = await db('lotes_percurso_gps').insert({
      viagem_frota_id: viagem.id,
      chave: randomUUID(),
      motorista_id: motoristaUser.id,
      hash_conteudo: Buffer.alloc(32, 3),
    }).returning('id');
    const genA = randomUUID();
    const genB = randomUUID();
    await db('pontos_percurso_gps').insert([
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.915, longitude: -37.07, precisao_metros: 5,
        capturado_em: new Date(baseMs - 62_000), lote_id: loteTroca.id, geracao: genA, sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.915, longitude: -37.07, precisao_metros: 5,
        capturado_em: new Date(baseMs - 32_000), lote_id: loteTroca.id, geracao: genB, sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.915, longitude: -37.07, precisao_metros: 5,
        capturado_em: new Date(baseMs - 2_000), lote_id: loteTroca.id, geracao: genB, sequencia: 2,
      },
    ]);
    const resTroca = await request(app).post(urlAvaliar(p1.id)).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(resTroca.body).toEqual({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('PENDENTE');
    expect(await db('checkpoints_gps').where({ viagem_frota_id: viagem.id, parada_id: p1.id })).toHaveLength(0);

    // 3. Mesmo sem confirmação automática, o fluxo manual continua plenamente disponível em p1.
    const { rows: [{ agora: agoraManual }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const resManualP1 = await request(app)
      .post(urlDecidir(p1.id))
      .set('Authorization', motoristaUser.token)
      .send({
        paradaId: p1.id,
        versaoRoteiro: 1,
        chaveIdempotencia: randomUUID(),
        decisao: 'REALIZADA',
        evidencia: {
          origem: 'GPS',
          gps: { latitude: -10.915, longitude: -37.07, precisaoMetros: 5, capturadoEm: agoraManual.toISOString() },
        },
      })
      .expect(200);
    expect(resManualP1.body).toMatchObject({ paradaId: p1.id, estado: 'REALIZADA', origemDecisao: 'MANUAL' });

    // 4. Lotes recebidos fora de ordem que recompõem cadeia contígua (seq 3,4 primeiro; depois seq 1,2) confirmam p2.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE checkpoints_gps DISABLE TRIGGER USER');
      await trx('checkpoints_gps')
        .where({ id: resManualP1.body.checkpointId })
        .update({
          capturado_em: trx.raw("now() - interval '3 minutes'"),
          ocorrido_em: trx.raw("now() - interval '3 minutes'"),
        });
      await trx.raw('ALTER TABLE checkpoints_gps ENABLE TRIGGER USER');
    });
    const pedidoP2 = await solicitarComAproximacao(viagem.id, p2.id, motoristaUser, -10.92, -37.065);
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm DISABLE TRIGGER USER');
      await trx('pedidos_confirmacao_parada_adm')
        .where({ id: pedidoP2.body.id })
        .update({
          registrado_em: trx.raw("now() - interval '6 minutes'"),
          apresentado_em: trx.raw("now() - interval '6 minutes'"),
        });
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm ENABLE TRIGGER USER');
    });

    const { rows: [{ agora: agoraP2 }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const baseP2 = new Date(agoraP2).getTime();
    const genRecomp = randomUUID();
    const [loteTardio] = await db('lotes_percurso_gps').insert({
      viagem_frota_id: viagem.id, chave: randomUUID(), motorista_id: motoristaUser.id, hash_conteudo: Buffer.alloc(32, 4),
    }).returning('id');
    const [loteInicial] = await db('lotes_percurso_gps').insert({
      viagem_frota_id: viagem.id, chave: randomUUID(), motorista_id: motoristaUser.id, hash_conteudo: Buffer.alloc(32, 5),
    }).returning('id');
    // Chega primeiro o final da cadeia (seq 3, 4), depois o começo (seq 1, 2).
    await db('pontos_percurso_gps').insert([
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.92, longitude: -37.065, precisao_metros: 5,
        capturado_em: new Date(baseP2 - 22_000), lote_id: loteTardio.id, geracao: genRecomp, sequencia: 3,
      },
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.92, longitude: -37.065, precisao_metros: 5,
        capturado_em: new Date(baseP2 - 2_000), lote_id: loteTardio.id, geracao: genRecomp, sequencia: 4,
      },
    ]);
    await db('pontos_percurso_gps').insert([
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.92, longitude: -37.065, precisao_metros: 5,
        capturado_em: new Date(baseP2 - 64_000), lote_id: loteInicial.id, geracao: genRecomp, sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: viagem.id, tipo: 'PONTO',
        latitude: -10.92, longitude: -37.065, precisao_metros: 5,
        capturado_em: new Date(baseP2 - 44_000), lote_id: loteInicial.id, geracao: genRecomp, sequencia: 2,
      },
    ]);
    const resRecomp = await request(app).post(urlAvaliar(p2.id)).set('Authorization', motoristaUser.token).send({}).expect(200);
    expect(resRecomp.body).toMatchObject({ confirmada: true, paradaId: p2.id, estado: 'REALIZADA', origemDecisao: 'AUTOMATICA' });
    const roteiroReaberto = await request(app).get(`/api/solicitacoes-viagem/${sol.id}/roteiro`)
      .set('Authorization', motoristaUser.token).expect(200);
    expect(roteiroReaberto.body.paradas).toEqual([
      expect.objectContaining({ id: p1.id, origemDecisao: 'MANUAL' }),
      expect.objectContaining({ id: p2.id, origemDecisao: 'AUTOMATICA' }),
    ]);
  });

  it('revalida sessão de apresentação no disparo por gestor e motorista (revogação de senha/versão, expiração, troca de sessão, reatribuição e preservação do GPS)', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      CAPTURA_PERIODICA_GPS_ATIVA: 'true',
      CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA: 'true',
      PARAMETROS_CONFIRMACAO_PARADAS_HOMOLOGADOS: 'true',
    });
    env.confirmacaoAutomaticaParadas = carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '20000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15',
      CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '25000',
      CONFIRMACAO_PARADAS_TOLERANCIA_RELOGIO_MS: '5000',
    });

    // Caso 1: Revogação por mudança de senha (versao_sessao incrementada) -> gestor NÃO confirma, zero checkpoint/recibo, GPS intacto.
    const cRevogada = await criarViagemComDuasParadas();
    const pedRev = await solicitarComAproximacao(cRevogada.viagem.id, cRevogada.p1.id, cRevogada.motoristaUser, -10.915, -37.07);
    await retrocederLinhaDoTempoFixture(cRevogada.viagem.id, cRevogada.sol.id, 1, pedRev.body.id, 6);
    await inserirAmostrasContinuas(cRevogada.viagem.id, cRevogada.motoristaUser.id, -10.915, -37.07);
    const pontosAntesRev = await db('pontos_percurso_gps').where({ viagem_frota_id: cRevogada.viagem.id });
    expect(pontosAntesRev).toHaveLength(5);

    await owner('usuarios')
      .where({ id: cRevogada.motoristaUser.id })
      .update({ versao_sessao: owner.raw('versao_sessao + 1') });

    const resRev = await request(app)
      .post(`/api/viagens/administrativas/${cRevogada.viagem.id}/paradas/${cRevogada.p1.id}/avaliar-permanencia`)
      .set('Authorization', cRevogada.gestor.token)
      .send({})
      .expect(200);
    expect(resRev.body).toEqual({ confirmada: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' });
    expect((await db('solicitacoes_viagem_paradas').where({ id: cRevogada.p1.id }).first()).estado).toBe('PENDENTE');
    expect(await db('checkpoints_gps').where({ viagem_frota_id: cRevogada.viagem.id, parada_id: cRevogada.p1.id })).toHaveLength(0);
    expect(await db('recibos_marcos_gps').where({ autor_id: cRevogada.motoristaUser.id })).toHaveLength(0);
    // Histórico de GPS permanece íntegro após revogação.
    expect(await db('pontos_percurso_gps').where({ viagem_frota_id: cRevogada.viagem.id })).toHaveLength(5);

    // Caso 2: Sessão de apresentação expirada -> gestor NÃO confirma, zero checkpoint/recibo, GPS intacto.
    const cExpirada = await criarViagemComDuasParadas();
    const pedExp = await solicitarComAproximacao(cExpirada.viagem.id, cExpirada.p1.id, cExpirada.motoristaUser, -10.915, -37.07);
    await retrocederLinhaDoTempoFixture(cExpirada.viagem.id, cExpirada.sol.id, 1, pedExp.body.id, 6);
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm DISABLE TRIGGER USER');
      await trx('pedidos_confirmacao_parada_adm')
        .where({ id: pedExp.body.id })
        .update({ sessao_apresentacao_expira_em: trx.raw("now() - interval '1 minute'") });
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm ENABLE TRIGGER USER');
    });
    await inserirAmostrasContinuas(cExpirada.viagem.id, cExpirada.motoristaUser.id, -10.915, -37.07);

    const resExp = await request(app)
      .post(`/api/viagens/administrativas/${cExpirada.viagem.id}/paradas/${cExpirada.p1.id}/avaliar-permanencia`)
      .set('Authorization', cExpirada.gestor.token)
      .send({})
      .expect(200);
    expect(resExp.body).toEqual({ confirmada: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' });
    expect(await db('checkpoints_gps').where({ viagem_frota_id: cExpirada.viagem.id, parada_id: cExpirada.p1.id })).toHaveLength(0);
    expect(await db('recibos_marcos_gps').where({ autor_id: cExpirada.motoristaUser.id })).toHaveLength(0);
    expect(await db('pontos_percurso_gps').where({ viagem_frota_id: cExpirada.viagem.id })).toHaveLength(5);

    // Caso 3: Troca de sessão do motorista (novo LOGIN ou outra sessão ativa) -> tanto motorista com nova sessão quanto gestor são bloqueados;
    //         mas decisão manual com a nova sessão válida continua disponível.
    const cTroca = await criarViagemComDuasParadas();
    const pedTroca = await solicitarComAproximacao(cTroca.viagem.id, cTroca.p1.id, cTroca.motoristaUser, -10.915, -37.07);
    await retrocederLinhaDoTempoFixture(cTroca.viagem.id, cTroca.sol.id, 1, pedTroca.body.id, 6);
    await inserirAmostrasContinuas(cTroca.viagem.id, cTroca.motoristaUser.id, -10.915, -37.07);

    // Motorista abre nova sessão (outro SID) sem novo login ainda: disparo pelo próprio motorista com SID diferente é recusado.
    const novaSessaoMotorista = assinarTokenSessao(
      cTroca.motoristaUser.id,
      PERFIS.MOTORISTA_FROTA,
      cTroca.motoristaUser.versao_sessao,
    );
    const resTrocaMot = await request(app)
      .post(`/api/viagens/administrativas/${cTroca.viagem.id}/paradas/${cTroca.p1.id}/avaliar-permanencia`)
      .set('Authorization', novaSessaoMotorista.token)
      .send({})
      .expect(200);
    expect(resTrocaMot.body).toEqual({ confirmada: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' });

    // Novo LOGIN auditado após a apresentação invalida o SID anterior também para disparo por gestor.
    await db('auditorias').insert({
      usuario_id: cTroca.motoristaUser.id,
      modulo: 'AUTENTICACAO',
      acao: 'LOGIN',
    });
    const resTrocaGestor = await request(app)
      .post(`/api/viagens/administrativas/${cTroca.viagem.id}/paradas/${cTroca.p1.id}/avaliar-permanencia`)
      .set('Authorization', cTroca.gestor.token)
      .send({})
      .expect(200);
    expect(resTrocaGestor.body).toEqual({ confirmada: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' });
    expect(await db('checkpoints_gps').where({ viagem_frota_id: cTroca.viagem.id, parada_id: cTroca.p1.id })).toHaveLength(0);
    expect(await db('recibos_marcos_gps').where({ autor_id: cTroca.motoristaUser.id })).toHaveLength(0);
    expect(await db('pontos_percurso_gps').where({ viagem_frota_id: cTroca.viagem.id })).toHaveLength(5);

    // Decisão manual pela nova sessão válida continua funcionando normalmente (invalida pedido da sessão antiga).
    const { rows: [{ agora: agoraTrocaManual }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const resManualTroca = await request(app)
      .post(`/api/viagens/administrativas/${cTroca.viagem.id}/paradas/${cTroca.p1.id}/decidir`)
      .set('Authorization', novaSessaoMotorista.token)
      .send({
        paradaId: cTroca.p1.id,
        versaoRoteiro: 1,
        chaveIdempotencia: randomUUID(),
        decisao: 'REALIZADA',
        evidencia: {
          origem: 'GPS',
          gps: { latitude: -10.915, longitude: -37.07, precisaoMetros: 5, capturadoEm: agoraTrocaManual.toISOString() },
        },
      })
      .expect(200);
    expect(resManualTroca.body).toMatchObject({ paradaId: cTroca.p1.id, estado: 'REALIZADA', origemDecisao: 'MANUAL' });
    const pedAntigoTroca = await db('pedidos_confirmacao_parada_adm').where({ id: pedTroca.body.id }).first();
    expect(pedAntigoTroca.motivo_invalidacao).toBe('SESSAO_APRESENTACAO_SUPERADA');

    // Caso 4: Motorista não mais atribuído à viagem -> gestor NÃO confirma, zero checkpoint/recibo, GPS intacto.
    const cReatrib = await criarViagemComDuasParadas();
    const pedReatrib = await solicitarComAproximacao(cReatrib.viagem.id, cReatrib.p1.id, cReatrib.motoristaUser, -10.915, -37.07);
    await retrocederLinhaDoTempoFixture(cReatrib.viagem.id, cReatrib.sol.id, 1, pedReatrib.body.id, 6);
    await inserirAmostrasContinuas(cReatrib.viagem.id, cReatrib.motoristaUser.id, -10.915, -37.07);
    const [novoMotorista] = await db('motoristas').insert({
      usuario_id: cReatrib.outroMotorista.id,
      numero_cnh: `7${Math.floor(Math.random() * 1e10).toString().padStart(10, '0')}`.slice(0, 11),
      categoria_cnh: 'B',
      validade_cnh: '2035-12-31',
      tipo_motorista: 'FROTA',
      status: 'DISPONIVEL',
    }).returning('*');
    await owner('viagens_frota').where({ id: cReatrib.viagem.id }).update({ motorista_id: novoMotorista.id });

    const resReatrib = await request(app)
      .post(`/api/viagens/administrativas/${cReatrib.viagem.id}/paradas/${cReatrib.p1.id}/avaliar-permanencia`)
      .set('Authorization', cReatrib.gestor.token)
      .send({})
      .expect(200);
    expect(resReatrib.body).toEqual({ confirmada: false, motivo: 'PEDIDO_DESATUALIZADO' });
    expect(await db('checkpoints_gps').where({ viagem_frota_id: cReatrib.viagem.id, parada_id: cReatrib.p1.id })).toHaveLength(0);
    expect(await db('recibos_marcos_gps').where({ autor_id: cReatrib.motoristaUser.id })).toHaveLength(0);
    expect(await db('pontos_percurso_gps').where({ viagem_frota_id: cReatrib.viagem.id })).toHaveLength(5);

    // Caso 5: Corrida entre disparo automático por GESTOR autorizado (apresentação válida) e decisão MANUAL do motorista.
    const cCorrida = await criarViagemComDuasParadas();
    const pedCorrida = await solicitarComAproximacao(cCorrida.viagem.id, cCorrida.p1.id, cCorrida.motoristaUser, -10.915, -37.07);
    await retrocederLinhaDoTempoFixture(cCorrida.viagem.id, cCorrida.sol.id, 1, pedCorrida.body.id, 6);
    await inserirAmostrasContinuas(cCorrida.viagem.id, cCorrida.motoristaUser.id, -10.915, -37.07);
    const { rows: [{ agora: agoraCorrida }] } = await db.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const [rMan, rGest] = await Promise.all([
      request(app)
        .post(`/api/viagens/administrativas/${cCorrida.viagem.id}/paradas/${cCorrida.p1.id}/decidir`)
        .set('Authorization', cCorrida.motoristaUser.token)
        .send({
          paradaId: cCorrida.p1.id,
          versaoRoteiro: 1,
          chaveIdempotencia: randomUUID(),
          decisao: 'REALIZADA',
          evidencia: {
            origem: 'GPS',
            gps: { latitude: -10.915, longitude: -37.07, precisaoMetros: 5, capturadoEm: agoraCorrida.toISOString() },
          },
        }),
      request(app)
        .post(`/api/viagens/administrativas/${cCorrida.viagem.id}/paradas/${cCorrida.p1.id}/avaliar-permanencia`)
        .set('Authorization', cCorrida.gestor.token)
        .send({}),
    ]);
    expect(rMan.status).not.toBe(500);
    expect(rGest.status).not.toBe(500);
    expect((rMan.status === 200) !== (rGest.status === 200 && rGest.body.confirmada === true)).toBe(true);
    expect(await db('checkpoints_gps').where({ viagem_frota_id: cCorrida.viagem.id, parada_id: cCorrida.p1.id })).toHaveLength(1);
  });

  it('valida migration SCRUM-285 em schema isolado (up vazio, rollback vazio, rollback bloqueado com dados e privilégios mínimos)', async () => {
    const schema = `scrum285_mig_${chave()}`;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const migration = require('../../database/migrations/20261201120000_scrum_285_pedidos_confirmacao_parada.js');

    const appUser = process.env.POSTGRES_APP_USER || 'frotas_app';
    await owner.raw(`CREATE SCHEMA ${schema}`);
    await owner.raw('GRANT USAGE ON SCHEMA ?? TO ??', [schema, appUser]);
    try {
      await owner.transaction(async (trx) => {
        await trx.raw(`SET LOCAL search_path TO ${schema}, public`);
        // Simula banco pré-285 populado com tabelas referenciadas no schema isolado.
        await trx.raw(`
          CREATE TABLE usuarios (id integer PRIMARY KEY);
          CREATE TABLE motoristas (id integer PRIMARY KEY);
          CREATE TABLE solicitacoes_viagem (id integer PRIMARY KEY);
          CREATE TABLE viagens_frota (
            id integer PRIMARY KEY,
            solicitacao_id integer NOT NULL,
            UNIQUE (id, solicitacao_id)
          );
          CREATE TABLE solicitacoes_viagem_paradas (
            id integer PRIMARY KEY,
            solicitacao_id integer NOT NULL,
            UNIQUE (solicitacao_id, id)
          );
          CREATE TABLE solicitacoes_viagem_roteiro_paradas (
            solicitacao_id integer NOT NULL,
            versao integer NOT NULL,
            parada_id integer NOT NULL,
            PRIMARY KEY (solicitacao_id, versao, parada_id)
          );
        `);

        // 1. up + down em banco vazio.
        await migration.up(trx);
        await migration.down(trx);

        // 2. up em banco populado, privilégios da role restrita, imutabilidade da sessão de apresentação e bloqueio do down com dados.
        await trx.raw(`
          INSERT INTO usuarios VALUES (1);
          INSERT INTO motoristas VALUES (1);
          INSERT INTO solicitacoes_viagem VALUES (1);
          INSERT INTO viagens_frota VALUES (1, 1);
          INSERT INTO solicitacoes_viagem_paradas VALUES (1, 1);
          INSERT INTO solicitacoes_viagem_roteiro_paradas VALUES (1, 1, 1), (1, 2, 1);
        `);
        await migration.up(trx);
        const { rows: [priv] } = await trx.raw(
          `SELECT
             has_table_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'SELECT') AS pode_select,
             has_table_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'INSERT') AS pode_insert,
             has_table_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'DELETE') AS pode_delete,
             has_column_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'registrado_em', 'UPDATE') AS pode_upd_reg,
             has_column_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'invalidado_em', 'UPDATE') AS pode_upd_inv,
             has_column_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'sessao_apresentacao_versao', 'UPDATE') AS pode_upd_sv`,
          [appUser, appUser, appUser, appUser, appUser, appUser],
        );
        expect(priv).toEqual({
          pode_select: true,
          pode_insert: true,
          pode_delete: false,
          pode_upd_reg: false,
          pode_upd_inv: true,
          pode_upd_sv: true,
        });

        const [inserido] = await trx('pedidos_confirmacao_parada_adm').insert({
          viagem_frota_id: 1,
          solicitacao_id: 1,
          parada_id: 1,
          versao_roteiro: 1,
          motorista_id: 1,
          solicitado_por: 1,
          apresentado_em: trx.raw('clock_timestamp()'),
          apresentado_por: 1,
          sessao_apresentacao: randomUUID(),
          sessao_apresentacao_versao: 1,
          sessao_apresentacao_expira_em: trx.raw("clock_timestamp() + interval '1 hour'"),
        }).returning('id');
        await trx.raw('SAVEPOINT sp_imutavel');
        await expect(
          trx('pedidos_confirmacao_parada_adm').where({ id: inserido.id }).update({ sessao_apresentacao_versao: 2 }),
        ).rejects.toThrow(/imutável/i);
        await trx.raw('ROLLBACK TO SAVEPOINT sp_imutavel');
        await expect(migration.down(trx)).rejects.toThrow(/rollback bloqueado/i);
      });
    } finally {
      await owner.raw(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    }
  });
});
