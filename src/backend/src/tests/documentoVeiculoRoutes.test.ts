import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS, type Perfil } from '../constants/perfis';

// SCRUM-402: rotas de documentos do veículo. Service simulado; o veículo consultado pelo controle de frota também.
const tipoFrota = vi.hoisted(() => ({ valor: 'ADMINISTRATIVA' }));
vi.mock('../config/database', () => ({ db: () => ({ where: () => ({ first: async () => ({ tipo_frota: tipoFrota.valor }) }) }) }));
vi.mock('../services/authService', () => ({ authService: { usuarioDoToken: vi.fn() } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});
vi.mock('../services/documentoVeiculoService', () => ({
  documentoVeiculoService: { listar: vi.fn(), criar: vi.fn(), renovar: vi.fn() },
}));

import { app } from '../app';
import { authService } from '../services/authService';
import { documentoVeiculoService } from '../services/documentoVeiculoService';

const token = 'Bearer token-teste';
const autenticarComo = (perfil: Perfil, id = 1) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({ id, perfil } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

beforeEach(() => {
  vi.clearAllMocks();
  tipoFrota.valor = 'ADMINISTRATIVA';
  autenticarComo(PERFIS.GESTOR_FROTA, 3);
});

describe('/api/documentos/veiculos/:veiculoId', () => {
  it('lista os documentos do veículo sem cache', async () => {
    vi.mocked(documentoVeiculoService.listar).mockResolvedValueOnce([]);
    const r = await request(app).get('/api/documentos/veiculos/7').set('Authorization', token);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(documentoVeiculoService.listar).toHaveBeenCalledWith(7, { id: 3, perfil: PERFIS.GESTOR_FROTA });
  });

  it('cadastra com o corpo validado e o autor do token', async () => {
    vi.mocked(documentoVeiculoService.criar).mockResolvedValueOnce({ id: 1 } as never);
    const r = await request(app).post('/api/documentos/veiculos/7').set('Authorization', token)
      .send({ tipo: '  CRLV   2027 ', data_vencimento: '2027-01-31' });
    expect(r.status).toBe(201);
    expect(documentoVeiculoService.criar).toHaveBeenCalledWith(7, { tipo: 'CRLV 2027', data_vencimento: '2027-01-31' }, { id: 3, perfil: PERFIS.GESTOR_FROTA });
  });

  it('renova pelo id do documento dentro do veículo', async () => {
    vi.mocked(documentoVeiculoService.renovar).mockResolvedValueOnce({ id: 4 } as never);
    const r = await request(app).put('/api/documentos/veiculos/7/4').set('Authorization', token).send({ data_vencimento: '2028-02-29' });
    expect(r.status).toBe(200);
    expect(documentoVeiculoService.renovar).toHaveBeenCalledWith(7, 4, { data_vencimento: '2028-02-29' }, { id: 3, perfil: PERFIS.GESTOR_FROTA });
  });

  it.each([
    [{ tipo: 'CRLV', data_vencimento: '2027-02-30' }],
    [{ tipo: 'CRLV', data_vencimento: '31/01/2027' }],
    [{ tipo: 'C', data_vencimento: '2027-01-31' }],
    [{ tipo: 'CRLV', data_vencimento: '2027-01-31', veiculo_id: 9 }],
    [{ data_vencimento: '2027-01-31' }],
  ])('rejeita corpo inválido %j sem chamar o service', async (corpo) => {
    const r = await request(app).post('/api/documentos/veiculos/7').set('Authorization', token).send(corpo);
    expect(r.status).toBe(400);
    expect(documentoVeiculoService.criar).not.toHaveBeenCalled();
  });

  it('rejeita id de veículo inválido', async () => {
    autenticarComo(PERFIS.ADMINISTRADOR);
    expect((await request(app).get('/api/documentos/veiculos/abc').set('Authorization', token)).status).toBe(400);
  });

  it('Gestor de Frota não acessa veículo SVO', async () => {
    tipoFrota.valor = 'SVO';
    const r = await request(app).post('/api/documentos/veiculos/7').set('Authorization', token).send({ tipo: 'CRLV', data_vencimento: '2027-01-31' });
    expect(r.status).toBe(403);
    expect(documentoVeiculoService.criar).not.toHaveBeenCalled();
  });

  it.each([PERFIS.SOLICITANTE, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_FROTA])('%s não gerencia documentos', async (perfil) => {
    autenticarComo(perfil);
    expect((await request(app).get('/api/documentos/veiculos/7').set('Authorization', token)).status).toBe(403);
  });
});
