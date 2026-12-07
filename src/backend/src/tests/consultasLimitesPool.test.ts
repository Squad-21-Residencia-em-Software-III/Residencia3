import { beforeEach, describe, expect, it, vi } from 'vitest';

const { dbMock, criarChainMock } = vi.hoisted(() => {
  const criarChainMock = (dadosRetorno: unknown[] = []) => {
    const chain: Record<string, any> = {
      where: vi.fn(),
      whereIn: vi.fn(),
      whereNull: vi.fn(),
      leftJoin: vi.fn(),
      joinRaw: vi.fn(),
      as: vi.fn(),
      select: vi.fn(),
      from: vi.fn(),
      orderBy: vi.fn(),
      orderByRaw: vi.fn(),
      limit: vi.fn(),
      modify: vi.fn(),
    };
    chain.where.mockReturnValue(chain);
    chain.whereIn.mockReturnValue(chain);
    chain.whereNull.mockReturnValue(chain);
    chain.leftJoin.mockReturnValue(chain);
    chain.joinRaw.mockReturnValue(chain);
    chain.as.mockReturnValue(chain);
    chain.select.mockReturnValue(chain);
    chain.from.mockReturnValue(chain);
    chain.orderBy.mockReturnValue(chain);
    chain.orderByRaw.mockReturnValue(chain);
    chain.limit.mockResolvedValue(dadosRetorno);
    chain.modify.mockImplementation((callback: (consulta: typeof chain) => void) => { callback(chain); return chain; });
    return chain;
  };

  const dbMock: any = vi.fn();
  dbMock.select = vi.fn();
  dbMock.raw = vi.fn();
  dbMock.from = vi.fn();

  return { dbMock, criarChainMock };
});

vi.mock('../config/database', () => ({
  db: dbMock,
}));

import {
  abastecimentoModel,
  LIMITE_MAXIMO_ABASTECIMENTOS,
} from '../models/abastecimentoModel';
import {
  documentoModel,
  LIMITE_MAXIMO_DOCUMENTOS,
} from '../models/documentoModel';
import {
  manutencaoModel,
  LIMITE_MAXIMO_MANUTENCOES,
} from '../models/manutencaoModel';
import {
  multaModel,
  LIMITE_MAXIMO_MULTAS,
} from '../models/multaModel';
import {
  viagemModel,
  LIMITE_MAXIMO_VIAGENS,
} from '../models/viagemModel';

describe('Limites explícitos em consultas históricas e integridade sob carga concorrente', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('abastecimentoModel.listarPorVeiculo aplica limite padrão (200) e impede limites excessivos', async () => {
    const chainPadrao = criarChainMock([]);
    dbMock.mockReturnValueOnce(chainPadrao);

    await abastecimentoModel.listarPorVeiculo(10);

    // O histórico do veículo não traz abastecimentos excluídos logicamente
    expect(chainPadrao.whereNull).toHaveBeenCalledWith('excluido_em');
    expect(chainPadrao.orderBy).toHaveBeenNthCalledWith(1, 'data_abastecimento', 'desc');
    expect(chainPadrao.orderBy).toHaveBeenNthCalledWith(2, 'id', 'desc');
    expect(chainPadrao.limit).toHaveBeenCalledWith(LIMITE_MAXIMO_ABASTECIMENTOS);

    const chainTeto = criarChainMock([]);
    dbMock.mockReturnValueOnce(chainTeto);

    await abastecimentoModel.listarPorVeiculo(10, 5000);
    expect(chainTeto.limit).toHaveBeenCalledWith(LIMITE_MAXIMO_ABASTECIMENTOS);
  });

  it('manutencaoModel.listarPorVeiculo aplica limite explícito na consulta histórica', async () => {
    const chain = criarChainMock([]);
    dbMock.mockReturnValueOnce(chain);

    await manutencaoModel.listarPorVeiculo(4, 50);

    expect(chain.orderBy).toHaveBeenNthCalledWith(1, 'manutencoes.data_manutencao', 'desc');
    expect(chain.orderBy).toHaveBeenNthCalledWith(2, 'manutencoes.id', 'desc');
    expect(chain.limit).toHaveBeenCalledWith(50);

    const chainExcedente = criarChainMock([]);
    dbMock.mockReturnValueOnce(chainExcedente);

    await manutencaoModel.listarPorVeiculo(4, 9999);
    expect(chainExcedente.limit).toHaveBeenCalledWith(LIMITE_MAXIMO_MANUTENCOES);
  });

  it('multaModel.listar aplica ordenação determinística (data_infracao DESC, id DESC) e limite máximo', async () => {
    const base = criarChainMock([]);
    const externa = criarChainMock([]);
    dbMock.mockReturnValueOnce(base);
    dbMock.from.mockReturnValueOnce(externa);

    await multaModel.listar();

    expect(dbMock.from).toHaveBeenCalledWith(base);
    expect(base.as).toHaveBeenCalledWith('m');
    expect(externa.orderBy).toHaveBeenNthCalledWith(1, 'm.data_infracao', 'desc');
    expect(externa.orderBy).toHaveBeenNthCalledWith(2, 'm.id', 'desc');
    expect(externa.limit).toHaveBeenCalledWith(LIMITE_MAXIMO_MULTAS);

    const teto = criarChainMock([]);
    dbMock.mockReturnValueOnce(criarChainMock([]));
    dbMock.from.mockReturnValueOnce(teto);
    await multaModel.listar(5000);
    expect(teto.limit).toHaveBeenCalledWith(LIMITE_MAXIMO_MULTAS);
  });

  it('multaModel restringe a consulta aos veículos administrativos quando solicitado', async () => {
    const multas = criarChainMock([]);
    const veiculos = criarChainMock([]);
    const externa = criarChainMock([]);
    dbMock.mockReturnValueOnce(multas).mockReturnValueOnce(veiculos);
    dbMock.from.mockReturnValueOnce(externa);
    await multaModel.listar(50, true);
    expect(veiculos.where).toHaveBeenCalledWith('tipo_frota', 'ADMINISTRATIVA');
    expect(multas.whereIn).toHaveBeenCalledWith('multas.veiculo_id', veiculos);
    expect(externa.limit).toHaveBeenCalledWith(50);
  });

  it('viagemModel.listar aplica limite explícito sobre a união de viagens administrativas e ordens SVO', async () => {
    const chain = criarChainMock([]);
    dbMock.select.mockReturnValueOnce(chain);

    await viagemModel.listar(['ADMINISTRATIVA', 'SVO'], undefined, 1000);

    expect(chain.orderByRaw).toHaveBeenCalledWith('inicio_previsto DESC NULLS LAST, id DESC');
    expect(chain.limit).toHaveBeenCalledWith(LIMITE_MAXIMO_VIAGENS);
  });

  it('documentoModel.listarVencimentos parametriza a faixa de validade da CNH e o limite da consulta', async () => {
    dbMock.raw.mockResolvedValueOnce({ rows: [] });

    dbMock.raw.mockResolvedValueOnce({ rows: [] });
    await documentoModel.listarVencimentos({ hoje: '2026-11-28', frotas: ['ADMINISTRATIVA'], limite: 5000 });

    // SCRUM-403: uma consulta para a página e outra para o resumo do escopo inteiro
    expect(dbMock.raw).toHaveBeenCalledTimes(2);
    const [sql, bindings] = dbMock.raw.mock.calls[0] as [string, (string | number | null)[]];
    expect(sql).toContain('CASE WHEN m.validade_cnh BETWEEN ?::date AND ?::date THEN m.validade_cnh END');
    expect(sql).toContain('data_vencimento ASC, id ASC');
    expect(sql).toContain('LIMIT ? OFFSET ?');
    // SCRUM-309: o dia de referência vem do backend (Brasília), não de CURRENT_DATE
    expect(sql).not.toContain('CURRENT_DATE');
    expect(bindings).toEqual([
      'ADMINISTRATIVA', '2000-01-01', '2099-12-31', 'FROTA',
      '2026-11-28', '2026-11-28', '2026-11-28', 30,
      null, null, null,
      LIMITE_MAXIMO_DOCUMENTOS, 0,
    ]);
  });

  it('mantém integridade e respeita o teto de conexões simultâneas do pool sob rajada de carga (30 requisições / max=10)', async () => {
    const MAX_POOL = 10;
    const TOTAL_CARGA = 30;
    let conexoesAtivas = 0;
    let picoConexoesSimultaneas = 0;
    const filaEspera: Array<() => void> = [];

    const adquirirConexaoSimulada = async () => {
      if (conexoesAtivas >= MAX_POOL) {
        await new Promise<void>((resolve) => filaEspera.push(resolve));
      }
      conexoesAtivas += 1;
      if (conexoesAtivas > picoConexoesSimultaneas) {
        picoConexoesSimultaneas = conexoesAtivas;
      }
    };

    const liberarConexaoSimulada = () => {
      conexoesAtivas -= 1;
      const proximo = filaEspera.shift();
      if (proximo) proximo();
    };

    dbMock.mockImplementation(() => criarChainMock([]));
    dbMock.from.mockImplementation(() => {
      const chain = criarChainMock([{ id: 1, valor: 195.23, status_pagamento: 'PENDENTE' }]);
      chain.limit.mockImplementation(async () => {
        await adquirirConexaoSimulada();
        try {
          await new Promise((r) => setTimeout(r, 5));
          return [{ id: 1, valor: '195.23', status_pagamento: 'PENDENTE' }];
        } finally {
          liberarConexaoSimulada();
        }
      });
      return chain;
    });

    const resultados = await Promise.all(
      Array.from({ length: TOTAL_CARGA }, () => multaModel.listar(50))
    );

    expect(resultados).toHaveLength(TOTAL_CARGA);
    expect(picoConexoesSimultaneas).toBeLessThanOrEqual(MAX_POOL);
    expect(conexoesAtivas).toBe(0);
    for (const lista of resultados) {
      expect(lista[0]?.valor).toBe(195.23);
    }
  });
});
