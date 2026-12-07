import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

import { PERFIS, type Perfil } from '../constants/perfis';

const { associadoAoSvo } = vi.hoisted(() => ({
  associadoAoSvo: { valor: true },
}));

vi.mock('../models/dashboardModel', () => ({
  dashboardModel: { indicadores: vi.fn() },
}));

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: { estaAssociadoPorNome: vi.fn(async () => associadoAoSvo.valor) },
}));

vi.mock('../services/authService', () => ({
  authService: {
    usuarioDoToken: vi.fn(),
  },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

import { app } from '../app';
import { authService } from '../services/authService';
import { dashboardModel } from '../models/dashboardModel';
import { dashboardService, escopoDoPerfil } from '../services/dashboardService';

const semRegistros = {
  solicitacoes_pendentes: 0,
  solicitacoes_aguardando_agendamento: 0,
  viagens_em_andamento_administrativa: 0,
  viagens_em_andamento_svo: 0,
  ordens_svo_aguardando_alocacao: 0,
  veiculos_disponiveis: 0,
  veiculos_disponiveis_administrativa: 0,
  veiculos_disponiveis_svo: 0,
  veiculos_em_manutencao: 0,
  motoristas_cnh_vencida: 0,
  motoristas_cnh_impedida: 0,
  motoristas_cnh_a_vencer: 0,
  motoristas_cnh_incompleta: 0,
};

const comRegistros = {
  solicitacoes_pendentes: 3,
  solicitacoes_aguardando_agendamento: 1,
  viagens_em_andamento_administrativa: 1,
  viagens_em_andamento_svo: 2,
  ordens_svo_aguardando_alocacao: 4,
  veiculos_disponiveis: 4,
  veiculos_disponiveis_administrativa: 3,
  veiculos_disponiveis_svo: 1,
  veiculos_em_manutencao: 2,
  motoristas_cnh_vencida: 1,
  motoristas_cnh_impedida: 2,
  motoristas_cnh_a_vencer: 2,
  motoristas_cnh_incompleta: 1,
};

// SCRUM-309: a referência é o dia civil em Brasília e a janela é a do aviso atual (30 dias)
const alertasCnh = (vencida = 0, aVencer = 0, incompleta = 0, impedida = vencida) => ({
  motoristas_cnh_vencida: vencida,
  motoristas_cnh_impedida: impedida,
  motoristas_cnh_a_vencer: aVencer,
  motoristas_cnh_incompleta: incompleta,
  dias_aviso_cnh: 30,
  referencia_cnh: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
});

const autenticarComo = (perfil: Perfil) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id: 1,
    perfil,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

beforeEach(() => {
  vi.clearAllMocks();
  associadoAoSvo.valor = true;
  vi.mocked(dashboardModel.indicadores).mockResolvedValue(semRegistros);
  autenticarComo(PERFIS.GESTOR_FROTA);
});

describe('escopoDoPerfil (SCRUM-400)', () => {
  it('cada gestor fica na própria operação; o Administrador vê as duas; demais perfis não têm escopo', () => {
    expect(escopoDoPerfil(PERFIS.ADMINISTRADOR)).toEqual({ administrativa: true, svo: true });
    expect(escopoDoPerfil(PERFIS.GESTOR_FROTA)).toEqual({ administrativa: true, svo: false });
    expect(escopoDoPerfil(PERFIS.GESTOR_SVO)).toEqual({ administrativa: false, svo: true });
    expect(escopoDoPerfil(PERFIS.SOLICITANTE)).toEqual({ administrativa: false, svo: false });
    expect(escopoDoPerfil(PERFIS.MOTORISTA_FROTA)).toEqual({ administrativa: false, svo: false });
    expect(escopoDoPerfil(PERFIS.MOTORISTA_SVO)).toEqual({ administrativa: false, svo: false });
    expect(escopoDoPerfil(PERFIS.INTEGRANTE_SVO)).toEqual({ administrativa: false, svo: false });
  });
});

describe('dashboardService.consultar', () => {
  it('deve retornar zeros e período nulo quando não há registros (Administrador)', async () => {
    await expect(dashboardService.consultar({}, PERFIS.ADMINISTRADOR)).resolves.toEqual({
      periodo: { inicio: null, fim: null },
      escopo: { administrativa: true, svo: true },
      solicitacoes_pendentes: 0,
      solicitacoes_aguardando_agendamento: 0,
      ordens_svo_aguardando_alocacao: 0,
      viagens_em_andamento: 0,
      viagens_em_andamento_por_frota: { administrativa: 0, svo: 0 },
      veiculos_disponiveis: { total: 0, administrativa: 0, svo: 0 },
      alertas: { total: 0, veiculos_em_manutencao: 0, ...alertasCnh() },
    });
  });

  it('Administrador: soma as viagens das duas frotas e vê as duas filas', async () => {
    vi.mocked(dashboardModel.indicadores).mockResolvedValueOnce(comRegistros);

    const dashboard = await dashboardService.consultar({ inicio: '2026-11-01', fim: '2026-11-30' }, PERFIS.ADMINISTRADOR);

    expect(dashboard).toEqual({
      periodo: { inicio: '2026-11-01', fim: '2026-11-30' },
      escopo: { administrativa: true, svo: true },
      solicitacoes_pendentes: 3,
      solicitacoes_aguardando_agendamento: 1,
      ordens_svo_aguardando_alocacao: 4,
      viagens_em_andamento: 3,
      viagens_em_andamento_por_frota: { administrativa: 1, svo: 2 },
      veiculos_disponiveis: { total: 4, administrativa: 3, svo: 1 },
      // a vencer e incompleta são informativos: o total segue contando só impedimentos
      alertas: { total: 4, veiculos_em_manutencao: 2, ...alertasCnh(1, 2, 1, 2) },
    });
    expect(dashboardModel.indicadores).toHaveBeenCalledWith(
      expect.objectContaining({ frotas: ['ADMINISTRATIVA', 'SVO'] })
    );
  });

  it('Gestor de Frota: só a frota administrativa; o que é SVO vem como null, não como zero', async () => {
    vi.mocked(dashboardModel.indicadores).mockResolvedValueOnce({
      ...comRegistros,
      veiculos_disponiveis: 3,
      veiculos_disponiveis_svo: 0,
    });

    const dashboard = await dashboardService.consultar({}, PERFIS.GESTOR_FROTA);

    expect(dashboardModel.indicadores).toHaveBeenCalledWith(expect.objectContaining({ frotas: ['ADMINISTRATIVA'] }));
    expect(dashboard.escopo).toEqual({ administrativa: true, svo: false });
    expect(dashboard.solicitacoes_pendentes).toBe(3);
    expect(dashboard.ordens_svo_aguardando_alocacao).toBeNull();
    expect(dashboard.viagens_em_andamento).toBe(1);
    expect(dashboard.viagens_em_andamento_por_frota).toEqual({ administrativa: 1, svo: null });
    expect(dashboard.veiculos_disponiveis).toEqual({ total: 3, administrativa: 3, svo: null });
  });

  it('Gestor SVO: só a operação SVO, sem as solicitações administrativas', async () => {
    vi.mocked(dashboardModel.indicadores).mockResolvedValueOnce({
      ...comRegistros,
      veiculos_disponiveis: 1,
      veiculos_disponiveis_administrativa: 0,
    });

    const dashboard = await dashboardService.consultar({}, PERFIS.GESTOR_SVO);

    expect(dashboardModel.indicadores).toHaveBeenCalledWith(expect.objectContaining({ frotas: ['SVO'] }));
    expect(dashboard.escopo).toEqual({ administrativa: false, svo: true });
    expect(dashboard.solicitacoes_pendentes).toBeNull();
    expect(dashboard.solicitacoes_aguardando_agendamento).toBeNull();
    expect(dashboard.ordens_svo_aguardando_alocacao).toBe(4);
    expect(dashboard.viagens_em_andamento).toBe(2);
    expect(dashboard.viagens_em_andamento_por_frota).toEqual({ administrativa: null, svo: 2 });
    expect(dashboard.veiculos_disponiveis).toEqual({ total: 1, administrativa: null, svo: 1 });
  });

  it('deve repassar o período e a data de hoje no formato AAAA-MM-DD', async () => {
    await dashboardService.consultar({ inicio: '2026-11-01' }, PERFIS.ADMINISTRADOR);

    expect(dashboardModel.indicadores).toHaveBeenCalledWith({
      inicio: '2026-11-01',
      hoje: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      frotas: ['ADMINISTRATIVA', 'SVO'],
    });
  });

  it('nega por padrão perfis sem competência gerencial (deny-by-default)', async () => {
    await expect(dashboardService.consultar({}, PERFIS.SOLICITANTE)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(dashboardModel.indicadores).not.toHaveBeenCalled();
  });
});

describe('GET /api/dashboard', () => {
  const token = 'Bearer token-teste';

  it('deve retornar 401 sem autenticação', async () => {
    const resposta = await request(app).get('/api/dashboard');

    expect(resposta.status).toBe(401);
  });

  it.each([PERFIS.SOLICITANTE, PERFIS.MOTORISTA_FROTA, PERFIS.MOTORISTA_SVO, PERFIS.INTEGRANTE_SVO])('deve retornar 403 para %s', async (perfil) => {
    autenticarComo(perfil);

    const resposta = await request(app).get('/api/dashboard').set('Authorization', token);

    expect(resposta.status).toBe(403);
    expect(dashboardModel.indicadores).not.toHaveBeenCalled();
  });

  it('deve retornar 403 para GESTOR_SVO sem associação à unidade SVO', async () => {
    autenticarComo(PERFIS.GESTOR_SVO);
    associadoAoSvo.valor = false;

    const resposta = await request(app).get('/api/dashboard').set('Authorization', token);

    expect(resposta.status).toBe(403);
    expect(resposta.body.erro).toBe('Você não está associado à unidade SVO');
    expect(dashboardModel.indicadores).not.toHaveBeenCalled();
  });

  it.each([
    [PERFIS.ADMINISTRADOR, ['ADMINISTRATIVA', 'SVO']],
    [PERFIS.GESTOR_FROTA, ['ADMINISTRATIVA']],
    [PERFIS.GESTOR_SVO, ['SVO']],
  ])('deve retornar 200 para %s, no escopo do perfil autenticado', async (perfil, frotas) => {
    autenticarComo(perfil);

    const resposta = await request(app).get('/api/dashboard').set('Authorization', token);

    expect(resposta.status).toBe(200);
    expect(resposta.body.alertas).toEqual({ total: 0, veiculos_em_manutencao: 0, ...alertasCnh() });
    expect(dashboardModel.indicadores).toHaveBeenCalledWith(expect.objectContaining({ frotas }));
  });

  it('ignora parâmetro de escopo enviado pelo cliente', async () => {
    autenticarComo(PERFIS.GESTOR_SVO);

    const resposta = await request(app)
      .get('/api/dashboard?perfil=ADMINISTRADOR&frotas=ADMINISTRATIVA')
      .set('Authorization', token);

    expect(resposta.status).toBe(200);
    expect(dashboardModel.indicadores).toHaveBeenCalledWith(expect.objectContaining({ frotas: ['SVO'] }));
    expect(resposta.body.solicitacoes_pendentes).toBeNull();
  });

  it('deve aplicar o período informado', async () => {
    const resposta = await request(app)
      .get('/api/dashboard?inicio=2026-11-01&fim=2026-11-30')
      .set('Authorization', token);

    expect(resposta.status).toBe(200);
    expect(resposta.body.periodo).toEqual({ inicio: '2026-11-01', fim: '2026-11-30' });
    expect(dashboardModel.indicadores).toHaveBeenCalledWith(
      expect.objectContaining({ inicio: '2026-11-01', fim: '2026-11-30' })
    );
  });

  it('deve aceitar o mesmo dia como início e fim', async () => {
    const resposta = await request(app)
      .get('/api/dashboard?inicio=2026-11-05&fim=2026-11-05')
      .set('Authorization', token);

    expect(resposta.status).toBe(200);
  });

  it('deve retornar 400 para data inválida', async () => {
    const resposta = await request(app).get('/api/dashboard?inicio=05/11/2026').set('Authorization', token);

    expect(resposta.status).toBe(400);
    expect(dashboardModel.indicadores).not.toHaveBeenCalled();
  });

  it('deve retornar 400 quando o início for posterior ao fim', async () => {
    const resposta = await request(app)
      .get('/api/dashboard?inicio=2026-12-01&fim=2026-11-01')
      .set('Authorization', token);

    expect(resposta.status).toBe(400);
    expect(dashboardModel.indicadores).not.toHaveBeenCalled();
  });
});
