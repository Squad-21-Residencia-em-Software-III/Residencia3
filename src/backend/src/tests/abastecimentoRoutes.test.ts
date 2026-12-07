import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Os serviços destas suítes são simulados; os registros consultados pelo controle de frota também.
vi.mock('../config/database', () => ({ db: Object.assign(
  () => ({ where: () => ({ first: async () => ({ veiculo_id: 1, tipo_frota: 'ADMINISTRATIVA' }) }) }),
  { transaction: (executar: (trx: unknown) => unknown) => executar({}) },
) }));

import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';

vi.mock('../services/authService', () => ({
  authService: {
    usuarioDoToken: vi.fn(),
  },
}));

vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

vi.mock('../services/abastecimentoService', () => ({
  abastecimentoService: {
    criar: vi.fn(),
    listarPorVeiculo: vi.fn(),
    listar: vi.fn(),
    atualizar: vi.fn(),
    excluir: vi.fn(),
  },
}));

import { app } from '../app';
import { authService } from '../services/authService';
import { abastecimentoService } from '../services/abastecimentoService';

const autenticarComo = (perfil: Perfil, id = 1) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    perfil,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

describe('Rotas de Abastecimentos (/api/abastecimentos)', () => {
  const token = 'Bearer token-teste';

  beforeEach(() => {
    vi.clearAllMocks();
    autenticarComo(PERFIS.MOTORISTA_FROTA);
  });

  describe('POST /api/abastecimentos', () => {
    const abastecimentoValido = {
      veiculo_id: 1,
      motorista_id: 2,
      data_abastecimento: '2026-11-08',
      quilometragem: 45200,
      litros: 45.5,
      valor_total: 280.0,
      posto_combustivel: 'Posto Petrobras Central',
    };

    it('deve cadastrar abastecimento e retornar 201', async () => {
      vi.mocked(abastecimentoService.criar).mockResolvedValueOnce({
        id: 10,
        ...abastecimentoValido,
        preco_por_litro: 6.154,
      });

      const resposta = await request(app)
        .post('/api/abastecimentos')
        .set('Authorization', token)
        .send(abastecimentoValido);

      expect(resposta.status).toBe(201);
      expect(resposta.headers.location).toBe('/api/abastecimentos/10');
      expect(resposta.body).toMatchObject({ id: 10, preco_por_litro: 6.154 });
      expect(abastecimentoService.criar).toHaveBeenCalledWith(abastecimentoValido, {
        id: 1,
        perfil: PERFIS.MOTORISTA_FROTA,
      });
    });

    it('deve retornar 403 se o perfil for SOLICITANTE', async () => {
      autenticarComo(PERFIS.SOLICITANTE);

      const resposta = await request(app)
        .post('/api/abastecimentos')
        .set('Authorization', token)
        .send(abastecimentoValido);

      expect(resposta.status).toBe(403);
      expect(abastecimentoService.criar).not.toHaveBeenCalled();
    });

    it('deve retornar 403 se o perfil for GESTOR_SVO', async () => {
      autenticarComo(PERFIS.GESTOR_SVO);

      const resposta = await request(app)
        .post('/api/abastecimentos')
        .set('Authorization', token)
        .send(abastecimentoValido);

      expect(resposta.status).toBe(403);
      expect(abastecimentoService.criar).not.toHaveBeenCalled();
    });

    it('deve rejeitar campos adicionais devido ao .strict() do Zod', async () => {
      const resposta = await request(app)
        .post('/api/abastecimentos')
        .set('Authorization', token)
        .send({ ...abastecimentoValido, campo_nao_permitido: 'teste' });

      expect(resposta.status).toBe(400);
      expect(abastecimentoService.criar).not.toHaveBeenCalled();
    });

    it('deve retornar 400 se o serviço acusar quilometragem decrescente', async () => {
      vi.mocked(abastecimentoService.criar).mockRejectedValueOnce(
        new AppError('A quilometragem não pode ser menor que a do último abastecimento do veículo', 400),
      );

      const resposta = await request(app)
        .post('/api/abastecimentos')
        .set('Authorization', token)
        .send(abastecimentoValido);

      expect(resposta.status).toBe(400);
      expect(resposta.body.erro).toContain('A quilometragem não pode ser menor');
    });
  });

  describe('GET /api/abastecimentos/veiculo/:veiculoId', () => {
    it('deve retornar lista de abastecimentos do veículo', async () => {
      vi.mocked(abastecimentoService.listarPorVeiculo).mockResolvedValueOnce([
        {
          id: 1,
          veiculo_id: 1,
          motorista_id: 2,
          data_abastecimento: '2026-11-01',
          quilometragem: 44000,
          litros: 40,
          valor_total: 240,
          posto_combustivel: 'Posto Shell',
          preco_por_litro: 6.0,
        },
      ]);

      const resposta = await request(app)
        .get('/api/abastecimentos/veiculo/1')
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.body).toHaveLength(1);
      expect(resposta.body[0].preco_por_litro).toBe(6.0);
      expect(abastecimentoService.listarPorVeiculo).toHaveBeenCalledWith(1, expect.objectContaining({ id: 1,
        concessoes: expect.arrayContaining([expect.objectContaining({ codigo: 'abastecimentos.consultar', alcance: 'VINCULADO' })]),
      }), {});
    });

    it('deve retornar 403 na listagem se o perfil for SOLICITANTE', async () => {
      autenticarComo(PERFIS.SOLICITANTE);

      const resposta = await request(app)
        .get('/api/abastecimentos/veiculo/1')
        .set('Authorization', token);

      expect(resposta.status).toBe(403);
      expect(abastecimentoService.listarPorVeiculo).not.toHaveBeenCalled();
    });

    it('deve retornar 403 na listagem se o perfil for GESTOR_SVO', async () => {
      autenticarComo(PERFIS.GESTOR_SVO);

      const resposta = await request(app)
        .get('/api/abastecimentos/veiculo/1')
        .set('Authorization', token);

      expect(resposta.status).toBe(403);
      expect(abastecimentoService.listarPorVeiculo).not.toHaveBeenCalled();
    });

    it('deve retornar 400 para ID de veículo inválido', async () => {
      const resposta = await request(app)
        .get('/api/abastecimentos/veiculo/abc')
        .set('Authorization', token);

      expect(resposta.status).toBe(400);
      expect(abastecimentoService.listarPorVeiculo).not.toHaveBeenCalled();
    });
  });
// SCRUM-404: histórico consolidado e paginado
  describe('GET /api/abastecimentos', () => {
    const pagina = { dados: [{ id: 1 }], paginacao: { pagina: 2, limite: 50, total: 51, totalPaginas: 2 } };

    it('repassa paginação e filtros validados ao service, com o autor', async () => {
      autenticarComo(PERFIS.MOTORISTA_FROTA, 9);
      vi.mocked(abastecimentoService.listar).mockResolvedValueOnce(pagina as never);
      const resposta = await request(app)
        .get('/api/abastecimentos?pagina=2&limite=50&veiculo_id=1&data_inicio=2026-01-01&data_fim=2026-01-31&busca=Shell')
        .set('Authorization', token);
      expect(resposta.status).toBe(200);
      expect(resposta.body).toEqual(pagina);
      expect(abastecimentoService.listar).toHaveBeenCalledWith(
        {
          pagina: 2,
          limite: 50,
          veiculo_id: 1,
          data_inicio: '2026-01-01',
          data_fim: '2026-01-31',
          busca: 'Shell',
          ordenar: 'data',
          direcao: 'desc',
        },
        expect.objectContaining({ id: 9,
          concessoes: expect.arrayContaining([expect.objectContaining({ codigo: 'abastecimentos.consultar', alcance: 'VINCULADO' })]),
        }), {}
      );
    });

    it('usa página 1 e limite 100 por padrão', async () => {
      autenticarComo(PERFIS.ADMINISTRADOR);
      vi.mocked(abastecimentoService.listar).mockResolvedValueOnce(pagina as never);
      await request(app).get('/api/abastecimentos').set('Authorization', token);
      expect(abastecimentoService.listar).toHaveBeenCalledWith(
        { pagina: 1, limite: 100, ordenar: 'data', direcao: 'desc' },
        expect.anything(),
        {}
      );
    });

    it.each([
      'limite=501',
      'pagina=0',
      'veiculo_id=x',
      'extra=1',
      'data_inicio=2026-02-30',
      'data_inicio=2026-05-10&data_fim=2026-05-01',
    ])('rejeita %s', async (q) => {
      autenticarComo(PERFIS.ADMINISTRADOR);
      const resposta = await request(app).get(`/api/abastecimentos?${q}`).set('Authorization', token);
      expect(resposta.status).toBe(400);
      expect(abastecimentoService.listar).not.toHaveBeenCalled();
    });

    it('recusa perfil sem acesso', async () => {
      autenticarComo(PERFIS.SOLICITANTE);
      const resposta = await request(app).get('/api/abastecimentos').set('Authorization', token);
      expect(resposta.status).toBe(403);
    });
  });

  describe('ordenação de GET /api/abastecimentos', () => {
    it('repassa coluna e direção validadas', async () => {
      autenticarComo(PERFIS.ADMINISTRADOR);
      vi.mocked(abastecimentoService.listar).mockResolvedValueOnce({
        dados: [],
        paginacao: { pagina: 1, limite: 100, total: 0, totalPaginas: 0 },
      } as never);
      const resposta = await request(app)
        .get('/api/abastecimentos?ordenar=valor_total&direcao=asc')
        .set('Authorization', token);
      expect(resposta.status).toBe(200);
      expect(abastecimentoService.listar).toHaveBeenCalledWith(
        expect.objectContaining({ ordenar: 'valor_total', direcao: 'asc' }),
        expect.anything(),
        {}
      );
    });

    it.each(['ordenar=a.id;drop', 'ordenar=senha', 'direcao=up'])('rejeita %s', async (q) => {
      autenticarComo(PERFIS.ADMINISTRADOR);
      const resposta = await request(app).get(`/api/abastecimentos?${q}`).set('Authorization', token);
      expect(resposta.status).toBe(400);
      expect(abastecimentoService.listar).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /api/abastecimentos/:id', () => {
    it('repassa os campos validados e o autor ao serviço', async () => {
      vi.mocked(abastecimentoService.atualizar).mockResolvedValueOnce({ id: 5 } as never);
      const resposta = await request(app)
        .patch('/api/abastecimentos/5')
        .set('Authorization', token)
        .send({ litros: 40, posto_combustivel: '  Posto Novo  ' });
      expect(resposta.status).toBe(200);
      expect(abastecimentoService.atualizar).toHaveBeenCalledWith(
        5,
        { litros: 40, posto_combustivel: 'Posto Novo' },
        { id: 1, perfil: PERFIS.MOTORISTA_FROTA }
      );
    });

    it.each([
      ['corpo vazio', {}],
      ['troca de veículo', { veiculo_id: 2 }],
      ['litros zerados', { litros: 0 }],
      ['posto em branco', { posto_combustivel: '   ' }],
    ])('rejeita %s', async (_caso, corpo) => {
      const resposta = await request(app).patch('/api/abastecimentos/5').set('Authorization', token).send(corpo);
      expect(resposta.status).toBe(400);
      expect(abastecimentoService.atualizar).not.toHaveBeenCalled();
    });

    it('rejeita id inválido', async () => {
      const resposta = await request(app).patch('/api/abastecimentos/abc').set('Authorization', token).send({ litros: 1 });
      expect(resposta.status).toBe(400);
    });

    it.each([PERFIS.SOLICITANTE, PERFIS.GESTOR_SVO])('recusa %s', async (perfil) => {
      autenticarComo(perfil);
      const resposta = await request(app).patch('/api/abastecimentos/5').set('Authorization', token).send({ litros: 1 });
      expect(resposta.status).toBe(403);
      expect(abastecimentoService.atualizar).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /api/abastecimentos/:id', () => {
    it('exclui logicamente com o motivo', async () => {
      autenticarComo(PERFIS.GESTOR_FROTA);
      vi.mocked(abastecimentoService.excluir).mockResolvedValueOnce({
        id: 5, excluido: true, excluido_em: '2026-12-07T10:00:00Z', excluido_por: 1,
      });
      const resposta = await request(app)
        .delete('/api/abastecimentos/5')
        .set('Authorization', token)
        .send({ motivo: 'Lançado em duplicidade' });
      expect(resposta.status).toBe(200);
      expect(resposta.body).toMatchObject({ id: 5, excluido: true });
      expect(abastecimentoService.excluir).toHaveBeenCalledWith(5, 'Lançado em duplicidade', {
        id: 1,
        perfil: PERFIS.GESTOR_FROTA,
      });
    });

    it.each([
      ['sem motivo', {}],
      ['motivo curto', { motivo: 'abc' }],
      ['motivo longo', { motivo: 'x'.repeat(201) }],
    ])('rejeita %s', async (_caso, corpo) => {
      const resposta = await request(app).delete('/api/abastecimentos/5').set('Authorization', token).send(corpo);
      expect(resposta.status).toBe(400);
      expect(abastecimentoService.excluir).not.toHaveBeenCalled();
    });

    it('recusa Solicitante', async () => {
      autenticarComo(PERFIS.SOLICITANTE);
      const resposta = await request(app)
        .delete('/api/abastecimentos/5')
        .set('Authorization', token)
        .send({ motivo: 'Lançado em duplicidade' });
      expect(resposta.status).toBe(403);
    });
  });
});
