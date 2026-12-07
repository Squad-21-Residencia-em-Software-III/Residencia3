import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../services/authService', () => ({
  authService: {
    login: vi.fn(),
    usuarioDoToken: vi.fn(),
    renovarSessao: vi.fn(),
    alterarPropriaSenha: vi.fn(),
  },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

import { app } from '../app';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import { authService } from '../services/authService';

const ORIGEM_FRONT = 'http://localhost:5173';
const ORIGEM_MALICIOSA = 'https://site-malicioso.example';
const REFRESH = 'refresh.token.secreto';

const usuario = { id: 7, nome: 'Gestor', email: 'g@exemplo.com', perfil: 'GESTOR_FROTA', tipo_usuario: 'GESTOR_FROTA', ativo: true };
const resposta = {
  token: 'novo.access.token',
  tipo: 'Bearer',
  expiraEm: '2h',
  sessaoExpiraEm: '2026-11-13T20:00:00.000Z',
  usuario,
};
const sessao = () => ({ resposta, refreshToken: REFRESH, sessaoExp: Math.floor(Date.now() / 1000) + 3600 });

const cookieRefresh = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('refreshToken='));
const cookieCsrf = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.includes('csrfToken='));

const ambiente = env as { cookieSecure: boolean };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authService.login).mockResolvedValue(sessao() as never);
  vi.mocked(authService.usuarioDoToken).mockResolvedValue(usuario as never);
  vi.mocked(authService.renovarSessao).mockResolvedValue(sessao() as never);
  vi.mocked(authService.alterarPropriaSenha).mockResolvedValue(sessao() as never);
});

afterEach(() => {
  ambiente.cookieSecure = false;
});

describe('Middleware autenticar', () => {
  it('aceita o esquema Bearer sem diferenciar maiúsculas', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', 'bearer abc.def.ghi');

    expect(res.status).toBe(200);
    expect(authService.usuarioDoToken).toHaveBeenCalledWith('abc.def.ghi');
  });

  it.each([undefined, 'Basic abc', 'Bearer', 'Bearer ', 'Bearer abc def', 'abc.def.ghi'])(
    'rejeita cabeçalho Authorization malformado: %s',
    async (cabecalho) => {
      const requisicao = request(app).get('/api/auth/me');
      const res = await (cabecalho === undefined ? requisicao : requisicao.set('Authorization', cabecalho));

      expect(res.status).toBe(401);
      expect(authService.usuarioDoToken).not.toHaveBeenCalled();
    }
  );

  it('não aceita o refresh token do cookie como autenticação', async () => {
    const res = await request(app).get('/api/auth/me').set('Cookie', `refreshToken=${REFRESH}`);

    expect(res.status).toBe(401);
    expect(authService.usuarioDoToken).not.toHaveBeenCalled();
  });

  it('responde com mensagem genérica, sem repetir o token recebido', async () => {
    vi.mocked(authService.usuarioDoToken).mockRejectedValueOnce(new AppError('Token inválido ou expirado', 401));

    const res = await request(app).get('/api/auth/me').set('Authorization', 'Bearer token.adulterado.xyz');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ erro: 'Token inválido ou expirado' });
    expect(JSON.stringify(res.body)).not.toContain('token.adulterado.xyz');
  });
});

describe('POST /api/auth/login', () => {
  it('devolve o access token no JSON e o refresh token apenas em cookie protegido', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGEM_FRONT)
      .send({ email: 'g@exemplo.com', senha: 'Senha123' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(resposta);
    expect(JSON.stringify(res.body)).not.toContain(REFRESH);

    const cookie = cookieRefresh(res)!;
    expect(cookie).toContain(`refreshToken=${REFRESH}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/api/auth');
    // Max-Age = tempo restante da sessão (1h no mock), com folga para a lentidão do teste
    const maxAge = Number(/Max-Age=(\d+)/.exec(cookie)?.[1]);
    expect(maxAge).toBeGreaterThan(3500);
    expect(maxAge).toBeLessThanOrEqual(3600);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookieCsrf(res)).toMatch(/(?:__Host-)?csrfToken=[a-f0-9]{64};/);
    expect(cookieCsrf(res)).toContain('SameSite=Strict');
    expect(cookieCsrf(res)).toContain('Path=/');
    expect(cookieCsrf(res)).not.toContain('HttpOnly');
  });

  it('marca o cookie como Secure quando COOKIE_SECURE está ativo (produção)', async () => {
    ambiente.cookieSecure = true;

    const res = await request(app).post('/api/auth/login').set('Origin', ORIGEM_FRONT).send({ email: 'g@exemplo.com', senha: 'Senha123' });

    expect(cookieRefresh(res)).toContain('Secure');
    expect(cookieCsrf(res)).toContain('__Host-csrfToken=');
    expect(cookieCsrf(res)).toContain('Secure');
  });

  it('não emite cookie quando as credenciais são recusadas', async () => {
    vi.mocked(authService.login).mockRejectedValueOnce(new AppError('E-mail ou senha inválidos', 401));

    const res = await request(app).post('/api/auth/login').set('Origin', ORIGEM_FRONT).send({ email: 'g@exemplo.com', senha: 'errada' });

    expect(res.status).toBe(401);
    expect(cookieRefresh(res)).toBeUndefined();
  });
});

describe('POST /api/auth/refresh', () => {
  it('lê o refresh token do cookie, devolve novo access token e rotaciona o cookie', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', 'refreshToken=refresh.atual.token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(resposta);
    expect(authService.renovarSessao).toHaveBeenCalledWith('refresh.atual.token');
    expect(cookieRefresh(res)).toContain(`refreshToken=${REFRESH}`);
  });

  it('recusa quando não há cookie', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Origin', ORIGEM_FRONT);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ erro: 'Token inválido ou expirado' });
    expect(authService.renovarSessao).not.toHaveBeenCalled();
  });

  it('ignora refresh token enviado no corpo', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Origin', ORIGEM_FRONT).send({ refreshToken: 'refresh.no.body' });

    expect(res.status).toBe(401);
    expect(authService.renovarSessao).not.toHaveBeenCalled();
  });

  it.each(['expirado', 'adulterado'])('devolve 401 genérico para cookie %s, sem emitir cookie novo', async () => {
    vi.mocked(authService.renovarSessao).mockRejectedValueOnce(new AppError('Token inválido ou expirado', 401));

    const res = await request(app).post('/api/auth/refresh').set('Origin', ORIGEM_FRONT).set('Cookie', 'refreshToken=token.recusado');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ erro: 'Token inválido ou expirado' });
    expect(cookieRefresh(res)).toBeUndefined();
  });

  it('não registra o cookie em log ao recusar a renovação', async () => {
    const espioes = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined)
    );
    vi.mocked(authService.renovarSessao).mockRejectedValueOnce(new Error('falha inesperada'));

    await request(app).post('/api/auth/refresh').set('Origin', ORIGEM_FRONT).set('Cookie', 'refreshToken=cookie.que.nao.pode.vazar');

    expect(JSON.stringify(espioes.flatMap((e) => e.mock.calls))).not.toContain('cookie.que.nao.pode.vazar');
    espioes.forEach((e) => e.mockRestore());
  });
});

describe('POST /api/auth/logout', () => {
  it('remove o cookie com o mesmo Path e atributos, sem exigir access token', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', `refreshToken=${REFRESH}`);

    expect(res.status).toBe(204);
    const cookie = cookieRefresh(res)!;
    expect(cookie).toMatch(/^refreshToken=;/);
    expect(cookie).toContain('Path=/api/auth');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Expires=Thu, 01 Jan 1970');
  });
});

describe('PATCH /api/auth/senha', () => {
  it('devolve o novo access token e atualiza o cookie da sessão atual', async () => {
    const res = await request(app)
      .patch('/api/auth/senha')
      .set('Origin', ORIGEM_FRONT)
      .set('Authorization', 'Bearer access.atual.token')
      .send({ senhaAtual: 'Senha123', novaSenha: 'NovaSenha123' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(resposta);
    expect(cookieRefresh(res)).toContain(`refreshToken=${REFRESH}`);
    expect(authService.alterarPropriaSenha).toHaveBeenCalledWith(7, { senhaAtual: 'Senha123', novaSenha: 'NovaSenha123' });
  });
});

describe('Proteção contra CSRF nas rotas de sessão', () => {
  const rotas = [
    ['post', '/api/auth/login'],
    ['post', '/api/auth/refresh'],
    ['post', '/api/auth/logout'],
    ['patch', '/api/auth/senha'],
  ] as const;

  it.each(rotas)('%s %s recusa origem não autorizada', async (metodo, rota) => {
    const res = await request(app)[metodo](rota)
      .set('Origin', ORIGEM_MALICIOSA)
      .set('Cookie', `refreshToken=${REFRESH}`)
      .set('Authorization', 'Bearer access.atual.token')
      .send({ email: 'g@exemplo.com', senha: 'Senha123' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ erro: 'Origem não autorizada' });
    expect(cookieRefresh(res)).toBeUndefined();
    expect(authService.renovarSessao).not.toHaveBeenCalled();
    expect(authService.login).not.toHaveBeenCalled();
  });

  it.each([['null'], ['http://localhost:5173.site-malicioso.example']])('recusa a origem %s', async (origem) => {
    const res = await request(app).post('/api/auth/refresh').set('Origin', origem).set('Cookie', `refreshToken=${REFRESH}`);

    expect(res.status).toBe(403);
  });

  it('recusa requisição marcada pelo navegador como cross-site', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('Cookie', `refreshToken=${REFRESH}`);

    expect(res.status).toBe(403);
    expect(authService.renovarSessao).not.toHaveBeenCalled();
  });

  it('aceita a mesma origem da API (frontend servido pelo proxy /api)', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Host', 'backend.internal')
      .set('X-Forwarded-Host', 'forjado.example')
      .set('X-Forwarded-Proto', 'https')
      .set('Origin', ORIGEM_FRONT)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Cookie', `refreshToken=${REFRESH}; csrfToken=csrf-valido`)
      .set('X-CSRF-Token', 'csrf-valido');

    expect(res.status).toBe(200);
  });

  it('recusa token CSRF divergente mesmo com origem autorizada', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', `refreshToken=${REFRESH}; csrfToken=csrf-esperado`)
      .set('X-CSRF-Token', 'csrf-incorreto');

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ erro: 'Token CSRF inválido' });
    expect(authService.renovarSessao).not.toHaveBeenCalled();
  });

  it('permite login e logout mesmo quando há cookie CSRF residual sem cabeçalho correspondente', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', `refreshToken=${REFRESH}; __Host-csrfToken=csrf-antigo; csrfToken=csrf-antigo`)
      .send({ email: 'g@exemplo.com', senha: 'Senha123' });

    expect(login.status).toBe(200);
    expect(cookieCsrf(login)).toMatch(/(?:__Host-)?csrfToken=[a-f0-9]{64};/);

    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', `refreshToken=${REFRESH}; __Host-csrfToken=csrf-antigo`);

    expect(logout.status).toBe(204);
  });

  it('preserva o token CSRF válido durante /refresh na mesma sessão e rotaciona ao trocar sessão em /login e /senha', async () => {
    const login1 = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGEM_FRONT)
      .send({ email: 'g@exemplo.com', senha: 'Senha123' });
    expect(login1.status).toBe(200);
    const tokenInicial = /csrfToken=([a-f0-9]{64});/.exec(cookieCsrf(login1) ?? '')?.[1];
    expect(tokenInicial).toMatch(/^[a-f0-9]{64}$/);

    // Fluxo login → refresh (inclusive renovações sucessivas entre abas): mantém o mesmo token CSRF da sessão
    const refresh1 = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', `refreshToken=${REFRESH}; csrfToken=${tokenInicial}`)
      .set('X-CSRF-Token', tokenInicial!);
    expect(refresh1.status).toBe(200);
    expect(cookieCsrf(refresh1)).toContain(`csrfToken=${tokenInicial};`);

    // Sessão legada sem cookie CSRF ainda consegue renovar e recebe um token CSRF novo de 64 hex
    const refreshLegado = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', ORIGEM_FRONT)
      .set('Cookie', `refreshToken=${REFRESH}`);
    expect(refreshLegado.status).toBe(200);
    expect(cookieCsrf(refreshLegado)).toMatch(/csrfToken=[a-f0-9]{64};/);

    // Substituição de sessão em /login e /senha rotaciona o token CSRF
    const login2 = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGEM_FRONT)
      .send({ email: 'g@exemplo.com', senha: 'Senha123' });
    const tokenLogin2 = /csrfToken=([a-f0-9]{64});/.exec(cookieCsrf(login2) ?? '')?.[1];
    expect(tokenLogin2).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenLogin2).not.toBe(tokenInicial);

    const senha = await request(app)
      .patch('/api/auth/senha')
      .set('Origin', ORIGEM_FRONT)
      .set('Authorization', 'Bearer access.atual.token')
      .send({ senhaAtual: 'Senha123', novaSenha: 'NovaSenha123' });
    const tokenSenha = /csrfToken=([a-f0-9]{64});/.exec(cookieCsrf(senha) ?? '')?.[1];
    expect(tokenSenha).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenSenha).not.toBe(tokenLogin2);
  });

  it.each(rotas)('%s %s rejeita cabeçalhos ausentes mesmo com cookie', async (metodo, rota) => {
    const res = await request(app)[metodo](rota).set('Cookie', `refreshToken=${REFRESH}`).set('Authorization', 'Bearer token').send({});
    expect(res.status).toBe(403);
    expect(cookieRefresh(res)).toBeUndefined();
    expect(authService.renovarSessao).not.toHaveBeenCalled();
    expect(authService.login).not.toHaveBeenCalled();
  });

  it.each(['same-origin', 'same-site', 'none'])('não confia apenas em Sec-Fetch-Site: %s', async (site) => {
    const res = await request(app).post('/api/auth/refresh').set('Sec-Fetch-Site', site).set('Cookie', `refreshToken=${REFRESH}`);
    expect(res.status).toBe(403);
  });

  it('aceita Referer autorizado quando Origin está ausente', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Referer', `${ORIGEM_FRONT}/pagina`).set('Cookie', `refreshToken=${REFRESH}`);
    expect(res.status).toBe(200);
    expect(res.headers.vary).toContain('Referer');
  });

  it.each(['null', 'invalid', 'https://localhost:5173', 'http://localhost:5174', 'http://localhost:5173.evil.example'])('rejeita Origin %s mesmo com Referer autorizado', async (origin) => {
    const res = await request(app).post('/api/auth/refresh').set('Origin', origin).set('Referer', `${ORIGEM_FRONT}/`).set('Cookie', `refreshToken=${REFRESH}`);
    expect(res.status).toBe(403);
  });

  it.each(['invalid', 'http://localhost:5173.evil.example/', 'https://localhost:5173/', 'http://localhost:5174/', 'http://localhost:5173@evil.example/'])('rejeita Referer %s', async (referer) => {
    const res = await request(app).post('/api/auth/refresh').set('Referer', referer).set('Cookie', `refreshToken=${REFRESH}`);
    expect(res.status).toBe(403);
  });

  it('aceita origem HTTPS configurada em produção por trás do proxy', async () => {
    const origemProducao = 'https://frontend.example';
    env.corsOrigens.push(origemProducao);
    ambiente.cookieSecure = true;
    try {
      const res = await request(app).post('/api/auth/refresh').set('Host', 'render.internal').set('X-Forwarded-Proto', 'https').set('Origin', origemProducao).set('Sec-Fetch-Site', 'same-origin').set('Cookie', `refreshToken=${REFRESH}; __Host-csrfToken=csrf-seguro`).set('X-CSRF-Token', 'csrf-seguro');
      expect(res.status).toBe(200);
      expect(cookieRefresh(res)).toContain('Secure');
      expect(cookieCsrf(res)).toContain('__Host-csrfToken=');
      expect(cookieCsrf(res)).toContain('Secure');
    } finally {
      env.corsOrigens.pop();
    }
  });

  it('não confia em Host ou cabeçalhos encaminhados manipulados', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Host', 'evil.example').set('X-Forwarded-Host', 'evil.example').set('X-Forwarded-Proto', 'https').set('Origin', 'https://evil.example').set('Cookie', `refreshToken=${REFRESH}`);
    expect(res.status).toBe(403);
  });

  it('recusa cross-site mesmo com origem autorizada', async () => {
    const res = await request(app).post('/api/auth/refresh').set('Origin', ORIGEM_FRONT).set('Sec-Fetch-Site', 'cross-site').set('Cookie', `refreshToken=${REFRESH}`);
    expect(res.status).toBe(403);
  });

  it('não altera as rotas autenticadas por Bearer', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Origin', ORIGEM_MALICIOSA)
      .set('Authorization', 'Bearer abc.def.ghi');

    expect(res.status).toBe(200);
  });
});

describe('CORS', () => {
  it('libera a origem autorizada com credenciais, sem curinga', async () => {
    const res = await request(app)
      .options('/api/auth/refresh')
      .set('Origin', ORIGEM_FRONT)
      .set('Access-Control-Request-Method', 'POST');

    expect(res.headers['access-control-allow-origin']).toBe(ORIGEM_FRONT);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('não libera origens desconhecidas', async () => {
    const res = await request(app)
      .options('/api/auth/refresh')
      .set('Origin', ORIGEM_MALICIOSA)
      .set('Access-Control-Request-Method', 'POST');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
