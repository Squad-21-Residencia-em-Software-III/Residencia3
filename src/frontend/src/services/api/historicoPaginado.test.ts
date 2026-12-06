import { beforeEach, describe, expect, it, vi } from 'vitest';
import { abastecimentosApi } from './abastecimentosApi';
import { manutencoesApi } from './manutencoesApi';

// SCRUM-404: histórico consolidado, paginado e sem engolir falhas.
const fetchMock = vi.fn();
globalThis.fetch = fetchMock;

const pagina = (dados: unknown[], pag: number, totalPaginas: number) => ({
  ok: true, status: 200, json: async () => ({ dados, paginacao: { pagina: pag, limite: 500, total: 0, totalPaginas } }),
});
const url = (i: number) => new URL(String(fetchMock.mock.calls[i][0])).toString();

beforeEach(() => fetchMock.mockReset());

describe('abastecimentosApi.listarTodos', () => {
  it('percorre as páginas da consulta consolidada, sem uma requisição por veículo', async () => {
    fetchMock
      .mockResolvedValueOnce(pagina([{ id: 1, data_abastecimento: '2026-01-01' }], 1, 2))
      .mockResolvedValueOnce(pagina([{ id: 2, data_abastecimento: '2026-02-01' }], 2, 2));

    const lista = await abastecimentosApi.listarTodos();

    expect(lista.map((a) => a.id)).toEqual([2, 1]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(url(0)).toMatch(/\/api\/abastecimentos\?pagina=1&limite=500$/);
    expect(url(1)).toMatch(/pagina=2/);
  });

  it('falha de uma página sobe (não vira lista vazia)', async () => {
    fetchMock
      .mockResolvedValueOnce(pagina([{ id: 1, data_abastecimento: '2026-01-01' }], 1, 2))
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ erro: 'Serviço indisponível' }) });
    await expect(abastecimentosApi.listarTodos()).rejects.toThrow('Serviço indisponível');
  });

  it('falha de rede também sobe', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(abastecimentosApi.listarTodos()).rejects.toThrow(/conectar ao servidor/);
  });

  it('motorista: consulta os veículos informados um por vez, filtrando pelo veículo', async () => {
    fetchMock.mockResolvedValueOnce(pagina([], 1, 1)).mockResolvedValueOnce(pagina([], 1, 1));
    await abastecimentosApi.listarTodos([7, 8]);
    expect(url(0)).toContain('veiculo_id=7');
    expect(url(1)).toContain('veiculo_id=8');
  });

  it('para com erro explícito se houver páginas demais', async () => {
    fetchMock.mockResolvedValue(pagina([], 1, 999));
    await expect(abastecimentosApi.listarTodos()).rejects.toThrow(/registros demais/);
    expect(fetchMock).toHaveBeenCalledTimes(50);
  });
});

describe('manutencoesApi', () => {
  it('listarPorVeiculo lê todas as páginas do veículo (acima de 200)', async () => {
    const lote = (ini: number) => Array.from({ length: 500 }, (_, i) => ({ id: ini + i, data_manutencao: '2026-01-01' }));
    fetchMock.mockResolvedValueOnce(pagina(lote(0), 1, 2)).mockResolvedValueOnce(pagina(lote(500).slice(0, 10), 2, 2));
    const lista = await manutencoesApi.listarPorVeiculo(3);
    expect(lista).toHaveLength(510);
    expect(url(0)).toMatch(/\/api\/manutencoes\?pagina=1&limite=500&veiculo_id=3$/);
  });

  it('listarPaginado envia todos os filtros e o AbortSignal numa única requisição', async () => {
    fetchMock.mockResolvedValueOnce(pagina([{ id: 10 }], 2, 5));
    const controller = new AbortController();
    await manutencoesApi.listarPaginado(
      {
        pagina: 2,
        limite: 10,
        veiculo_id: 7,
        tipo_manutencao: 'CORRETIVA',
        status: 'EM_ANDAMENTO',
        data_inicio: '2026-01-01',
        data_fim: '2026-06-30',
        busca: 'freio',
      },
      { signal: controller.signal },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const chamadaUrl = url(0);
    expect(chamadaUrl).toContain('/api/manutencoes?');
    expect(chamadaUrl).toContain('pagina=2');
    expect(chamadaUrl).toContain('limite=10');
    expect(chamadaUrl).toContain('veiculo_id=7');
    expect(chamadaUrl).toContain('tipo_manutencao=CORRETIVA');
    expect(chamadaUrl).toContain('status=EM_ANDAMENTO');
    expect(chamadaUrl).toContain('data_inicio=2026-01-01');
    expect(chamadaUrl).toContain('data_fim=2026-06-30');
    expect(chamadaUrl).toContain('busca=freio');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ signal: controller.signal });
  });
});

describe('abastecimentosApi.listarPaginado', () => {
  it('envia filtros de período, veículo e busca numa única requisição', async () => {
    fetchMock.mockResolvedValueOnce(pagina([{ id: 1 }], 3, 60));
    await abastecimentosApi.listarPaginado({
      pagina: 3,
      limite: 20,
      veiculo_id: 9,
      data_inicio: '2026-03-01',
      data_fim: '2026-03-31',
      busca: 'Shell',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const chamadaUrl = url(0);
    expect(chamadaUrl).toContain('/api/abastecimentos?');
    expect(chamadaUrl).toContain('pagina=3');
    expect(chamadaUrl).toContain('limite=20');
    expect(chamadaUrl).toContain('veiculo_id=9');
    expect(chamadaUrl).toContain('data_inicio=2026-03-01');
    expect(chamadaUrl).toContain('data_fim=2026-03-31');
    expect(chamadaUrl).toContain('busca=Shell');
  });
});
