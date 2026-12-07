import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EVENTO_SESSAO_EXPIRADA,
  EVENTO_AUTORIZACAO_ATUALIZADA,
  TIMEOUT_REFRESH_MS,
  TRAVA_COOKIE_AUTH,
  limparResiduosArmazenamento,
  request,
  tokenStorage,
  semReenvioAutomatico,
  CODIGO_SESSAO_RENOVADA,
} from './http';

const resposta = (status: number, corpo: unknown = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => corpo,
});

const autorizacao = (chamada: unknown[]) =>
  (chamada[1] as { headers: Record<string, string> }).headers.Authorization;

const credenciais = (chamada: unknown[]) =>
  (chamada[1] as { credentials?: RequestCredentials }).credentials;

describe('http: token em memória e silent refresh via cookie HttpOnly', () => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    document.cookie = 'csrfToken=; Max-Age=0; path=/';
    document.cookie = '__Host-csrfToken=; Max-Age=0; path=/';
    tokenStorage.clear();
  });

  it('mantém o access token apenas em memória, sem gravar no localStorage ou sessionStorage', () => {
    tokenStorage.set('token-em-ram');

    expect(tokenStorage.get()).toBe('token-em-ram');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('remove resíduos legados de tokens e chaves @fsph:* do localStorage e sessionStorage', () => {
    localStorage.setItem('fsph.token', 'velho-access');
    localStorage.setItem('fsph.refresh', 'velho-refresh');
    localStorage.setItem('@fsph:usuarios', '[]');
    sessionStorage.setItem('@fsph:agenda', '{}');
    localStorage.setItem('preferencia-ui', 'claro');

    limparResiduosArmazenamento();

    expect(localStorage.getItem('fsph.token')).toBeNull();
    expect(localStorage.getItem('fsph.refresh')).toBeNull();
    expect(localStorage.getItem('@fsph:usuarios')).toBeNull();
    expect(sessionStorage.getItem('@fsph:agenda')).toBeNull();
    // Preferências comuns sem relação não são removidas
    expect(localStorage.getItem('preferencia-ui')).toBe('claro');
  });

  it('envia credentials: include e Bearer token nas requisições autenticadas', async () => {
    tokenStorage.set('access-ativo');
    fetchMock.mockResolvedValueOnce(resposta(200, { ok: true }));

    await expect(request('GET', '/veiculos')).resolves.toEqual({ ok: true });

    expect(credenciais(fetchMock.mock.calls[0]!)).toBe('include');
    expect(autorizacao(fetchMock.mock.calls[0]!)).toBe('Bearer access-ativo');
  });

  it('envia o token CSRF do cookie nas mutações de autenticação', async () => {
    document.cookie = 'csrfToken=csrf-de-teste; path=/; SameSite=Strict';
    fetchMock.mockResolvedValueOnce(resposta(200, { token: 'access-novo' }));

    await request('POST', '/auth/refresh', { semAutenticacao: true });

    expect((fetchMock.mock.calls[0]![1] as { headers: Record<string, string> }).headers['X-CSRF-Token'])
      .toBe('csrf-de-teste');
  });

  it('renova a sessão via cookie no 401 e repete a requisição com o novo token', async () => {
    tokenStorage.set('access-expirado');
    document.cookie = 'csrfToken=csrf-refresh; path=/; SameSite=Strict';
    fetchMock
      .mockResolvedValueOnce(resposta(401, { erro: 'Token inválido ou expirado' }))
      .mockResolvedValueOnce(resposta(200, { token: 'access-novo' }))
      .mockResolvedValueOnce(resposta(200, { id: 1 }));

    await expect(request('GET', '/veiculos')).resolves.toEqual({ id: 1 });

    const chamadaRefresh = fetchMock.mock.calls[1]!;
    expect(String(chamadaRefresh[0])).toContain('/auth/refresh');
    expect(credenciais(chamadaRefresh)).toBe('include');
    expect((chamadaRefresh[1] as { headers: Record<string, string> }).headers['X-CSRF-Token'])
      .toBe('csrf-refresh');
    expect((chamadaRefresh[1] as { body?: string }).body).toBeUndefined();
    expect(autorizacao(fetchMock.mock.calls[2]!)).toBe('Bearer access-novo');
    expect(tokenStorage.get()).toBe('access-novo');
  });

  it('atualiza a autorização sem reenviar a ação nem aceitar respostas em trânsito', async () => {
    const usuario = { id: 1, nome: 'Pessoa', email: 'pessoa@exemplo.invalid', perfil: 'GESTOR_FROTA', tipo_usuario: 'GESTOR_FROTA', ativo: true } as const;
    const reatribuido = { ...usuario, perfil: 'SOLICITANTE', tipo_usuario: 'SOLICITANTE' } as const;
    tokenStorage.set('access-antigo', usuario, 1);
    let receber: (valor: ReturnType<typeof resposta>) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolver) => { receber = resolver; }))
      .mockResolvedValueOnce(resposta(401))
      .mockResolvedValueOnce(resposta(200, { token: 'access-novo', usuario: reatribuido, versaoAutorizacao: 2 }));
    const pendente = request('GET', '/documentos/vencimentos');
    const atualizar = vi.fn();
    window.addEventListener(EVENTO_AUTORIZACAO_ATUALIZADA, atualizar, { once: true });

    await expect(request('PATCH', '/usuarios/2', { body: { ativo: false } })).rejects.toMatchObject({ codigo: CODIGO_SESSAO_RENOVADA });
    expect(atualizar).toHaveBeenCalledWith(expect.objectContaining({ detail: reatribuido }));
    expect(tokenStorage.get()).toBe('access-novo');
    receber(resposta(200, { protegido: true }));
    await expect(pendente).rejects.toMatchObject({ codigo: 'REQUISICAO_CANCELADA' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('recusa a renovação quando o cookie passou a pertencer a outra conta', async () => {
    const usuario = { id: 1, nome: 'Pessoa', email: 'pessoa@exemplo.invalid', perfil: 'SOLICITANTE', tipo_usuario: 'SOLICITANTE', ativo: true } as const;
    tokenStorage.set('access-antigo', usuario, 1);
    fetchMock.mockResolvedValueOnce(resposta(401))
      .mockResolvedValueOnce(resposta(200, { token: 'token-outra-conta', usuario: { ...usuario, id: 2 }, versaoAutorizacao: 1 }));

    await expect(request('GET', '/solicitacoes-viagem/minhas')).rejects.toMatchObject({ status: 401 });
    expect(tokenStorage.get()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('coordena a renovação silenciosa pela trava fsph-auth-cookie entre abas e lê o CSRF mais recente antes de enviar', async () => {
    tokenStorage.set('access-expirado');
    document.cookie = 'csrfToken=csrf-antigo; path=/; SameSite=Strict';

    const locksOriginais = navigator.locks;
    const nomesTrava: string[] = [];
    let liberarOutraAba: () => void = () => undefined;
    const outraAbaEmCurso = new Promise<void>((resolve) => {
      liberarOutraAba = resolve;
    });

    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn(async (nome: string, cb: () => Promise<unknown>) => {
          nomesTrava.push(nome);
          await outraAbaEmCurso;
          return cb();
        }),
      },
    });

    try {
      fetchMock
        .mockResolvedValueOnce(resposta(401, { erro: 'Token inválido ou expirado' }))
        .mockResolvedValueOnce(resposta(200, { token: 'access-novo' }))
        .mockResolvedValueOnce(resposta(200, { ok: true }));

      const pendente = request('GET', '/veiculos');

      // Enquanto a outra aba segura a trava, o refresh ainda não foi disparado; ela atualiza o cookie CSRF e libera.
      await Promise.resolve();
      await Promise.resolve();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      document.cookie = 'csrfToken=csrf-atualizado-outra-aba; path=/; SameSite=Strict';
      liberarOutraAba();

      await expect(pendente).resolves.toEqual({ ok: true });
      expect(nomesTrava).toEqual([TRAVA_COOKIE_AUTH]);
      const chamadaRefresh = fetchMock.mock.calls[1]!;
      expect(String(chamadaRefresh[0])).toContain('/auth/refresh');
      expect((chamadaRefresh[1] as { headers: Record<string, string> }).headers['X-CSRF-Token']).toBe(
        'csrf-atualizado-outra-aba',
      );
    } finally {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: locksOriginais });
    }
  });

  it('não dispara /auth/refresh se a sessão mudar enquanto aguarda a trava fsph-auth-cookie', async () => {
    tokenStorage.set('access-expirado');
    const locksOriginais = navigator.locks;
    let liberarOutraAba: () => void = () => undefined;
    const outraAbaEmCurso = new Promise<void>((resolve) => {
      liberarOutraAba = resolve;
    });

    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn(async (_nome: string, cb: () => Promise<unknown>) => {
          await outraAbaEmCurso;
          return cb();
        }),
      },
    });

    try {
      fetchMock.mockResolvedValueOnce(resposta(401, { erro: 'Token inválido ou expirado' }));
      const pendente = request('GET', '/veiculos');
      await Promise.resolve();
      await Promise.resolve();
      tokenStorage.clear();
      liberarOutraAba();

      await expect(pendente).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: locksOriginais });
    }
  });

  it('aborta /auth/refresh após TIMEOUT_REFRESH_MS e libera a trava fsph-auth-cookie sem loop', async () => {
    vi.useFakeTimers();
    tokenStorage.set('access-expirado');
    let travaLiberada = false;
    const locksOriginais = navigator.locks;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn(async (_nome: string, cb: () => Promise<unknown>) => {
          try {
            return await cb();
          } finally {
            travaLiberada = true;
          }
        }),
      },
    });

    try {
      fetchMock
        .mockResolvedValueOnce(resposta(401, { erro: 'Token inválido ou expirado' }))
        .mockImplementationOnce(
          (_url: URL, init?: { signal?: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
            }),
        );

      const pendente = request('GET', '/veiculos');
      const capturado = pendente.catch((erro: unknown) => erro);

      await vi.advanceTimersByTimeAsync(TIMEOUT_REFRESH_MS + 50);

      await expect(capturado).resolves.toMatchObject({ status: 401 });
      expect(travaLiberada).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(tokenStorage.get()).toBeNull();
    } finally {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: locksOriginais });
      vi.useRealTimers();
    }
  });

  it('renova o token da fila e devolve o controle para revalidar sem repetir a mutação', async () => {
    tokenStorage.set('access-expirado');
    fetchMock
      .mockResolvedValueOnce(resposta(401))
      .mockResolvedValueOnce(resposta(200, { token: 'access-novo' }));
    const signal = semReenvioAutomatico(new AbortController().signal);
    await expect(request('PATCH', '/viagens/1/iniciar', { signal })).rejects.toMatchObject({
      codigo: CODIGO_SESSAO_RENOVADA,
    });
    expect(tokenStorage.get()).toBe('access-novo');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/auth/refresh');
  });

  it('faz uma única renovação para requisições simultâneas que recebem 401', async () => {
    tokenStorage.set('access-expirado');
    fetchMock.mockImplementation(async (url: URL, init: { headers: Record<string, string> }) => {
      if (String(url).includes('/auth/refresh')) return resposta(200, { token: 'access-novo' });
      return init.headers.Authorization === 'Bearer access-novo'
        ? resposta(200, { ok: true })
        : resposta(401);
    });

    await Promise.all([request('GET', '/veiculos'), request('GET', '/motoristas')]);

    const renovacoes = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/auth/refresh'),
    );
    expect(renovacoes).toHaveLength(1);
  });

  it('limpa a memória e dispara EVENTO_SESSAO_EXPIRADA quando a renovação falha', async () => {
    tokenStorage.set('access-expirado');
    const aoExpirar = vi.fn();
    window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    fetchMock.mockResolvedValueOnce(resposta(401)).mockResolvedValueOnce(resposta(401));

    await expect(request('GET', '/veiculos')).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokenStorage.get()).toBeNull();
    expect(aoExpirar).toHaveBeenCalledTimes(1);
    window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
  });

  it('não repete a requisição mais de uma vez se o novo token também receber 401', async () => {
    tokenStorage.set('access-expirado');
    fetchMock
      .mockResolvedValueOnce(resposta(401))
      .mockResolvedValueOnce(resposta(200, { token: 'access-novo' }))
      .mockResolvedValueOnce(resposta(401));

    await expect(request('GET', '/veiculos')).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(tokenStorage.get()).toBeNull();
  });

  it('não tenta renovar em requisições semAutenticacao (como o login)', async () => {
    tokenStorage.set('access-previo');
    fetchMock.mockResolvedValueOnce(resposta(401, { erro: 'E-mail ou senha inválidos' }));

    await expect(
      request('POST', '/auth/login', { body: {}, semAutenticacao: true }),
    ).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tokenStorage.get()).toBe('access-previo');
  });

  it('com o token de uma sessão que acabou, não renova nem derruba a sessão atual', async () => {
    tokenStorage.set('token-da-conta-seguinte');
    const aoExpirar = vi.fn();
    window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
    fetchMock.mockResolvedValueOnce(resposta(401));

    await expect(request('DELETE', '/x', { token: 'token-anterior' })).rejects.toMatchObject({
      status: 401,
    });

    expect(autorizacao(fetchMock.mock.calls[0]!)).toBe('Bearer token-anterior');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(aoExpirar).not.toHaveBeenCalled();
    expect(tokenStorage.get()).toBe('token-da-conta-seguinte');
    window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirar);
  });
});
