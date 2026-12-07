import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PERFIS } from '../constants/perfis';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';

vi.mock('../services/authService', () => ({
  authService: { usuarioDoToken: vi.fn() },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});
vi.mock('../models/unidadeModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/unidadeModel')>();
  return {
    ...original,
    unidadeModel: {
      ...original.unidadeModel,
      estaAssociadoPorNome: vi.fn(async () => true),
    },
  };
});

import { app } from '../app';
import { authService } from '../services/authService';

const recursosOriginais = env.recursosOperacionais;

describe('Controle de feature flag MAPAS_SVO_ATIVOS no roteiro compartilhado SVO (SCRUM-283)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authService.usuarioDoToken).mockResolvedValue({
      id: 1,
      perfil: PERFIS.ADMINISTRADOR,
    } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);
  });

  afterEach(() => {
    env.recursosOperacionais = recursosOriginais;
  });

  it('bloqueia publicação e configuração de roteiro SVO com 404 RECURSO_DESATIVADO quando MAPAS_SVO_ATIVOS=false', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ MAPAS_SVO_ATIVOS: 'false' });

    const respSede = await request(app)
      .get('/api/viagens/deslocamentos-svo/sede')
      .set('Authorization', 'Bearer token');
    expect(respSede.status).toBe(404);
    expect(respSede.body.codigo).toBe('RECURSO_DESATIVADO');

    const respPublicar = await request(app)
      .put('/api/viagens/deslocamentos-svo/1/roteiro')
      .set('Authorization', 'Bearer token')
      .send({});
    expect(respPublicar.status).toBe(404);
    expect(respPublicar.body.codigo).toBe('RECURSO_DESATIVADO');

    const respDecidir = await request(app)
      .patch('/api/viagens/deslocamentos-svo/1/roteiro/correcoes/1')
      .set('Authorization', 'Bearer token')
      .send({});
    expect(respDecidir.status).toBe(404);
    expect(respDecidir.body.codigo).toBe('RECURSO_DESATIVADO');
  });
});
