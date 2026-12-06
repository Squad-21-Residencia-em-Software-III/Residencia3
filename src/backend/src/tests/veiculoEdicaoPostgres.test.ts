import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../config/database';
import { PERFIS } from '../constants/perfis';
import { veiculoService } from '../services/veiculoService';
import { viagemService } from '../services/viagemService';

const nonce = () => randomBytes(4).toString('hex');
const instante = (minutos: number) => new Date(Date.now() + minutos * 60_000);

function criarBarreira(totalParticipantes: number) {
  let aguardando = 0;
  let liberar!: () => void;
  const todosProntos = new Promise<void>((resolve) => {
    liberar = resolve;
  });

  return {
    async aguardarTodos(): Promise<void> {
      aguardando += 1;
      if (aguardando >= totalParticipantes) {
        liberar();
      }
      await Promise.race([
        todosProntos,
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('Timeout na barreira de concorrência')), 5000)
        ),
      ]);
    },
  };
}

interface CenarioPg {
  usuariosIds: number[];
  veiculoId: number;
  motoristaId: number;
  equipeId: number;
  solicitacaoId: number;
  ordemId: number;
  adminId: number;
  gestorSvoId: number;
  integranteId: number;
}

const cenariosCriados: CenarioPg[] = [];
const deslocamentosCriadosIds: number[] = [];
const viagensAdmCriadasIds: number[] = [];

async function limparSeguro(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch {
    // Ignora falhas de permissão de limpeza em tabelas restritas pela role de teste
  }
}

async function criarCenarioBase(opts?: {
  tipoFrota?: 'ADMINISTRATIVA' | 'SVO';
  capacidadeMaxima?: number;
  lotacaoCabine?: number | null;
}): Promise<CenarioPg> {
  const chave = nonce();
  const tipoFrota = opts?.tipoFrota ?? 'SVO';
  const capacidadeMaxima = opts?.capacidadeMaxima ?? 4;
  const lotacaoCabine =
    opts?.lotacaoCabine !== undefined ? opts.lotacaoCabine : tipoFrota === 'SVO' ? 3 : null;

  const [admin] = await db('usuarios')
    .insert({
      nome: `Admin PG ${chave}`,
      email: `admin.${chave}@testes.invalid`,
      senha: 'hash-de-teste',
      tipo_usuario: PERFIS.ADMINISTRADOR,
      perfil: PERFIS.ADMINISTRADOR,
    })
    .returning('*');

  const [gestorSvo] = await db('usuarios')
    .insert({
      nome: `Gestor SVO PG ${chave}`,
      email: `gestor.svo.${chave}@testes.invalid`,
      senha: 'hash-de-teste',
      tipo_usuario: PERFIS.GESTOR_SVO,
      perfil: PERFIS.GESTOR_SVO,
    })
    .returning('*');

  const unidade = await db('unidades').where({ nome: 'SVO' }).first('id');
  if (unidade) {
    await db('gestores_unidades')
      .insert({ unidade_id: unidade.id, usuario_id: gestorSvo.id })
      .onConflict(['unidade_id', 'usuario_id'])
      .ignore();
  }

  const [condutor] = await db('usuarios')
    .insert({
      nome: `Motorista SVO PG ${chave}`,
      email: `mot.svo.${chave}@testes.invalid`,
      senha: 'hash-de-teste',
      tipo_usuario: 'MOTORISTA',
      perfil: PERFIS.MOTORISTA_SVO,
    })
    .returning('*');

  const perfilIntegrante =
    (PERFIS as Record<string, string>).INTEGRANTE_SVO ?? 'INTEGRANTE_SVO';

  const [integrante] = await db('usuarios')
    .insert({
      nome: `Integrante SVO PG ${chave}`,
      email: `int.svo.${chave}@testes.invalid`,
      senha: 'hash-de-teste',
      tipo_usuario: perfilIntegrante,
      perfil: perfilIntegrante,
    })
    .returning('*');

  const [veiculo] = await db('veiculos')
    .insert({
      placa: `P${chave.slice(0, 6).toUpperCase()}`,
      modelo: 'Veículo PG',
      tipo_frota: tipoFrota,
      capacidade_maxima: capacidadeMaxima,
      lotacao_cabine: lotacaoCabine,
      km_atual: 500,
      status: 'DISPONIVEL',
    })
    .returning('*');

  const [motorista] = await db('motoristas')
    .insert({
      usuario_id: condutor.id,
      numero_cnh: chave.padEnd(11, '1').slice(0, 11),
      categoria_cnh: 'B',
      validade_cnh: '2099-12-31',
      tipo_motorista: 'SVO',
      status: 'DISPONIVEL',
    })
    .returning('*');

  const [equipe] = await db('equipes_svo')
    .insert({ nome_equipe: `Equipe PG ${chave}` })
    .returning('*');

  await db('escalas_svo').insert({
    equipe_id: equipe.id,
    data_inicio: instante(-1440),
    data_fim: instante(14400),
  });

  await db('equipes_svo_integrantes').insert({
    equipe_id: equipe.id,
    usuario_id: integrante.id,
    vinculado_em: new Date(),
  });

  const [solicitacao] = await db('solicitacoes_svo')
    .insert({
      registrante_id: gestorSvo.id,
      dados_solicitante: 'Solicitante PG',
      local_ocorrencia: 'Local PG',
      material_sensivel: false,
      status: 'CONFIRMADA',
      confirmado_por: gestorSvo.id,
      confirmado_em: new Date(),
    })
    .returning('*');

  const [ordem] = await db('ordens_svo')
    .insert({
      solicitacao_id: solicitacao.id,
      status: 'AGUARDANDO_ALOCACAO',
      capacidade_utilizada: 1,
    })
    .returning('*');

  const cenario: CenarioPg = {
    usuariosIds: [admin.id, gestorSvo.id, condutor.id, integrante.id],
    veiculoId: veiculo.id,
    motoristaId: motorista.id,
    equipeId: equipe.id,
    solicitacaoId: solicitacao.id,
    ordemId: ordem.id,
    adminId: admin.id,
    gestorSvoId: gestorSvo.id,
    integranteId: integrante.id,
  };
  cenariosCriados.push(cenario);
  return cenario;
}

describe('Concorrência de edição de veículo vs alocação SVO em PostgreSQL', () => {
  beforeAll(async () => {
    if (!process.env.POSTGRES_HOST || !process.env.POSTGRES_DB) {
      throw new Error('Variáveis POSTGRES_HOST e POSTGRES_DB são obrigatórias');
    }
    await db.raw('SELECT 1');
  });

  afterAll(async () => {
    if (viagensAdmCriadasIds.length > 0) {
      await limparSeguro(() => db('viagens_frota').whereIn('id', viagensAdmCriadasIds).del());
    }
    if (deslocamentosCriadosIds.length > 0) {
      await limparSeguro(() =>
        db('deslocamentos_svo_ordens')
          .whereIn('deslocamento_svo_id', deslocamentosCriadosIds)
          .del()
      );
      await limparSeguro(() => db('deslocamentos_svo').whereIn('id', deslocamentosCriadosIds).del());
    }
    for (const c of cenariosCriados) {
      await limparSeguro(() => db('ordens_svo_integrantes').where({ ordem_id: c.ordemId }).del());
      await limparSeguro(() => db('ordens_svo').where({ id: c.ordemId }).del());
      await limparSeguro(() => db('solicitacoes_svo').where({ id: c.solicitacaoId }).del());
      await limparSeguro(() =>
        db('equipes_svo_integrantes').where({ equipe_id: c.equipeId }).del()
      );
      await limparSeguro(() => db('escalas_svo').where({ equipe_id: c.equipeId }).del());
      await limparSeguro(() => db('equipes_svo').where({ id: c.equipeId }).del());
      await limparSeguro(() => db('motoristas').where({ id: c.motoristaId }).del());
      await limparSeguro(() => db('veiculos').where({ id: c.veiculoId }).del());
      await limparSeguro(() =>
        db('gestores_unidades').whereIn('usuario_id', c.usuariosIds).del()
      );
      await limparSeguro(() => db('auditorias').whereIn('usuario_id', c.usuariosIds).del());
      await limparSeguro(() => db('usuarios').whereIn('id', c.usuariosIds).del());
    }
    await db.destroy();
  });

  it('evita deadlock e mantém consistência quando alocação e redução de capacidade concorrem', async () => {
    const c = await criarCenarioBase();
    const inicio = instante(120).toISOString();
    const fim = instante(180).toISOString();
    const barreira = criarBarreira(2);

    const resultados = await Promise.allSettled([
      (async () => {
        await barreira.aguardarTodos();
        return veiculoService.atualizar(
          c.veiculoId,
          { capacidade_maxima: 1 },
          c.adminId,
          PERFIS.ADMINISTRADOR
        );
      })(),
      (async () => {
        await barreira.aguardarTodos();
        return viagemService.criar(
          {
            tipo_operacao: 'SVO',
            solicitacao_id: c.solicitacaoId,
            veiculo_id: c.veiculoId,
            motorista_id: c.motoristaId,
            equipe_id: c.equipeId,
            integrantes_ids: [c.integranteId],
            inicio_previsto: inicio,
            fim_previsto: fim,
            capacidade_utilizada: 2,
          },
          { id: c.gestorSvoId, perfil: PERFIS.GESTOR_SVO }
        );
      })(),
    ]);

    const rejeicoes = resultados.filter((r) => r.status === 'rejected');
    expect(rejeicoes).toHaveLength(1);
    for (const r of rejeicoes) {
      const erro = r.reason as { code?: string; statusCode?: number; message?: string };
      expect(erro?.code).not.toBe('40P01');
      expect(erro?.statusCode).toBe(409);
      expect(erro?.message).toBeTruthy();
    }

    const veiculoFinal = await db('veiculos').where({ id: c.veiculoId }).first();
    const ordemFinal = await db('ordens_svo').where({ id: c.ordemId }).first();
    if (ordemFinal?.status === 'ALOCADA') {
      expect(Number(veiculoFinal.capacidade_maxima)).toBeGreaterThanOrEqual(
        Number(ordemFinal.capacidade_utilizada)
      );
      expect(Number(ordemFinal.veiculo_id)).toBe(c.veiculoId);
      const integrantes = await db('ordens_svo_integrantes').where({ ordem_id: c.ordemId });
      expect(integrantes.length).toBeGreaterThanOrEqual(1);
    } else {
      expect(Number(veiculoFinal.capacidade_maxima)).toBe(1);
      expect(ordemFinal?.status).toBe('AGUARDANDO_ALOCACAO');
      expect(ordemFinal?.veiculo_id ?? null).toBeNull();
    }

    const auditorias = await db('auditorias').where({ usuario_id: c.adminId });
    expect(auditorias.length).toBeGreaterThanOrEqual(1);
  });

  it('exercita edição antes da alocação e alocação antes da edição com bloqueio previsível', async () => {
    const c1 = await criarCenarioBase();
    await veiculoService.atualizar(
      c1.veiculoId,
      { capacidade_maxima: 1 },
      c1.adminId,
      PERFIS.ADMINISTRADOR
    );
    await expect(
      viagemService.criar(
        {
          tipo_operacao: 'SVO',
          solicitacao_id: c1.solicitacaoId,
          veiculo_id: c1.veiculoId,
          motorista_id: c1.motoristaId,
          equipe_id: c1.equipeId,
          integrantes_ids: [c1.integranteId],
          inicio_previsto: instante(120).toISOString(),
          fim_previsto: instante(180).toISOString(),
          capacidade_utilizada: 2,
        },
        { id: c1.gestorSvoId, perfil: PERFIS.GESTOR_SVO }
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    const c2 = await criarCenarioBase();
    await viagemService.criar(
      {
        tipo_operacao: 'SVO',
        solicitacao_id: c2.solicitacaoId,
        veiculo_id: c2.veiculoId,
        motorista_id: c2.motoristaId,
        equipe_id: c2.equipeId,
        integrantes_ids: [c2.integranteId],
        inicio_previsto: instante(120).toISOString(),
        fim_previsto: instante(180).toISOString(),
        capacidade_utilizada: 2,
      },
      { id: c2.gestorSvoId, perfil: PERFIS.GESTOR_SVO }
    );
    await expect(
      veiculoService.atualizar(
        c2.veiculoId,
        { capacidade_maxima: 1 },
        c2.adminId,
        PERFIS.ADMINISTRADOR
      )
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('permite edição compatível e alocação concorrentes sem conflito', async () => {
    const c = await criarCenarioBase();
    const inicio = instante(120).toISOString();
    const fim = instante(180).toISOString();
    const barreira = criarBarreira(2);

    const [resEdicao, resAlocacao] = await Promise.all([
      (async () => {
        await barreira.aguardarTodos();
        return veiculoService.atualizar(
          c.veiculoId,
          { capacidade_maxima: 3 },
          c.adminId,
          PERFIS.ADMINISTRADOR
        );
      })(),
      (async () => {
        await barreira.aguardarTodos();
        return viagemService.criar(
          {
            tipo_operacao: 'SVO',
            solicitacao_id: c.solicitacaoId,
            veiculo_id: c.veiculoId,
            motorista_id: c.motoristaId,
            equipe_id: c.equipeId,
            integrantes_ids: [c.integranteId],
            inicio_previsto: inicio,
            fim_previsto: fim,
            capacidade_utilizada: 2,
          },
          { id: c.gestorSvoId, perfil: PERFIS.GESTOR_SVO }
        );
      })(),
    ]);

    expect(resEdicao.capacidade_maxima).toBe(3);
    expect(['ALOCADA', 'AGENDADA']).toContain(resAlocacao.status);
    const ordemAtualizada = await db('ordens_svo').where({ id: c.ordemId }).first();
    expect(ordemAtualizada?.status).toBe('ALOCADA');
    expect(Number(ordemAtualizada?.veiculo_id)).toBe(c.veiculoId);
  });

  it('mantém bloqueio com ordem concluída em deslocamento SVO EM_CURSO e libera após encerramento', async () => {
    const c = await criarCenarioBase({ capacidadeMaxima: 4, lotacaoCabine: 2 });

    await db('ordens_svo')
      .where({ id: c.ordemId })
      .update({
        veiculo_id: c.veiculoId,
        motorista_id: c.motoristaId,
        status: 'CONCLUIDA',
        capacidade_utilizada: 2,
      });

    await db('ordens_svo_integrantes').insert({
      ordem_id: c.ordemId,
      equipe_id: c.equipeId,
      usuario_id: c.integranteId,
      designado_por: c.gestorSvoId,
      revogado_em: null,
      revogado_por: null,
    });

    const dataSaida = instante(-30);
    const [deslocamento] = await db('deslocamentos_svo')
      .insert({
        veiculo_id: c.veiculoId,
        motorista_id: c.motoristaId,
        status: 'EM_CURSO',
        data_hora_saida: dataSaida,
        iniciado_por: c.gestorSvoId,
        km_inicial: 500,
        data_hora_conclusao: null,
        finalizado_por: null,
        km_final: null,
      })
      .returning('*');
    deslocamentosCriadosIds.push(deslocamento.id);

    await db('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: deslocamento.id,
      ordem_svo_id: c.ordemId,
      vinculado_por: c.gestorSvoId,
    });

    await expect(
      veiculoService.atualizar(
        c.veiculoId,
        { tipo_frota: 'ADMINISTRATIVA' },
        c.adminId,
        PERFIS.ADMINISTRADOR
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    await db('deslocamentos_svo')
      .where({ id: deslocamento.id })
      .update({
        status: 'CONCLUIDO',
        data_hora_conclusao: new Date(),
        finalizado_por: c.gestorSvoId,
        km_final: 520,
      });

    await db('ordens_svo_integrantes')
      .where({ ordem_id: c.ordemId, usuario_id: c.integranteId })
      .update({
        revogado_em: new Date(Date.now() + 1000),
        revogado_por: c.gestorSvoId,
      });

    const convertido = await veiculoService.atualizar(
      c.veiculoId,
      { tipo_frota: 'ADMINISTRATIVA' },
      c.adminId,
      PERFIS.ADMINISTRADOR
    );
    expect(convertido.tipo_frota).toBe('ADMINISTRATIVA');
  });

  it('bloqueia redução de capacidade ADM com viagem ativa/agendada e permite aumento ou edição não estrutural', async () => {
    const c = await criarCenarioBase({
      tipoFrota: 'ADMINISTRATIVA',
      capacidadeMaxima: 5,
      lotacaoCabine: null,
    });

    const [viagem] = await db('viagens_frota')
      .insert({
        veiculo_id: c.veiculoId,
        motorista_id: c.motoristaId,
        status: 'AGENDADA',
        inicio_previsto: instante(60),
        fim_previsto: instante(120),
      })
      .returning('*');
    viagensAdmCriadasIds.push(viagem.id);

    await expect(
      veiculoService.atualizar(
        c.veiculoId,
        { capacidade_maxima: 4 },
        c.adminId,
        PERFIS.ADMINISTRADOR
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    const aumentado = await veiculoService.atualizar(
      c.veiculoId,
      { capacidade_maxima: 6 },
      c.adminId,
      PERFIS.ADMINISTRADOR
    );
    expect(aumentado.capacidade_maxima).toBe(6);

    const kmAtualizado = await veiculoService.atualizar(
      c.veiculoId,
      { km_atual: 650 },
      c.adminId,
      PERFIS.ADMINISTRADOR
    );
    expect(kmAtualizado.km_atual).toBe(650);
  });

  it('protege veículo por deslocamento PLANEJADO sem contar deslocamento histórico encerrado e libera após cancelamento', async () => {
    const c = await criarCenarioBase({ capacidadeMaxima: 4, lotacaoCabine: 2 });

    await db('ordens_svo')
      .where({ id: c.ordemId })
      .update({
        veiculo_id: null,
        motorista_id: c.motoristaId,
        status: 'CANCELADA',
        capacidade_utilizada: 2,
      });

    const [ordemHistorica] = await db('ordens_svo')
      .insert({
        solicitacao_id: c.solicitacaoId,
        veiculo_id: c.veiculoId,
        motorista_id: c.motoristaId,
        status: 'CONCLUIDA',
        capacidade_utilizada: 2,
      })
      .returning('*');

    await db('ordens_svo_integrantes').insert({
      ordem_id: c.ordemId,
      equipe_id: c.equipeId,
      usuario_id: c.integranteId,
      designado_por: c.gestorSvoId,
      revogado_em: null,
      revogado_por: null,
    });

    const saidaPassada = instante(-120);
    const conclusaoPassada = instante(-60);
    const [historicoConcluido] = await db('deslocamentos_svo')
      .insert({
        veiculo_id: c.veiculoId,
        motorista_id: c.motoristaId,
        status: 'CONCLUIDO',
        data_hora_saida: saidaPassada,
        iniciado_por: c.gestorSvoId,
        km_inicial: 400,
        data_hora_conclusao: conclusaoPassada,
        finalizado_por: c.gestorSvoId,
        km_final: 420,
      })
      .returning('*');
    const [planejado] = await db('deslocamentos_svo')
      .insert({
        veiculo_id: c.veiculoId,
        motorista_id: c.motoristaId,
        status: 'PLANEJADO',
        data_hora_saida: null,
        iniciado_por: null,
        km_inicial: null,
        data_hora_conclusao: null,
        finalizado_por: null,
        km_final: null,
      })
      .returning('*');
    deslocamentosCriadosIds.push(historicoConcluido.id, planejado.id);

    await db('deslocamentos_svo_ordens').insert([
      {
        deslocamento_svo_id: historicoConcluido.id,
        ordem_svo_id: ordemHistorica.id,
        vinculado_por: c.gestorSvoId,
      },
      {
        deslocamento_svo_id: planejado.id,
        ordem_svo_id: c.ordemId,
        vinculado_por: c.gestorSvoId,
      },
    ]);

    try {
      await expect(
        veiculoService.atualizar(
          c.veiculoId,
          { tipo_frota: 'ADMINISTRATIVA' },
          c.adminId,
          PERFIS.ADMINISTRADOR
        )
      ).rejects.toMatchObject({ statusCode: 409 });

      await expect(
        veiculoService.atualizar(
          c.veiculoId,
          { capacidade_maxima: 1 },
          c.adminId,
          PERFIS.ADMINISTRADOR
        )
      ).rejects.toMatchObject({ statusCode: 409 });

      const ajustadoExato = await veiculoService.atualizar(
        c.veiculoId,
        { capacidade_maxima: 2 },
        c.adminId,
        PERFIS.ADMINISTRADOR
      );
      expect(ajustadoExato.capacidade_maxima).toBe(2);

      await db('deslocamentos_svo')
        .where({ id: planejado.id })
        .update({ status: 'CANCELADO' });

      const convertido = await veiculoService.atualizar(
        c.veiculoId,
        { tipo_frota: 'ADMINISTRATIVA' },
        c.adminId,
        PERFIS.ADMINISTRADOR
      );
      expect(convertido.tipo_frota).toBe('ADMINISTRATIVA');
    } finally {
      await limparSeguro(() =>
        db('deslocamentos_svo_ordens').where({ ordem_svo_id: ordemHistorica.id }).del()
      );
      await limparSeguro(() => db('ordens_svo').where({ id: ordemHistorica.id }).del());
    }
  });
});