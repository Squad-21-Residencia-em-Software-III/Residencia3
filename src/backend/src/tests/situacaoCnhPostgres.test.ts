import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { configMotoristas } from '../config/motoristas';
import { configNotificacoes } from '../config/notificacoes';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { hojeCivil } from '../constants/cnh';
import { tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { travarAgendaSvo } from '../services/agendaSvoService';
import { reavaliarFilaSvo } from '../services/filaSvoService';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

// SCRUM-309: regressão ADM/SVO da validade da CNH em PostgreSQL descartável. Dados sintéticos.
// SITUACAO_CNH_POSTGRES_TESTS=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=frotas_teste npx vitest run src/tests/situacaoCnhPostgres.test.ts
const habilitado = process.env.SITUACAO_CNH_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');
interface Conta { id: number; token: string }

async function conta(perfil: Perfil): Promise<Conta> {
  const [u] = await db('usuarios').insert({ nome: `Sintético ${nonce()}`, email: `${nonce()}@testes.invalid`,
    senha: 'hash-de-teste', perfil, ativo: true, tipo_usuario: tipoUsuarioDoPerfil(perfil) }).returning(['id', 'versao_sessao']);
  const token = jwt.sign({ typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600 },
    env.jwtSecret, { algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800 });
  return { id: u.id, token: `Bearer ${token}` };
}

const cnh = () => `0${String(randomInt(1_000_000_000, 9_999_999_999))}`;
/** Dia civil deslocado de `dias` (AAAA-MM-DD). */
function somarDias(dia: string, dias: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

async function motorista(tipo: 'FROTA' | 'SVO', validade: string, extra: Record<string, unknown> = {}) {
  const condutor = await conta(tipo === 'FROTA' ? 'MOTORISTA_FROTA' : 'MOTORISTA_SVO');
  const [m] = await db('motoristas').insert({ usuario_id: condutor.id, numero_cnh: cnh(), categoria_cnh: 'B',
    validade_cnh: validade, tipo_motorista: tipo, status: 'DISPONIVEL', ...extra }).returning('id');
  return { id: m.id as number, condutor };
}

async function veiculo(tipo: 'ADMINISTRATIVA' | 'SVO') {
  const [v] = await db('veiculos').insert({ placa: `T${nonce()}`, modelo: 'Sintético', tipo_frota: tipo, capacidade_maxima: 4,
    lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 1000 }).returning('id');
  return v.id as number;
}

describe.skipIf(!habilitado)('SCRUM-309 situação da CNH em PostgreSQL descartável', { timeout: 60000 }, () => {
  usarBancoComExclusividade();
  let admin: Conta, gestorFrota: Conta, gestorSvo: Conta, solicitante: Conta;

  const pedido = async (saida: string, chegada: string) => {
    const [s] = await db('solicitacoes_viagem').insert({ solicitante_id: solicitante.id, origem: 'Origem sintética',
      destino: 'Destino sintético', finalidade: 'Finalidade sintética', data_saida_desejada: saida,
      data_chegada_desejada: chegada, status: 'APROVADA' }).returning('id');
    return s.id as number;
  };
  const agendar = (autor: Conta, solicitacao_id: number, veiculo_id: number, motorista_id: number) =>
    request(app).post('/api/viagens').set('Authorization', autor.token)
      .send({ tipo_operacao: 'ADMINISTRATIVA', solicitacao_id, veiculo_id, motorista_id });
  const disponibilidade = (autor: Conta, id: number) =>
    request(app).get(`/api/solicitacoes-viagem/${id}/disponibilidade`).set('Authorization', autor.token);

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') throw new Error('Banco descartável obrigatório');
    [admin, gestorFrota, gestorSvo, solicitante] = await Promise.all([
      conta('ADMINISTRADOR'), conta('GESTOR_FROTA'), conta('GESTOR_SVO'), conta('SOLICITANTE'),
    ]);
    const svo = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: gestorSvo.id });
  });
  const recursosOriginais = env.recursosOperacionais;
  beforeEach(() => {
    env.recursosOperacionais = carregarRecursosOperacionais({ GPS_OBRIGATORIO_ATIVO: 'false' });
    configNotificacoes.ativas = false;
    env.fotosOdometroObrigatorias = false;
    configMotoristas.escritaAtiva = true;
  });
  afterAll(async () => {
    env.recursosOperacionais = recursosOriginais;
    configMotoristas.escritaAtiva = false;
    await db.destroy();
  });

  it('ADM: vale no dia da validade; disponibilidade explica quem ficou de fora; agendamento recusa com motivo', async () => {
    // Viagem de 10/03/2098, 08:00 a 18:00 em Brasília
    const s = await pedido('2098-03-10T08:00:00-03:00', '2098-03-10T18:00:00-03:00');
    const noDia = await motorista('FROTA', '2098-03-10');
    const vespera = await motorista('FROTA', '2098-03-09');
    const naoFinitos = await Promise.all(['infinity', '-infinity'].map((v) => motorista('FROTA', v)));
    const legadoFuturo = await motorista('FROTA', '2100-01-01');

    const disp = await disponibilidade(admin, s);
    expect(disp.status, JSON.stringify(disp.body)).toBe(200);
    expect(disp.body.ultimo_dia).toBe('2098-03-10');
    expect(disp.body.motoristas_disponiveis.map((m: { id: number }) => m.id)).toContain(noDia.id);
    expect(disp.body.motoristas_disponiveis.map((m: { id: number }) => m.id)).not.toContain(vespera.id);
    expect(disp.body.motoristas_impedidos).toContainEqual(expect.objectContaining({
      id: vespera.id, motivo: 'CNH_VENCIDA_NO_PERIODO',
      mensagem: 'A CNH do motorista vale até 09/03/2098, antes do fim previsto (10/03/2098).',
    }));
    expect(JSON.stringify(disp.body)).not.toMatch(/numero_cnh/);
    expect(disp.body.motoristas_disponiveis.map((m: { id: number }) => m.id)).toContain(legadoFuturo.id);
    for (const m of naoFinitos) {
      expect(disp.body.motoristas_disponiveis.map((item: { id: number }) => item.id)).not.toContain(m.id);
      expect(disp.body.motoristas_impedidos).toContainEqual(expect.objectContaining({
        id: m.id, motivo: 'CNH_VENCIDA_NO_PERIODO', mensagem: 'A validade da CNH do motorista não está cadastrada corretamente.',
      }));
      const recusaInfinita = await agendar(admin, s, await veiculo('ADMINISTRATIVA'), m.id);
      expect(recusaInfinita.status, JSON.stringify(recusaInfinita.body)).toBe(400);
      expect(recusaInfinita.body).toMatchObject({ codigo: 'CNH_VENCIDA_NO_PERIODO', contexto: { validade_cnh: null, ultimo_dia: '2098-03-10' } });
    }

    const recusa = await agendar(gestorFrota, s, await veiculo('ADMINISTRATIVA'), vespera.id);
    expect(recusa.status).toBe(400);
    expect(recusa.body).toMatchObject({ codigo: 'CNH_VENCIDA_NO_PERIODO', contexto: { validade_cnh: '2098-03-09', ultimo_dia: '2098-03-10' } });

    const ok = await agendar(admin, s, await veiculo('ADMINISTRATIVA'), noDia.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('ADM: fim previsto que passa da meia-noite em Brasília exige a validade do dia seguinte', async () => {
    const s1 = await pedido('2098-04-10T22:00:00-03:00', '2098-04-11T00:30:00-03:00');
    const ate10 = await motorista('FROTA', '2098-04-10');
    const r1 = await agendar(admin, s1, await veiculo('ADMINISTRATIVA'), ate10.id);
    expect(r1.status).toBe(400);
    expect(r1.body.contexto).toEqual({ validade_cnh: '2098-04-10', ultimo_dia: '2098-04-11' });

    // 23:59 em Brasília é 02:59Z do dia seguinte: o dia é o de Brasília
    const s2 = await pedido('2098-04-10T20:00:00-03:00', '2098-04-11T02:59:00Z');
    const r2 = await agendar(admin, s2, await veiculo('ADMINISTRATIVA'), (await motorista('FROTA', '2098-04-10')).id);
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
  });

  it('ADM: reprogramação confere a validade no novo fim previsto', async () => {
    const m = await motorista('FROTA', '2098-05-10');
    const s = await pedido('2098-05-10T08:00:00-03:00', '2098-05-10T10:00:00-03:00');
    const criada = await agendar(admin, s, await veiculo('ADMINISTRATIVA'), m.id);
    expect(criada.status, JSON.stringify(criada.body)).toBe(201);
    const reprogramar = (inicio: string, fim: string, versao: number) =>
      request(app).patch(`/api/viagens/administrativas/${criada.body.id}/reprogramar`).set('Authorization', admin.token)
        .send({ tipo_operacao: 'ADMINISTRATIVA', inicio_previsto: inicio, fim_previsto: fim, versao_programacao: versao, chave_idempotencia: randomUUID() });

    const alem = await reprogramar('2098-05-11T08:00:00-03:00', '2098-05-11T10:00:00-03:00', 0);
    expect(alem.status).toBe(400);
    expect(alem.body.codigo).toBe('CNH_VENCIDA_NO_PERIODO');
    expect(await db('viagens_frota').where({ id: criada.body.id }).first('versao_programacao')).toEqual({ versao_programacao: 0 });

    const dentro = await reprogramar('2098-05-10T12:00:00-03:00', '2098-05-10T23:00:00-03:00', 0);
    expect(dentro.status, JSON.stringify(dentro.body)).toBe(200);
    // Apenas registros sintéticos desta suíte, no banco descartável da CI.
    for (const validade of ['infinity', '-infinity']) {
      await db('motoristas').where({ id: m.id }).update({ validade_cnh: validade });
      const impedida = await reprogramar('2098-05-10T13:00:00-03:00', '2098-05-10T23:30:00-03:00', 1);
      expect(impedida.status, JSON.stringify(impedida.body)).toBe(400);
      expect(impedida.body).toMatchObject({ codigo: 'CNH_VENCIDA_NO_PERIODO', contexto: { validade_cnh: null, ultimo_dia: '2098-05-10' } });
      expect(await db('viagens_frota').where({ id: criada.body.id }).first('versao_programacao')).toEqual({ versao_programacao: 1 });
    }
  });

  it('SVO: alocação confere o fim previsto e a fila libera só com CNH válida hoje', async () => {
    const inicio = new Date(Date.now() + 120 * 60_000);
    const fim = new Date(Date.now() + 180 * 60_000);
    const diaFim = hojeCivil(fim);
    const alocar = async (motoristaId: number) => {
      const [sol] = await db('solicitacoes_svo').insert({ registrante_id: gestorSvo.id, dados_solicitante: 'Sintético',
        local_ocorrencia: 'Local sintético', material_sensivel: false, status: 'CONFIRMADA', confirmado_por: gestorSvo.id,
        confirmado_em: new Date() }).returning('id');
      await db('ordens_svo').insert({ solicitacao_id: sol.id, status: 'AGUARDANDO_ALOCACAO', capacidade_utilizada: 1 });
      return request(app).post('/api/viagens').set('Authorization', gestorSvo.token).send({ tipo_operacao: 'SVO',
        solicitacao_id: sol.id, veiculo_id: await veiculo('SVO'), motorista_id: motoristaId,
        inicio_previsto: inicio.toISOString(), fim_previsto: fim.toISOString() });
    };

    const venceAntes = await motorista('SVO', somarDias(diaFim, -1));
    const validoNoFim = await motorista('SVO', diaFim);
    const naoFinitos = await Promise.all(['infinity', '-infinity'].map((v) => motorista('SVO', v)));
    const consulta = await request(app).get('/api/motoristas').set('Authorization', gestorSvo.token)
      .query({ tipo_motorista: 'SVO', fim_previsto: fim.toISOString() });
    expect(consulta.status).toBe(200);
    expect(consulta.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: venceAntes.id, impedimento_cnh_no_periodo: expect.stringContaining('antes do fim previsto') }),
      expect.objectContaining({ id: validoNoFim.id, impedimento_cnh_no_periodo: null }),
    ]));
    for (const m of naoFinitos) {
      expect(consulta.body).toEqual(expect.arrayContaining([expect.objectContaining({
        id: m.id, impedimento_cnh_no_periodo: 'A validade da CNH do motorista não está cadastrada corretamente.',
        situacao_cnh: expect.objectContaining({ situacao: 'INCOMPLETA', impedido_por_validade: true, validade: null }),
      })]));
      const impedida = await alocar(m.id);
      expect(impedida.status, JSON.stringify(impedida.body)).toBe(400);
      expect(impedida.body).toMatchObject({ codigo: 'CNH_VENCIDA_NO_PERIODO', contexto: { validade_cnh: null, ultimo_dia: diaFim } });
    }
    const vencida = await alocar(venceAntes.id);
    expect(vencida.status).toBe(400);
    expect(vencida.body).toMatchObject({ codigo: 'CNH_VENCIDA_NO_PERIODO', contexto: { ultimo_dia: diaFim } });
    const noDia = await alocar(validoNoFim.id);
    expect(noDia.status, JSON.stringify(noDia.body)).toBe(200);

    // Liberação: ordens alocadas com início já alcançado; validade hoje libera, ontem não
    const hoje = hojeCivil();
    const ordemAlocada = async (validade: string) => {
      const m = await motorista('SVO', validade);
      const [sol] = await db('solicitacoes_svo').insert({ registrante_id: gestorSvo.id, dados_solicitante: 'Sintético',
        local_ocorrencia: 'Local sintético', material_sensivel: false, status: 'EM_ANDAMENTO' }).returning('id');
      const [o] = await db('ordens_svo').insert({ solicitacao_id: sol.id, status: 'ALOCADA', capacidade_utilizada: 1,
        veiculo_id: await veiculo('SVO'), motorista_id: m.id, inicio_previsto: new Date(Date.now() - 60_000),
        fim_previsto: new Date(Date.now() + 3_600_000) }).returning('id');
      return o.id as number;
    };
    const valeHoje = await ordemAlocada(hoje);
    const venceuOntem = await ordemAlocada(somarDias(hoje, -1));
    const naoFinitas = await Promise.all(['infinity', '-infinity'].map(ordemAlocada));
    await db.transaction(async (trx) => { await travarAgendaSvo(trx); await reavaliarFilaSvo(trx, admin.id); });

    const liberadas = await db('ordens_svo').whereIn('id', [valeHoje, venceuOntem, ...naoFinitas]).select('id', 'liberada_em');
    expect(liberadas.find((o) => o.id === valeHoje)!.liberada_em).not.toBeNull();
    expect(liberadas.find((o) => o.id === venceuOntem)!.liberada_em).toBeNull();
    for (const id of naoFinitas) expect(liberadas.find((o) => o.id === id)!.liberada_em).toBeNull();
  });

  it('edição concorrente da CNH: o agendamento espera o lock do motorista e vê a validade nova', async () => {
    const m = await motorista('FROTA', '2098-06-30');
    const s = await pedido('2098-06-10T08:00:00-03:00', '2098-06-10T10:00:00-03:00');
    const v = await veiculo('ADMINISTRATIVA');

    const trx = await db.transaction();
    await trx('motoristas').where({ id: m.id }).forUpdate().first('id');
    await trx('motoristas').where({ id: m.id }).update({ validade_cnh: '2098-06-01' });
    const pendente = agendar(admin, s, v, m.id).then((r) => r);
    await new Promise((r) => setTimeout(r, 300));
    await trx.commit();

    const resposta = await pendente;
    expect(resposta.status).toBe(400);
    expect(resposta.body.contexto).toEqual({ validade_cnh: '2098-06-01', ultimo_dia: '2098-06-10' });
    expect(await db('viagens_frota').where({ solicitacao_id: s })).toHaveLength(0);
  });

  it('viagem concluída não muda quando a CNH vence depois', async () => {
    const m = await motorista('FROTA', '2098-07-31');
    const s = await pedido(new Date(Date.now() + 60_000).toISOString(), new Date(Date.now() + 7_200_000).toISOString());
    const criada = await agendar(admin, s, await veiculo('ADMINISTRATIVA'), m.id);
    expect(criada.status, JSON.stringify(criada.body)).toBe(201);
    const id = criada.body.id;
    expect((await request(app).patch(`/api/viagens/${id}/iniciar`).set('Authorization', m.condutor.token).send({ tipo_operacao: 'ADMINISTRATIVA', km_inicial: 1000 })).status).toBe(200);
    expect((await request(app).patch(`/api/viagens/${id}/finalizar`).set('Authorization', m.condutor.token).send({ tipo_operacao: 'ADMINISTRATIVA', km_final: 1010 })).status).toBe(200);
    const antes = await db('viagens_frota').where({ id }).first();

    // SCRUM-308: a edição exige a revisão da CNH lida no detalhe
    const detalhe = await request(app).get(`/api/motoristas/${m.id}`).set('Authorization', admin.token);
    expect(detalhe.body.situacao_cnh).toMatchObject({ situacao: 'VALIDA', fonte: 'CADASTRO' });
    const edicao = await request(app).patch(`/api/motoristas/${m.id}`).set('Authorization', admin.token)
      .set('X-Versao-CNH', detalhe.body.versao_cnh).send({ validade_cnh: '2001-01-01' });
    expect(edicao.status, JSON.stringify(edicao.body)).toBe(200);
    expect(edicao.body.situacao_cnh).toMatchObject({ situacao: 'VENCIDA', fonte: 'CADASTRO', conferencia: 'NAO_REALIZADA' });

    expect(await db('viagens_frota').where({ id }).first()).toEqual(antes);
  });

  it('lista, dashboard e vencimentos concordam na situação de cada CNH', async () => {
    const hoje = hojeCivil();
    await motorista('FROTA', hoje); // vale hoje: a vencer, dias 0
    await motorista('SVO', somarDias(hoje, -1)); // vencida
    await motorista('FROTA', somarDias(hoje, 30)); // limite da janela
    await motorista('FROTA', somarDias(hoje, 31)); // válida
    await motorista('FROTA', somarDias(hoje, 200), { categoria_cnh: 'ACC' }); // incompleta
    await motorista('SVO', somarDias(hoje, 200), { numero_cnh: `${nonce()}-x` }); // incompleta
    const legado = await motorista('FROTA', '1999-01-01'); // cadastro incompleto e impedimento operacional
    const naoFinitos = await Promise.all(['infinity', '-infinity'].map((v) => motorista('FROTA', v)));

    const lista = await request(app).get('/api/motoristas').set('Authorization', admin.token);
    const dashboard = await request(app).get('/api/dashboard').set('Authorization', admin.token);
    const vencimentos = await request(app).get('/api/documentos/vencimentos').set('Authorization', admin.token);
    expect([lista.status, dashboard.status, vencimentos.status]).toEqual([200, 200, 200]);

    const conta = (situacao: string) => lista.body.filter((m: { situacao_cnh: { situacao: string } }) => m.situacao_cnh.situacao === situacao).length;
    expect(dashboard.body.alertas).toMatchObject({
      motoristas_cnh_vencida: conta('VENCIDA'),
      motoristas_cnh_impedida: lista.body.filter((m: { situacao_cnh: { impedido_por_validade: boolean } }) => m.situacao_cnh.impedido_por_validade).length,
      motoristas_cnh_a_vencer: conta('A_VENCER'),
      motoristas_cnh_incompleta: conta('INCOMPLETA'),
      referencia_cnh: hoje,
      dias_aviso_cnh: 30,
    });
    expect(lista.body.find((m: { id: number }) => m.id === legado.id).situacao_cnh)
      .toMatchObject({ situacao: 'INCOMPLETA', impedido_por_validade: true });
    for (const m of naoFinitos) {
      expect(lista.body.find((item: { id: number }) => item.id === m.id).situacao_cnh).toMatchObject({
        situacao: 'INCOMPLETA', impedido_por_validade: true, validade: null, dias_para_vencimento: null, pendencias: ['VALIDADE'],
      });
    }
    expect(dashboard.body.alertas.total).toBe(dashboard.body.alertas.veiculos_em_manutencao + dashboard.body.alertas.motoristas_cnh_impedida);
    const cnhs = vencimentos.body.itens.filter((d: { origem: string }) => d.origem === 'MOTORISTA');
    if (cnhs.length < 200) {
      expect(cnhs.filter((d: { status_vencimento: string }) => d.status_vencimento === 'VENCIDO').length).toBe(conta('VENCIDA'));
      const revisaoValidade = lista.body.filter((m: { situacao_cnh: { pendencias: string[] } }) => m.situacao_cnh.pendencias.includes('VALIDADE')).length;
      expect(cnhs.filter((d: { status_vencimento: string }) => d.status_vencimento === 'REVISAO_CADASTRAL').length).toBe(revisaoValidade);
    }
    const doDia = lista.body.find((m: { validade_cnh: string; situacao_cnh: { dias_para_vencimento: number } }) => m.validade_cnh === hoje);
    expect(doDia.situacao_cnh).toMatchObject({ situacao: 'A_VENCER', dias_para_vencimento: 0, referencia: hoje });
    expect(JSON.stringify(lista.body)).not.toMatch(/numero_cnh|numero_estrutural/);
  });
});
