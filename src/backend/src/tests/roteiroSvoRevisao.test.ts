import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../constants/perfis';
import { ORDENS_SVO_COM_RESERVA } from '../constants/statusOrdemSvo';

const mocks = vi.hoisted(() => {
  const ordemChamadas: string[] = [];
  const mapaRota = vi.fn(async () => {
    ordemChamadas.push('mapas.rota');
    return { metodo: 'OSRM', distanciaMetros: 2500, geometria: 'abc' };
  });
  const transaction = vi.fn(async (cb: (trx: any) => Promise<unknown>) => {
    ordemChamadas.push('db.transaction');
    return cb(mocks.trxAtual);
  });
  return {
    ordemChamadas,
    mapaRota,
    transaction,
    trxAtual: null as any,
  };
});

vi.mock('../config/database', () => ({
  db: { transaction: mocks.transaction },
}));

vi.mock('../services/mapasService', () => ({
  criarMapasService: () => ({ rota: mocks.mapaRota }),
}));

vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar: vi.fn() },
  MODULOS_AUDITORIA: { VIAGENS: 'VIAGENS' },
}));
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn(async () => true) } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa({
      1: 'GESTOR_SVO',
      99: 'INTEGRANTE_SVO',
    }),
  };
});

import { roteiroSvoService } from '../services/roteiroSvoService';

const sede = {
  endereco: 'Sede SVO',
  coordenadas: { latitude: -10.9098, longitude: -37.0931 },
};

describe('Ajustes de revisão do roteiro SVO (SCRUM-283)', () => {
  beforeEach(() => {
    mocks.ordemChamadas.length = 0;
    mocks.mapaRota.mockClear();
    mocks.transaction.mockClear();
  });

  it('calcula estimativa de rota antes de abrir transação e travar a agenda SVO', async () => {
    const trx = Object.assign(
      (tabela: string) => {
        if (tabela === 'deslocamentos_svo') {
          const q = {
            where: () => q,
            forUpdate: () => q,
            first: async () => ({
              id: 5,
              veiculo_id: 2,
              motorista_id: 3,
              status: 'CONCLUIDO',
              versao_roteiro_saida: 1,
            }),
          };
          return q;
        }
        return {};
      },
      {
        raw: vi.fn(async () => {
          mocks.ordemChamadas.push('travarAgendaSvo');
          return { rows: [] };
        }),
      }
    );
    mocks.trxAtual = trx;

    await expect(
      roteiroSvoService.salvar(
        5,
        {
          versao: 1,
          justificativa: 'Revisão',
          roteiro: {
            origem: sede,
            etapas: [
              { ordemId: 10, tipo: 'COLETA', endereco: 'Hospital A', coordenadas: { latitude: -10.91, longitude: -37.09 } },
              { ordemId: 10, tipo: 'ENTREGA', endereco: 'Sede SVO', coordenadas: { latitude: -10.92, longitude: -37.08 } },
            ],
            destinoFinal: sede,
            retornarOrigem: false,
          },
        },
        { id: 1, perfil: PERFIS.GESTOR_SVO }
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mocks.ordemChamadas).toEqual(['mapas.rota', 'db.transaction', 'travarAgendaSvo']);
  });

  it('filtra visão do integrante por ordens com reserva ativa (exclui concluídas/canceladas)', async () => {
    let statusFiltrados: readonly string[] | undefined;
    const trx = (tabela: string) => {
      if (tabela === 'deslocamentos_svo') {
        const q = {
          where: () => q,
          forShare: () => q,
          first: async () => ({
            id: 5,
            veiculo_id: 2,
            motorista_id: 3,
            status: 'EM_CURSO',
            versao_roteiro_saida: 1,
          }),
        };
        return q;
      }
      if (tabela === 'ordens_svo_integrantes as i') {
        const q = { whereRaw: () => q, where: () => q, whereNull: () => q };
        return q;
      }
      const q = {
        join: () => q,
        where: () => q,
        whereIn: (coluna: string, valores: readonly string[]) => {
          if (coluna === 'o.status') statusFiltrados = valores;
          return q;
        },
        whereExists: () => q,
        modify: () => q,
        orderBy: () => q,
        first: async () => undefined,
        select: async () => [],
      };
      return q;
    };
    mocks.trxAtual = trx;

    await expect(
      roteiroSvoService.consultar(5, { id: 99, perfil: PERFIS.INTEGRANTE_SVO })
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(statusFiltrados).toEqual(ORDENS_SVO_COM_RESERVA);
  });
});
