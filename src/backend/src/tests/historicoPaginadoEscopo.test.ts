import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../constants/perfis';

// SCRUM-404: o service decide a frota da consulta consolidada; o motorista precisa do veículo vinculado.
const veiculo = vi.fn();
const motorista = vi.fn();
vi.mock('../config/database', () => ({
  db: vi.fn((tabela: string) => ({ where: () => ({ first: tabela === 'motoristas' ? motorista : veiculo }) })),
}));
vi.mock('../models/abastecimentoModel', () => ({ abastecimentoModel: { listarPaginado: vi.fn(async () => ({ dados: [] })) } }));
vi.mock('../models/manutencaoModel', () => ({ manutencaoModel: { listarPaginado: vi.fn(async () => ({ dados: [] })) } }));
vi.mock('../models/veiculoModel', () => ({ veiculoModel: { idsVinculadosAoUsuarioMotorista: vi.fn(async () => [7]) } }));

import { abastecimentoModel } from '../models/abastecimentoModel';
import { manutencaoModel } from '../models/manutencaoModel';
import { abastecimentoService } from '../services/abastecimentoService';
import { manutencaoService } from '../services/manutencaoService';

const base = { pagina: 1, limite: 100 };

beforeEach(() => {
  vi.clearAllMocks();
  veiculo.mockResolvedValue({ id: 7, tipo_frota: 'ADMINISTRATIVA' });
  motorista.mockResolvedValue({ id: 3, tipo_motorista: 'FROTA' });
});

describe('abastecimentoService.listar', () => {
  it('Administrador: todas as frotas; Gestor de Frota: só a administrativa', async () => {
    await abastecimentoService.listar(base, { id: 1, perfil: PERFIS.ADMINISTRADOR });
    expect(abastecimentoModel.listarPaginado).toHaveBeenLastCalledWith({ ...base, tiposFrota: null });
    await abastecimentoService.listar(base, { id: 2, perfil: PERFIS.GESTOR_FROTA });
    expect(abastecimentoModel.listarPaginado).toHaveBeenLastCalledWith({ ...base, tiposFrota: ['ADMINISTRATIVA'] });
  });

  it('motorista: exige o veículo e o vínculo antes de consultar', async () => {
    const autor = { id: 5, perfil: PERFIS.MOTORISTA_FROTA };
    await expect(abastecimentoService.listar(base, autor)).rejects.toMatchObject({ statusCode: 400 });
    await abastecimentoService.listar({ ...base, veiculo_id: 7 }, autor);
    expect(abastecimentoModel.listarPaginado).toHaveBeenLastCalledWith({ ...base, veiculoId: 7, tiposFrota: null });

    veiculo.mockResolvedValue({ id: 8, tipo_frota: 'ADMINISTRATIVA' });
    await expect(abastecimentoService.listar({ ...base, veiculo_id: 8 }, autor)).rejects.toMatchObject({ statusCode: 403 });
    expect(abastecimentoModel.listarPaginado).toHaveBeenCalledTimes(1);
  });

  it('veículo inexistente responde 404', async () => {
    veiculo.mockResolvedValue(undefined);
    await expect(abastecimentoService.listar({ ...base, veiculo_id: 99 }, { id: 1, perfil: PERFIS.ADMINISTRADOR }))
      .rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('manutencaoService.listar', () => {
  it('aplica a frota do perfil e o filtro de veículo', async () => {
    await manutencaoService.listar(base, { perfil: PERFIS.GESTOR_FROTA });
    expect(manutencaoModel.listarPaginado).toHaveBeenLastCalledWith({ ...base, tiposFrota: ['ADMINISTRATIVA'] });
    await manutencaoService.listar({ ...base, veiculo_id: 7 }, { perfil: PERFIS.ADMINISTRADOR });
    expect(manutencaoModel.listarPaginado).toHaveBeenLastCalledWith({ ...base, veiculoId: 7, tiposFrota: null });
  });
});
