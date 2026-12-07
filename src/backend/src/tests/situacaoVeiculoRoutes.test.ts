import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

import { PERFIS, type Perfil } from '../constants/perfis';

// SCRUM-407: rotas de inativar/reativar (validação, perfis e repasse ao service)
const associado = vi.hoisted(() => ({ valor: true }));
vi.mock('../models/unidadeModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/unidadeModel')>();
  return { ...original, unidadeModel: { ...original.unidadeModel, estaAssociadoPorNome: vi.fn(async () => associado.valor) } };
});

vi.mock('../services/authService', () => ({ authService: { usuarioDoToken: vi.fn() } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

vi.mock('../services/situacaoVeiculoService', () => ({
  situacaoVeiculoService: { inativar: vi.fn(), reativar: vi.fn() },
}));

import { app } from '../app';
import { AppError } from '../errors/AppError';
import { authService } from '../services/authService';
import { situacaoVeiculoService } from '../services/situacaoVeiculoService';

const autenticarComo = (perfil: Perfil, id = 7) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({ id, perfil } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

const token = 'Bearer token-teste';
const veiculo = { id: 3, placa: 'ABC1D23', status: 'INATIVO' };

describe('SCRUM-407: PATCH /api/veiculos/:id/inativar e /reativar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    associado.valor = true;
    autenticarComo(PERFIS.GESTOR_FROTA);
  });

  it('inativa com motivo normalizado e repassa id e autor ao service', async () => {
    vi.mocked(situacaoVeiculoService.inativar).mockResolvedValueOnce(veiculo as never);
    const r = await request(app).patch('/api/veiculos/3/inativar').set('Authorization', token).send({ motivo: '  Baixa   por sinistro ' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual(veiculo);
    expect(situacaoVeiculoService.inativar).toHaveBeenCalledWith(3, 'Baixa por sinistro', { id: 7, perfil: PERFIS.GESTOR_FROTA });
  });

  it('reativa pelo Gestor SVO associado', async () => {
    autenticarComo(PERFIS.GESTOR_SVO, 9);
    vi.mocked(situacaoVeiculoService.reativar).mockResolvedValueOnce({ ...veiculo, status: 'DISPONIVEL' } as never);
    const r = await request(app).patch('/api/veiculos/3/reativar').set('Authorization', token).send({ motivo: 'Retorno do reparo' });
    expect(r.status).toBe(200);
    expect(situacaoVeiculoService.reativar).toHaveBeenCalledWith(3, 'Retorno do reparo', { id: 9, perfil: PERFIS.GESTOR_SVO });
  });

  it('Gestor SVO sem associação à unidade SVO recebe 403', async () => {
    autenticarComo(PERFIS.GESTOR_SVO);
    associado.valor = false;
    const r = await request(app).patch('/api/veiculos/3/inativar').set('Authorization', token).send({ motivo: 'Baixa por sinistro' });
    expect(r.status).toBe(403);
    expect(situacaoVeiculoService.inativar).not.toHaveBeenCalled();
  });

  it.each([PERFIS.SOLICITANTE, PERFIS.MOTORISTA_FROTA, PERFIS.MOTORISTA_SVO])('%s recebe 403', async (perfil) => {
    autenticarComo(perfil);
    for (const acao of ['inativar', 'reativar']) {
      const r = await request(app).patch(`/api/veiculos/3/${acao}`).set('Authorization', token).send({ motivo: 'Baixa por sinistro' });
      expect(r.status).toBe(403);
    }
    expect(situacaoVeiculoService.inativar).not.toHaveBeenCalled();
    expect(situacaoVeiculoService.reativar).not.toHaveBeenCalled();
  });

  it.each([
    ['sem motivo', {}],
    ['motivo vazio', { motivo: '   ' }],
    ['motivo curto', { motivo: 'abc' }],
    ['motivo longo', { motivo: 'x'.repeat(501) }],
    ['motivo não textual', { motivo: 42 }],
    ['campo extra', { motivo: 'Baixa por sinistro', status: 'DISPONIVEL' }],
  ])('%s: 400 sem chamar o service', async (_caso, corpo) => {
    const r = await request(app).patch('/api/veiculos/3/inativar').set('Authorization', token).send(corpo);
    expect(r.status).toBe(400);
    expect(situacaoVeiculoService.inativar).not.toHaveBeenCalled();
  });

  it('id inválido: 400', async () => {
    const r = await request(app).patch('/api/veiculos/abc/inativar').set('Authorization', token).send({ motivo: 'Baixa por sinistro' });
    expect(r.status).toBe(400);
    expect(situacaoVeiculoService.inativar).not.toHaveBeenCalled();
  });

  it('pendências: 409 com código e contexto para a interface listar', async () => {
    const pendencias = [{ tipo: 'VIAGEM_ADMINISTRATIVA', id: 12, status: 'AGENDADA' }];
    vi.mocked(situacaoVeiculoService.inativar).mockRejectedValueOnce(
      new AppError('O veículo tem compromissos ativos', 409, 'VEICULO_COM_PENDENCIAS', { pendencias }));
    const r = await request(app).patch('/api/veiculos/3/inativar').set('Authorization', token).send({ motivo: 'Baixa por sinistro' });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ codigo: 'VEICULO_COM_PENDENCIAS', contexto: { pendencias } });
  });
});
