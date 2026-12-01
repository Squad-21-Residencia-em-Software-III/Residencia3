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
      try {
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
            registrado_em: trx.raw(`clock_timestamp() - interval '${minutosPedido} minutes'`),
            apresentado_em: trx.raw(
              `CASE WHEN apresentado_em IS NOT NULL THEN clock_timestamp() - interval '${minutosPedido} minutes' ELSE NULL END`,
            ),
          });
      } finally {
        await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm ENABLE TRIGGER USER');
        await trx.raw('ALTER TABLE viagens_frota ENABLE TRIGGER USER');
        await trx.raw('ALTER TABLE solicitacoes_viagem_roteiro_versoes ENABLE TRIGGER USER');
      }
    });
  }

  async function inserirAmostrasContinuas(
    viagemId: number,
    autorUsuarioId: number,
    latitude: number,
    longitude: number,
    offsetsMs: number[] = [65_000, 50_000, 35_000, 20_000, 5_000],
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
        precisao_metros: 5,
        capturado_em: capturadoEm,
        lote_id: lote.id,
        geracao,
        sequencia: idx + 1,
      })),
    );
    return { loteId: lote.id as number, geracao, timestamps };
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
    const trilhaGestor = await db('auditoria')
      .where('acao', 'like', `%DECIDIU_PARADA_ADM viagem=${viagem.id} parada=${p2.id}%alerta_gestor=true%`)
      .first('id');
    expect(trilhaGestor).toBeDefined();

    // Role restrita não pode deletar pedidos nem adulterar colunas imutáveis.
    await expect(db('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id }).del()).rejects.toThrow();
    await expect(
      db('pedidos_confirmacao_parada_adm').where({ viagem_frota_id: viagem.id }).update({ registrado_em: new Date(0) }),
    ).rejects.toThrow();
  });

  it('rejeita limiares enviados pelo cliente, falha fechado sem config, exige apresentação verificável, autoria persistida, lacunas e regras SCRUM-288 no automático', async () => {
    const { gestor, motoristaUser, outroMotorista, viagem, sol, p1 } = await criarViagemComDuasParadas();
    const urlAvaliar = `/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/avaliar-permanencia`;
    const urlSolicitar = `/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/solicitar-confirmacao`;

    // 1. Flag desligada -> 404 RECURSO_DESATIVADO.
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true' });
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
    const apresentado = await request(app).post(urlSolicitar).set('Authorization', motoristaUser.token).expect(201);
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
    const pedidoV1 = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/solicitar-confirmacao`)
      .set('Authorization', motoristaUser.token)
      .expect(201);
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
    const pedidoV2 = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p1.id}/solicitar-confirmacao`)
      .set('Authorization', motoristaUser.token)
      .expect(201);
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
    const pedidoP2 = await request(app)
      .post(`/api/viagens/administrativas/${viagem.id}/paradas/${p2.id}/solicitar-confirmacao`)
      .set('Authorization', motoristaUser.token)
      .expect(201);
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm DISABLE TRIGGER USER');
      try {
        await trx('pedidos_confirmacao_parada_adm')
          .where({ id: pedidoP2.body.id })
          .update({
            registrado_em: trx.raw("clock_timestamp() - interval '6 minutes'"),
            apresentado_em: trx.raw("clock_timestamp() - interval '6 minutes'"),
          });
      } finally {
        await trx.raw('ALTER TABLE pedidos_confirmacao_parada_adm ENABLE TRIGGER USER');
      }
    });
    // Remove amostras antigas de p1 e recua o timestamp do checkpoint de p1 (apenas na fixture) para testar p2 após p1.
    await owner('pontos_percurso_gps').where({ viagem_frota_id: viagem.id }).del();
    await owner.transaction(async (trx) => {
      await trx.raw('ALTER TABLE checkpoints_gps DISABLE TRIGGER USER');
      try {
        await trx('checkpoints_gps')
          .where({ id: autoP1.body.checkpointId })
          .update({
            capturado_em: trx.raw("clock_timestamp() - interval '3 minutes'"),
            ocorrido_em: trx.raw("clock_timestamp() - interval '3 minutes'"),
          });
      } finally {
        await trx.raw('ALTER TABLE checkpoints_gps ENABLE TRIGGER USER');
      }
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
          INSERT INTO usuarios VALUES (1);
          INSERT INTO motoristas VALUES (1);
          INSERT INTO solicitacoes_viagem VALUES (1);
          INSERT INTO viagens_frota VALUES (1, 1);
          INSERT INTO solicitacoes_viagem_paradas VALUES (1, 1);
          INSERT INTO solicitacoes_viagem_roteiro_paradas VALUES (1, 1, 1), (1, 2, 1);
        `);

        // 1. up em banco populado + down em tabela vazia.
        await migration.up(trx);
        await migration.down(trx);

        // 2. up novamente, verifica privilégios da role restrita e bloqueio do down com dados.
        await migration.up(trx);
        const { rows: [priv] } = await trx.raw(
          `SELECT
             has_table_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'SELECT') AS pode_select,
             has_table_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'INSERT') AS pode_insert,
             has_table_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'DELETE') AS pode_delete,
             has_column_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'registrado_em', 'UPDATE') AS pode_upd_reg,
             has_column_privilege(?, '${schema}.pedidos_confirmacao_parada_adm', 'invalidado_em', 'UPDATE') AS pode_upd_inv`,
          [appUser, appUser, appUser, appUser, appUser],
        );
        expect(priv).toEqual({
          pode_select: true,
          pode_insert: true,
          pode_delete: false,
          pode_upd_reg: false,
          pode_upd_inv: true,
        });

        await trx('pedidos_confirmacao_parada_adm').insert({
          viagem_frota_id: 1,
          solicitacao_id: 1,
          parada_id: 1,
          versao_roteiro: 1,
          motorista_id: 1,
          solicitado_por: 1,
        });
        await expect(migration.down(trx)).rejects.toThrow(/rollback bloqueado/i);
      });
    } finally {
      await owner.raw(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    }
  });
});
