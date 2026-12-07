import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS, type Perfil } from '../constants/perfis';

// SCRUM-404: o service decide a frota da consulta consolidada dentro de transação REPEATABLE READ READ ONLY;
// o motorista precisa do veículo vinculado.
const veiculo = vi.fn();
const motorista = vi.fn();
const criarTrx = () =>
  vi.fn((tabela: string) => ({
    where: () => ({ first: tabela === 'motoristas' ? motorista : veiculo }),
  }));

const trxMock = criarTrx();
const transactionMock = vi.fn(
  async (cb: (trx: unknown) => Promise<unknown>, _opcoes?: unknown) => cb(trxMock)
);

vi.mock('../config/database', () => {
  const dbMock = Object.assign(
    vi.fn((tabela: string) => ({
      where: () => ({ first: tabela === 'motoristas' ? motorista : veiculo }),
    })),
    { transaction: (...args: Parameters<typeof transactionMock>) => transactionMock(...args) }
  );
  return { db: dbMock };
});
vi.mock('../models/abastecimentoModel', () => ({
  abastecimentoModel: { listarPaginado: vi.fn(async () => ({ dados: [] })) },
}));
vi.mock('../models/manutencaoModel', () => ({
  manutencaoModel: { listarPaginado: vi.fn(async () => ({ dados: [] })) },
}));
vi.mock('../models/veiculoModel', () => ({
  veiculoModel: { idsVinculadosAoUsuarioMotorista: vi.fn(async () => [7]) },
}));

vi.mock('../services/authService', () => ({ authService: {
  usuarioDoToken: async () => ({ id: 1 }),
} }));
vi.mock('../models/classesAcessoModel', () => ({ classesAcessoModel: {
  buscarAtor: async () => ({ id: 1, ativo: true, estadoClasse: 'ATIVO', perfilAcessoId: 1 }),
  buscarConcessoes: async () => {
    const adm = { codigo: 'abastecimentos.consultar', operacao: 'ADM', alcance: 'OPERACAO' };
    const manutencao = { ...adm, codigo: 'manutencoes.consultar' };
    if (perfilConsultando === PERFIS.ADMINISTRADOR) {
      return [adm, manutencao, { ...adm, operacao: 'SVO' }, { ...manutencao, operacao: 'SVO' }];
    }
    return perfilConsultando === PERFIS.MOTORISTA_FROTA ? [{ ...adm, alcance: 'VINCULADO' }] : [adm, manutencao];
  },
} }));

import { abastecimentoModel } from '../models/abastecimentoModel';
import { manutencaoModel } from '../models/manutencaoModel';
import { abastecimentoService } from '../services/abastecimentoService';
import { manutencaoService } from '../services/manutencaoService';
import { consultarComAutorizacao } from '../services/autorizacaoService';

let perfilConsultando: Perfil;
function consultarAbastecimentos(
  query: Parameters<typeof abastecimentoService.listar>[0],
  { perfil }: { id: number; perfil: Perfil }
) {
  perfilConsultando = perfil;
  return consultarComAutorizacao('token-teste', (ator, trx) => abastecimentoService.listar(query, ator, trx));
}

const base = { pagina: 1, limite: 100 };

beforeEach(() => {
  vi.clearAllMocks();
  veiculo.mockResolvedValue({ id: 7, tipo_frota: 'ADMINISTRATIVA' });
  motorista.mockResolvedValue({ id: 3, tipo_motorista: 'FROTA' });
});

describe('abastecimentoService.listar', () => {
  it('Administrador: todas as frotas; Gestor de Frota: só a administrativa, em transação REPEATABLE READ READ ONLY', async () => {
    await consultarAbastecimentos(
      { ...base, data_inicio: '2026-01-01', data_fim: '2026-01-31', busca: 'Shell' },
      { id: 1, perfil: PERFIS.ADMINISTRADOR }
    );
    expect(transactionMock).toHaveBeenLastCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      readOnly: true,
    });
    expect(abastecimentoModel.listarPaginado).toHaveBeenLastCalledWith(
      {
        ...base,
        dataInicio: '2026-01-01',
        dataFim: '2026-01-31',
        busca: 'Shell',
        tiposFrota: ['ADMINISTRATIVA', 'SVO'],
        ordenacao: { coluna: 'data', direcao: 'desc' },
      },
      trxMock
    );

    await consultarAbastecimentos(base, { id: 2, perfil: PERFIS.GESTOR_FROTA });
    expect(abastecimentoModel.listarPaginado).toHaveBeenLastCalledWith(
      { ...base, tiposFrota: ['ADMINISTRATIVA'], ordenacao: { coluna: 'data', direcao: 'desc' } },
      trxMock
    );
  });

  it('Gestor de Frota recebe 403 se o veículo informado for SVO (proteção contra conversão concorrente)', async () => {
    veiculo.mockResolvedValue({ id: 7, tipo_frota: 'SVO' });
    await expect(
      consultarAbastecimentos({ ...base, veiculo_id: 7 }, { id: 2, perfil: PERFIS.GESTOR_FROTA })
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(abastecimentoModel.listarPaginado).not.toHaveBeenCalled();
  });

  it('motorista: exige o veículo e o vínculo antes de consultar e restringe tiposFrota à sua frota', async () => {
    const autor = { id: 5, perfil: PERFIS.MOTORISTA_FROTA };
    await expect(consultarAbastecimentos(base, autor)).rejects.toMatchObject({ statusCode: 400 });
    await consultarAbastecimentos({ ...base, veiculo_id: 7 }, autor);
    expect(abastecimentoModel.listarPaginado).toHaveBeenLastCalledWith(
      { ...base, veiculoId: 7, tiposFrota: ['ADMINISTRATIVA'], ordenacao: { coluna: 'data', direcao: 'desc' } },
      trxMock
    );

    veiculo.mockResolvedValue({ id: 8, tipo_frota: 'ADMINISTRATIVA' });
    await expect(
      consultarAbastecimentos({ ...base, veiculo_id: 8 }, autor)
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(abastecimentoModel.listarPaginado).toHaveBeenCalledTimes(1);
  });

  it('veículo inexistente responde 404', async () => {
    veiculo.mockResolvedValue(undefined);
    await expect(
      consultarAbastecimentos({ ...base, veiculo_id: 99 }, { id: 1, perfil: PERFIS.ADMINISTRADOR })
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

function consultarManutencoes(
  query: Parameters<typeof manutencaoService.listar>[0],
  { perfil }: { perfil: Perfil }
) {
  perfilConsultando = perfil;
  return consultarComAutorizacao('token-teste', (ator, trx) => manutencaoService.listar(query, ator, trx));
}

describe('manutencaoService.listar', () => {
  it('aplica a frota do perfil e repassa todos os filtros em transação consistente', async () => {
    await consultarManutencoes(
      {
        ...base,
        tipo_manutencao: 'CORRETIVA',
        status: 'EM_ANDAMENTO',
        data_inicio: '2026-02-01',
        data_fim: '2026-02-28',
        busca: 'freio',
      },
      { perfil: PERFIS.GESTOR_FROTA }
    );
    expect(transactionMock).toHaveBeenLastCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      readOnly: true,
    });
    expect(manutencaoModel.listarPaginado).toHaveBeenLastCalledWith(
      {
        ...base,
        tipoManutencao: 'CORRETIVA',
        status: 'EM_ANDAMENTO',
        dataInicio: '2026-02-01',
        dataFim: '2026-02-28',
        busca: 'freio',
        tiposFrota: ['ADMINISTRATIVA'],
        ordenacao: { coluna: 'data', direcao: 'desc' },
      },
      trxMock
    );

    await consultarManutencoes({ ...base, veiculo_id: 7 }, { perfil: PERFIS.ADMINISTRADOR });
    expect(manutencaoModel.listarPaginado).toHaveBeenLastCalledWith(
      { ...base, veiculoId: 7, tiposFrota: ['ADMINISTRATIVA', 'SVO'], ordenacao: { coluna: 'data', direcao: 'desc' } },
      trxMock
    );
  });

  it('Gestor de Frota recebe 403 se o veículo informado for SVO', async () => {
    veiculo.mockResolvedValue({ id: 7, tipo_frota: 'SVO' });
    await expect(
      consultarManutencoes({ ...base, veiculo_id: 7 }, { perfil: PERFIS.GESTOR_FROTA })
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(manutencaoModel.listarPaginado).not.toHaveBeenCalled();
  });
});
