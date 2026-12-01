import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, EVENTO_SESSAO_EXPIRADA, request, tokenStorage } from './http';

const resposta = (
  status: number,
  corpo: unknown = {},
  cabecalhos: Record<string, string> = {},
) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => corpo,
  headers: { get: (nome: string) => cabecalhos[nome] ?? null },
});

const init = (chamada: unknown[]) =>
  chamada[1] as {
    headers: Record<string, string>;
    credentials?: RequestCredentials;
    cache?: RequestCache;
  };

describe('http: requisição pública (visitante anônimo)', () => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock;

  beforeEach(() => {
    vi.clearAllMocks();
    tokenStorage.clear();
  });

  it('não envia token nem cookies e não usa cache', async () => {
    tokenStorage.set('token-de-outra-sessao');
    fetchMock.mockResolvedValueOnce(resposta(200, { ok: true }));

    await request('POST', '/publico', { body: { a: 1 }, publico: true });

    const { headers, credentials, cache } = init(fetchMock.mock.calls[0]);
    expect(headers.Authorization).toBeUndefined();
    expect(credentials).toBe('omit');
    expect(cache).toBe('no-store');
  });

  it('em 401 não tenta renovar a sessão nem avisa "sessão expirada"', async () => {
    const aoExpirar = vi.fn();
    window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    fetchMock.mockResolvedValueOnce(resposta(401, { erro: 'Credencial inválida' }));

    await expect(request('POST', '/publico', { publico: true })).rejects.toBeInstanceOf(ApiError);

    expect(fetchMock).toHaveBeenCalledTimes(1); // sem chamada a /auth/refresh
    expect(aoExpirar).not.toHaveBeenCalled();
    window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
  });

  it('repassa cabeçalhos extras (ex.: chave de idempotência)', async () => {
    fetchMock.mockResolvedValueOnce(resposta(201, {}));

    const permitidos = {
      'Idempotency-Key': 'chave-1',
      'X-Prova-Tentativa': 'prova',
      'X-Credencial-Acompanhamento': 'credencial',
    };
    await request('POST', '/publico', {
      publico: true,
      token: 'interno',
      headers: { ...permitidos, aUtHoRiZaTiOn: 'Bearer interno', COOKIE: 'sessao=privada' },
    });

    expect(init(fetchMock.mock.calls[0]).headers).toEqual({
      Accept: 'application/json',
      ...permitidos,
    });
  });

  it('expõe o Retry-After do servidor em erros 429', async () => {
    fetchMock.mockResolvedValueOnce(
      resposta(429, { erro: 'Muitas tentativas' }, { 'Retry-After': '7' }),
    );

    const erro = await request('POST', '/publico', { publico: true }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ApiError);
    expect((erro as ApiError).status).toBe(429);
    expect((erro as ApiError).retryAfterSegundos).toBe(7);
  });

  it('sem Retry-After (ou sem cabeçalhos na resposta), retryAfterSegundos fica indefinido', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ erro: 'x' }) });

    const erro = await request('POST', '/publico', { publico: true }).catch((e: unknown) => e);

    expect((erro as ApiError).retryAfterSegundos).toBeUndefined();
  });

  describe('publicoComSessaoOpcional (SCRUM-272)', () => {
    it('sem token em memória envia como anônimo (sem Authorization, sem cookie, sem cache)', async () => {
      fetchMock.mockResolvedValueOnce(resposta(201, { protocolo: 'SVO-1' }));

      await request('POST', '/solicitacoes-svo/externas', {
        body: { ok: true },
        publicoComSessaoOpcional: true,
      });

      const { headers, credentials, cache } = init(fetchMock.mock.calls[0]);
      expect(headers.Authorization).toBeUndefined();
      expect(credentials).toBe('omit');
      expect(cache).toBe('no-store');
    });

    it('com token em memória envia Bearer sem cookies para o backend validar a regra C05', async () => {
      tokenStorage.set('token-sessao-ativa');
      fetchMock.mockResolvedValueOnce(
        resposta(403, { erro: 'Use o fluxo interno', codigo: 'USAR_FLUXO_INTERNO_SVO' }),
      );

      const erro = await request('POST', '/solicitacoes-svo/externas', {
        body: { ok: true },
        publicoComSessaoOpcional: true,
      }).catch((e: unknown) => e);

      const { headers, credentials, cache } = init(fetchMock.mock.calls[0]);
      expect(headers.Authorization).toBe('Bearer token-sessao-ativa');
      expect(credentials).toBe('omit');
      expect(cache).toBe('no-store');
      expect((erro as ApiError).status).toBe(403);
      expect((erro as ApiError).codigo).toBe('USAR_FLUXO_INTERNO_SVO');
    });

    it('em 401 com token expirado limpa sessão e avisa EVENTO_SESSAO_EXPIRADA sem chamar /auth/refresh', async () => {
      const aoExpirar = vi.fn();
      window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
      tokenStorage.set('token-expirado');
      fetchMock.mockResolvedValueOnce(resposta(401, { erro: 'Token inválido ou expirado' }));

      await expect(
        request('POST', '/solicitacoes-svo/externas', { publicoComSessaoOpcional: true }),
      ).rejects.toBeInstanceOf(ApiError);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(tokenStorage.get()).toBeNull();
      expect(aoExpirar).toHaveBeenCalledTimes(1);
      window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    });

    it('em 401 sem token (anônimo) não dispara EVENTO_SESSAO_EXPIRADA nem tenta /auth/refresh', async () => {
      const aoExpirar = vi.fn();
      window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
      fetchMock.mockResolvedValueOnce(resposta(401, { erro: 'Credencial inválida' }));

      await expect(
        request('POST', '/solicitacoes-svo/externas', { publicoComSessaoOpcional: true }),
      ).rejects.toBeInstanceOf(ApiError);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(aoExpirar).not.toHaveBeenCalled();
      window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    });

    it('em 403 USUARIO_INATIVO limpa a sessão local e dispara EVENTO_SESSAO_EXPIRADA sem refresh nem retry anônimo', async () => {
      const aoExpirar = vi.fn();
      window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
      tokenStorage.set('token-conta-desativada');
      fetchMock.mockResolvedValueOnce(
        resposta(403, {
          erro: 'Usuário inativo. Procure o administrador do sistema.',
          codigo: 'USUARIO_INATIVO',
        }),
      );

      await expect(
        request('POST', '/solicitacoes-svo/externas', { publicoComSessaoOpcional: true }),
      ).rejects.toMatchObject({ status: 403, codigo: 'USUARIO_INATIVO' });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(tokenStorage.get()).toBeNull();
      expect(aoExpirar).toHaveBeenCalledTimes(1);
      window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    });

    it('em 403 USAR_FLUXO_INTERNO_SVO preserva a sessão válida e não dispara EVENTO_SESSAO_EXPIRADA', async () => {
      const aoExpirar = vi.fn();
      window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
      tokenStorage.set('token-admin-valido');
      fetchMock.mockResolvedValueOnce(
        resposta(403, {
          erro: 'Utilize o fluxo interno.',
          codigo: 'USAR_FLUXO_INTERNO_SVO',
          contexto: { destino_interno: '/solicitacoes?aba=svo' },
        }),
      );

      await expect(
        request('POST', '/solicitacoes-svo/externas', { publicoComSessaoOpcional: true }),
      ).rejects.toMatchObject({ status: 403, codigo: 'USAR_FLUXO_INTERNO_SVO' });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(tokenStorage.get()).toBe('token-admin-valido');
      expect(aoExpirar).not.toHaveBeenCalled();
      window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    });

    it('resposta atrasada 403 USUARIO_INATIVO de sessão anterior não invalida nova sessão iniciada durante a requisição', async () => {
      const aoExpirar = vi.fn();
      window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
      tokenStorage.set('token-sessao-antiga');

      let resolverFetch!: (res: ReturnType<typeof resposta>) => void;
      fetchMock.mockReturnValueOnce(
        new Promise<ReturnType<typeof resposta>>((resolve) => {
          resolverFetch = resolve;
        }),
      );

      const promessa = request('POST', '/solicitacoes-svo/externas', {
        publicoComSessaoOpcional: true,
      });

      // Nova sessão iniciada enquanto a requisição anterior estava em voo
      tokenStorage.set('token-nova-sessao');

      resolverFetch(resposta(403, { erro: 'Usuário inativo.', codigo: 'USUARIO_INATIVO' }));

      await expect(promessa).rejects.toMatchObject({ status: 403, codigo: 'USUARIO_INATIVO' });
      expect(tokenStorage.get()).toBe('token-nova-sessao');
      expect(aoExpirar).not.toHaveBeenCalled();
      window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    });
  });
});
