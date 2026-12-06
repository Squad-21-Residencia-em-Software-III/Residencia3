import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { disponibilidadeService } from '../services/disponibilidadeService';
import { abastecimentoService } from '../services/abastecimentoService';
import { travarAgendaSvo } from '../services/agendaSvoService';
import { manutencaoService } from '../services/manutencaoService';
import { veiculoService } from '../services/veiculoService';

// SCRUM-407: só roda no banco descartável indicado explicitamente (com a migration aplicada).
const habilitado = process.env.SITUACAO_VEICULO_POSTGRES_TESTS === '1';
const chave = () => randomBytes(4).toString('hex');

type Perfil = 'ADMINISTRADOR' | 'GESTOR_FROTA' | 'GESTOR_SVO' | 'SOLICITANTE';

async function usuario(perfil: Perfil) {
  const [u] = await db('usuarios').insert({
    nome: `QA 407 ${chave()}`, email: `${chave()}@situacao.testes.invalid`, senha: 'hash-de-teste', tipo_usuario: perfil, perfil,
  }).returning('*');
  if (perfil === 'GESTOR_SVO') {
    const unidade = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ unidade_id: unidade.id, usuario_id: u.id });
  }
  const token = jwt.sign({ typ: 'access', sid: randomUUID(), perfil, sv: u.versao_sessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600 },
    env.jwtSecret, { algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800 });
  return { id: u.id as number, token: `Bearer ${token}` };
}

async function esperarBloqueado(bloqueador: number): Promise<void> {
  await expect.poll(async () => {
    const { rows } = await db.raw<{ rows: unknown[] }>(
      'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND ? = ANY(pg_blocking_pids(pid))', [bloqueador]);
    return rows.length;
  }, { timeout: 4_000, message: `PostgreSQL deve observar a espera pelo PID ${bloqueador}` }).toBeGreaterThan(0);
}

async function limparSeguro(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch {
    // Ignora falhas de limpeza em tabelas sem DELETE na role de mínimo privilégio
  }
}

describe.skipIf(!habilitado)('SCRUM-407: inativar e reativar veículo (PostgreSQL)', { timeout: 20_000 }, () => {
  const usuarios: number[] = [];
  const veiculos: number[] = [];
  const solicitacoes: number[] = [];
  const solicitacoesSvo: number[] = [];
  const equipesSvo: number[] = [];
  const motoristasExtras: number[] = [];
  let admin: Awaited<ReturnType<typeof usuario>>;
  let gestorFrota: Awaited<ReturnType<typeof usuario>>;
  let gestorSvo: Awaited<ReturnType<typeof usuario>>;
  let gestorSvoSemUnidade: Awaited<ReturnType<typeof usuario>>;
  let solicitante: Awaited<ReturnType<typeof usuario>>;
  let motoristaId: number;
  let motoristaSvoId: number;

  async function veiculo(tipo_frota: 'ADMINISTRATIVA' | 'SVO' = 'ADMINISTRATIVA', status = 'DISPONIVEL') {
    const [v] = await db('veiculos').insert({ placa: `I${chave().slice(0, 5)}${veiculos.length % 10}`, modelo: 'QA 407', tipo_frota,
      capacidade_maxima: 4, lotacao_cabine: 3, status, km_atual: 1000 }).returning(['id', 'placa', 'status']);
    veiculos.push(v.id);
    return v as { id: number; placa: string; status: string };
  }

  async function viagemAgendada(veiculoId: number, conexao = db) {
    const [s] = await conexao('solicitacoes_viagem').insert({ origem: 'Sede', destino: 'Hospital', finalidade: 'QA 407',
      data_saida_desejada: new Date(), status: 'AGENDADA' }).returning('id');
    solicitacoes.push(s.id);
    const [v] = await conexao('viagens_frota').insert({ veiculo_id: veiculoId, motorista_id: motoristaId, solicitacao_id: s.id,
      status: 'AGENDADA' }).returning('id');
    return v.id as number;
  }

  const inativar = (id: number, token: string, motivo: unknown = 'Baixa por sinistro') =>
    request(app).patch(`/api/veiculos/${id}/inativar`).set('Authorization', token).send({ motivo });
  const reativar = (id: number, token: string, motivo: unknown = 'Retorno após reparo') =>
    request(app).patch(`/api/veiculos/${id}/reativar`).set('Authorization', token).send({ motivo });

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') {
      throw new Error('SCRUM-407 requer o banco descartável frotas_teste no loopback');
    }
    [admin, gestorFrota, gestorSvo, solicitante] = await Promise.all(
      (['ADMINISTRADOR', 'GESTOR_FROTA', 'GESTOR_SVO', 'SOLICITANTE'] as const).map(usuario));
    const [uSemUnidade] = await db('usuarios').insert({
      nome: `QA 407 Sem Unidade ${chave()}`, email: `${chave()}@situacao.testes.invalid`, senha: 'hash-de-teste',
      tipo_usuario: 'GESTOR_SVO', perfil: 'GESTOR_SVO',
    }).returning('*');
    const tokenSemUnidade = jwt.sign(
      { typ: 'access', sid: randomUUID(), perfil: 'GESTOR_SVO', sv: uSemUnidade.versao_sessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600 },
      env.jwtSecret, { algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(uSemUnidade.id), expiresIn: 1800 },
    );
    gestorSvoSemUnidade = { id: uSemUnidade.id, token: `Bearer ${tokenSemUnidade}` };
    usuarios.push(admin.id, gestorFrota.id, gestorSvo.id, gestorSvoSemUnidade.id, solicitante.id);
    const [m] = await db('motoristas').insert({ usuario_id: admin.id, numero_cnh: chave(), categoria_cnh: 'B',
      validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL' }).returning('id');
    motoristaId = m.id;
    const [mSvo] = await db('motoristas').insert({ usuario_id: gestorSvo.id, numero_cnh: chave(), categoria_cnh: 'B',
      validade_cnh: '2099-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL' }).returning('id');
    motoristaSvoId = mSvo.id;
    motoristasExtras.push(motoristaSvoId);
  });

  afterAll(async () => {
    if (solicitacoesSvo.length) {
      const ordensIds = await db('ordens_svo').whereIn('solicitacao_id', solicitacoesSvo).pluck('id');
      if (ordensIds.length) {
        await limparSeguro(() => db('ordens_svo_integrantes').whereIn('ordem_id', ordensIds).delete());
        await limparSeguro(() => db('deslocamentos_svo_ordens').whereIn('ordem_svo_id', ordensIds).delete());
      }
      await limparSeguro(() => db('ordens_svo').whereIn('solicitacao_id', solicitacoesSvo).delete());
      await limparSeguro(() => db('solicitacoes_svo').whereIn('id', solicitacoesSvo).delete());
    }
    if (veiculos.length) {
      await limparSeguro(() => db('deslocamentos_svo').whereIn('veiculo_id', veiculos).delete());
      await limparSeguro(() => db('abastecimentos').whereIn('veiculo_id', veiculos).delete());
      await limparSeguro(() => db('viagens_frota').whereIn('veiculo_id', veiculos).delete());
      await limparSeguro(() => db('manutencoes').whereIn('veiculo_id', veiculos).delete());
    }
    if (equipesSvo.length) {
      await limparSeguro(() => db('equipes_svo_integrantes').whereIn('equipe_id', equipesSvo).delete());
      await limparSeguro(() => db('escalas_svo').whereIn('equipe_id', equipesSvo).delete());
      await limparSeguro(() => db('equipes_svo').whereIn('id', equipesSvo).delete());
    }
    await limparSeguro(() => db('solicitacoes_viagem').whereIn('id', solicitacoes).delete());
    await limparSeguro(() => db('motoristas').whereIn('id', [motoristaId, ...motoristasExtras]).delete());
    await limparSeguro(() => db('auditorias').whereIn('usuario_id', usuarios).delete());
    await limparSeguro(() => db('veiculos').whereIn('id', veiculos).delete());
    await limparSeguro(() => db('gestores_unidades').whereIn('usuario_id', usuarios).delete());
    await limparSeguro(() => db('usuarios').whereIn('id', usuarios).delete());
    await db.destroy();
  });

  it('a migration aceita INATIVO e continua recusando valores fora da lista', async () => {
    const v = await veiculo();
    await db('veiculos').where({ id: v.id }).update({ status: 'INATIVO' });
    await expect(db('veiculos').where({ id: v.id }).update({ status: 'BAIXADO' })).rejects.toThrow(/chk_veiculos_status/);
    await db('veiculos').where({ id: v.id }).update({ status: 'DISPONIVEL' });
  });

  it('gestor de frota inativa com motivo: sai da disponibilidade, audita e não deixa agendar', async () => {
    const v = await veiculo();
    const r = await inativar(v.id, gestorFrota.token, '  Baixa por sinistro  ');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: v.id, status: 'INATIVO' });

    const [log] = await db('auditorias').where({ usuario_id: gestorFrota.id }).where('acao', 'like', `INATIVOU_VEICULO id=${v.id} %`);
    expect(log.acao).toContain('status=DISPONIVEL->INATIVO motivo="Baixa por sinistro"');
    expect(log.modulo).toBe('VEICULOS');

    // Some da consulta de disponibilidade usada no agendamento
    const [s] = await db('solicitacoes_viagem').insert({ origem: 'Sede', destino: 'Hospital', finalidade: 'QA 407',
      data_saida_desejada: new Date(Date.now() + 86_400_000), status: 'APROVADA' }).returning('id');
    solicitacoes.push(s.id);
    const consulta = await disponibilidadeService.consultar(s.id);
    expect(consulta.veiculos_disponiveis.map((x: { id: number }) => x.id)).not.toContain(v.id);
    await db('veiculos').where({ id: v.id }).update({ status: 'DISPONIVEL' });
    expect((await disponibilidadeService.consultar(s.id)).veiculos_disponiveis.map((x: { id: number }) => x.id)).toContain(v.id);
    await db('veiculos').where({ id: v.id }).update({ status: 'INATIVO' });

    // De novo: 409 com código, nada muda
    const repetida = await inativar(v.id, gestorFrota.token);
    expect(repetida.status).toBe(409);
    expect(repetida.body.codigo).toBe('VEICULO_JA_INATIVO');
  });

  it('com viagem ativa a inativação é recusada e lista a pendência; manutenção aberta não bloqueia; nada é cancelado', async () => {
    const v = await veiculo();
    const viagemId = await viagemAgendada(v.id);
    const [manutencao] = await db('manutencoes').insert({ veiculo_id: v.id, tipo_manutencao: 'PREVENTIVA',
      data_manutencao: '2099-01-01', descricao: 'QA 407', custo: 0, status: 'AGENDADA' }).returning('id');

    const r = await inativar(v.id, admin.token);
    expect(r.status).toBe(409);
    expect(r.body.codigo).toBe('VEICULO_COM_PENDENCIAS');
    expect(r.body.contexto.pendencias).toEqual([{ tipo: 'VIAGEM_ADMINISTRATIVA', id: viagemId, status: 'AGENDADA' }]);
    expect(r.body.erro).toMatch(new RegExp(`viagem administrativa #${viagemId}`));
    expect((await db('veiculos').where({ id: v.id }).first('status')).status).toBe('DISPONIVEL');
    expect((await db('viagens_frota').where({ id: viagemId }).first('status')).status).toBe('AGENDADA');

    // Sem a viagem, a manutenção agendada não impede, e concluí-la não tira o veículo do INATIVO
    await db('viagens_frota').where({ id: viagemId }).update({ status: 'CANCELADA' });
    expect((await inativar(v.id, admin.token)).status).toBe(200);
    expect((await db('manutencoes').where({ id: manutencao.id }).first('status')).status).toBe('AGENDADA');
  });

  it('concorrência: viagem agendada com o veículo travado vence; a inativação espera e é recusada', async () => {
    const v = await veiculo();
    const barreira = await db.transaction();
    let inativacao: Promise<request.Response> | undefined;
    try {
      // Mesma trava de bloquearVeiculo (criação de viagem)
      await barreira('veiculos').where({ id: v.id }).forUpdate().first();
      const { rows: [{ pid }] } = await barreira.raw<{ rows: { pid: number }[] }>('SELECT pg_backend_pid() AS pid');
      const viagemId = await viagemAgendada(v.id, barreira);
      inativacao = inativar(v.id, admin.token).then((r) => r);
      await esperarBloqueado(pid);
      await barreira.commit();
      const r = await inativacao;
      expect(r.status).toBe(409);
      expect(r.body.contexto.pendencias).toEqual([{ tipo: 'VIAGEM_ADMINISTRATIVA', id: viagemId, status: 'AGENDADA' }]);
    } finally {
      if (!barreira.isCompleted()) await barreira.rollback();
      await inativacao?.catch(() => undefined);
    }
    expect((await db('veiculos').where({ id: v.id }).first('status')).status).toBe('DISPONIVEL');
  });

  it('inativações simultâneas: uma grava, as demais recebem VEICULO_JA_INATIVO e há uma auditoria', async () => {
    const v = await veiculo();
    const respostas = await Promise.all(Array.from({ length: 5 }, () => inativar(v.id, admin.token)));
    expect(respostas.filter((r) => r.status === 200)).toHaveLength(1);
    expect(respostas.filter((r) => r.status === 409 && r.body.codigo === 'VEICULO_JA_INATIVO')).toHaveLength(4);
    expect(await db('auditorias').where('acao', 'like', `INATIVOU_VEICULO id=${v.id} %`).count<{ n: string }[]>({ n: '*' })).toEqual([{ n: '1' }]);
  });

  it('reativar recalcula o status (manutenção em andamento volta como MANUTENCAO) e audita', async () => {
    const v = await veiculo();
    expect((await inativar(v.id, admin.token)).status).toBe(200);
    // Reparo em andamento enquanto inativo
    await db('manutencoes').insert({ veiculo_id: v.id, tipo_manutencao: 'CORRETIVA', data_manutencao: '2026-01-01',
      descricao: 'QA 407', custo: 0, status: 'EM_ANDAMENTO' });
    const r = await reativar(v.id, gestorFrota.token);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('MANUTENCAO');
    const [log] = await db('auditorias').where('acao', 'like', `REATIVOU_VEICULO id=${v.id} %`);
    expect(log.acao).toContain('status=INATIVO->MANUTENCAO motivo="Retorno após reparo"');

    const livre = await veiculo();
    expect((await reativar(livre.id, admin.token)).body.codigo).toBe('VEICULO_NAO_INATIVO');
  });

  it('competência: cada gestor só na própria frota; Solicitante não acessa; motivo é obrigatório', async () => {
    const svo = await veiculo('SVO');
    const adm = await veiculo();
    expect((await inativar(svo.id, gestorFrota.token)).status).toBe(403);
    expect((await inativar(adm.id, gestorSvo.token)).status).toBe(403);
    expect((await inativar(adm.id, solicitante.token)).status).toBe(403);
    for (const corpo of [{}, { motivo: '' }, { motivo: '   ' }, { motivo: 'abc' }, { motivo: 'x'.repeat(501) }, { motivo: 123 }]) {
      expect((await request(app).patch(`/api/veiculos/${adm.id}/inativar`).set('Authorization', admin.token).send(corpo)).status).toBe(400);
    }
    expect((await request(app).patch(`/api/veiculos/${adm.id}/inativar`).set('Authorization', admin.token)
      .send({ motivo: 'Baixa por sinistro', status: 'DISPONIVEL' })).status).toBe(400);
    expect((await inativar(999_999_999, admin.token)).status).toBe(404);
    expect((await db('veiculos').whereIn('id', [svo.id, adm.id]).pluck('status'))).toEqual(['DISPONIVEL', 'DISPONIVEL']);

    expect((await inativar(svo.id, gestorSvoSemUnidade.token)).status).toBe(403);
    expect((await inativar(svo.id, gestorSvo.token)).status).toBe(200);
    expect((await reativar(svo.id, gestorSvo.token)).body.status).toBe('DISPONIVEL');
  });

  it('compromissos SVO: deslocamento PLANEJADO, ordem encerrada com deslocamento vigente e designação ativa bloqueiam; histórico encerrado e revogada não bloqueiam', async () => {
    const svo = await veiculo('SVO');
    const [sol] = await db('solicitacoes_svo').insert({
      registrante_id: gestorSvo.id, dados_solicitante: 'QA 407', local_ocorrencia: 'Local', material_sensivel: false, status: 'EM_ANDAMENTO',
    }).returning('id');
    solicitacoesSvo.push(sol.id);
    const [equipe] = await db('equipes_svo').insert({ nome_equipe: `Eq 407 ${chave()}` }).returning('id');
    equipesSvo.push(equipe.id);

    // 1. Ordem CONCLUIDA sem deslocamento vigente + designação revogada -> NÃO bloqueia
    const [ordemHistorica] = await db('ordens_svo').insert({
      solicitacao_id: sol.id, veiculo_id: svo.id, status: 'CONCLUIDA', capacidade_utilizada: 1,
    }).returning('id');
    const [designacaoRevogada] = await db('ordens_svo_integrantes').insert({
      ordem_id: ordemHistorica.id, equipe_id: equipe.id, usuario_id: admin.id, designado_por: gestorSvo.id,
    }).returning('id');
    await db('ordens_svo_integrantes').where({ id: designacaoRevogada.id }).update({
      revogado_em: db.fn.now(), revogado_por: gestorSvo.id,
    });
    expect((await inativar(svo.id, gestorSvo.token)).status).toBe(200);
    expect((await reativar(svo.id, gestorSvo.token)).body.status).toBe('DISPONIVEL');

    // 2. Ordem encerrada vinculada a deslocamento PLANEJADO -> BLOQUEIA e reativação após inativar não é possível sem resolver
    const [deslPlanejado] = await db('deslocamentos_svo').insert({
      veiculo_id: svo.id, motorista_id: motoristaSvoId, status: 'PLANEJADO', data_hora_saida: null,
    }).returning('id');
    await db('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: deslPlanejado.id, ordem_svo_id: ordemHistorica.id, vinculado_por: gestorSvo.id,
    });

    const rPlanejado = await inativar(svo.id, gestorSvo.token);
    expect(rPlanejado.status).toBe(409);
    expect(rPlanejado.body.codigo).toBe('VEICULO_COM_PENDENCIAS');
    expect(rPlanejado.body.contexto.pendencias).toEqual(
      expect.arrayContaining([{ tipo: 'DESLOCAMENTO_SVO', id: deslPlanejado.id, status: 'PLANEJADO' }]),
    );

    // 3. Ordem ALOCADA com designação vigente (revogado_em IS NULL) -> BLOQUEIA com ORDEM_SVO + DESIGNACAO_SVO
    await db('deslocamentos_svo').where({ id: deslPlanejado.id }).update({ status: 'CANCELADO', data_hora_saida: null });
    const [ordemAlocada] = await db('ordens_svo').insert({
      solicitacao_id: sol.id, veiculo_id: svo.id, motorista_id: motoristaSvoId, equipe_id: equipe.id,
      status: 'ALOCADA', capacidade_utilizada: 1,
    }).returning('id');
    const [designacaoAtiva] = await db('ordens_svo_integrantes').insert({
      ordem_id: ordemAlocada.id, equipe_id: equipe.id, usuario_id: admin.id, designado_por: gestorSvo.id,
    }).returning('id');
    const rDesignacao = await inativar(svo.id, gestorSvo.token);
    expect(rDesignacao.status).toBe(409);
    expect(rDesignacao.body.contexto.pendencias).toEqual(
      expect.arrayContaining([
        { tipo: 'ORDEM_SVO', id: ordemAlocada.id, status: 'ALOCADA' },
        { tipo: 'DESIGNACAO_SVO', id: designacaoAtiva.id, status: 'ATIVA' },
      ]),
    );

    // Limpa compromisso e valida reativação com deslocamento PLANEJADO volta como RESERVADO
    await db('ordens_svo').where({ id: ordemAlocada.id }).update({ status: 'CANCELADA' });
    expect((await inativar(svo.id, gestorSvo.token)).status).toBe(200);
    await db('deslocamentos_svo').where({ id: deslPlanejado.id }).update({ status: 'PLANEJADO' });
    expect((await reativar(svo.id, gestorSvo.token)).body.status).toBe('RESERVADO');
  });

  it('conclusão de manutenção preserva status INATIVO', async () => {
    const v = await veiculo();
    expect((await inativar(v.id, admin.token)).status).toBe(200);
    const m = await manutencaoService.criar({
      veiculo_id: v.id, tipo_manutencao: 'CORRETIVA', data_manutencao: '2026-12-06',
      descricao: 'Sinistro', custo: 100, status: 'EM_ANDAMENTO',
    }, admin.id);
    expect((await db('veiculos').where({ id: v.id }).first('status')).status).toBe('INATIVO');
    await manutencaoService.atualizar(m.id, { status: 'CONCLUIDA' }, admin.id);
    expect((await db('veiculos').where({ id: v.id }).first('status')).status).toBe('INATIVO');
  });

  it('concorrência (ordem inversa): inativação trava primeiro e abastecimento concorrente falha; edição estrutural e SVO serializam sem deadlock', async () => {
    const adm = await veiculo('ADMINISTRATIVA');
    const svo = await veiculo('SVO');

    // 1. Inativação trava primeiro -> abastecimento espera e recebe erro de veículo inativo
    const barreiraAbast = await db.transaction();
    let abastecimento: Promise<unknown> | undefined;
    try {
      await travarAgendaSvo(barreiraAbast);
      await barreiraAbast('veiculos').where({ id: adm.id }).forUpdate().first();
      const { rows: [{ pid }] } = await barreiraAbast.raw<{ rows: { pid: number }[] }>('SELECT pg_backend_pid() AS pid');
      await barreiraAbast('veiculos').where({ id: adm.id }).update({ status: 'INATIVO' });
      abastecimento = abastecimentoService.criar({
        veiculo_id: adm.id, motorista_id: motoristaId, data_abastecimento: '2026-12-06',
        quilometragem: 1050, litros: 20, valor_total: 120, posto_combustivel: 'Posto QA',
      }, { id: admin.id, perfil: 'ADMINISTRADOR' });
      await esperarBloqueado(pid);
      await barreiraAbast.commit();
      await expect(abastecimento).rejects.toThrow(/inativo/i);
    } finally {
      if (!barreiraAbast.isCompleted()) await barreiraAbast.rollback();
      await abastecimento?.catch(() => undefined);
    }

    // 2. Ordem inversa: SVO trava travarAgendaSvo primeiro -> inativação espera sem deadlock
    const barreiraSvo = await db.transaction();
    let inativacaoSvo: Promise<request.Response> | undefined;
    try {
      await travarAgendaSvo(barreiraSvo);
      const { rows: [{ pid }] } = await barreiraSvo.raw<{ rows: { pid: number }[] }>('SELECT pg_backend_pid() AS pid');
      inativacaoSvo = inativar(svo.id, gestorSvo.token).then((r) => r);
      await esperarBloqueado(pid);
      await barreiraSvo.commit();
      expect((await inativacaoSvo).status).toBe(200);
    } finally {
      if (!barreiraSvo.isCompleted()) await barreiraSvo.rollback();
      await inativacaoSvo?.catch(() => undefined);
    }

    // 3. Concorrência: inativação vs alteração estrutural (veiculoService.atualizar) sem deadlock
    const adm2 = await veiculo('ADMINISTRATIVA');
    const [rInat, rEdicao] = await Promise.all([
      inativar(adm2.id, admin.token),
      veiculoService.atualizar(adm2.id, { capacidade_maxima: 5 }, admin.id, 'ADMINISTRADOR'),
    ]);
    expect(rInat.status).toBe(200);
    expect(rEdicao.capacidade_maxima).toBe(5);
  });
});
