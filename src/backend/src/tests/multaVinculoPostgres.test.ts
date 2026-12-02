import { randomInt } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, tipoUsuarioDoPerfil } from '../constants/perfis';
import { multaService } from '../services/multaService';
import knexConfig = require('../../knexfile');

const { criarConfigKnex } = knexConfig as Knex.Config & {
  criarConfigKnex: (origem: NodeJS.ProcessEnv) => Knex.Config;
};

const gestor = PERFIS.GESTOR_FROTA;
const admin = PERFIS.ADMINISTRADOR;
const instante = '2026-11-20T10:00:00.123456Z';
const inicio = '2026-11-20T09:00:00Z';

describe.skipIf(process.env.MULTAS_VINCULOS_POSTGRES_TESTS !== '1')('Decisão de vínculo em PostgreSQL', () => {
  let autor: number;
  let administrador: number;
  let token: string;
  let motorista: number;
  let motorista2: number;
  let motoristaSvo: number;
  let veiculo: number;
  let veiculoSvo: number;
  let viagem: number;
  let proprietario: ReturnType<typeof knex>;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_pr263') {
      throw new Error('Use o PostgreSQL descartável de composição em 127.0.0.1/frotas_pr263');
    }
    const { rows: [conexao] } = await db.raw('SELECT current_user');
    if (conexao.current_user !== process.env.POSTGRES_APP_USER) {
      throw new Error(`Os testes de aplicação devem usar DB_ROLE=app; current_user=${conexao.current_user}`);
    }
    proprietario = knex(criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
    const pref = String(randomInt(100000, 999999));
    const usuarios = await db('usuarios').insert([gestor, admin].map((perfil) => ({
      nome: 'Usuário sintético', perfil, tipo_usuario: tipoUsuarioDoPerfil(perfil),
      email: `multa-312-${pref}-${perfil}@testes.invalid`, senha: 'hash-sintetico',
    }))).returning(['id', 'versao_sessao']);
    autor = usuarios[0].id;
    administrador = usuarios[1].id;
    token = jwt.sign({
      typ: 'access', perfil: gestor, sv: usuarios[0].versao_sessao,
      sessao_exp: Math.floor(Date.now() / 1000) + 3600,
    }, env.jwtSecret, {
      issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(autor), expiresIn: 1800,
    });
    const placa = Array.from({ length: 3 }, () => String.fromCharCode(65 + randomInt(26))).join('');
    const veiculos = await db('veiculos').insert(['ADMINISTRATIVA', 'SVO'].map((tipo_frota, i) => ({
      tipo_frota, placa: `${placa}7B9${i}`, modelo: 'Sintético', capacidade_maxima: 4,
    }))).returning('id');
    [veiculo, veiculoSvo] = veiculos.map(({ id }) => id);
    const condutores = await db('motoristas').insert(['FROTA', 'FROTA', 'SVO'].map((tipo_motorista) => ({
      tipo_motorista, numero_cnh: String(randomInt(10 ** 10, 10 ** 11)),
      categoria_cnh: 'B', validade_cnh: '2030-12-31',
    }))).returning('id');
    [motorista, motorista2, motoristaSvo] = condutores.map(({ id }) => id);
  });

  afterAll(async () => {
    await db.destroy();
    await proprietario?.destroy();
  });

  function dados() {
    return { veiculo_id: veiculo, data_infracao: instante, valor: 120.11, pontos: 0 };
  }

  function decisao() {
    return { motorista_id: motorista, versao_vinculo: 1, origem_evidencia: 'VIAGEM_ADMINISTRATIVA' as const, evidencia_id: viagem };
  }

  async function candidato(data_infracao = instante) {
    return multaService.sugerirMotoristas({ veiculo_id: veiculo, data_infracao }, autor, gestor);
  }

  it('distingue ausência, planejamento, janela inclusiva, incompleta e candidatos múltiplos', async () => {
    await db('viagens_frota').insert({
      veiculo_id: veiculo, motorista_id: motorista, inicio_previsto: inicio, fim_previsto: '2026-11-20T11:00:00Z',
    });
    expect((await candidato()).avisos.map((a) => a.codigo)).toEqual(['NENHUM_CANDIDATO', 'SOMENTE_PLANEJAMENTO']);

    const [realizada] = await db('viagens_frota').insert({
      veiculo_id: veiculo, motorista_id: motorista, status: 'CANCELADA',
      data_hora_efetiva_saida: inicio, data_hora_efetiva_chegada: instante,
    }).returning('id');
    viagem = realizada.id;
    expect((await candidato('2026-11-20T06:00')).candidatos[0]).toMatchObject({
      motorista_id: motorista, no_limite_da_janela: true,
    });

    const sugestaoExata = (await candidato()).candidatos[0];
    expect(sugestaoExata.no_limite_da_janela).toBe(true);
    expect(sugestaoExata.evidencias[0].janela.fim).toBe(instante);
    const depois = await candidato('2026-11-20T10:00:00.123457Z');
    expect(depois.candidatos).toHaveLength(0);

    await db('viagens_frota').insert({
      veiculo_id: veiculo, motorista_id: motorista2, data_hora_efetiva_saida: inicio,
    });
    expect((await candidato()).avisos.map((a) => a.codigo)).toEqual(
      ['MULTIPLOS_CANDIDATOS', 'JANELA_INCOMPLETA', 'SOMENTE_PLANEJAMENTO'],
    );
  });

  it('usa o deslocamento físico SVO e barra consulta pelo Gestor de Frota', async () => {
    const [deslocamento] = await db('deslocamentos_svo').insert({
      veiculo_id: veiculoSvo, motorista_id: motoristaSvo, iniciado_por: administrador, finalizado_por: administrador,
      km_inicial: 2, km_final: 3, status: 'CONCLUIDO', data_hora_saida: inicio, data_hora_conclusao: '2026-11-20T11:00:00Z',
    }).returning('id');
    const consulta = { veiculo_id: veiculoSvo, data_infracao: instante };
    await expect(multaService.sugerirMotoristas(consulta, autor, gestor)).rejects.toMatchObject({ statusCode: 403 });
    const resposta = await multaService.sugerirMotoristas(consulta, administrador, admin);
    const evidencias = resposta.candidatos[0].evidencias;
    expect(evidencias).toHaveLength(1);
    expect(evidencias[0]).toMatchObject({
      origem: 'DESLOCAMENTO_SVO', registro_id: deslocamento.id, confianca: 'JANELA_COMPLETA',
      no_limite_da_janela: false, justificativa: expect.stringContaining('20/11/2026'),
    });
    expect(Date.parse(evidencias[0].janela.inicio)).toBe(Date.parse(inicio));
    expect(Date.parse(evidencias[0].janela.fim!)).toBe(Date.parse('2026-11-20T11:00:00Z'));
  });

  it('audita decisões SEM_VINCULO e rejeita versão ou vínculo direto sem histórico', async () => {
    const criada = await multaService.criar({
      ...dados(), motorista_id: null,
      vinculo: { origem_evidencia: 'MANUAL', motivo: 'Cadastro explícito sem condutor identificado' },
    }, autor, gestor);
    expect(criada.versao_vinculo).toBe(2);
    const manterSemVinculo = (versao_vinculo: number) => multaService.decidirVinculo(criada.id, {
      motorista_id: null, versao_vinculo, origem_evidencia: 'MANUAL', motivo: 'Conferência sem condutor identificado',
    }, autor, gestor);

    expect((await manterSemVinculo(2)).versao_vinculo).toBe(3);
    expect(await multaService.listarHistoricoVinculo(criada.id, autor, gestor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ tipo_decisao: 'SEM_VINCULO', motorista_anterior_id: null, motorista_novo_id: null, versao_nova: 2 }),
      expect.objectContaining({ tipo_decisao: 'SEM_VINCULO', motorista_anterior_id: null, motorista_novo_id: null, versao_nova: 3 }),
    ]));

    await expect(db('multas').where({ id: criada.id }).update({ versao_vinculo: 4 }))
      .rejects.toMatchObject({ code: '23514' });
    await expect(db.transaction((trx) => trx('multas').insert({
      ...dados(), motorista_id: motorista, precisao_data_infracao: 'INSTANTE',
    }))).rejects.toMatchObject({ code: '23514' });
  });

  it('serializa decisões HTTP, protege contexto e envia 409 na versão obsoleta', async () => {
    const criada = await multaService.criar(dados(), autor, gestor);
    expect(criada.data_infracao).toBe(instante);
    expect(criada.precisao_data_infracao).toBe('INSTANTE');
    await expect(db('multas').where({ id: criada.id }).update({ motorista_id: motorista, versao_vinculo: 2 }))
      .rejects.toMatchObject({ code: '23514' });
    expect(await db('multas').where({ id: criada.id }).first('motorista_id', 'versao_vinculo'))
      .toMatchObject({ motorista_id: null, versao_vinculo: 1 });
    const decidir = () => request(app).put(`/api/multas/${criada.id}/vinculo-motorista`)
      .set('Authorization', `Bearer ${token}`).send(decisao());
    const respostas = await Promise.all([decidir(), decidir()]);
    expect(respostas.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(respostas.find((r) => r.status === 409)?.body.codigo).toBe('VINCULO_DESATUALIZADO');

    await expect(multaService.atualizar(criada.id, { data_infracao: '2026-11-20T17:00Z' }, autor, gestor))
      .rejects.toMatchObject({ codigo: 'CONTEXTO_VINCULO_PROTEGIDO' });
    await expect(multaService.excluir(criada.id, autor, gestor))
      .rejects.toMatchObject({ codigo: 'MULTA_COM_HISTORICO' });
    const [historico] = await multaService.listarHistoricoVinculo(criada.id, autor, gestor);
    expect(historico).toMatchObject({ veiculo_id: veiculo, motorista_novo_id: motorista, versao_nova: 2, evidencia_id: viagem, precisao_data_infracao: 'INSTANTE' });
    expect(historico.instante_infracao).toBe('2026-11-20T10:00:00.123456Z');
    for (const campo of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      const { rows: [item] } = await db.raw("SELECT has_table_privilege('multas_vinculos_historico', ?) AS pode", [campo]);
      expect(item.pode).toBe(false);
    }
    await expect(proprietario('multas_vinculos_historico').where({ multa_id: criada.id }).update({ motivo: 'edição' }))
      .rejects.toMatchObject({ code: '55000' });
    await expect(proprietario('multas_vinculos_historico').where({ multa_id: criada.id }).delete())
      .rejects.toMatchObject({ code: '55000' });
  });

  it('incrementa apenas em alteração real de veículo, data ou precisão sem histórico', async () => {
    const [outroVeiculo] = await db('veiculos').insert({
      tipo_frota: 'ADMINISTRATIVA', placa: `T${randomInt(10, 99)}A${randomInt(100, 999)}`,
      modelo: 'Sintético', capacidade_maxima: 4,
    }).returning('id');
    const multa = await multaService.criar({ ...dados(), data_infracao: '2026-11-20' }, autor, gestor);
    expect((await multaService.atualizar(multa.id, { descricao: 'Edição comum' }, autor, gestor)).versao_vinculo).toBe(1);
    expect((await multaService.atualizar(multa.id, { veiculo_id: outroVeiculo.id }, autor, gestor)).versao_vinculo).toBe(2);
    expect((await multaService.atualizar(multa.id, { data_infracao: '2026-11-21' }, autor, gestor)).versao_vinculo).toBe(3);
    const alterada = await multaService.atualizar(multa.id, { data_infracao: '2026-11-21T00:00' }, autor, gestor);
    expect(alterada).toMatchObject({ versao_vinculo: 4, precisao_data_infracao: 'INSTANTE' });
    expect(await multaService.listarHistoricoVinculo(multa.id, autor, gestor)).toEqual([]);
    await expect(db('multas').where({ id: multa.id }).update({ versao_vinculo: 5 })).rejects.toMatchObject({ code: '23514' });
    await multaService.decidirVinculo(multa.id, {
      motorista_id: null, versao_vinculo: 4, origem_evidencia: 'MANUAL', motivo: 'Conferência sem motorista',
    }, autor, gestor);
    await expect(multaService.atualizar(multa.id, { data_infracao: '2026-11-22' }, autor, gestor))
      .rejects.toMatchObject({ codigo: 'CONTEXTO_VINCULO_PROTEGIDO' });
  });

  it.each(['contexto', 'decisão'] as const)('serializa concorrência iniciada por %s', async (primeiro) => {
    const multa = await multaService.criar(dados(), autor, gestor);
    const trava = await proprietario.transaction();
    await trava('multas').where({ id: multa.id }).forUpdate().first();
    const contexto = () => multaService.atualizar(multa.id, { data_infracao: '2026-11-20T17:00Z' }, autor, gestor);
    const decisaoManual = () => multaService.decidirVinculo(multa.id, {
      motorista_id: motorista, versao_vinculo: 1, origem_evidencia: 'MANUAL', motivo: 'Decisão concorrente',
    }, autor, gestor);
    const aguardarBloqueados = async (esperados: number) => {
      for (let tentativa = 0; tentativa < 100; tentativa++) {
        const { rows: [estado] } = await proprietario.raw(`SELECT count(*)::int AS total FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%multas%'`);
        if (estado.total >= esperados) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('As transações não aguardaram o bloqueio da multa');
    };
    const a = primeiro === 'contexto' ? contexto() : decisaoManual();
    await aguardarBloqueados(1);
    const b = primeiro === 'contexto' ? decisaoManual() : contexto();
    const resultados = Promise.allSettled([a, b]);
    await aguardarBloqueados(2);
    await trava.commit();
    const [vencedor, perdedor] = await resultados;
    expect(vencedor.status).toBe('fulfilled');
    expect(perdedor).toMatchObject({ status: 'rejected', reason: {
      codigo: primeiro === 'contexto' ? 'VINCULO_DESATUALIZADO' : 'CONTEXTO_VINCULO_PROTEGIDO',
    } });
  });

  it('resolve a corrida entre edição de contexto e decisão sem gravar evidência divergente', async () => {
    const criada = await multaService.criar(dados(), autor, gestor);
    const resultados = await Promise.allSettled([
      multaService.atualizar(criada.id, { data_infracao: '2026-11-20T17:00Z' }, autor, gestor),
      multaService.decidirVinculo(criada.id, decisao(), autor, gestor),
    ]);
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const decidido = resultados[1].status === 'fulfilled';
    expect(resultados[decidido ? 0 : 1]).toMatchObject({
      status: 'rejected', reason: { codigo: decidido ? 'CONTEXTO_VINCULO_PROTEGIDO' : 'VINCULO_DESATUALIZADO' },
    });
    expect(await multaService.listarHistoricoVinculo(criada.id, autor, gestor)).toHaveLength(decidido ? 1 : 0);
    if (!decidido) {
      await expect(multaService.decidirVinculo(criada.id, { ...decisao(), versao_vinculo: 2 }, autor, gestor))
        .rejects.toMatchObject({ codigo: 'EVIDENCIA_NAO_CONFIRMA' });
    }
  });

  it('reverte vínculo e histórico se a auditoria geral falhar', async () => {
    const criada = await multaService.criar(dados(), autor, gestor);
    await proprietario.raw(`
      ALTER TABLE auditorias ADD CONSTRAINT chk_teste_312_auditoria
      CHECK (acao NOT LIKE '%: decisão de vínculo (%)') NOT VALID
    `);
    try {
      await expect(multaService.decidirVinculo(criada.id, decisao(), autor, gestor))
        .rejects.toMatchObject({ code: '23514' });
      expect(await db('multas').where({ id: criada.id }).first()).toMatchObject({
        motorista_id: null, versao_vinculo: 1,
      });
      expect(await multaService.listarHistoricoVinculo(criada.id, autor, gestor)).toEqual([]);
    } finally {
      await proprietario.raw('ALTER TABLE auditorias DROP CONSTRAINT chk_teste_312_auditoria');
    }
  });

  it('recusa motorista SVO em decisão manual e revalida autor sob lock', async () => {
    const criada = await multaService.criar(dados(), autor, gestor);
    await expect(multaService.decidirVinculo(criada.id, {
      motorista_id: motoristaSvo, versao_vinculo: 1, origem_evidencia: 'MANUAL', motivo: 'Sintético',
    }, autor, gestor)).rejects.toMatchObject({ codigo: 'ESCOPO_MOTORISTA_NAO_AUTORIZADO' });

    const trx = await proprietario.transaction();
    await trx('usuarios').where({ id: autor }).update({ ativo: false });
    const resultado = expect(multaService.decidirVinculo(criada.id, decisao(), autor, gestor))
      .rejects.toMatchObject({ statusCode: 403 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await trx.commit();
    await resultado;
    await proprietario('usuarios').where({ id: autor }).update({ ativo: true });
    expect(await multaService.listarHistoricoVinculo(criada.id, autor, gestor)).toEqual([]);
  });

  it('distingue data sem horário, meia-noite explícita e precisão legada desconhecida', async () => {
    const data = await multaService.criar({ ...dados(), data_infracao: '2026-11-20' }, autor, gestor);
    expect(data.precisao_data_infracao).toBe('DATA');
    const consultaData = await multaService.sugerirMotoristas(
      { veiculo_id: veiculo, data_infracao: '2026-11-20' }, autor, gestor
    );
    expect(consultaData.candidatos).toEqual([]);
    expect(consultaData.avisos[0]?.codigo).toBe('HORARIO_INSUFICIENTE');

    const meiaNoite = await multaService.criar({ ...dados(), data_infracao: '2026-11-20T00:00:00-03:00' }, autor, gestor);
    expect(meiaNoite.precisao_data_infracao).toBe('INSTANTE');

    const [legada] = await db('multas').insert({
      veiculo_id: veiculo, data_infracao: instante, valor: 120.11, pontos: 0, motorista_id: null,
    }).returning('id');
    expect(await db('multas').where({ id: legada.id }).first('precisao_data_infracao'))
      .toMatchObject({ precisao_data_infracao: 'LEGADO_DESCONHECIDO' });
  });

  it('preserva DATA e LEGADO_DESCONHECIDO ao editar somente campos comuns', async () => {
    const soData = await multaService.criar({ ...dados(), data_infracao: '2026-11-20' }, autor, gestor);
    await multaService.atualizar(soData.id, {
      data_infracao: String(soData.data_infracao), valor: 121.22,
    }, autor, gestor);
    expect((await db('multas').where({ id: soData.id }).first('precisao_data_infracao'))
      .precisao_data_infracao).toBe('DATA');

    const [legada] = await db('multas').insert({
      veiculo_id: veiculo, data_infracao: instante, valor: 120.11, pontos: 0, motorista_id: null,
    }).returning('id');
    await multaService.atualizar(legada.id, { data_infracao: instante, descricao: 'Ajuste de descrição' }, autor, gestor);
    expect((await db('multas').where({ id: legada.id }).first('precisao_data_infracao'))
      .precisao_data_infracao).toBe('LEGADO_DESCONHECIDO');
  });
});
