import { randomBytes, randomInt } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { hojeCivil } from '../constants/cnh';
import { PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import { usuarioModel } from '../models/usuarioModel';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

// SCRUM-400: validação funcional em PostgreSQL descartável da consulta SQL real do dashboard,
// integração com exclusão lógica (SCRUM-317), arquivamento definitivo (SCRUM-408),
// aprovadas aguardando agendamento (SCRUM-318), alertas CNH (SCRUM-403) e deslocamentos SVO.
const habilitado = process.env.DASHBOARD_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');

const assinar = (id: number, perfil: Perfil, versaoSessao = 1) =>
  jwt.sign(
    { typ: 'access', perfil, sv: versaoSessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600 },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: 'fsph-frotas-api',
      audience: 'fsph-frotas-web',
      subject: String(id),
      expiresIn: 1800,
    },
  );

function somarDias(dia: string, dias: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!habilitado)('SCRUM-400 — Dashboard em PostgreSQL descartável (HTTP + SQL)', { timeout: 60000 }, () => {
  usarBancoComExclusividade();

  let adminDb: Knex;
  const hoje = hojeCivil(new Date());

  const idsUsuarios: number[] = [];
  const idsVeiculos: number[] = [];
  const idsMotoristas: number[] = [];
  const idsSolicitacoesAdm: number[] = [];
  const idsViagensAdm: number[] = [];
  const idsSolicitacoesSvo: number[] = [];
  const idsOrdensSvo: number[] = [];
  const idsDeslocamentosSvo: number[] = [];

  let tokenAdmin = '';
  let tokenGestorFrota = '';
  let tokenGestorSvoAssociado = '';
  let tokenGestorSvoSemUnidade = '';
  let tokenSolicitante = '';

  let adminIdPrincipal = 0;

  let baselineAdmin: Record<string, any>;
  let baselineGf: Record<string, any>;
  let baselineSvo: Record<string, any>;

  const criarUsuario = async (
    perfil: Perfil,
    opcoes: { ativo?: boolean; removidoEm?: Date | null } = {},
  ) => {
    const email = `scrum400-${nonce()}@exemplo.invalid`;
    const [u] = await adminDb('usuarios')
      .insert({
        nome: `Sintético 400 ${nonce()}`,
        email,
        senha: 'hash-sintetico-teste',
        perfil,
        tipo_usuario: tipoUsuarioDoPerfil(perfil),
        ativo: opcoes.ativo ?? true,
        removido_em: opcoes.removidoEm ?? null,
      })
      .returning(['id', 'versao_sessao']);
    idsUsuarios.push(u.id);
    return { id: u.id as number, email, token: `Bearer ${assinar(u.id, perfil, u.versao_sessao)}` };
  };

  const criarMotorista = async (
    tipo: 'FROTA' | 'SVO',
    validade: string,
    opcoes: { ativo?: boolean; arquivado?: boolean; arquivadoPor?: number } = {},
  ) => {
    const perfil = tipo === 'SVO' ? PERFIS.MOTORISTA_SVO : PERFIS.MOTORISTA_FROTA;
    const usuario = await criarUsuario(perfil, { ativo: opcoes.ativo ?? true });
    const [m] = await adminDb('motoristas')
      .insert({
        usuario_id: usuario.id,
        numero_cnh: `0${randomInt(1_000_000_000, 9_999_999_999)}`,
        categoria_cnh: 'B',
        validade_cnh: validade,
        tipo_motorista: tipo,
        status: 'DISPONIVEL',
      })
      .returning('id');
    idsMotoristas.push(m.id);
    if (opcoes.arquivado) {
      await adminDb.transaction((trx) =>
        usuarioModel.arquivarDefinitivamente(
          {
            id: usuario.id,
            autorId: opcoes.arquivadoPor ?? usuario.id,
            motivo: 'Arquivamento sintético de teste',
            emailOriginal: usuario.email,
          },
          trx,
        ),
      );
    }
    return m.id as number;
  };

  const criarVeiculo = async (tipo: 'ADMINISTRATIVA' | 'SVO', status: 'DISPONIVEL' | 'MANUTENCAO' | 'EM_USO') => {
    const [v] = await adminDb('veiculos')
      .insert({
        placa: `D${nonce().slice(0, 6).toUpperCase()}`,
        modelo: 'Veículo Sintético 400',
        tipo_frota: tipo,
        capacidade_maxima: 4,
        lotacao_cabine: 3,
        status,
        km_atual: 1000,
      })
      .returning('id');
    idsVeiculos.push(v.id);
    return v.id as number;
  };

  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST ?? '')) {
      throw new Error('Execute exclusivamente em PostgreSQL descartável em loopback.');
    }
    adminDb = knex({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT || 5432),
        database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
        password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
        ssl: false,
      },
      pool: { min: 0, max: 2 },
    });

    const admin = await criarUsuario(PERFIS.ADMINISTRADOR);
    adminIdPrincipal = admin.id;
    const gf = await criarUsuario(PERFIS.GESTOR_FROTA);
    const gsAssoc = await criarUsuario(PERFIS.GESTOR_SVO);
    const gsSem = await criarUsuario(PERFIS.GESTOR_SVO);
    const sol = await criarUsuario(PERFIS.SOLICITANTE);

    tokenAdmin = admin.token;
    tokenGestorFrota = gf.token;
    tokenGestorSvoAssociado = gsAssoc.token;
    tokenGestorSvoSemUnidade = gsSem.token;
    tokenSolicitante = sol.token;

    let unidadeSvo = await adminDb('unidades').where({ nome: UNIDADES.SVO }).first('id');
    if (!unidadeSvo) [unidadeSvo] = await adminDb('unidades').insert({ nome: UNIDADES.SVO }).returning('id');
    await adminDb('gestores_unidades')
      .insert({ usuario_id: gsAssoc.id, unidade_id: unidadeSvo.id })
      .onConflict(['usuario_id', 'unidade_id'])
      .ignore();

    let unidadeAdm = await adminDb('unidades').where({ nome: UNIDADES.HEMOSE }).first('id');
    if (!unidadeAdm) [unidadeAdm] = await adminDb('unidades').insert({ nome: UNIDADES.HEMOSE }).returning('id');

    const [resBaseAdm, resBaseGf, resBaseSvo] = await Promise.all([
      request(app).get('/api/dashboard').set('Authorization', tokenAdmin),
      request(app).get('/api/dashboard').set('Authorization', tokenGestorFrota),
      request(app).get('/api/dashboard').set('Authorization', tokenGestorSvoAssociado),
    ]);
    expect(resBaseAdm.status, JSON.stringify(resBaseAdm.body)).toBe(200);
    expect(resBaseGf.status, JSON.stringify(resBaseGf.body)).toBe(200);
    expect(resBaseSvo.status, JSON.stringify(resBaseSvo.body)).toBe(200);
    baselineAdmin = resBaseAdm.body;
    baselineGf = resBaseGf.body;
    baselineSvo = resBaseSvo.body;

    // 1. Solicitações ADM: 1 pendente, 1 aprovada aguardando agenda, 1 agendada,
    //    1 pendente excluída logicamente, 1 cancelada excluída logicamente (SCRUM-317/318)
    const agora = new Date();
    const inserirSolAdm = async (status: string, excluida = false) => {
      const [s] = await adminDb('solicitacoes_viagem')
        .insert({
          solicitante_id: sol.id,
          unidade_id: unidadeAdm.id,
          origem: 'Sede',
          destino: 'Destino Sintético',
          finalidade: 'Teste 400',
          data_saida_desejada: agora,
          status,
          ...(excluida
            ? { excluida_em: agora, excluida_por: admin.id, motivo_exclusao: 'Exclusão sintética' }
            : {}),
        })
        .returning('id');
      idsSolicitacoesAdm.push(s.id);
      return s.id as number;
    };

    await inserirSolAdm('PENDENTE_APROVACAO');
    await inserirSolAdm('APROVADA');
    const solAgendada = await inserirSolAdm('AGENDADA');
    const solEmAndamento = await inserirSolAdm('AGENDADA');
    await inserirSolAdm('PENDENTE_APROVACAO', true);
    await inserirSolAdm('CANCELADA', true);

    const vAdmDisp = await criarVeiculo('ADMINISTRATIVA', 'DISPONIVEL');
    const vAdmManut = await criarVeiculo('ADMINISTRATIVA', 'MANUTENCAO');
    const mAdmValido = await criarMotorista('FROTA', somarDias(hoje, 90));
    const mAdmVencido = await criarMotorista('FROTA', somarDias(hoje, -5));
    // Usuário desativado reversivelmente continua na contagem (SCRUM-408)
    await criarMotorista('FROTA', somarDias(hoje, -2), { ativo: false });
    // Usuário definitivamente arquivado não entra na contagem operacional (SCRUM-408)
    await criarMotorista('FROTA', somarDias(hoje, -3), { arquivado: true, arquivadoPor: admin.id });

    // 1 viagem ADM agendada (não em andamento) e 1 viagem ADM EM_ANDAMENTO
    const [vgAgendada] = await adminDb('viagens_frota')
      .insert({ solicitacao_id: solAgendada, veiculo_id: vAdmDisp, motorista_id: mAdmValido, status: 'AGENDADA' })
      .returning('id');
    const [vgAndamento] = await adminDb('viagens_frota')
      .insert({
        solicitacao_id: solEmAndamento,
        veiculo_id: vAdmManut,
        motorista_id: mAdmVencido,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: agora,
      })
      .returning('id');
    idsViagensAdm.push(vgAgendada.id, vgAndamento.id);

    // 2. Frota e deslocamentos SVO
    const vSvoDisp = await criarVeiculo('SVO', 'DISPONIVEL');
    const vSvoUso1 = await criarVeiculo('SVO', 'EM_USO');
    const vSvoUso2 = await criarVeiculo('SVO', 'EM_USO');
    const mSvoValido = await criarMotorista('SVO', somarDias(hoje, 90));
    const mSvoVencido = await criarMotorista('SVO', somarDias(hoje, -1));
    await criarMotorista('SVO', somarDias(hoje, -4), { arquivado: true, arquivadoPor: admin.id });

    const inserirSolSvo = async (status: string, excluida = false) => {
      const [s] = await adminDb('solicitacoes_svo')
        .insert({
          registrante_id: gsAssoc.id,
          dados_solicitante: 'Solicitante Sintético SVO',
          local_ocorrencia: 'Local Sintético',
          status,
          ...(excluida
            ? { excluida_em: agora, excluida_por: admin.id, motivo_exclusao: 'Exclusão sintética SVO' }
            : {}),
        })
        .returning('id');
      idsSolicitacoesSvo.push(s.id);
      return s.id as number;
    };

    const inserirOrdemSvo = async (
      solId: number,
      status: string,
      extras: Record<string, unknown> = {},
    ) => {
      const [o] = await adminDb('ordens_svo')
        .insert({
          solicitacao_id: solId,
          status,
          capacidade_utilizada: 1,
          data_hora_chamado: agora,
          ...extras,
        })
        .returning('id');
      idsOrdensSvo.push(o.id);
      return o.id as number;
    };

    // 1 ordem aguardando alocação (+ 1 solicitação SVO excluída logicamente sem ordem)
    await inserirOrdemSvo(await inserirSolSvo('CONFIRMADA'), 'AGUARDANDO_ALOCACAO');
    await inserirSolSvo('EM_TRIAGEM', true);

    // Deslocamento compartilhado #1 (EM_CURSO): 1 ordem CONCLUIDA + 1 ordem NO_LOCAL → conta 1 vez
    const oComp1 = await inserirOrdemSvo(await inserirSolSvo('CONCLUIDA'), 'CONCLUIDA', {
      veiculo_id: vSvoUso1,
      motorista_id: mSvoValido,
      data_hora_saida: agora,
      data_hora_conclusao: agora,
      km_inicial: 100,
      km_final: 110,
    });
    const oComp2 = await inserirOrdemSvo(await inserirSolSvo('EM_ANDAMENTO'), 'NO_LOCAL', {
      veiculo_id: vSvoUso1,
      motorista_id: mSvoValido,
      data_hora_saida: agora,
      km_inicial: 100,
    });
    const [dCurso1] = await adminDb('deslocamentos_svo')
      .insert({
        veiculo_id: vSvoUso1,
        motorista_id: mSvoValido,
        iniciado_por: gsAssoc.id,
        km_inicial: 100,
        data_hora_saida: agora,
        status: 'EM_CURSO',
      })
      .returning('id');
    idsDeslocamentosSvo.push(dCurso1.id);

    // Deslocamento compartilhado #2 (EM_CURSO): todas ordens CONCLUIDA, mas retorno físico pendente → conta 1 vez
    const oComp3 = await inserirOrdemSvo(await inserirSolSvo('CONCLUIDA'), 'CONCLUIDA', {
      veiculo_id: vSvoUso2,
      motorista_id: mSvoVencido,
      data_hora_saida: agora,
      data_hora_conclusao: agora,
      km_inicial: 200,
      km_final: 215,
    });
    const [dCurso2] = await adminDb('deslocamentos_svo')
      .insert({
        veiculo_id: vSvoUso2,
        motorista_id: mSvoVencido,
        iniciado_por: gsAssoc.id,
        km_inicial: 200,
        data_hora_saida: agora,
        status: 'EM_CURSO',
      })
      .returning('id');
    idsDeslocamentosSvo.push(dCurso2.id);

    // Deslocamento histórico encerrado (CONCLUIDO) → NÃO deve contar
    const oHist = await inserirOrdemSvo(await inserirSolSvo('CONCLUIDA'), 'CONCLUIDA', {
      veiculo_id: vSvoDisp,
      motorista_id: mSvoValido,
      data_hora_saida: agora,
      data_hora_conclusao: agora,
      km_inicial: 50,
      km_final: 60,
    });
    const [dHist] = await adminDb('deslocamentos_svo')
      .insert({
        veiculo_id: vSvoDisp,
        motorista_id: mSvoValido,
        iniciado_por: gsAssoc.id,
        finalizado_por: gsAssoc.id,
        km_inicial: 50,
        km_final: 60,
        data_hora_saida: agora,
        data_hora_conclusao: agora,
        status: 'CONCLUIDO',
      })
      .returning('id');
    idsDeslocamentosSvo.push(dHist.id);

    await adminDb('deslocamentos_svo_ordens').insert([
      { deslocamento_svo_id: dCurso1.id, ordem_svo_id: oComp1, vinculado_por: gsAssoc.id },
      { deslocamento_svo_id: dCurso1.id, ordem_svo_id: oComp2, vinculado_por: gsAssoc.id },
      { deslocamento_svo_id: dCurso2.id, ordem_svo_id: oComp3, vinculado_por: gsAssoc.id },
      { deslocamento_svo_id: dHist.id, ordem_svo_id: oHist, vinculado_por: gsAssoc.id },
    ]);

    // Ordem legada sem deslocamento em EM_DESLOCAMENTO → conta 1 vez (total SVO esperado = +3)
    await inserirOrdemSvo(await inserirSolSvo('EM_ANDAMENTO'), 'EM_DESLOCAMENTO', {
      veiculo_id: vSvoDisp,
      motorista_id: mSvoValido,
      data_hora_saida: agora,
      km_inicial: 300,
    });
  });

  afterAll(async () => {
    if (adminDb) {
      await adminDb.transaction(async (trx) => {
        if (idsDeslocamentosSvo.length) {
          await trx('deslocamentos_svo_ordens').whereIn('deslocamento_svo_id', idsDeslocamentosSvo).del();
          await trx('deslocamentos_svo').whereIn('id', idsDeslocamentosSvo).del();
        }
        if (idsOrdensSvo.length) await trx('ordens_svo').whereIn('id', idsOrdensSvo).del();
        if (idsSolicitacoesSvo.length) await trx('solicitacoes_svo').whereIn('id', idsSolicitacoesSvo).del();
        if (idsViagensAdm.length) await trx('viagens_frota').whereIn('id', idsViagensAdm).del();
        if (idsSolicitacoesAdm.length) await trx('solicitacoes_viagem').whereIn('id', idsSolicitacoesAdm).del();
        if (idsMotoristas.length) await trx('motoristas').whereIn('id', idsMotoristas).del();
        if (idsVeiculos.length) await trx('veiculos').whereIn('id', idsVeiculos).del();
        if (idsUsuarios.length) {
          await trx('gestores_unidades').whereIn('usuario_id', idsUsuarios).del();
          await trx('auditorias').whereIn('usuario_id', idsUsuarios).del();
          const demaisIds = idsUsuarios.filter((id) => id !== adminIdPrincipal);
          if (demaisIds.length) await trx('usuarios').whereIn('id', demaisIds).del();
          if (adminIdPrincipal) {
            await trx('usuarios')
              .where({ id: adminIdPrincipal })
              .whereExists(
                trx('usuarios')
                  .select('id')
                  .where({ perfil: PERFIS.ADMINISTRADOR, ativo: true })
                  .whereNull('removido_em')
                  .whereNot({ id: adminIdPrincipal }),
              )
              .del();
          }
        }
      });
      await adminDb.destroy();
    }
    await db.destroy();
  });

  it('Administrador recebe as duas frotas com contagens exatas, sem excluídas nem arquivados', async () => {
    const res = await request(app).get('/api/dashboard').set('Authorization', tokenAdmin);
    expect(res.status).toBe(200);
    expect(res.body.escopo).toEqual({ administrativa: true, svo: true });

    // ADM: +1 pendente, +1 aprovada aguardando agendamento, +1 viagem em andamento
    expect(res.body.solicitacoes_pendentes - baselineAdmin.solicitacoes_pendentes).toBe(1);
    expect(res.body.solicitacoes_aguardando_agendamento - baselineAdmin.solicitacoes_aguardando_agendamento).toBe(1);
    expect(res.body.viagens_em_andamento_por_frota.administrativa - baselineAdmin.viagens_em_andamento_por_frota.administrativa).toBe(1);

    // SVO: +1 aguardando alocação, +3 deslocamentos ativos (2 compartilhados EM_CURSO + 1 legado)
    expect(res.body.ordens_svo_aguardando_alocacao - baselineAdmin.ordens_svo_aguardando_alocacao).toBe(1);
    expect(res.body.viagens_em_andamento_por_frota.svo - baselineAdmin.viagens_em_andamento_por_frota.svo).toBe(3);
    expect(res.body.viagens_em_andamento - baselineAdmin.viagens_em_andamento).toBe(4);

    // Veículos e CNH: +1 ADM disp, +1 SVO disp, +1 manut; CNH vencida = +2 ADM (1 ativo + 1 desativado reversível; arquivado fora) + 1 SVO = +3
    expect(res.body.veiculos_disponiveis.administrativa - baselineAdmin.veiculos_disponiveis.administrativa).toBe(1);
    expect(res.body.veiculos_disponiveis.svo - baselineAdmin.veiculos_disponiveis.svo).toBe(1);
    expect(res.body.alertas.veiculos_em_manutencao - baselineAdmin.alertas.veiculos_em_manutencao).toBe(1);
    expect(res.body.alertas.motoristas_cnh_vencida - baselineAdmin.alertas.motoristas_cnh_vencida).toBe(3);
    expect(res.body.alertas.motoristas_cnh_impedida - baselineAdmin.alertas.motoristas_cnh_impedida).toBe(3);
  });

  it('Gestor de Frota recebe apenas ADM, campos SVO nulos e CNH isolada da frota FROTA', async () => {
    const res = await request(app).get('/api/dashboard').set('Authorization', tokenGestorFrota);
    expect(res.status).toBe(200);
    expect(res.body.escopo).toEqual({ administrativa: true, svo: false });
    expect(res.body.ordens_svo_aguardando_alocacao).toBeNull();
    expect(res.body.viagens_em_andamento_por_frota.svo).toBeNull();
    expect(res.body.veiculos_disponiveis.svo).toBeNull();
    expect(res.body.viagens_em_andamento).toBe(res.body.viagens_em_andamento_por_frota.administrativa);
    expect(res.body.veiculos_disponiveis.total).toBe(res.body.veiculos_disponiveis.administrativa);
    // Só os 2 motoristas FROTA vencidos adicionados (1 ativo + 1 desativado), excluindo SVO e arquivado
    expect(res.body.alertas.motoristas_cnh_vencida - baselineGf.alertas.motoristas_cnh_vencida).toBe(2);
    expect(res.body.alertas.veiculos_em_manutencao - baselineGf.alertas.veiculos_em_manutencao).toBe(1);
  });

  it('Gestor SVO associado recebe apenas SVO e campos ADM nulos; sem associação recebe 403', async () => {
    const negado = await request(app).get('/api/dashboard').set('Authorization', tokenGestorSvoSemUnidade);
    expect(negado.status).toBe(403);
    expect(negado.body.erro).toBe('Você não está associado à unidade SVO');

    const res = await request(app).get('/api/dashboard').set('Authorization', tokenGestorSvoAssociado);
    expect(res.status).toBe(200);
    expect(res.body.escopo).toEqual({ administrativa: false, svo: true });
    expect(res.body.solicitacoes_pendentes).toBeNull();
    expect(res.body.solicitacoes_aguardando_agendamento).toBeNull();
    expect(res.body.viagens_em_andamento_por_frota.administrativa).toBeNull();
    expect(res.body.veiculos_disponiveis.administrativa).toBeNull();
    expect(res.body.viagens_em_andamento).toBe(res.body.viagens_em_andamento_por_frota.svo);
    expect(res.body.veiculos_disponiveis.total).toBe(res.body.veiculos_disponiveis.svo);
    expect(res.body.viagens_em_andamento_por_frota.svo - baselineSvo.viagens_em_andamento_por_frota.svo).toBe(3);
    expect(res.body.ordens_svo_aguardando_alocacao - baselineSvo.ordens_svo_aguardando_alocacao).toBe(1);
    expect(res.body.alertas.motoristas_cnh_vencida - baselineSvo.alertas.motoristas_cnh_vencida).toBe(1);
    expect(res.body.alertas.veiculos_em_manutencao - baselineSvo.alertas.veiculos_em_manutencao).toBe(0);
  });

  it('Solicitante recebe 403 e parâmetro de escopo do cliente é ignorado', async () => {
    const resSol = await request(app).get('/api/dashboard').set('Authorization', tokenSolicitante);
    expect(resSol.status).toBe(403);

    const resEscopo = await request(app)
      .get('/api/dashboard?perfil=ADMINISTRADOR&frotas=ADMINISTRATIVA')
      .set('Authorization', tokenGestorSvoAssociado);
    expect(resEscopo.status).toBe(200);
    expect(resEscopo.body.escopo).toEqual({ administrativa: false, svo: true });
    expect(resEscopo.body.solicitacoes_pendentes).toBeNull();
  });
});
