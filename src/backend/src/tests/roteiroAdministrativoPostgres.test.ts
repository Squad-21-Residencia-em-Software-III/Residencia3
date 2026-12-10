import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { configNotificacoes } from '../config/notificacoes';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';

const habilitado = process.env.ROTEIRO_ADM_POSTGRES_TESTS === '1';
const recursosOriginais = env.recursosOperacionais;
const notificacoesOriginais = configNotificacoes.ativas;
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
    configNotificacoes.ativas = notificacoesOriginais;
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
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'false' });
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

    // Flag desligada também bloqueia GET /roteiro, GET /roteiro/versoes e PUT /roteiro com 404 RECURSO_DESATIVADO.
    await request(app)
      .get(`/api/solicitacoes-viagem/${legada.body.id}/roteiro`)
      .set('Authorization', gestor.token)
      .expect(404)
      .expect(({ body }) => expect(body.codigo).toBe('RECURSO_DESATIVADO'));

    await request(app)
      .get(`/api/solicitacoes-viagem/${legada.body.id}/roteiro/versoes`)
      .set('Authorization', gestor.token)
      .expect(404)
      .expect(({ body }) => expect(body.codigo).toBe('RECURSO_DESATIVADO'));

    await request(app)
      .put(`/api/solicitacoes-viagem/${legada.body.id}/roteiro`)
      .set('Authorization', gestor.token)
      .send({
        versaoRoteiro: 0,
        justificativa: 'Tentativa com flag desligada',
        roteiro: roteiroBase(inicio, fim, []),
      })
      .expect(404)
      .expect(({ body }) => expect(body.codigo).toBe('RECURSO_DESATIVADO'));
  });

  it('valida 0/8/9 paradas, IDs alheios, autorização por unidade/perfil, provedor fora, aprovação/início, execução, concorrência com A6 e rollback atômico', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      GPS_OBRIGATORIO_ATIVO: 'false',
    });
    configNotificacoes.ativas = true;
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

    // Motorista e gestor de outra unidade são negados na revisão (403) ANTES de chamar o provedor de mapas.
    const chamadasMapaAntes = osrmFora.mock.calls.length;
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
    expect(osrmFora).toHaveBeenCalledTimes(chamadasMapaAntes);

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

    // Aprovação e agendamento: divergência de período no agendamento é rejeitada sem mutar versão/auditoria.
    await request(app)
      .patch(`/api/solicitacoes-viagem/${solId}/aprovar`)
      .set('Authorization', gestorA.token)
      .expect(200);

    const p1 = consultaInicial.body.paradas[0];
    const p2 = consultaInicial.body.paradas[1];
    const auditoriaAntesAgendamentoDivergente = await db('auditorias')
      .where('acao', 'like', `%solicitacao=${solId}%`)
      .count<{ total: string }[]>({ total: 'id' })
      .first();
    await request(app)
      .post('/api/viagens')
      .set('Authorization', gestorA.token)
      .send({
        tipo_operacao: 'ADMINISTRATIVA',
        solicitacao_id: solId,
        veiculo_id: veiculo.id,
        motorista_id: motorista.id,
        roteiro_administrativo: {
          versaoRoteiro: 1,
          justificativa: 'Período divergente no agendamento',
          roteiro: roteiroBase(inicio, instante(240), [
            { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
          ]),
        },
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('ROTEIRO_PERIODO_REQUER_REPROGRAMACAO'));
    expect((await db('solicitacoes_viagem').where({ id: solId }).first()).versao_roteiro).toBe(1);
    const auditoriaDepoisAgendamentoDivergente = await db('auditorias')
      .where('acao', 'like', `%solicitacao=${solId}%`)
      .count<{ total: string }[]>({ total: 'id' })
      .first();
    expect(auditoriaDepoisAgendamentoDivergente?.total).toBe(auditoriaAntesAgendamentoDivergente?.total);

    // Agendamento válido com período coerente registra versao_roteiro_aprovada imutável (reduzindo para 2 paradas).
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

    // Cria outra viagem ocupando a janela [240, 360] para comprovar que tentativa temporal no PUT com recurso ocupado não altera roteiro/versão/auditoria.
    const solOcupacao = await request(app)
      .post('/api/solicitacoes-viagem')
      .set('Authorization', solicitante.token)
      .send({
        unidade_id: unidadeA,
        origem: 'HEMOSE',
        destino: 'LACEN',
        finalidade: 'Ocupação futura',
        data_saida_desejada: instante(240),
        data_chegada_desejada: instante(360),
      })
      .expect(201);
    await request(app)
      .patch(`/api/solicitacoes-viagem/${solOcupacao.body.id}/aprovar`)
      .set('Authorization', gestorA.token)
      .expect(200);
    await request(app)
      .post('/api/viagens')
      .set('Authorization', gestorA.token)
      .send({
        tipo_operacao: 'ADMINISTRATIVA',
        solicitacao_id: solOcupacao.body.id,
        veiculo_id: veiculo.id,
        motorista_id: motorista.id,
      })
      .expect(201);

    const auditoriaAntesTemporal = await db('auditorias')
      .where('acao', 'like', `%solicitacao=${solId}%`)
      .count<{ total: string }[]>({ total: 'id' })
      .first();
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 2,
        justificativa: 'Tentativa de estender fim sobre janela ocupada',
        roteiro: roteiroBase(instante(250), instante(330), [
          { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
          { id: p2.id, endereco: 'Não deve gravar', coordenadas: p2.coordenadas },
        ]),
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('ROTEIRO_PERIODO_REQUER_REPROGRAMACAO'));
    expect((await db('solicitacoes_viagem').where({ id: solId }).first()).versao_roteiro).toBe(2);
    expect((await db('solicitacoes_viagem_paradas').where({ id: p2.id }).first()).endereco).toBe(p2.endereco);
    const auditoriaDepoisTemporal = await db('auditorias')
      .where('acao', 'like', `%solicitacao=${solId}%`)
      .count<{ total: string }[]>({ total: 'id' })
      .first();
    expect(auditoriaDepoisTemporal?.total).toBe(auditoriaAntesTemporal?.total);

    // Concorrência real entre revisão de roteiro (com período anterior) e reprogramação A6 (com novo período):
    // sem deadlock (zero 500) e sem falso sucesso silencioso com período divergente.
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
    expect(resA6.status, JSON.stringify(resA6.body)).toBe(200);
    expect([200, 409]).toContain(resRev.status);
    if (resRev.status === 409) {
      expect(resRev.body.codigo).toBe('ROTEIRO_PERIODO_REQUER_REPROGRAMACAO');
      // Publica agora v3 com o período efetivo atualizado por A6.
      await request(app)
        .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
        .set('Authorization', gestorA.token)
        .send({
          versaoRoteiro: 2,
          justificativa: 'Revisão geográfica alinhada ao novo período A6',
          roteiro: roteiroBase(novoInicio, novoFim, [
            { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
            { id: p2.id, endereco: 'Parada 2 ajustada', coordenadas: p2.coordenadas },
          ]),
        })
        .expect(200);
    }
    const solPosA6 = await db('solicitacoes_viagem').where({ id: solId }).first();
    expect(solPosA6.versao_roteiro).toBe(3);
    // A6 preserva o período solicitado original na solicitação e gera notificação operacional.
    expect(new Date(solPosA6.data_saida_desejada).getTime()).toBe(Date.parse(inicio));
    expect(new Date(solPosA6.data_chegada_desejada).getTime()).toBe(Date.parse(fim));
    expect((await db('viagens_frota').where({ id: viagemId }).first())).toMatchObject({
      versao_roteiro_aprovada: 2,
      versao_programacao: 1,
    });
    const notificacoesA6 = await db('notificacoes')
      .where({ referencia_tipo: 'VIAGEM_FROTA', referencia_id: viagemId, tipo: 'VIAGEM_REPROGRAMADA' })
      .select('id');
    expect(notificacoesA6.length).toBeGreaterThanOrEqual(1);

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

    // Marca parada 1 como NAO_REALIZADA e verifica preservação durante execução + proteção da origem e período.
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

    // Tentar alterar início ou fim fictício em execução -> 409 explícito.
    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 3,
        justificativa: 'Início alterado em execução',
        roteiro: roteiroBase(inicio, novoFim, [
          { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
          { id: p2.id, endereco: 'Parada 2 ajustada', coordenadas: p2.coordenadas },
        ]),
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('ROTEIRO_INICIO_CONSOLIDADO'));

    await request(app)
      .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
      .set('Authorization', gestorA.token)
      .send({
        versaoRoteiro: 3,
        justificativa: 'Fim fictício em execução',
        roteiro: roteiroBase(novoInicio, instante(300), [
          { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
          { id: p2.id, endereco: 'Parada 2 ajustada', coordenadas: p2.coordenadas },
        ]),
      })
      .expect(409)
      .expect(({ body }) => expect(body.codigo).toBe('ROTEIRO_PERIODO_REQUER_REPROGRAMACAO'));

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

    // Concorrência real PUT /roteiro x finalizarViagem: ordem canônica de locks impede deadlock (40P01 / 500).
    const [resRevFim, resFin] = await Promise.all([
      request(app)
        .put(`/api/solicitacoes-viagem/${solId}/roteiro`)
        .set('Authorization', gestorA.token)
        .send({
          versaoRoteiro: 4,
          justificativa: 'Corrida com finalização',
          roteiro: {
            ...roteiroBase(novoInicio, novoFim, [
              { id: p1.id, endereco: p1.endereco, coordenadas: p1.coordenadas },
              { id: p2.id, endereco: 'Parada 2 na corrida de conclusão', coordenadas: p2.coordenadas },
            ]),
            retornarOrigem: false,
          },
        }),
      request(app)
        .patch(`/api/viagens/${viagemId}/finalizar`)
        .set('Authorization', motoristaUser.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', km_final: 1020 }),
    ]);
    expect(resFin.status, JSON.stringify(resFin.body)).toBe(200);
    expect([200, 409]).toContain(resRevFim.status);
  });

  it('serializa sem deadlock (40P01) corridas entre cancelarViagem e revisar/iniciar/reprogramar', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      MULTIPLAS_PARADAS_ATIVAS: 'true',
      GPS_OBRIGATORIO_ATIVO: 'false',
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ code: 'TooBig' })));

    const solicitante = await criarUsuario(PERFIS.SOLICITANTE);
    const gestorA = await criarUsuario(PERFIS.GESTOR_FROTA, unidadeA);

    async function criarViagemAgendada(deslocamentoMinutos: number) {
      const motoristaUser = await criarUsuario(PERFIS.MOTORISTA_FROTA);
      const [veiculo] = await db('veiculos').insert({
        placa: `B${chave().slice(0, 6).toUpperCase()}`,
        modelo: 'Sintético Lock',
        tipo_frota: 'ADMINISTRATIVA',
        capacidade_maxima: 4,
        lotacao_cabine: 3,
        km_atual: 500,
        status: 'DISPONIVEL',
      }).returning('*');
      const [motorista] = await db('motoristas').insert({
        usuario_id: motoristaUser.id,
        numero_cnh: `8${Math.floor(Math.random() * 1e10).toString().padStart(10, '0')}`.slice(0, 11),
        categoria_cnh: 'B',
        validade_cnh: '2035-12-31',
        tipo_motorista: 'FROTA',
        status: 'DISPONIVEL',
      }).returning('*');
      const inicio = instante(deslocamentoMinutos);
      const fim = instante(deslocamentoMinutos + 60);
      const criada = await request(app)
        .post('/api/solicitacoes-viagem')
        .set('Authorization', solicitante.token)
        .send({
          unidade_id: unidadeA,
          origem: 'HEMOSE Sede',
          destino: 'LACEN Central',
          finalidade: 'Teste concorrência cancelamento',
          data_saida_desejada: inicio,
          data_chegada_desejada: fim,
          roteiro: { paradas: [{ endereco: 'Parada única' }], retornarOrigem: false },
        })
        .expect(201);
      await request(app)
        .patch(`/api/solicitacoes-viagem/${criada.body.id}/aprovar`)
        .set('Authorization', gestorA.token)
        .expect(200);
      const agendada = await request(app)
        .post('/api/viagens')
        .set('Authorization', gestorA.token)
        .send({
          tipo_operacao: 'ADMINISTRATIVA',
          solicitacao_id: criada.body.id,
          veiculo_id: veiculo.id,
          motorista_id: motorista.id,
        })
        .expect(201);
      return { solId: criada.body.id as number, viagemId: agendada.body.id as number, inicio, fim, motoristaUser };
    }

    // 1. revisar x cancelarViagem
    const c1 = await criarViagemAgendada(400);
    const [r1Rev, r1Can] = await Promise.all([
      request(app)
        .put(`/api/solicitacoes-viagem/${c1.solId}/roteiro`)
        .set('Authorization', gestorA.token)
        .send({
          versaoRoteiro: 1,
          justificativa: 'Revisão paralela ao cancelamento',
          roteiro: { ...roteiroBase(c1.inicio, c1.fim, [{ endereco: 'Nova parada' }]), retornarOrigem: false },
        }),
      request(app)
        .patch(`/api/viagens/${c1.viagemId}/cancelar`)
        .set('Authorization', gestorA.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', cancelar_solicitacao: true }),
    ]);
    expect(r1Can.status, JSON.stringify(r1Can.body)).toBe(200);
    expect([200, 409]).toContain(r1Rev.status);

    // 2. iniciarViagem x cancelarViagem
    const c2 = await criarViagemAgendada(500);
    const [r2Ini, r2Can] = await Promise.all([
      request(app)
        .patch(`/api/viagens/${c2.viagemId}/iniciar`)
        .set('Authorization', c2.motoristaUser.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', km_inicial: 505 }),
      request(app)
        .patch(`/api/viagens/${c2.viagemId}/cancelar`)
        .set('Authorization', gestorA.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', cancelar_solicitacao: false }),
    ]);
    expect(r2Ini.status).not.toBe(500);
    expect(r2Can.status).not.toBe(500);
    expect([r2Ini.status, r2Can.status].sort()).toEqual([200, 400]);

    // 3. reprogramarAdministrativa x cancelarViagem
    const c3 = await criarViagemAgendada(600);
    const [r3A6, r3Can] = await Promise.all([
      request(app)
        .patch(`/api/viagens/administrativas/${c3.viagemId}/reprogramar`)
        .set('Authorization', gestorA.token)
        .send({
          tipo_operacao: 'ADMINISTRATIVA',
          inicio_previsto: instante(630),
          fim_previsto: instante(690),
          versao_programacao: 0,
          chave_idempotencia: randomUUID(),
        }),
      request(app)
        .patch(`/api/viagens/${c3.viagemId}/cancelar`)
        .set('Authorization', gestorA.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', cancelar_solicitacao: false }),
    ]);
    expect(r3A6.status).not.toBe(500);
    expect(r3Can.status).not.toBe(500);
    expect([200, 409]).toContain(r3A6.status);
    expect(r3Can.status).toBe(200);
  });
  it('grava a geometria calculada e recupera a mesma versão pela API e pelo PostgreSQL', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ MULTIPLAS_PARADAS_ATIVAS: 'true', GPS_OBRIGATORIO_ATIVO: 'false' });
    const [solicitante, gestor] = await Promise.all([
      criarUsuario(PERFIS.SOLICITANTE), criarUsuario(PERFIS.GESTOR_FROTA, unidadeA),
    ]);
    const urlLocal = env.mapas.osrmBaseUrl;
    if (urlLocal && new URL(urlLocal).origin !== 'http://127.0.0.1:5000') {
      throw new Error('A homologação aceita somente o OSRM descartável em 127.0.0.1:5000');
    }
    const fetchReal = globalThis.fetch;
    const respostaControle = {
      geometry: Buffer.from('YGN5YUF4eWdhRlBcVlJERHBAYEBEP0ZDQEFAQz9BQUdXZ0BTT2VBZUFjQXdBY0BvQGlCX0NvQHFAY0dvSHFAeUBFSVldb0pnTFFTRUVPU1lbQ0VdYUB5QGNBaUJ7Ql9Db0NzQmNDX0BfQGFAXU1HfUF7QH1BYUFPSUVDX0BRV0tdS1tJU0VTQ3FAaEFDRj9KP04/WkNuQEFSRWJAP05FekBBZkBDbEA/XE5oQURYSnZARmJAakBgRUx4QUFQR1hLUlNSY0BYWVJRUltoQGFAfkBBQF9AaEFfRGBCbUFyQGVCYkFjRj9fQkNjQz91QD9NP00/aUNDcUFBZ0BDRT9tQldTY0NhQHtFP1FAU0JJSl9AYkBnQkBJRldkQGFDSGtARFtCT2hAfURCT05nQUp1QE5HTElKSUZJSFNCUUBNP0tBTUdbQU0/SURTQlFWY0FUfUBCSUZJRk9EUVp3QUhhQERLQkVERUZBRj9UP0o/UEFgQVRQRFRGdkNuQmhAXnpAZkBgQHFATFNPSWVBaUBRSVFLeUFjQGtCY0BNQ19EdUBXR2FFY0FpRGdBRUFfQmlAX0JpQGFBX0BxQGFAd0BvQGVCd0FhQXdAbEFxQntDfUFzQGZBQUJBQj9CP0REZkBKSGhCfEFzQG5BS0xPTktDSUFLP1E/fUJCcUE/T0BZPz9OUT9xQD95Q0FTP19CQEM/YUJAP2dGQH1CQWlBP11NVUFLb0BhRUNVQ09pQHtESHlAT0lPRX1CY0I/R0FFR0dHQUU/RUJNQWVDR1dBQ3NCQWVCP00/UUF5RT9NQFNWfUZzRUFPP0s/cUFAbURAaUZCcUE/b0M/QGZDP2BAbkJC', 'base64').toString('utf8'),
      distance: 8050.5,
      duration: 900,
    };
    const rotear = vi.fn<typeof fetch>(async (url, init) => {
      if (urlLocal) {
        expect(new URL(String(url)).origin).toBe('http://127.0.0.1:5000');
        expect(init?.redirect).toBe('error');
        const resposta = await fetchReal(url, init);
        if (rotear.mock.calls.length === 1) Object.assign(respostaControle, (await resposta.clone().json()).routes[0]);
        return resposta;
      }
      return Response.json({ code: 'Ok', routes: [respostaControle] });
    });
    vi.stubGlobal('fetch', rotear);
    // O cliente compartilhado limita chamadas consecutivas ao OSRM a uma por segundo.
    await new Promise((resolve) => setTimeout(resolve, 1050));

    const criada = await request(app).post('/api/solicitacoes-viagem')
      .set('Authorization', solicitante.token)
      .send({
        unidade_id: unidadeA, origem: 'Origem QA', destino: 'Destino QA', finalidade: 'Rota sintética',
        origem_lat: -10.947211, origem_lng: -37.073093, destino_lat: -10.9167, destino_lng: -37.0512,
        data_saida_desejada: instante(60), data_chegada_desejada: instante(120),
        roteiro: {
          paradas: [
            { endereco: 'Parada QA 1', coordenadas: { latitude: -10.930928, longitude: -37.064983 } },
            { endereco: 'Parada QA 2', coordenadas: { latitude: -10.925003, longitude: -37.059677 } },
          ],
          retornarOrigem: Boolean(urlLocal),
        },
      }).expect(201);
    expect(rotear).toHaveBeenCalledTimes(1);
    const caminho = `/api/solicitacoes-viagem/${criada.body.id}/roteiro`;
    const salvo = {
      geometria_roteiro: respostaControle.geometry,
      duracao_estimada_segundos: Math.round(respostaControle.duration),
      distancia_estimada_metros: Math.round(respostaControle.distance),
      metodo_calculo_distancia: 'OSRM',
    };
    expect(await db('solicitacoes_viagem').where({ id: criada.body.id }).first())
      .toMatchObject({ ...salvo, versao_roteiro: 1 });
    expect(await db('solicitacoes_viagem_roteiro_versoes').where({ solicitacao_id: criada.body.id }).first())
      .toMatchObject({ ...salvo, versao: 1 });
    const recuperada = await request(app).get(caminho).set('Authorization', gestor.token).expect(200);
    expect(recuperada.body).toMatchObject({
      geometriaRoteiro: salvo.geometria_roteiro, distanciaEstimadaMetros: salvo.distancia_estimada_metros,
      duracaoEstimadaSegundos: salvo.duracao_estimada_segundos,
      metodoCalculoDistancia: 'OSRM', versaoRoteiro: 1, retornarOrigem: Boolean(urlLocal),
      paradas: [{ ordem: 1 }, { ordem: 2 }],
    });
    const motoristaUser = await criarUsuario(PERFIS.MOTORISTA_FROTA);
    const [veiculo] = await db('veiculos').insert({
      placa: 'Q' + chave().slice(0, 6).toUpperCase(), modelo: 'QA rodoviário',
      tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, km_atual: 1000, status: 'DISPONIVEL',
    }).returning('id');
    const [motorista] = await db('motoristas').insert({
      usuario_id: motoristaUser.id, numero_cnh: '8' + randomBytes(5).readUIntBE(0, 5).toString().slice(-10).padStart(10, '0'),
      categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
    }).returning('id');
    await request(app).patch(`/api/solicitacoes-viagem/${criada.body.id}/aprovar`)
      .set('Authorization', gestor.token).expect(200);
    const viagem = await request(app).post('/api/viagens').set('Authorization', gestor.token)
      .send({ tipo_operacao: 'ADMINISTRATIVA', solicitacao_id: criada.body.id, veiculo_id: veiculo.id, motorista_id: motorista.id })
      .expect(201);
    await request(app).patch(`/api/viagens/${viagem.body.id}/iniciar`)
      .set('Authorization', motoristaUser.token).send({ tipo_operacao: 'ADMINISTRATIVA', km_inicial: 1000 })
      .expect(({ status, body }) => expect(status, JSON.stringify(body)).toBe(200));
    for (const parada of recuperada.body.paradas) {
      await request(app).post(`/api/viagens/administrativas/${viagem.body.id}/paradas/${parada.id}/decidir`)
        .set('Authorization', motoristaUser.token)
        .send({ paradaId: parada.id, versaoRoteiro: 1, chaveIdempotencia: randomUUID(), decisao: 'NAO_REALIZADA', motivo: 'Simulação de homologação' })
        .expect(200);
    }
    if (urlLocal) {
      const resposta = await fetchReal(urlLocal + '/route/v1/driving/-37.073093,-10.947211;-37.0512,-10.9167'
        + '?geometries=geojson&overview=full', { redirect: 'error', signal: AbortSignal.timeout(3500) });
      const vertices = (await resposta.json()).routes[0].geometry.coordinates as [number, number][];
      const viagemId = viagem.body.id;
      const origemTempo = Date.now() - 20 * 60_000;
      const instanteGps = (segundos: number) => new Date(origemTempo + segundos * 1000);
      const [lote] = await db('lotes_percurso_gps').insert({
        viagem_frota_id: viagemId, chave: randomUUID(), motorista_id: motoristaUser.id,
        hash_conteudo: randomBytes(32),
      }).returning('id');
      const comum = { operacao: 'ADMINISTRATIVA', viagem_frota_id: viagemId, lote_id: lote.id, geracao: randomUUID() };
      // Semeia somente evidências sintéticas. A leitura, a reconstrução e o roteamento passam pela API.
      const amostras = [0, 2, 4, 6, vertices.length - 1].map((indice, i) => ({
        ...comum, tipo: 'PONTO', longitude: vertices[indice]![0], latitude: vertices[indice]![1],
        precisao_metros: 12, capturado_em: instanteGps(i === 4 ? 720 : i * 30), sequencia: i === 4 ? 6 : i + 1,
      }));
      await db('pontos_percurso_gps').insert([...amostras, {
        ...comum, tipo: 'LACUNA', capturado_em: instanteGps(710), lacuna_inicio_em: instanteGps(100),
        lacuna_fim_em: instanteGps(710), lacuna_motivo: 'SINAL_PERDIDO', sequencia: 5,
      }]);
    }
    await request(app).patch(`/api/viagens/${viagem.body.id}/finalizar`)
      .set('Authorization', motoristaUser.token).send({ tipo_operacao: 'ADMINISTRATIVA', km_final: 1016 }).expect(200);
    const historico = await request(app).get(`/api/viagens/administrativas/${viagem.body.id}/historico-geografico`)
      .set('Authorization', gestor.token).expect(200);
    expect(historico.body.roteiroOriginal).toMatchObject({
      versao: 1, metodo: 'OSRM', distanciaMetros: salvo.distancia_estimada_metros, geometriaPlanejada: salvo.geometria_roteiro,
    });
    if (urlLocal) {
      expect(historico.body.reconstrucaoRodoviaria.trechos).toEqual(expect.arrayContaining([
        expect.objectContaining({ classificacao: 'RECONSTRUIDO', metodo: 'OSRM_MATCH' }),
        expect.objectContaining({ classificacao: 'ESTIMADO', metodo: 'OSRM_ROUTE', confianca: null }),
      ]));
      expect(historico.body.evidencias.filter((e: { tipo: string }) => e.tipo === 'LACUNA')).toHaveLength(1);
    } else {
      expect(rotear).toHaveBeenCalledTimes(1);
    }
  }, 45_000);
});
