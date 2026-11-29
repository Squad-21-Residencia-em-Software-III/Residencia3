import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';

const habilitado = process.env.ROTEIRO_SVO_POSTGRES_TESTS === '1';
const chave = () => randomBytes(5).toString('hex');
const instante = (minutos: number) => new Date(Date.now() + minutos * 60_000);

async function usuario(perfil: string) {
  const [u] = await db('usuarios').insert({
    nome: 'Roteiro SVO QA', email: chave() + '@testes.invalid', senha: 'hash-local', perfil,
    tipo_usuario: perfil === 'MOTORISTA_SVO' ? 'MOTORISTA' : perfil,
  }).returning('*');
  if (perfil === 'GESTOR_SVO') {
    const sede = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ usuario_id: u.id, unidade_id: sede.id });
  }
  const token = jwt.sign({
    typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600,
  }, env.jwtSecret, {
    algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web',
    subject: String(u.id), expiresIn: 1800,
  });
  return { id: u.id as number, token: 'Bearer ' + token };
}

async function ordemPendente(autor: number) {
  const [s] = await db('solicitacoes_svo').insert({
    registrante_id: autor, dados_solicitante: 'Dados sintéticos', local_ocorrencia: 'Ocorrência de teste',
    status: 'CONFIRMADA', confirmado_por: autor, confirmado_em: new Date(),
  }).returning('id');
  const [o] = await db('ordens_svo').insert({ solicitacao_id: s.id, status: 'AGUARDANDO_ALOCACAO' }).returning('id');
  return { ordemId: o.id as number, solicitacaoId: s.id as number };
}

const local = (endereco: string) => ({ endereco, coordenadas: null });
const base = { origem: local('Sede QA'), destinoFinal: local('Pátio QA'), retornarOrigem: true };
const etapas = (ordemId: number, identificador: string) => [
  { ...local('Ocorrência ' + identificador), ordemId, tipo: 'COLETA', chave: 'coleta-' + ordemId },
  { ...local('Destino ' + identificador), ordemId, tipo: 'ENTREGA', chave: 'entrega-' + ordemId },
];

describe.skipIf(!habilitado)('Roteiro SVO HTTP e PostgreSQL descartável', () => {
  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || !/^fsph_(?:pr259|comp_256_257_259)$/.test(process.env.POSTGRES_DB ?? '')) {
      throw new Error('Banco descartável do roteiro SVO obrigatório');
    }
    const papel = await db.raw('SELECT current_user AS nome');
    expect(papel.rows[0].nome).toBe(process.env.POSTGRES_APP_USER);
  });
  afterAll(async () => { await db.destroy(); });

  it('publica no agendamento, valida reservas e sequência, preserva histórico, segregação e retorno físico', async () => {
    const [gestor, condutor, outroCondutor, integrante] = await Promise.all([
      usuario('GESTOR_SVO'), usuario('MOTORISTA_SVO'), usuario('MOTORISTA_SVO'), usuario('INTEGRANTE_SVO'),
    ]);
    const [v] = await db('veiculos').insert({
      placa: chave().slice(0, 7), modelo: 'QA Roteiro SVO', tipo_frota: 'SVO',
      capacidade_maxima: 3, lotacao_cabine: 3, km_atual: 1000, status: 'DISPONIVEL',
    }).returning('id');
    const [m] = await db('motoristas').insert({
      usuario_id: condutor.id, numero_cnh: chave(), categoria_cnh: 'B', validade_cnh: '2099-12-31',
      tipo_motorista: 'SVO', status: 'DISPONIVEL',
    }).returning('id');
    const [equipe] = await db('equipes_svo').insert({ nome_equipe: 'QA ' + chave() }).returning('id');
    await db('equipes_svo_integrantes').insert({ equipe_id: equipe.id, usuario_id: integrante.id });
    const [a, b, alheia] = await Promise.all(
      Array.from({ length: 3 }, () => ordemPendente(gestor.id)),
    );
    const inicio = instante(30).toISOString();
    const fim = instante(90).toISOString();
    const alocar = (solicitacaoId: number, extras: object = {}) => request(app).post('/api/viagens')
      .set('Authorization', gestor.token).send({
        tipo_operacao: 'SVO', solicitacao_id: solicitacaoId, veiculo_id: v.id, motorista_id: m.id,
        inicio_previsto: inicio, fim_previsto: fim, capacidade_utilizada: 3, ...extras,
      });
    const e1 = etapas(a.ordemId, 'A');
    const e2 = etapas(b.ordemId, 'B');
    const primeira = await alocar(a.solicitacaoId, {
      equipe_id: equipe.id, integrantes_ids: [integrante.id],
      roteiro_svo: { versao: 0, justificativa: 'Planejamento inicial', roteiro: { ...base, etapas: e1 } },
    });
    expect(primeira.status, JSON.stringify(primeira.body)).toBe(200);

    const porOrdem = (ordemId: number, token: string) => request(app)
      .get('/api/viagens/ordens-svo/' + ordemId + '/roteiro').set('Authorization', token);
    const inicial = await porOrdem(a.ordemId, gestor.token);
    expect(inicial.status, JSON.stringify(inicial.body)).toBe(200);
    const id = inicial.body.deslocamentoId as number;
    const url = '/api/viagens/deslocamentos-svo/' + id;
    const alterar = (versao: number, roteiro: object, token = gestor.token) => request(app)
      .put(url + '/roteiro').set('Authorization', token).send({ versao, justificativa: 'Revisão autorizada', roteiro });
    const associar = (sequencia: object[]) => alocar(b.solicitacaoId, {
      roteiro_svo: { deslocamentoId: id, versao: 1, justificativa: 'Compartilhamento autorizado', roteiro: { ...base, etapas: sequencia } },
    });

    expect((await associar([e1[0], e2[0], e1[1], e2[1]])).status).toBe(409);
    expect((await db('ordens_svo').where({ id: b.ordemId }).first()).status).toBe('AGUARDANDO_ALOCACAO');
    const segunda = await associar([...e1, ...e2]);
    expect(segunda.status, JSON.stringify(segunda.body)).toBe(200);

    expect((await alterar(2, { ...base, etapas: e1 })).status).toBe(409);
    expect((await alterar(2, { ...base, etapas: [...e1, ...etapas(alheia.ordemId, 'Alheia')] })).status).toBe(409);
    expect((await alterar(2, { ...base, etapas: [e1[1], e1[0], ...e2] })).status).toBe(400);
    expect((await alterar(2, { ...base, etapas: [...e1, e2[0], e2[0]] })).status).toBe(400);
    expect((await alterar(2, { ...base, etapas: [...e1, ...e2] }, condutor.token)).status).toBe(403);
    expect((await porOrdem(a.ordemId, outroCondutor.token)).status).toBe(403);
    const visao = await porOrdem(a.ordemId, integrante.token);
    expect(visao.status).toBe(200);
    expect(Object.keys(visao.body)).toEqual(['etapas']);
    expect(visao.body.etapas.map((x: { ordemId: number }) => x.ordemId)).toEqual([a.ordemId, a.ordemId]);
    expect((await porOrdem(b.ordemId, integrante.token)).status).toBe(404);

    const disputadas = await Promise.all([
      alterar(2, { ...base, etapas: [...e2, ...e1] }),
      alterar(2, { ...base, etapas: [...e2, ...e1] }),
    ]);
    expect(disputadas.map((r) => r.status).sort()).toEqual([200, 409]);
    const atual = disputadas.find((r) => r.status === 200)!.body;
    expect(atual.metodo).toBe('INDISPONIVEL');
    expect(atual.distanciaMetros).toBeNull();
    expect(atual.geometria).toBeNull();
    const solicitada = await request(app).post(url + '/roteiro/correcoes').set('Authorization', condutor.token)
      .send({ versao: 3, motivo: 'Acesso da entrega alterado' });
    expect(solicitada.status, JSON.stringify(solicitada.body)).toBe(201);
    const { etapas: ordenadas } = atual.roteiro;
    const pares = ordenadas.map(({ realizadaEm: _realizadaEm, ...p }: Record<string, unknown>) => p);
    const revisado = { ...base, etapas: pares.map((p: Record<string, unknown>, i: number) => i === 1
      ? { ...p, endereco: 'Destino B revisado' } : p) };
    const decisao = await request(app).patch(url + '/roteiro/correcoes/' + solicitada.body.id)
      .set('Authorization', gestor.token).send({
        status: 'ATENDIDA', revisao: { versao: 3, justificativa: 'Acesso conferido', roteiro: revisado },
      });
    expect(decisao.status, JSON.stringify(decisao.body)).toBe(200);
    expect(decisao.body.versao_atendida).toBe(4);

    await db('ordens_svo_integrantes').where({ ordem_id: a.ordemId, usuario_id: integrante.id })
      .update({ revogado_em: new Date(), revogado_por: gestor.id });
    expect((await porOrdem(a.ordemId, integrante.token)).status).toBe(404);
    await db('ordens_svo').whereIn('id', [a.ordemId, b.ordemId]).update({ inicio_previsto: instante(-1) });

    const iniciar = (ordemId: number, km = 1000) => request(app).patch('/api/viagens/' + ordemId + '/iniciar')
      .set('Authorization', condutor.token).send({ tipo_operacao: 'SVO', km_inicial: km });
    const chegar = (ordemId: number) => request(app).patch('/api/viagens/ordens-svo/' + ordemId + '/chegar-local')
      .set('Authorization', condutor.token);
    const entregar = (ordemId: number, km: number) => request(app).patch('/api/viagens/' + ordemId + '/finalizar')
      .set('Authorization', condutor.token).send({ tipo_operacao: 'SVO', km_final: km });
    const inicioB = await iniciar(b.ordemId);
    expect(inicioB.status, JSON.stringify(inicioB.body)).toBe(200);
    expect((await chegar(b.ordemId)).status).toBe(200);
    const trocaRealizada = { ...revisado, etapas: revisado.etapas.map((p: object, i: number) =>
      i === 0 ? { ...p, endereco: 'Mudança indevida' } : p) };
    expect((await alterar(4, trocaRealizada)).status).toBe(409);
    const executado = await alterar(4, { ...revisado, destinoFinal: local('Pátio revisto') });
    expect(executado.status, JSON.stringify(executado.body)).toBe(200);
    expect(executado.body.versaoSaida).toBe(4);
    expect((await entregar(b.ordemId, 1005)).status).toBe(200);
    expect((await iniciar(a.ordemId, 1005)).status).toBe(200);
    expect((await chegar(a.ordemId)).status).toBe(200);
    // Uma ordem legada pode ter saída inferior a uma entrega anterior do mesmo deslocamento.
    await db('ordens_svo').where({ id: a.ordemId }).update({ km_inicial: 1000 });
    expect((await entregar(a.ordemId, 1003)).status).toBe(409);
    expect((await db('ordens_svo').where({ id: a.ordemId }).first()).km_final).toBeNull();
    const entregas = await Promise.all([entregar(a.ordemId, 1003), entregar(a.ordemId, 1010)]);
    expect(entregas[0]?.status).toBeGreaterThanOrEqual(400);
    expect(entregas[1]?.status).toBe(200);
    expect((await db('ordens_svo').where({ id: a.ordemId }).first()).km_final).toBe(1010);
    expect((await db('deslocamentos_svo').where({ id }).first()).status).toBe('EM_CURSO');
    expect((await db('veiculos').where({ id: v.id }).first()).status).toBe('EM_USO');
    expect((await db('motoristas').where({ id: m.id }).first()).status).toBe('EM_VIAGEM');
    expect((await alocar(alheia.solicitacaoId)).status).toBe(409);
    // Simula dados anteriores à validação, com uma entrega mais antiga acima da última.
    await db('ordens_svo').where({ id: b.ordemId }).update({ km_final: 1015 });
    const finalizar = (km: number) => request(app).patch(url + '/finalizar')
      .set('Authorization', condutor.token).send({ km_final: km });
    expect((await finalizar(1012)).status).toBe(409);
    expect((await db('deslocamentos_svo').where({ id }).first()).status).toBe('EM_CURSO');
    const recursos = env.recursosOperacionais;
    const final = await (async () => {
      env.recursosOperacionais = { ...recursos, flags: { ...recursos.flags, mapasSvo: false } };
      try {
        return await finalizar(1020);
      } finally {
        env.recursosOperacionais = recursos;
      }
    })();
    expect(final.status, JSON.stringify(final.body)).toBe(200);
    expect((await db('veiculos').where({ id: v.id }).first()).status).toBe('DISPONIVEL');
    expect((await db('motoristas').where({ id: m.id }).first()).status).toBe('DISPONIVEL');

    const historico = await request(app).get(url + '/roteiro/versoes').set('Authorization', gestor.token);
    expect(historico.body.map((p: { versao: number }) => p.versao)).toEqual([5, 4, 3, 2, 1]);
    expect(historico.body[4].snapshot.roteiro.etapas).toHaveLength(2);
    expect(historico.body[2].snapshot.roteiro.etapas[1].endereco).toBe('Destino B');
    expect(await db('auditorias').where('acao', 'like', 'PUBLICOU_ROTEIRO_SVO deslocamento=' + id + ' %')).toHaveLength(5);
  }, 45_000);
});
