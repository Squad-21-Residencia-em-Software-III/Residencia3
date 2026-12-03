import { beforeEach, describe, expect, it, vi } from 'vitest';
import { unidadesApi } from './unidadesApi';

const fetchMock = vi.fn();
globalThis.fetch = fetchMock;

const LOCALIZACAO = {
  id: 2,
  nome: 'HEMOSE',
  tipo: 'ADMINISTRATIVA',
  endereco: 'Av. Augusto Franco, 1200, Aracaju',
  latitude: -10.9167,
  longitude: -37.0772,
  versao_localizacao: 3,
  versao: 3,
};

describe('unidadesApi — localização (SCRUM-279)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('consulta GET /api/unidades/:id/localizacao', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => LOCALIZACAO });

    const resposta = await unidadesApi.buscarLocalizacao(2);

    expect(resposta.versao).toBe(3);
    const url = fetchMock.mock.calls[0][0] as URL;
    expect(url.pathname).toBe('/api/unidades/2/localizacao');
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('GET');
  });

  it('envia PATCH com os campos alterados e a versão esperada', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ...LOCALIZACAO, versao_localizacao: 4, versao: 4 }),
    });

    const resposta = await unidadesApi.atualizarLocalizacao(2, {
      endereco: 'Rua Nova, 10, Aracaju',
      latitude: -10.91,
      longitude: -37.07,
      versao_esperada: 3,
    });

    expect(resposta.versao).toBe(4);
    const url = fetchMock.mock.calls[0][0] as URL;
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(url.pathname).toBe('/api/unidades/2/localizacao');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({
      endereco: 'Rua Nova, 10, Aracaju',
      latitude: -10.91,
      longitude: -37.07,
      versao_esperada: 3,
    });
  });

  it('propaga o 409 de conflito de versão com o código de negócio', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({
        erro: 'Conflito de versão ao atualizar localização da unidade',
        codigo: 'CONFLITO_VERSAO_LOCALIZACAO',
      }),
    });

    await expect(
      unidadesApi.atualizarLocalizacao(2, { endereco: 'Rua Nova, 10', versao_esperada: 1 }),
    ).rejects.toMatchObject({ status: 409, codigo: 'CONFLITO_VERSAO_LOCALIZACAO' });
  });
});
