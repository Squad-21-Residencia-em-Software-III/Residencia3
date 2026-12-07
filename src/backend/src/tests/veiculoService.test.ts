import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDb, mockTrx, estado } = vi.hoisted(() => {
  const estado = {
    ocupacao: 0 as number | string | null,
    consultas: [] as string[],
  };

  const trx: any = vi.fn((tabela: string) => {
    estado.consultas.push(tabela);
    const consulta: Record<string, any> = {};
    for (const metodo of [
      'where',
      'whereIn',
      'whereNull',
      'join',
      'leftJoin',
      'groupBy',
      'select',
      'forUpdate',
    ]) {
      consulta[metodo] = () => consulta;
    }
    consulta.first = async () => ({ id: 10 });
    consulta.select = async () => {
      if (tabela !== 'ordens_svo') return [];
      if (estado.ocupacao == null) return [];
      return [
        {
          status: 'ALOCADA',
          inicio_previsto: null,
          fim_previsto: null,
          capacidade_utilizada: Number(estado.ocupacao),
          pico_cabine: Number(estado.ocupacao),
        },
      ];
    };
    consulta.then = (resolve: Function, reject?: Function) =>
      consulta.select().then(resolve as any, reject as any);
    return consulta;
  });

  trx.raw = vi.fn(async () => undefined);

  return {
    estado,
    mockTrx: trx,
    mockDb: { transaction: vi.fn(async (callback: Function) => callback(trx)) },
  };
});

vi.mock('../config/database', () => ({ db: mockDb }));
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn(async () => true) } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa({
      1: 'ADMINISTRADOR',
      2: 'GESTOR_FROTA',
      3: 'GESTOR_SVO',
      100: 'MOTORISTA_FROTA',
      101: 'MOTORISTA_SVO',
    }),
  };
});

vi.mock('../services/autorizacaoService', async (importOriginal) => {
  const original = await importOriginal<typeof import('../services/autorizacaoService')>();
  return { ...original, vinculacaoUnidadeSvo: async () => true,
    carregarAutorizacaoDaSessao: async (token: string) => ({ id: 1, ativo: true, estadoClasse: 'ATIVO',
      concessoes: (token === 'ADMINISTRADOR' ? ['ADM', 'SVO'] : token === 'GESTOR_SVO' ? ['SVO'] :
        token === 'GESTOR_FROTA' ? ['ADM'] : []).map((operacao) => ({ codigo: 'veiculos.criar', operacao,
        alcance: token === 'GESTOR_SVO' ? 'UNIDADES' : 'OPERACAO' })) }),
  };
});

vi.mock('../services/agendaSvoService', () => ({
  travarAgendaSvo: vi.fn(async () => undefined),
}));

vi.mock('../models/veiculoModel', () => ({
  veiculoModel: {
    buscarPorId: vi.fn(),
    buscarParaAtualizar: vi.fn(),
    buscarPorPlaca: vi.fn(),
    cadastrarVeiculo: vi.fn(),
    atualizarVeiculo: vi.fn(),
    listarVeiculos: vi.fn(async () => []),
    listarParaGestorSvo: vi.fn(async () => []),
    listarFrotaAdministrativa: vi.fn(async () => []),
    idsVinculadosAoUsuarioMotorista: vi.fn(async () => [4, 9]),
  },
}));

vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar: vi.fn() },
  MODULOS_AUDITORIA: { VEICULOS: 'VEICULOS' },
}));

import { veiculoService } from '../services/veiculoService';
import { PERFIS } from '../constants/perfis';
import { veiculoModel } from '../models/veiculoModel';
import { auditoriaModel } from '../models/auditoriaModel';

const veiculoSvo = {
  id: 10,
  placa: 'ABC1D23',
  modelo: 'Rabecão',
  tipo_frota: 'SVO',
  capacidade_maxima: 4,
  lotacao_cabine: 3,
  km_atual: 1000,
  status: 'RESERVADO',
};

describe('veiculoService.atualizar - capacidade SVO', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    estado.ocupacao = 0;
    estado.consultas = [];
    mockTrx.raw.mockResolvedValue(undefined);

    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue(veiculoSvo as any);
    vi.mocked(veiculoModel.atualizarVeiculo).mockImplementation(
      async (_id, dados) => ({ ...veiculoSvo, ...dados }) as any
    );
  });

  it('impede gestor de frota de alterar SVO e gestor SVO de alterar veículo administrativo', async () => {
    await expect(veiculoService.atualizar(10, { modelo: 'Teste' }, 2, PERFIS.GESTOR_FROTA)).rejects.toMatchObject({ statusCode: 403 });
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue({ ...veiculoSvo, tipo_frota: 'ADMINISTRATIVA' } as any);
    await expect(veiculoService.atualizar(10, { tipo_frota: 'SVO', lotacao_cabine: 2 }, 3, PERFIS.GESTOR_SVO)).rejects.toMatchObject({ statusCode: 403 });
    expect(veiculoModel.atualizarVeiculo).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('permite gestor SVO atualizar SVO e impede alteração da frota', async () => {
    await expect(veiculoService.atualizar(10, { modelo: 'Novo' }, 3, PERFIS.GESTOR_SVO)).resolves.toMatchObject({ modelo: 'Novo' });
    await expect(veiculoService.atualizar(10, { tipo_frota: 'ADMINISTRATIVA' }, 3, PERFIS.GESTOR_SVO)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('nega cadastro de frota incompatível e perfil sem competência', async () => {
    const dados = { placa: 'ABC1D23', modelo: 'Van', tipo_frota: 'SVO' as const, capacidade_maxima: 2, lotacao_cabine: 2, km_atual: 0 };
    await expect(veiculoService.criar(dados, PERFIS.GESTOR_FROTA)).rejects.toMatchObject({ statusCode: 403 });
    await expect(veiculoService.criar({ ...dados, tipo_frota: 'ADMINISTRATIVA' }, PERFIS.GESTOR_SVO)).rejects.toMatchObject({ statusCode: 403 });
    await expect(veiculoService.criar(dados, PERFIS.SOLICITANTE)).rejects.toMatchObject({ statusCode: 403 });
    expect(veiculoModel.cadastrarVeiculo).not.toHaveBeenCalled();
  });

  it('deve permitir cadastrar veículo SVO com lotação de cabine', async () => {
    vi.mocked(veiculoModel.buscarPorPlaca).mockResolvedValue(undefined);
    vi.mocked(veiculoModel.cadastrarVeiculo).mockResolvedValue({
      id: 15,
      placa: 'XYZ9K88',
      modelo: 'Fiorino SVO',
      tipo_frota: 'SVO',
      capacidade_maxima: 2,
      lotacao_cabine: 3,
      km_atual: 100,
      status: 'DISPONIVEL',
    } as any);

    const resultado = await veiculoService.criar(
      {
        placa: 'XYZ9K88',
        modelo: 'Fiorino SVO',
        tipo_frota: 'SVO',
        capacidade_maxima: 2,
        lotacao_cabine: 3,
        km_atual: 100,
      },
      PERFIS.ADMINISTRADOR
    );

    expect(resultado).toMatchObject({
      capacidade_maxima: 2,
      lotacao_cabine: 3,
    });
  });

  it('deve bloquear capacidade menor que a ocupação atual', async () => {
    estado.ocupacao = '3';

    await expect(
      veiculoService.atualizar(10, { capacidade_maxima: 2 } as any, 1, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(veiculoModel.atualizarVeiculo).not.toHaveBeenCalled();
  });

  it('deve permitir capacidade igual à ocupação atual', async () => {
    estado.ocupacao = 3;

    await expect(veiculoService.atualizar(10, { capacidade_maxima: 3 } as any, 1, PERFIS.ADMINISTRADOR)).resolves.toMatchObject({
      capacidade_maxima: 3,
    });
    expect(estado.consultas).toContain('ordens_svo');
  });

  it('deve permitir reduzir a capacidade sem ordens ativas', async () => {
    estado.ocupacao = null;

    await expect(veiculoService.atualizar(10, { capacidade_maxima: 1 } as any, 1, PERFIS.ADMINISTRADOR)).resolves.toMatchObject({
      capacidade_maxima: 1,
    });
  });

  it('altera a cabine sem modificar a capacidade e registra auditoria', async () => {
    const resultado = await veiculoService.atualizar(10, { lotacao_cabine: 5 }, 1, PERFIS.ADMINISTRADOR);
    expect(resultado).toMatchObject({ capacidade_maxima: 4, lotacao_cabine: 5 });
    expect(veiculoModel.buscarParaAtualizar).toHaveBeenCalledWith(10, mockTrx);
    expect(auditoriaModel.registrar).toHaveBeenCalledWith(expect.objectContaining({ usuario_id: 1, modulo: 'VEICULOS' }), mockTrx);
  });

  it('preserva a cabine desconhecida ao editar um veículo legado', async () => {
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue({ ...veiculoSvo, lotacao_cabine: null } as any);
    vi.mocked(veiculoModel.atualizarVeiculo).mockImplementation(async (_id, dados) => ({ ...veiculoSvo, lotacao_cabine: null, ...dados }) as any);
    const resultado = await veiculoService.atualizar(10, { capacidade_maxima: 2 }, 1, PERFIS.ADMINISTRADOR);
    expect(resultado).toMatchObject({ capacidade_maxima: 2, lotacao_cabine: null });
    expect(veiculoModel.atualizarVeiculo).toHaveBeenCalledWith(10, { capacidade_maxima: 2 }, mockTrx);
  });

  it('rejeita conversão administrativa para SVO sem cabine conhecida', async () => {
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue({ ...veiculoSvo, tipo_frota: 'ADMINISTRATIVA', lotacao_cabine: null } as any);
    await expect(veiculoService.atualizar(10, { tipo_frota: 'SVO' }, 1, PERFIS.ADMINISTRADOR)).rejects.toMatchObject({ statusCode: 400 });
    expect(veiculoModel.atualizarVeiculo).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('permite conversão administrativa para SVO com cabine válida e audita', async () => {
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue({ ...veiculoSvo, tipo_frota: 'ADMINISTRATIVA', lotacao_cabine: null } as any);
    await veiculoService.atualizar(10, { tipo_frota: 'SVO', lotacao_cabine: 3 }, 1, PERFIS.ADMINISTRADOR);
    expect(veiculoModel.atualizarVeiculo).toHaveBeenCalledWith(10, { tipo_frota: 'SVO', lotacao_cabine: 3 }, mockTrx);
    expect(auditoriaModel.registrar).toHaveBeenCalledOnce();
  });

  it('aceita cabine válida já registrada ao converter para SVO', async () => {
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue({ ...veiculoSvo, tipo_frota: 'ADMINISTRATIVA', lotacao_cabine: 2 } as any);
    await expect(veiculoService.atualizar(10, { tipo_frota: 'SVO' }, 1, PERFIS.ADMINISTRADOR)).resolves.toBeDefined();
  });

  it('deve impedir que o veículo saia da frota SVO com ordens ativas', async () => {
    estado.ocupacao = 1;

    await expect(
      veiculoService.atualizar(10, { tipo_frota: 'ADMINISTRATIVA' } as any, 1, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(veiculoModel.atualizarVeiculo).not.toHaveBeenCalled();
  });

  it('não deve consultar ordens quando capacidade e frota não mudam', async () => {
    await veiculoService.atualizar(10, { modelo: 'Outro', capacidade_maxima: 4 } as any, 1, PERFIS.ADMINISTRADOR);

    expect(estado.consultas).toEqual([]);
    expect(veiculoModel.atualizarVeiculo).toHaveBeenCalled();
  });

  it('deve ler e bloquear o veículo dentro da transação, sem leitura prévia', async () => {
    await veiculoService.atualizar(10, { modelo: 'Outro' } as any, 1, PERFIS.ADMINISTRADOR);

    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    expect(veiculoModel.buscarParaAtualizar).toHaveBeenCalledWith(10, mockTrx);
    expect(veiculoModel.buscarPorId).not.toHaveBeenCalled();
  });

  it('deve retornar 404 quando o veículo não existe', async () => {
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue(undefined);

    await expect(veiculoService.atualizar(99, { modelo: 'Outro' } as any, 1, PERFIS.ADMINISTRADOR)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(veiculoModel.atualizarVeiculo).not.toHaveBeenCalled();
  });

  it('deve validar com o estado atual do banco, não com o que o cliente supõe', async () => {
    vi.mocked(veiculoModel.buscarParaAtualizar).mockResolvedValue({ ...veiculoSvo, capacidade_maxima: 3 } as any);
    estado.ocupacao = 3;

    await expect(veiculoService.atualizar(10, { capacidade_maxima: 4 } as any, 1, PERFIS.ADMINISTRADOR)).resolves.toMatchObject({
      capacidade_maxima: 4,
    });
    expect(estado.consultas).toContain('ordens_svo');
  });
});

describe('veiculoService.listar (veículos vinculados ao motorista)', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [100, 'MOTORISTA_FROTA'],
    [101, 'MOTORISTA_SVO'],
  ] as const)('%s recebe só os veículos das próprias viagens ativas', async (id, perfil) => {
    await veiculoService.listar({ id, perfil });

    expect(veiculoModel.idsVinculadosAoUsuarioMotorista).toHaveBeenCalledWith(id);
    expect(veiculoModel.listarVeiculos).toHaveBeenCalledWith([4, 9]);
  });

  it('motorista sem viagem ativa recebe lista vazia, não a frota inteira', async () => {
    vi.mocked(veiculoModel.idsVinculadosAoUsuarioMotorista).mockResolvedValueOnce([]);

    await veiculoService.listar({ id: 100, perfil: 'MOTORISTA_FROTA' });

    expect(veiculoModel.listarVeiculos).toHaveBeenCalledWith([]);
  });

  it.each([
    [1, 'ADMINISTRADOR'],
    [2, 'GESTOR_FROTA'],
    [3, 'GESTOR_SVO'],
  ] as const)('%s recebe a consulta adequada ao perfil', async (id, perfil) => {
    await veiculoService.listar({ id, perfil });

    expect(veiculoModel.idsVinculadosAoUsuarioMotorista).not.toHaveBeenCalled();
    if (perfil === 'ADMINISTRADOR') expect(veiculoModel.listarVeiculos).toHaveBeenCalledWith();
    if (perfil === 'GESTOR_FROTA') expect(veiculoModel.listarFrotaAdministrativa).toHaveBeenCalledWith();
    if (perfil === 'GESTOR_SVO') expect(veiculoModel.listarParaGestorSvo).toHaveBeenCalledWith();
  });
});