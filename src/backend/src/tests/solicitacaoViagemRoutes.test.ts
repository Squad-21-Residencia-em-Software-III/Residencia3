
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

import { app } from '../app';
import { AppError } from '../errors/AppError';
import { authService } from '../services/authService';
import { solicitacaoViagemService } from '../services/solicitacaoViagemService';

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

vi.mock('../services/solicitacaoViagemService', () => ({
  solicitacaoViagemService: {
    criar: vi.fn(),
    listarMinhas: vi.fn(),
  },
}));

describe('GET /api/solicitacoes-viagem/minhas', () => {
  it('usa a identidade autenticada e omite o motorista para Gestor SVO', async () => {
    vi.mocked(authService.usuarioDoToken).mockResolvedValueOnce({ id: 42, perfil: 'GESTOR_SVO' } as never);
    vi.mocked(solicitacaoViagemService.listarMinhas).mockResolvedValueOnce({
      dados: [{ id: 1, solicitante_id: 42, destino: 'Hospital', motorista_nome: 'Nome reservado' }],
      paginacao: { pagina: 1, limite: 20, total: 1, totalPaginas: 1 },
    } as never);
    const resposta = await request(app).get('/api/solicitacoes-viagem/minhas')
      .set('Authorization', 'Bearer token-teste');
    expect(resposta.status).toBe(200);
    expect(solicitacaoViagemService.listarMinhas).toHaveBeenCalledWith(42, expect.anything());
    expect(resposta.body.dados[0]).toMatchObject({ solicitante_id: 42, destino: 'Hospital' });
    expect(resposta.body.dados[0]).not.toHaveProperty('motorista_nome');
  });
});

describe('POST /api/solicitacoes-viagem', () => {
  const endpoint = '/api/solicitacoes-viagem';

  const dadosValidos = {
    unidade_id: 2,
    origem: 'Aracaju',
    destino: 'Itabaiana',
    finalidade: 'Visita técnica institucional',
    data_saida_desejada: '2099-12-10T08:00:00-03:00',
    data_chegada_desejada: '2099-12-10T17:00:00-03:00',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(authService.usuarioDoToken).mockResolvedValue({
      id: 1,
      perfil: 'SOLICITANTE',
    } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

    vi.mocked(solicitacaoViagemService.criar).mockResolvedValue({
      id: 10,
      solicitante_id: 1,
      ...dadosValidos,
      status: 'PENDENTE_APROVACAO',
    });
  });

  it.each(['MOTORISTA_FROTA', 'MOTORISTA_SVO'])('deve retornar 403 quando um %s tentar solicitar viagem', async (perfil) => {
    vi.mocked(authService.usuarioDoToken).mockResolvedValueOnce({ id: 1, perfil } as never);

    const resposta = await request(app).post(endpoint).set('Authorization', 'Bearer token-teste').send(dadosValidos);

    expect(resposta.status).toBe(403);
    expect(solicitacaoViagemService.criar).not.toHaveBeenCalled();
  });

  it.each(['SOLICITANTE', 'GESTOR_FROTA', 'GESTOR_SVO', 'ADMINISTRADOR'])('deve permitir que %s solicite viagem', async (perfil) => {
    vi.mocked(authService.usuarioDoToken).mockResolvedValueOnce({ id: 1, perfil } as never);

    const resposta = await request(app).post(endpoint).set('Authorization', 'Bearer token-teste').send(dadosValidos);

    expect(resposta.status).toBe(201);
  });

  it('deve retornar 201 para uma solicitação válida', async () => {
    const resposta = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer token-teste')
      .send(dadosValidos);

    expect(resposta.status).toBe(201);
    expect(resposta.body.status).toBe('PENDENTE_APROVACAO');

    expect(solicitacaoViagemService.criar).toHaveBeenCalledWith(
      dadosValidos,
      1
    );
  });

  it('encaminha a marcação de material sensível da solicitação administrativa', async () => {
    const dados = { ...dadosValidos, material_sensivel: true };
    const resposta = await request(app).post(endpoint)
      .set('Authorization', 'Bearer token-teste').send(dados);

    expect(resposta.status).toBe(201);
    expect(solicitacaoViagemService.criar).toHaveBeenCalledWith(dados, 1);
  });

  it('rejeita material sensível com valor que não seja booleano', async () => {
    const resposta = await request(app).post(endpoint)
      .set('Authorization', 'Bearer token-teste').send({ ...dadosValidos, material_sensivel: 'true' });

    expect(resposta.status).toBe(400);
    expect(solicitacaoViagemService.criar).not.toHaveBeenCalled();
  });

  it('deve retornar 400 quando faltar um campo obrigatório', async () => {
    const resposta = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer token-teste')
      .send({
        ...dadosValidos,
        origem: '',
      });

    expect(resposta.status).toBe(400);

    expect(
      solicitacaoViagemService.criar
    ).not.toHaveBeenCalled();
  });

  it.each([
    ['ausente', undefined],
    ['vazio', ''],
    ['só com espaços', '   '],
  ])('deve retornar 400 quando o destino estiver %s', async (_caso, destino) => {
    const resposta = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer token-teste')
      .send({ ...dadosValidos, destino });

    expect(resposta.status).toBe(400);
    expect(solicitacaoViagemService.criar).not.toHaveBeenCalled();
  });

  it('deve retornar 400 quando a unidade não for informada', async () => {
    const { unidade_id: _ignorada, ...semUnidade } = dadosValidos;

    const resposta = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer token-teste')
      .send(semUnidade);

    expect(resposta.status).toBe(400);
    expect(solicitacaoViagemService.criar).not.toHaveBeenCalled();
  });

  it('deve retornar 400 quando a saída estiver no passado', async () => {
    vi.mocked(
      solicitacaoViagemService.criar
    ).mockRejectedValueOnce(
      new AppError('A data de saída deve ser futura', 400)
    );

    const resposta = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer token-teste')
      .send({
        ...dadosValidos,
        data_saida_desejada: '2020-01-01T08:00:00-03:00',
      });

    expect(resposta.status).toBe(400);
    expect(resposta.body.erro).toBe(
      'A data de saída deve ser futura'
    );
  });

  it('deve retornar 400 quando a chegada for anterior à saída', async () => {
    vi.mocked(
      solicitacaoViagemService.criar
    ).mockRejectedValueOnce(
      new AppError(
        'A data de chegada deve ser posterior à saída',
        400
      )
    );

    const resposta = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer token-teste')
      .send({
        ...dadosValidos,
        data_chegada_desejada: '2099-12-09T17:00:00-03:00',
      });

    expect(resposta.status).toBe(400);
    expect(resposta.body.erro).toBe(
      'A data de chegada deve ser posterior à saída'
    );
  });
});

describe('GET /api/solicitacoes-viagem/minhas', () => {
  const endpoint = '/api/solicitacoes-viagem/minhas';

  beforeEach(() => {
    vi.clearAllMocks();

    // Usuário comum, sem perfil de analista
    vi.mocked(authService.usuarioDoToken).mockResolvedValue({
      id: 7,
      perfil: 'SOLICITANTE',
    } as unknown as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

    vi.mocked(solicitacaoViagemService.listarMinhas).mockResolvedValue({
      dados: [],
      paginacao: { pagina: 1, limite: 20, total: 0, totalPaginas: 0 },
    });
  });

  it('deve listar as solicitações do usuário autenticado', async () => {
    const resposta = await request(app).get(endpoint).set('Authorization', 'Bearer token-teste');

    expect(resposta.status).toBe(200);
    expect(resposta.body.paginacao).toEqual({ pagina: 1, limite: 20, total: 0, totalPaginas: 0 });
    expect(solicitacaoViagemService.listarMinhas).toHaveBeenCalledWith(7, { pagina: 1, limite: 20 });
  });

  it('deve repassar o filtro de status e a paginação', async () => {
    const resposta = await request(app)
      .get(`${endpoint}?status=AGENDADA&pagina=2&limite=5`)
      .set('Authorization', 'Bearer token-teste');

    expect(resposta.status).toBe(200);
    expect(solicitacaoViagemService.listarMinhas).toHaveBeenCalledWith(7, {
      pagina: 2,
      limite: 5,
      status: 'AGENDADA',
    });
  });

  it('deve retornar 400 para status inválido', async () => {
    const resposta = await request(app)
      .get(`${endpoint}?status=QUALQUER`)
      .set('Authorization', 'Bearer token-teste');

    expect(resposta.status).toBe(400);
    expect(solicitacaoViagemService.listarMinhas).not.toHaveBeenCalled();
  });

  it('deve retornar 401 sem token', async () => {
    const resposta = await request(app).get(endpoint);

    expect(resposta.status).toBe(401);
    expect(solicitacaoViagemService.listarMinhas).not.toHaveBeenCalled();
  });
});
