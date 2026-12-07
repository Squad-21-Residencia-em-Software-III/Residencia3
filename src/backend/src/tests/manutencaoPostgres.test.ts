import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../config/database';
import { env } from '../config/env';
import type { EntradaMarcoGps } from '../services/checkpointGps';
import { manutencaoService } from '../services/manutencaoService';
import { viagemService } from '../services/viagemService';

const habilitado = process.env.MANUTENCAO_POSTGRES_TESTS === '1';
const chave = () => randomBytes(3).toString('hex');

function marcoGps(): EntradaMarcoGps {
  return { chave: randomUUID(), versao: null, evidencia: { origem: 'GPS',
    gps: { latitude: -10, longitude: -37, precisaoMetros: 50, capturadoEm: new Date().toISOString() } } };
}

async function recursos(tipo: 'ADMINISTRATIVA' | 'SVO' = 'ADMINISTRATIVA') {
  const perfil = tipo === 'SVO' ? 'MOTORISTA_SVO' : 'MOTORISTA_FROTA';
  const [usuario] = await db('usuarios').insert({ nome: 'QA SCRUM-401', email: `${chave()}@manutencao.testes.invalid`,
    senha: 'hash-local', tipo_usuario: 'MOTORISTA', perfil })
    .returning<{ id: number; versao_sessao: number }[]>(['id', 'versao_sessao']);
  // Ator autorizado para operações de manutenção na frota correspondente (SCRUM-418: motoristas não gerenciam manutenção).
  const perfilGestor = tipo === 'SVO' ? 'ADMINISTRADOR' : 'GESTOR_FROTA';
  const [gestor] = await db('usuarios').insert({ nome: 'QA SCRUM-401 Gestor', email: `${chave()}@manutencao.testes.invalid`,
    senha: 'hash-local', tipo_usuario: perfilGestor, perfil: perfilGestor })
    .returning<{ id: number }[]>('id');
  const tokenOperacional = jwt.sign({ typ: 'access', sid: randomUUID(), perfil, sv: usuario.versao_sessao,
    sessao_exp: Math.floor(Date.now() / 1000) + 3600 }, env.jwtSecret, { algorithm: 'HS256',
    issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(usuario.id), expiresIn: 1800 });
  const autor = { id: usuario.id, perfil, tokenOperacional } as const;
  const gestorManutencao = { id: gestor.id, perfil: perfilGestor } as const;
  const [veiculo] = await db('veiculos').insert({ placa: 'T' + chave(), modelo: 'QA SCRUM-401', tipo_frota: tipo,
    capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 1000 }).returning<{ id: number }[]>('id');
  const [motorista] = await db('motoristas').insert({ usuario_id: autor.id, numero_cnh: chave(), categoria_cnh: 'B',
    validade_cnh: '2099-12-31', tipo_motorista: tipo === 'SVO' ? 'SVO' : 'FROTA',
    status: 'DISPONIVEL' }).returning<{ id: number }[]>('id');
  const dados = { veiculo_id: veiculo.id, tipo_manutencao: 'PREVENTIVA', data_manutencao: '2099-01-01',
    descricao: 'Revisão de teste', custo: 0 } as const;

  async function agendar() {
    const vinculos = { veiculo_id: veiculo.id, motorista_id: motorista.id };
    if (tipo === 'SVO') {
      const [solicitacao] = await db('solicitacoes_svo').insert({ registrante_id: gestorManutencao.id, dados_solicitante: 'QA',
        local_ocorrencia: 'Local da coleta', status: 'EM_ANDAMENTO', confirmado_por: gestorManutencao.id,
        confirmado_em: new Date() }).returning('id');
      const [ordem] = await db('ordens_svo').insert({ ...vinculos, solicitacao_id: solicitacao.id, status: 'ALOCADA',
        capacidade_utilizada: 1 }).returning('*');
      return ordem;
    }
    const [solicitacao] = await db('solicitacoes_viagem').insert({ origem: 'Sede', destino: 'Hospital', finalidade: 'QA',
      data_saida_desejada: new Date(), status: 'AGENDADA' }).returning('id');
    const [viagem] = await db('viagens_frota').insert({ ...vinculos, solicitacao_id: solicitacao.id,
      status: 'AGENDADA' }).returning('*');
    return viagem;
  }

  const iniciar = (id: number) => viagemService.iniciarViagem(tipo, id, 1000, autor, undefined, marcoGps());
  return { autor, gestorManutencao, veiculo, dados, agendar, iniciar };
}

async function esperarBloqueado(bloqueador: number, sql = '%'): Promise<number> {
  let pid: number | undefined;
  await expect.poll(async () => {
    const { rows } = await db.raw<{ rows: { pid: number }[] }>(`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND ? = ANY(pg_blocking_pids(pid)) AND query LIKE ?
    `, [bloqueador, sql]);
    pid = rows[0]?.pid;
    return pid;
  }, { timeout: 4_000, message: `PostgreSQL deve observar a espera pelo PID ${bloqueador}` }).toBeDefined();
  return pid!;
}

async function concorrer(primeira: () => Promise<unknown>, segunda: () => Promise<unknown>) {
  const barreira = await db.transaction();
  const operacoes: Promise<unknown>[] = [];
  try {
    // Segura o commit da primeira operação após suas gravações e antes da auditoria.
    await barreira.raw('LOCK TABLE auditorias IN SHARE MODE');
    const { rows: [{ pid }] } = await barreira.raw('SELECT pg_backend_pid() AS pid');
    const vencedora = Promise.allSettled([primeira()]);
    operacoes.push(vencedora);
    const primeiraPid = await esperarBloqueado(pid, 'insert into "auditorias"%');
    const concorrente = Promise.allSettled([segunda()]);
    operacoes.push(concorrente);
    await esperarBloqueado(primeiraPid);
    await barreira.commit();
    return [(await vencedora)[0], (await concorrente)[0]] as const;
  } finally {
    if (!barreira.isCompleted()) await barreira.rollback();
    await Promise.all(operacoes);
  }
}

describe.skipIf(!habilitado)('SCRUM-401 em PostgreSQL descartável', { timeout: 15_000 }, () => {
  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') {
      throw new Error('SCRUM-401 requer o banco descartável frotas_teste no loopback');
    }
    const { rows } = await db.raw('SELECT current_database() AS banco');
    expect(rows[0].banco).toBe('frotas_teste');
  });
  afterAll(() => db.destroy());

  it.each(['ADMINISTRATIVA', 'SVO'] as const)('%s inicia antes da manutenção e preserva a auditoria', async (tipo) => {
    const { autor, gestorManutencao, veiculo, dados, agendar, iniciar } = await recursos(tipo);
    const operacao = await agendar();
    const tabela = tipo === 'SVO' ? 'ordens_svo' : 'viagens_frota';
    const emCurso = tipo === 'SVO' ? 'EM_DESLOCAMENTO' : 'EM_ANDAMENTO';
    const [inicio, manutencao] = await concorrer(
      () => iniciar(operacao.id),
      () => manutencaoService.criar({ ...dados, status: 'EM_ANDAMENTO' }, gestorManutencao.id),
    );
    expect(inicio).toMatchObject({ status: 'fulfilled' });
    expect(manutencao).toMatchObject({ status: 'rejected', reason: { statusCode: 409 } });
    expect(await db(tabela).where({ id: operacao.id }).first()).toMatchObject({ status: emCurso, km_inicial: 1000 });
    expect(await db('veiculos').where({ id: veiculo.id }).first('status')).toEqual({ status: 'EM_USO' });
    expect(await db('manutencoes').where({ veiculo_id: veiculo.id })).toHaveLength(0);
    expect(await db('checkpoints_gps').where({ autor_id: autor.id }).pluck('etapa')).toEqual(['SAIDA']);
    expect(await db('auditorias').where({ usuario_id: autor.id }).pluck('acao')).toEqual([
      `INICIOU_VIAGEM tipo=${tipo} id=${operacao.id} km_inicial=1000`,
    ]);
    expect(await db('auditorias').where({ usuario_id: gestorManutencao.id })).toHaveLength(0);

    if (tipo === 'SVO') {
      const outra = await agendar();
      await viagemService.iniciarViagem(tipo, outra.id, 1000, autor);
      await viagemService.registrarChegadaLocalSvo(operacao.id, autor, marcoGps());
      await viagemService.finalizarViagem(tipo, operacao.id, 1010, autor, undefined, marcoGps());
      const deslocamento = await db('deslocamentos_svo').where({ veiculo_id: veiculo.id }).first();
      expect(deslocamento.status).toBe('EM_CURSO');
      expect(await db('deslocamentos_svo_ordens').where({ deslocamento_svo_id: deslocamento.id })
        .orderBy('ordem_svo_id').pluck('ordem_svo_id')).toEqual([operacao.id, outra.id]);
      expect(await db(tabela).where({ id: operacao.id }).first('status')).toEqual({ status: 'CONCLUIDA' });
      expect(await manutencaoService.criar({ ...dados, status: 'AGENDADA' }, gestorManutencao.id)).toMatchObject({ status: 'AGENDADA' });
      await expect(manutencaoService.criar({ ...dados, status: 'EM_ANDAMENTO' }, gestorManutencao.id)).rejects.toMatchObject({ statusCode: 409 });
    }
  });

  it.each(['ADMINISTRATIVA', 'SVO'] as const)('manutenção vence %s e o recurso volta a ficar elegível após conclusão', async (tipo) => {
    const { autor, gestorManutencao, veiculo, dados, agendar, iniciar } = await recursos(tipo);
    const operacao = await agendar();
    const tabela = tipo === 'SVO' ? 'ordens_svo' : 'viagens_frota';
    const agendada = await manutencaoService.criar(dados, gestorManutencao.id);
    const [manutencao, inicio] = await concorrer(
      () => manutencaoService.atualizarStatus(agendada.id, 'EM_ANDAMENTO', gestorManutencao.id),
      () => iniciar(operacao.id),
    );
    expect(manutencao).toMatchObject({ status: 'fulfilled', value: { status: 'EM_ANDAMENTO' } });
    expect(inicio).toMatchObject({ status: 'rejected', reason: { statusCode: 400, message: 'O veículo está em manutenção' } });
    expect(await db(tabela).where({ id: operacao.id }).first()).toEqual(operacao);
    expect(await db('manutencoes').where({ veiculo_id: veiculo.id }).pluck('status')).toEqual(['EM_ANDAMENTO']);
    expect(await db('veiculos').where({ id: veiculo.id }).first('status')).toEqual({ status: 'MANUTENCAO' });
    expect(await db('checkpoints_gps').where({ autor_id: autor.id })).toHaveLength(0);
    expect(await db('auditorias').where({ usuario_id: gestorManutencao.id }).orderBy('id').pluck('acao')).toEqual([
      `CRIOU_MANUTENCAO id=${agendada.id} veiculo=${veiculo.id} tipo=PREVENTIVA`,
      `ATUALIZOU_STATUS_MANUTENCAO id=${agendada.id} veiculo=${veiculo.id} de=AGENDADA para=EM_ANDAMENTO`,
    ]);
    if (tipo === 'SVO') expect(await db('deslocamentos_svo').where({ veiculo_id: veiculo.id })).toHaveLength(0);
    await manutencaoService.atualizarStatus(agendada.id, 'CONCLUIDA', gestorManutencao.id);
    expect(await db('veiculos').where({ id: veiculo.id }).first('status')).toEqual({ status: 'RESERVADO' });
    await expect(iniciar(operacao.id)).resolves.toMatchObject({ id: operacao.id });
  });

  it('relê a manutenção após uma transição concorrente e registra o estado anterior real', async () => {
    const { gestorManutencao, veiculo, dados } = await recursos();
    const criada = await manutencaoService.criar(dados, gestorManutencao.id);
    const [primeira, segunda] = await concorrer(
      () => manutencaoService.atualizar(criada.id, { status: 'EM_ANDAMENTO' }, gestorManutencao.id),
      () => manutencaoService.atualizarStatus(criada.id, 'CONCLUIDA', gestorManutencao.id),
    );
    expect(primeira).toMatchObject({ status: 'fulfilled', value: { status: 'EM_ANDAMENTO' } });
    expect(segunda).toMatchObject({ status: 'fulfilled', value: { status: 'CONCLUIDA' } });
    expect(await db('veiculos').where({ id: veiculo.id }).first('status')).toEqual({ status: 'DISPONIVEL' });
    expect(await db('auditorias').where({ usuario_id: gestorManutencao.id }).orderBy('id', 'desc').first('acao')).toEqual({
      acao: `ATUALIZOU_STATUS_MANUTENCAO id=${criada.id} veiculo=${veiculo.id} de=EM_ANDAMENTO para=CONCLUIDA`,
    });
  });

  it.each(['editar', 'mudar status'] as const)('retorna 404 ao tentar %s após exclusão concorrente', async (acao) => {
    const { gestorManutencao, veiculo, dados } = await recursos();
    const criada = await manutencaoService.criar(dados, gestorManutencao.id);
    const [exclusao, atualizacao] = await concorrer(
      () => manutencaoService.excluir(criada.id, gestorManutencao.id),
      () => acao === 'editar' ? manutencaoService.atualizar(criada.id, { descricao: 'Edição concorrente' }, gestorManutencao.id)
        : manutencaoService.atualizarStatus(criada.id, 'EM_ANDAMENTO', gestorManutencao.id),
    );
    expect(exclusao).toMatchObject({ status: 'fulfilled' });
    expect(atualizacao).toMatchObject({ status: 'rejected', reason: { statusCode: 404 } });
    expect(await db('manutencoes').where({ id: criada.id })).toHaveLength(0);
    expect(await db('auditorias').where({ usuario_id: gestorManutencao.id }).orderBy('id').pluck('acao')).toEqual([
      `CRIOU_MANUTENCAO id=${criada.id} veiculo=${veiculo.id} tipo=PREVENTIVA`,
      `EXCLUIU_MANUTENCAO id=${criada.id} veiculo=${veiculo.id}`,
    ]);
  });

  it('cancelar viagem agendada durante a ativação não sobrescreve o estado MANUTENCAO', async () => {
    const { gestorManutencao, veiculo, dados, agendar } = await recursos();
    const [gestor] = await db('usuarios').insert({ nome: 'QA SCRUM-401', email: `${chave()}@manutencao.testes.invalid`,
      senha: 'hash-local', tipo_usuario: 'GESTOR_FROTA', perfil: 'GESTOR_FROTA' }).returning('id');
    const viagem = await agendar();
    const [manutencao, cancelamento] = await concorrer(
      () => manutencaoService.criar({ ...dados, status: 'EM_ANDAMENTO' }, gestorManutencao.id),
      () => viagemService.cancelarViagem('ADMINISTRATIVA', viagem.id, { id: gestor.id, perfil: 'GESTOR_FROTA' }),
    );
    expect(manutencao).toMatchObject({ status: 'fulfilled', value: { status: 'EM_ANDAMENTO' } });
    expect(cancelamento).toMatchObject({ status: 'fulfilled', value: { status: 'CANCELADA' } });
    expect(await db('veiculos').where({ id: veiculo.id }).first('status')).toEqual({ status: 'MANUTENCAO' });
  });

  it('a manutenção ativa bloqueia a saída mesmo quando o status cadastral está desatualizado', async () => {
    const { autor, gestorManutencao, veiculo, dados, agendar, iniciar } = await recursos();
    const viagem = await agendar();
    await manutencaoService.criar({ ...dados, status: 'EM_ANDAMENTO' }, gestorManutencao.id);
    await db('veiculos').where({ id: veiculo.id }).update({ status: 'DISPONIVEL' });

    await expect(iniciar(viagem.id))
      .rejects.toMatchObject({ statusCode: 400, message: 'O veículo está em manutenção' });
    expect(await db('viagens_frota').where({ id: viagem.id }).first()).toEqual(viagem);
    expect(await db('auditorias').where({ usuario_id: autor.id, modulo: 'VIAGENS' })).toHaveLength(0);
  });

  it('inicia manutenção em outro veículo enquanto a primeira operação espera pelo seu veículo', async () => {
    const a = await recursos();
    const b = await recursos();
    const trava = await db.transaction();
    const operacoes: Promise<unknown>[] = [];
    try {
      await trava('veiculos').where({ id: a.veiculo.id }).forUpdate().first('id');
      const { rows: [{ pid }] } = await trava.raw('SELECT pg_backend_pid() AS pid');
      operacoes.push(Promise.allSettled([manutencaoService.criar({ ...a.dados, status: 'EM_ANDAMENTO' }, a.gestorManutencao.id)]));
      await esperarBloqueado(pid);
      let segunda: PromiseSettledResult<unknown> | undefined;
      operacoes.push(Promise.allSettled([manutencaoService.criar({ ...b.dados, status: 'EM_ANDAMENTO' }, b.gestorManutencao.id)])
        .then(([resultado]) => { segunda = resultado; }));
      await expect.poll(() => segunda, { timeout: 4_000 }).toMatchObject({ status: 'fulfilled' });
      expect(await db('manutencoes').where({ veiculo_id: a.veiculo.id })).toHaveLength(0);
    } finally {
      await trava.rollback();
      await Promise.all(operacoes);
    }
    const ids = [a.veiculo.id, b.veiculo.id];
    expect(await db('manutencoes').whereIn('veiculo_id', ids).pluck('status')).toEqual(['EM_ANDAMENTO', 'EM_ANDAMENTO']);
    expect(await db('veiculos').whereIn('id', ids).pluck('status')).toEqual(['MANUTENCAO', 'MANUTENCAO']);
  });
});
