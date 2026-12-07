import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import type { AutorizacaoAtual } from '../services/autorizacaoService';
import { PERFIS } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel.js';

type RegistroConsulta = {
  tabela: string;
  metodo: string;
  args: unknown[];
};

const { mockDb, consultas, dbState } = vi.hoisted(() => {
  const state = {
    veiculos: new Map<number, any>(),
    motoristas: new Map<number, any>(),
    motoristasPorUsuario: new Map<number, any>(),
    ultimoAbastecimento: null as any,
  };

  const queries: RegistroConsulta[] = [];

  const createQueryBuilder = (tabela: string) => {
    let whereConditions: Record<string, any> = {};

    const builder: any = {
      where: (arg1: any, arg2?: any) => {
        queries.push({ tabela, metodo: 'where', args: [arg1, arg2] });
        if (typeof arg1 === 'object') {
          whereConditions = { ...whereConditions, ...arg1 };
        } else if (typeof arg1 === 'string' && arg2 !== undefined) {
          whereConditions[arg1] = arg2;
        }
        return builder;
      },
      forUpdate: () => {
        queries.push({ tabela, metodo: 'forUpdate', args: [] });
        return builder;
      },
      whereNull: (coluna: string) => {
        queries.push({ tabela, metodo: 'whereNull', args: [coluna] });
        return builder;
      },
      orderBy: (col: string, dir: string) => {
        queries.push({ tabela, metodo: 'orderBy', args: [col, dir] });
        return builder;
      },
      first: async () => {
        queries.push({ tabela, metodo: 'first', args: [whereConditions] });
        if (tabela === 'veiculos') {
          return state.veiculos.get(whereConditions.id);
        }
        if (tabela === 'motoristas') {
          if (whereConditions.usuario_id !== undefined) {
            return state.motoristasPorUsuario.get(whereConditions.usuario_id);
          }
          if (whereConditions.id !== undefined) {
            return state.motoristas.get(whereConditions.id);
          }
        }
        if (tabela === 'abastecimentos') {
          return state.ultimoAbastecimento;
        }
        return undefined;
      },
    };
    return builder;
  };

  const db = Object.assign(
    vi.fn((tabela: string) => createQueryBuilder(tabela)),
    {
      raw: vi.fn(),
      transaction: vi.fn(async (callback: (trx: any) => Promise<any>) =>
        callback((tabela: string) => createQueryBuilder(tabela))
      ),
    }
  );

  return { mockDb: db, consultas: queries, dbState: state };
});

vi.mock('../config/database', () => ({
  db: mockDb,
}));

vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa({
      1: 'ADMINISTRADOR',
      999: 'GESTOR_FROTA',
      100: 'MOTORISTA_FROTA',
      888: 'MOTORISTA_FROTA',
      200: 'MOTORISTA_SVO',
    }),
  };
});

vi.mock('../models/abastecimentoModel', () => ({
  abastecimentoModel: {
    cadastrar: vi.fn(async (dados: any) => ({
      id: 99,
      ...dados,
      preco_por_litro: Number((dados.valor_total / dados.litros).toFixed(3)),
    })),
    buscarParaAtualizar: vi.fn(async () => dbState.ultimoAbastecimento),
    atualizar: vi.fn(),
    listarPorVeiculo: vi.fn(async (veiculoId: number) => [
      {
        id: 1,
        veiculo_id: veiculoId,
        motorista_id: 10,
        data_abastecimento: '2026-11-01',
        quilometragem: 40000,
        litros: 50,
        valor_total: 300,
        preco_por_litro: 6.0,
      },
    ]),
  },
}));

// Veículos vinculados ao motorista (viagens/ordens ativas): por padrão, o 1 para o
// motorista da frota (usuário 100) e o 2 para o motorista SVO (usuário 200)
vi.mock('../models/veiculoModel', () => ({
  veiculoModel: { idsVinculadosAoUsuarioMotorista: vi.fn() },
}));

vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: {
    registrar: vi.fn().mockResolvedValue(undefined),
  },
  MODULOS_AUDITORIA: {
    ABASTECIMENTOS: 'ABASTECIMENTOS',
  },
}));

import { abastecimentoService } from '../services/abastecimentoService';
import { abastecimentoModel } from '../models/abastecimentoModel';
import { veiculoModel } from '../models/veiculoModel';

describe('abastecimentoService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    consultas.length = 0;
    dbState.veiculos.clear();
    dbState.motoristas.clear();
    dbState.motoristasPorUsuario.clear();
    dbState.ultimoAbastecimento = null;
    vi.mocked(veiculoModel.idsVinculadosAoUsuarioMotorista).mockImplementation(async (usuarioId: number) =>
      usuarioId === 100 ? [1] : usuarioId === 200 ? [2] : []
    );

    // Configuração padrão
    dbState.veiculos.set(1, {
      id: 1,
      placa: 'ABC-1234',
      tipo_frota: 'ADMINISTRATIVA',
      status: 'DISPONIVEL',
    });
    dbState.veiculos.set(2, {
      id: 2,
      placa: 'SVO-9999',
      tipo_frota: 'SVO',
      status: 'DISPONIVEL',
    });
    dbState.veiculos.set(3, {
      id: 3,
      placa: 'INA-0000',
      tipo_frota: 'ADMINISTRATIVA',
      status: 'INATIVO',
    });

    dbState.motoristas.set(10, {
      id: 10,
      usuario_id: 100,
      tipo_motorista: 'FROTA',
      status: 'DISPONIVEL',
    });
    dbState.motoristasPorUsuario.set(100, {
      id: 10,
      usuario_id: 100,
      tipo_motorista: 'FROTA',
      status: 'DISPONIVEL',
    });

    dbState.motoristas.set(20, {
      id: 20,
      usuario_id: 200,
      tipo_motorista: 'SVO',
      status: 'DISPONIVEL',
    });
    dbState.motoristasPorUsuario.set(200, {
      id: 20,
      usuario_id: 200,
      tipo_motorista: 'SVO',
      status: 'DISPONIVEL',
    });
  });

  describe('criar', () => {
    const dadosBase = {
      veiculo_id: 1,
      motorista_id: 10,
      data_abastecimento: '2026-11-10',
      quilometragem: 50000,
      litros: 40,
      valor_total: 240,
      posto_combustivel: 'Posto Central',
    };

    it('deve permitir cadastro quando autor é GESTOR_FROTA', async () => {
      const autor = { id: 999, perfil: PERFIS.GESTOR_FROTA };
      const resultado = await abastecimentoService.criar(dadosBase, autor);

      expect(resultado).toBeDefined();
      expect(resultado.id).toBe(99);
      expect(abastecimentoModel.cadastrar).toHaveBeenCalledWith(dadosBase, autor.id, expect.anything());
    });

    it('deve usar o motorista do token e ignorar motorista_id do body para MOTORISTA_FROTA', async () => {
      const autor = { id: 100, perfil: PERFIS.MOTORISTA_FROTA };
      // Passando motorista_id: 999 no body, mas deve ser substituído pelo id 10 do motorista vinculado
      const resultado = await abastecimentoService.criar(
        { ...dadosBase, motorista_id: 999 },
        autor
      );

      expect(resultado).toBeDefined();
      expect(abastecimentoModel.cadastrar).toHaveBeenCalledWith(
        expect.objectContaining({ motorista_id: 10 }),
        autor.id,
        expect.anything()
      );
    });

    it('deve lançar 403 se o usuário motorista não tiver registro na tabela motoristas', async () => {
      const autor = { id: 888, perfil: PERFIS.MOTORISTA_FROTA }; // Sem motorista cadastrado

      await expect(
        abastecimentoService.criar(dadosBase, autor)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Usuário não possui vínculo ativo como motorista'),
      });
    });

    it('deve lançar 403 se o motorista estiver inativo', async () => {
      dbState.motoristasPorUsuario.set(100, {
        id: 10,
        usuario_id: 100,
        tipo_motorista: 'FROTA',
        status: 'INATIVO',
      });

      const autor = { id: 100, perfil: PERFIS.MOTORISTA_FROTA };

      await expect(
        abastecimentoService.criar(dadosBase, autor)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Motorista inativo não tem permissão'),
      });
    });

    it('deve lançar 403 se MOTORISTA_FROTA tentar abastecer veículo SVO', async () => {
      const autor = { id: 100, perfil: PERFIS.MOTORISTA_FROTA };

      await expect(
        abastecimentoService.criar({ ...dadosBase, veiculo_id: 2 }, autor)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Acesso não autorizado a veículo SVO'),
      });
    });

    it('deve lançar 403 se MOTORISTA_SVO tentar abastecer veículo da frota ADMINISTRATIVA', async () => {
      const autor = { id: 200, perfil: PERFIS.MOTORISTA_SVO };

      await expect(
        abastecimentoService.criar({ ...dadosBase, veiculo_id: 1 }, autor)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Você não tem permissão para registrar abastecimento neste veículo'),
      });
    });

    it('deve permitir MOTORISTA_SVO abastecer veículo SVO', async () => {
      const autor = { id: 200, perfil: PERFIS.MOTORISTA_SVO };

      const resultado = await abastecimentoService.criar(
        { ...dadosBase, veiculo_id: 2, motorista_id: 20 },
        autor
      );

      expect(resultado).toBeDefined();
      expect(abastecimentoModel.cadastrar).toHaveBeenCalledWith(
        expect.objectContaining({ veiculo_id: 2, motorista_id: 20 }),
        autor.id,
        expect.anything()
      );
    });

    it('deve lançar 403 se o motorista abastecer veículo sem viagem dele agendada ou em andamento', async () => {
      vi.mocked(veiculoModel.idsVinculadosAoUsuarioMotorista).mockResolvedValueOnce([]);
      const autor = { id: 100, perfil: PERFIS.MOTORISTA_FROTA };

      await expect(abastecimentoService.criar(dadosBase, autor)).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('não está vinculado a uma viagem sua'),
      });
      expect(abastecimentoModel.cadastrar).not.toHaveBeenCalled();
    });

    it('deve lançar 403 se o motorista trocar o veiculo_id para um veículo de outro motorista', async () => {
      // Veículo 4 é da frota administrativa, mas está numa viagem de outro motorista
      dbState.veiculos.set(4, { id: 4, placa: 'OUT-4444', tipo_frota: 'ADMINISTRATIVA', status: 'EM_USO' });
      const autor = { id: 100, perfil: PERFIS.MOTORISTA_FROTA };

      await expect(abastecimentoService.criar({ ...dadosBase, veiculo_id: 4 }, autor)).rejects.toMatchObject({
        statusCode: 403,
      });
      expect(veiculoModel.idsVinculadosAoUsuarioMotorista).toHaveBeenCalledWith(100, expect.anything());
    });

    it('não exige vínculo de viagem do Gestor de Frota', async () => {
      const autor = { id: 999, perfil: PERFIS.GESTOR_FROTA };

      await abastecimentoService.criar(dadosBase, autor);

      expect(veiculoModel.idsVinculadosAoUsuarioMotorista).not.toHaveBeenCalled();
    });

    it('deve lançar 400 se o veículo estiver INATIVO', async () => {
      const autor = { id: 1, perfil: PERFIS.ADMINISTRADOR };

      await expect(
        abastecimentoService.criar({ ...dadosBase, veiculo_id: 3 }, autor)
      ).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining('Não é permitido abastecer veículo inativo'),
      });
    });

    it('deve lançar 400 se a quilometragem for menor que a do último abastecimento', async () => {
      dbState.ultimoAbastecimento = { quilometragem: 60000 };
      const autor = { id: 1, perfil: PERFIS.ADMINISTRADOR };

      await expect(
        abastecimentoService.criar({ ...dadosBase, quilometragem: 55000 }, autor)
      ).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining('A quilometragem não pode ser menor que a do último abastecimento do veículo'),
      });
    });

    it('SCRUM-406: trava o veículo antes de ler o último abastecimento, dentro da transação', async () => {
      await abastecimentoService.criar(dadosBase, { id: 1, perfil: PERFIS.ADMINISTRADOR });

      const trava = consultas.findIndex((c) => c.tabela === 'veiculos' && c.metodo === 'forUpdate');
      const leituraKm = consultas.findIndex((c) => c.tabela === 'abastecimentos' && c.metodo === 'orderBy');
      expect(trava).toBeGreaterThanOrEqual(0);
      expect(leituraKm).toBeGreaterThan(trava);
    });

    it('deve lançar 403 se GESTOR_FROTA tentar abastecer veículo SVO', async () => {
      const autor = { id: 999, perfil: PERFIS.GESTOR_FROTA };

      await expect(
        abastecimentoService.criar({ ...dadosBase, veiculo_id: 2, motorista_id: 20 }, autor)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Acesso não autorizado a veículo SVO'),
      });
      expect(abastecimentoModel.cadastrar).not.toHaveBeenCalled();
    });

    it('SCRUM-406: relê status e tipo_frota sob a trava FOR UPDATE antes de validar competência e vínculos', async () => {
      dbState.veiculos.set(1, { id: 1, placa: 'ABC-1234', tipo_frota: 'ADMINISTRATIVA', status: 'INATIVO' });
      await expect(abastecimentoService.criar(dadosBase, { id: 1, perfil: PERFIS.ADMINISTRADOR })).rejects.toMatchObject({ statusCode: 400 });
      expect(abastecimentoModel.cadastrar).not.toHaveBeenCalled();

      const trava = consultas.findIndex((c) => c.tabela === 'veiculos' && c.metodo === 'forUpdate');
      expect(trava).toBeGreaterThanOrEqual(0);
    });
  });

  describe('atualizar', () => {
    it('não grava nem audita quando os campos enviados equivalem aos valores atuais', async () => {
      dbState.ultimoAbastecimento = {
        id: 70,
        veiculo_id: 1,
        motorista_id: 10,
        registrado_por_id: 999,
        data_abastecimento: '2026-12-01',
        quilometragem: 1000,
        litros: '30.00',
        valor_total: '180.00',
        posto_combustivel: 'Posto Sintético',
        excluido_em: null,
      };

      const resultado = await abastecimentoService.atualizar(70, {
        motorista_id: 10,
        litros: 30,
        posto_combustivel: ' Posto Sintético ',
      }, { id: 999, perfil: PERFIS.GESTOR_FROTA });

      expect(resultado.litros).toBe('30.00');
      expect(abastecimentoModel.atualizar).not.toHaveBeenCalled();
      expect(auditoriaModel.registrar).not.toHaveBeenCalled();
    });
    it('nega edição de registro legado sem autoria comprovada, mesmo com motorista associado', async () => {
      dbState.ultimoAbastecimento = {
        id: 70,
        veiculo_id: 1,
        motorista_id: 10,
        registrado_por_id: null,
        data_abastecimento: '2026-12-01',
        quilometragem: 1000,
        litros: 30,
        valor_total: 180,
        posto_combustivel: 'Posto Sintético',
        excluido_em: null,
      };

      await expect(abastecimentoService.atualizar(70, { litros: 31 }, {
        id: 100,
        perfil: PERFIS.MOTORISTA_FROTA,
      })).rejects.toMatchObject({ statusCode: 403 });
      expect(abastecimentoModel.atualizar).not.toHaveBeenCalled();
    });
  });

  describe('listarPorVeiculo', () => {
    const trx = mockDb as unknown as Knex.Transaction;
    function ator(id: number, operacao: 'ADM' | 'SVO', alcance: 'OPERACAO' | 'VINCULADO'): AutorizacaoAtual {
      return {
        id, ativo: true, nome: 'Teste', estadoClasse: 'ATIVO', perfilAcessoId: 1,
        perfilLegado: '', nomeClasse: 'Teste', codigoLegado: null, administradorOriginal: false,
        versaoPermissoes: 1,
        concessoes: [{
          permissao_id: 1, codigo: 'abastecimentos.consultar', modulo: 'abastecimentos',
          operacao, alcance, sensivel: false, reservada: false, bloqueada: false,
        }],
      };
    }

    it('deve permitir listagem por ADMINISTRADOR para qualquer veículo', async () => {
      const autor = ator(1, 'ADM', 'OPERACAO');
      const resultado = await abastecimentoService.listarPorVeiculo(1, autor, trx);

      expect(resultado).toHaveLength(1);
      expect(resultado[0].veiculo_id).toBe(1);
    });

    it('deve lançar 403 se MOTORISTA_FROTA tentar listar abastecimentos de veículo SVO', async () => {
      const autor = ator(100, 'ADM', 'VINCULADO');

      await expect(
        abastecimentoService.listarPorVeiculo(2, autor, trx)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Acesso não autorizado aos registros deste veículo'),
      });
    });

    it('deve lançar 403 se MOTORISTA_SVO tentar listar abastecimentos de veículo ADMINISTRATIVA', async () => {
      const autor = ator(200, 'SVO', 'VINCULADO');

      await expect(
        abastecimentoService.listarPorVeiculo(1, autor, trx)
      ).rejects.toMatchObject({
        statusCode: 403,
        message: expect.stringContaining('Acesso não autorizado aos registros deste veículo'),
      });
    });

    it('deve permitir ao motorista listar os abastecimentos de veículo vinculado a ele', async () => {
      const autor = ator(100, 'ADM', 'VINCULADO');

      await expect(abastecimentoService.listarPorVeiculo(1, autor, trx)).resolves.toHaveLength(1);
    });

    it('deve lançar 403 se o motorista listar abastecimentos de veículo não vinculado a ele', async () => {
      vi.mocked(veiculoModel.idsVinculadosAoUsuarioMotorista).mockResolvedValueOnce([]);
      const autor = ator(100, 'ADM', 'VINCULADO');

      await expect(abastecimentoService.listarPorVeiculo(1, autor, trx)).rejects.toMatchObject({ statusCode: 403 });
      expect(abastecimentoModel.listarPorVeiculo).not.toHaveBeenCalled();
    });

    it('deve lançar 404 se o veículo não existir', async () => {
      const autor = ator(1, 'ADM', 'OPERACAO');

      await expect(
        abastecimentoService.listarPorVeiculo(9999, autor, trx)
      ).rejects.toMatchObject({
        statusCode: 404,
        message: expect.stringContaining('Veículo não encontrado'),
      });
    });
  });
});

