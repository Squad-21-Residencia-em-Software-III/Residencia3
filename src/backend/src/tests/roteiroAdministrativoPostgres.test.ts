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

const habilitado = process.env.ROTEIRO_ADM_POSTGRES_TESTS === '1';
const recursosOriginais = env.recursosOperacionais;
const chave = () => randomBytes(4).toString('hex');
const instante = (minutos: number) => new Date(Date.now() + minutos * 60_000).toISOString();

async function criarUsuario(perfil: Perfil, unidadeId?: number) {
  const [u] = await db('usuarios')
    .insert({
      nome: `Teste 281 ${perfil}`,
      email: `scrum281-${perfil.toLowerCase()}-${chave()}@testes.invalid`,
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

describe.skipIf(!habilitado)('SCRUM-281 roteiros administrativos por HTTP com PostgreSQL e role restrita', () => {
  let unidadeA: number;
  let unidadeB: number;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || !process.env.POSTGRES_DB?.endsWith('_teste')) {
      throw new Error('A suíte exige PostgreSQL local descartável com sufixo _teste');
    }
    const { rows: [papel] } = await db.raw('SELECT current_user AS nome, rolsuper FROM pg_roles WHERE rolname = current_user');
    expect(papel).toEqual({ nome: process.env.POSTGRES_APP_USER, rolsuper: false });
    const unidades = await db('unidades').where({ tipo: 'ADMINISTRATIVA' }).orderBy('id').select('id');
    expect(unidades.length).toBeGreaterThanOrEqual(2);
    unidadeA = unidades[0]!.id;
    unidadeB = unidades[1]!.id;
  });

  afterEach(() => {
    env.recursosOperacionais = recursosOriginais;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await db.destroy();
  });

  function roteiroBase(inicio: string, fim: string, paradas: Array<{ id?: number; endereco: string; coordenadas?: { latitude: number; longitude: number } | null }>) {
    return {
      origem: { endereco: 'HEMOSE Sede', coordenadas: { latitude: -10.9095, longitude: -37.0748 } },
      destino: { endereco: 'LACEN Central', coordenadas: { latitude: -10.925, longitude: -37.06 } },
      paradas,
      retornarOrigem: true,
      inicioPrevisto: inicio,
      fimPrevisto: fim,
    };
  }

  it('preserva fluxo legado com flag desligada e bloqueia publicação de múltiplas paradas', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({});
    const solicitante = await criarUsuario(PERFIS.SOLICITANTE);
    const gestor = await criarUsuario(PERFIS.GESTOR_FROTA, unidadeA);
    const inicio = instante(60);
    const fim = instante(120);

    // Flag desligada rejeita criação com roteiro de múltiplas paradas.
    await request(app)
      .post('/api/solicitacoes-viagem')
      .set('Authorization', solicitante.token)
      .send({
        unidade_id: unidadeA,
        origem: 'HEMOSE',
        destino: 'LACEN',
        finalidade: 'Entrega',
        data_saida_desejada: inicio,
        data_chegada_desejada: fim,
        roteiro: { paradas: [{ endereco: 'Parada 1' }], retornarOrigem: false },
      })
      .expect(404);

    // Sem roteiro, criação legada funciona normalmente.
    const legada = await request(app)
      .post('/api/solicitacoes-viagem')
      .set('Authorization', solicitante.token)
      .send({
        unidade_id: unidadeA,
        origem: 'HEMOSE',
        destino: 'LACEN',
        finalidade: 'Entrega legada',
        data_saida_desejada: inicio,
        data_chegada_desejada: fim,
      })
      .expect(201);

    await request(app)
      .put(`/api/solicitacoes-viagem/${legada.body.id}/roteiro`)
      .set('Authorization', gestor.token)
      .send({
        versaoRoteiro: 0,
        justificativa: 'Tentativa com flag desligada',
        roteiro: roteiroBase(inicio, fim, []),
      })
      .expect(404);
  });

  it('valida 0/8/9 paradas, IDs alheios, autorização por unidade/perfil, provedor fora, aprovação/início, execução, concorrência com A6 e rollback atômico', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true' });
    const osrmFora = vi.fn<typeof fetch>(async () => Response.json({ code: 'TooBig' }));
    vi.stubGlobal('fetch', osrmFora);

    const solicitante = await criarUsuario(PERFIS.SOLICITANTE);
    const gestorA = await criarUsuario(PERFIS.GESTOR_FROTA, unidadeA);
    const gestorB = await criarUsuario(PERFIS.GESTOR_FROTA, unidadeB);
    const motoristaUser = await criarUsuario(PERFIS.MOTORISTA_FROTA);
    const [veiculo] = await db('veiculos').insert({
      placa: `A${chave().slice(0, 6).toUpperCase()}`,
      modelo: 'Sintético 281',
      tipo_frota: 'ADMINISTRATIVA',
      capacidade_maxima: 4,
      lotacao_cabine: 3,
      km_atual: 1000,
      status: 'DISPONIVEL',
    }).returning('*');
    const [motorista] = await db('motoristas').insert({
      usuario_id: motoristaUser.id,
      numero_cnh: `9${Math.floor(Math.random() * 1e10).toString().padStart(10, '0')}`.slice(0, 11),
      categoria_cnh: 'B',
      validade_cnh: '2035-12-31',
      tipo_motorista: 'FROTA',
      status: 'DISPONIVEL',
    }).returning('*');

    const inicio = instante(60);
    const fim = instante(180);

    // 9 paradas rejeitadas (400).
    await request(app)
      .post('/api/solicitacoes-viagem')
      .set('Authorization', solicitante.token)
      .send({
        unidade_id: unidadeA,
        origem: 'HEMOSE Sede',
        destino: 'LACEN Central',
        finalidade: 'Teste 9 paradas',
        data_saida_desejada: inicio,
        data_chegada_desejada: fim,
        roteiro: {
          paradas: Array.from({ length: 9 }, (_, i) => ({ endereco: `Parada ${i + 1}` })),
          retornarOrigem: false,
        },
      })
      .expect(400);

    // Criação com 8 paradas e provedor degradado (TooBig -> INDISPONIVEL sem impedir planejamento manual).
    const criada = await request(app)
      .post('/api/solicitacoes-viagem')
      .set('Authorization', solicitante.token)
      .send({
        unidade_id: unidadeA,
        origem: 'HEMOSE Sede',
        origem_lat: -10.9095,
        origem_lng: -37.0748,
        destino: 'LACEN Central',
        destino_lat: -10.925,
        destino_lng: -37.06,
        finalidade: 'Coleta multi-paradas',
        data_saida_desejada: inicio,
        data_chegada_desejada: fim,
        roteiro: {
          paradas: Array.from({ length: 8 }, (_, i) => ({
            endereco: `Parada ${i + 1}`,
            coordenadas: { latitude: -10.91 - i * 0.001, longitude: -37.07 },
          })),
          retornarOrigem: true,
        },
      })
      .expect(201);

    const solId = criada.body.id as number;
    const consultaInicial = await request(app)
      .get(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .expect(200);
    expect(consultaInicial.body.versaoRoteiro).toBe(1);
    expect(consultaInicial.body.paradas).toHaveLength(8);
    expect(consultaInicial.body.metodoCalculoDistancia).toBe('INDISPONIVEL');

    // Motorista e gestor de outra unidade são negados na revisão (403).
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', motoristaUser.token)
      .send({ versaoRoteiro: 1, justificativa: 'Motorista', roteiro: roteiroBase(inicio, fim, []) })
      .expect(403);
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorB.token)
      .send({ versaoRoteiro: 1, justificativa: 'Unidade alheia', roteiro: roteiroBase(inicio, fim, []) })
      .expect(403);

    // ID de parada alheio rejeitado (422).
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 1,
        justificativa: 'ID alheio',
        roteiro: roteiroBase(inicio, fim, [{ id: 999999, endereco: 'Alheia' }]),
      })
      .expect(422);

    // Aprovação e agendamento registram versao_roteiro_aprovada imutável (reduzindo para 2 paradas).
    await request(app)
      .patch(`/api/solicitacoes-viagem/${solId}/aprovar`)
      .set('Authorization', gestorA.token)
      .expect(200);

    const p1 = consultaInicial.body.paradas[0];
    const p2 = consultaInicial.body.paradas[1];
    const agendada = await request(app)
      .post('/api/viagens')
      .set('Authorization', gestorA.token)
      .send({
        tipo_operacao: 'ADMINISTRATIVA',
        solicitacao_id: solId,
        veiculo_id: veiculo.id,
        motorista_id: motorista.id,
        roteiro_administrativo: {
          versaoRoteiro: 1,
          justificativa: 'Ajuste no agendamento',
          roteiro: roteiroBase(inicio, fim, [
            { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
            { id: p2.id, endereco: p2.endereco, coordenadas: p2.coordenadas },
          ]),
        },
      })
      .expect(201);
    const viagemId = agendada.body.id as number;
    expect((await db('viagens_frota').where({ id: viagemId }).first()).versao_roteiro_aprovada).toBe(2);

    // Concorrência entre revisão de roteiro (v2 -> v3) e reprogramação A6 (v0 -> v1) mantém versões independentes.
    const novoInicio = instante(90);
    const novoFim = instante(210);
    const [resRev, resA6] = await Promise.all([
      request(app)
        .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
        .set('Authorization', gestorA.token)
        .send({
          versaoRoteiro: 2,
          justificativa: 'Revisão concorrente com A6',
          roteiro: roteiroBase(inicio, fim, [
            { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
            { id: p2.id, endereco: 'Parada 2 ajustada', coordenadas: p2.coordenadas },
          ]),
        }),
      request(app)
        .patch(`/api/viagens/administrativas/${viagemId}/reprogramar`)
        .set('Authorization', gestorA.token)
        .send({
          tipo_operacao: 'ADMINISTRATIVA',
          inicio_previsto: novoInicio,
          fim_previsto: novoFim,
          versao_programacao: 0,
          chave_idempotencia: randomUUID(),
        }),
    ]);
    expect(resRev.status, JSON.stringify(resRev.body)).toBe(200);
    expect(resA6.status, JSON.stringify(resA6.body)).toBe(200);
    expect((await db('solicitacoes_viagem').where({ id: solId }).first()).versao_roteiro).toBe(3);
    expect((await db('viagens_frota').where({ id: viagemId }).first())).toMatchObject({
      versao_roteiro_aprovada: 2,
      versao_programacao: 1,
    });

    // Início da viagem grava versao_roteiro_inicio = 3 e insere em viagens_frota_roteiro_usos.
    await request(app)
      .patch(`/api/viagens/${viagemId}/iniciar`)
      .set('Authorization', motoristaUser.token)
      .send({ tipo_operacao: 'ADMINISTRATIVA', km_inicial: 1005 })
      .expect(200);
    expect((await db('viagens_frota').where({ id: viagemId }).first())).toMatchObject({
      versao_roteiro_aprovada: 2,
      versao_roteiro_inicio: 3,
    });
    expect(await db('viagens_frota_roteiro_usos').where({ viagem_frota_id: viagemId, versao: 3 })).toHaveLength(1);

    // Marca parada 1 como NAO_REALIZADA e verifica preservação durante execução + proteção da origem.
    await db('solicitacoes_viagem_paradas')
      .where({ id: p1.id })
      .update({ estado: 'NAO_REALIZADA', decidido_em: db.fn.now(), decidido_por: motoristaUser.id, justificativa_decisao: 'Local fechado' });

    // Tentar alterar origem em execução -> 409 ROTEIRO_ORIGEM_CONSOLIDADA.
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 3,
        justificativa: 'Troca indevida de origem',
        roteiro: {
          ...roteiroBase(novoInicio, novoFim, [
            { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
            { id: p2.id, endereco: 'Parada 2 ajustada', coordenadas: p2.coordenadas },
          ]),
          origem: { endereco: 'Outra origem', coordenadas: { latitude: -10.9, longitude: -37.07 } },
        },
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('ROTEIRO_ORIGEM_CONSOLIDADA'));

    // Tentar alterar parada NAO_REALIZADA -> 409 ROTEIRO_PARADA_DECIDIDA.
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 3,
        justificativa: 'Troca indevida de parada decidida',
        roteiro: roteiroBase(novoInicio, novoFim, [
          { id: p1.id, endereco: 'Outro endereço', coordenadas: p1.coordenadas },
          { id: p2.id, endereco: 'Parada 2 ajustada', coordenadas: p2.coordenadas },
        ]),
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('ROTEIRO_PARADA_DECIDIDA'));

    // Rollback atômico: falha na auditoria reverte versão e alterações de parada.
    vi.spyOn(auditoriaModel, 'registrar').mockRejectedValueOnce(new Error('Falha sintética na auditoria'));
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 3,
        justificativa: 'Deve reverter por falha de auditoria',
        roteiro: roteiroBase(novoInicio, novoFim, [
          { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
          { id: p2.id, endereco: 'Parada 2 revertida', coordenadas: p2.coordenadas },
        ]),
      })
      .expect(500);
    expect((await db('solicitacoes_viagem').where({ id: solId }).first()).versao_roteiro).toBe(3);
    expect((await db('solicitacoes_viagem_paradas').where({ id: p2.id }).first()).endereco).toBe('Parada 2 ajustada');

    // Revisão válida em execução registra viagem_frota_id e viagens_frota_roteiro_usos, preservando aprovação e início.
    const emExec = await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 3,
        justificativa: 'Ajuste no trecho futuro durante execução',
        roteiro: {
          ...roteiroBase(novoInicio, novoFim, [
            { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
            { id: p2.id, endereco: 'Parada 2 em execução', coordenadas: p2.coordenadas },
          ]),
          retornarOrigem: false,
        },
      })
      .expect(200);
    expect(emExec.body.versaoRoteiro).toBe(4);
    expect(emExec.body.versaoPublicada.viagem_frota_id).toBe(viagemId);
    expect((await db('viagens_frota').where({ id: viagemId }).first())).toMatchObject({
      versao_roteiro_aprovada: 2,
      versao_roteiro_inicio: 3,
    });
    expect(await db('viagens_frota_roteiro_usos').where({ viagem_frota_id: viagemId, versao: 4 })).toHaveLength(1);
    expect((await db('solicitacoes_viagem_paradas').where({ id: p1.id }).first()).estado).toBe('NAO_REALIZADA');
  });
});
