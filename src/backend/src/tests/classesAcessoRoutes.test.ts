import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../services/authService', () => ({
  authService: { usuarioDoToken: vi.fn() },
}));

vi.mock('../services/classesAcessoService', () => ({
  classesAcessoService: {
    catalogo: vi.fn(),
    listar: vi.fn(),
    buscar: vi.fn(),
    impacto: vi.fn(),
    criar: vi.fn(),
    duplicar: vi.fn(),
    atualizar: vi.fn(),
    alterarEstado: vi.fn(),
    definirDelegacao: vi.fn(),
    atribuir: vi.fn(),
  },
}));

import { classesAcessoRoutes } from '../routes/classesAcessoRoutes';
import { errorHandler } from '../middlewares/errorHandler';

const app = express().use(express.json()).use('/api/classes-acesso', classesAcessoRoutes).use(errorHandler);
import { authService } from '../services/authService';
import { classesAcessoService } from '../services/classesAcessoService';

const token = 'Bearer token-teste';

describe('Rotas de classes administrativas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authService.usuarioDoToken).mockResolvedValue({
      id: 41,
      perfil: 'SOLICITANTE',
    } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);
  });

  it('autentica sem depender do perfil legado e usa o ator do token para consultar catálogo', async () => {
    vi.mocked(classesAcessoService.catalogo).mockResolvedValueOnce({ permissoes: [] } as never);
    const resposta = await request(app).get('/api/classes-acesso/catalogo').set('Authorization', token);

    expect(resposta.status).toBe(200);
    expect(classesAcessoService.catalogo).toHaveBeenCalledWith({ id: 41, token: 'token-teste' });
  });

  it('rejeita consulta inválida antes de chamar o serviço', async () => {
    const resposta = await request(app)
      .get('/api/classes-acesso?pagina=0&limite=500')
      .set('Authorization', token);

    expect(resposta.status).toBe(400);
    expect(classesAcessoService.listar).not.toHaveBeenCalled();
  });

  it('rejeita corpo com campos extras na atribuição', async () => {
    const resposta = await request(app)
      .patch('/api/classes-acesso/usuarios/8/classe')
      .set('Authorization', token)
      .send({ perfil_acesso_id: 3, perfil: 'ADMINISTRADOR' });

    expect(resposta.status).toBe(400);
    expect(classesAcessoService.atribuir).not.toHaveBeenCalled();
  });

  it('retorna 401 sem autenticação', async () => {
    const resposta = await request(app).get('/api/classes-acesso/catalogo');

    expect(resposta.status).toBe(401);
    expect(classesAcessoService.catalogo).not.toHaveBeenCalled();
  });
});