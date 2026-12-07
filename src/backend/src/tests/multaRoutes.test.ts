import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Os serviços destas suítes são simulados; os registros consultados pelo controle de frota também.
const { frota } = vi.hoisted(() => ({ frota: { tipo: 'ADMINISTRATIVA' } }));
vi.mock('../config/database', () => ({ db: () => ({ where: () => ({ first: async () => ({ veiculo_id: 1, tipo_frota: frota.tipo }) }) }) }));

import { PERFIS, type Perfil } from '../constants/perfis';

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

vi.mock('../services/multaService', () => ({
  multaService: {
    listar: vi.fn(),
    buscarPorId: vi.fn(),
    criar: vi.fn(),
    atualizar: vi.fn(),
    excluir: vi.fn(),
    sugerirMotoristas: vi.fn(),
    decidirVinculo: vi.fn(),
    listarHistoricoVinculo: vi.fn(),
  },
}));

import { app } from '../app';
import { authService } from '../services/authService';
import { multaService } from '../services/multaService';
import { AppError } from '../errors/AppError';

const autenticarComo = (perfil: Perfil, id = 1) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    perfil,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

describe('Rotas de Multas (/api/multas)', () => {
  const token = 'Bearer token-teste';

  beforeEach(() => {
    vi.clearAllMocks();
    frota.tipo = 'ADMINISTRATIVA';
    autenticarComo(PERFIS.GESTOR_FROTA);
  });

  describe('GET /api/multas', () => {
    it('deve listar as multas cadastradas', async () => {
      vi.mocked(multaService.listar).mockResolvedValueOnce([
        {
          id: 1,
          veiculo_id: 1,
          motorista_id: 2,
          data_infracao: '2026-11-05T10:00:00Z',
          valor: 195.23,
          pontos: 5,
          status_pagamento: 'PENDENTE',
        },
      ]);

      const resposta = await request(app)
        .get('/api/multas')
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.body).toHaveLength(1);
      expect(resposta.body[0].valor).toBe(195.23);
      expect(multaService.listar).toHaveBeenCalledWith(1, PERFIS.GESTOR_FROTA, {});
    });

    it('deve bloquear acesso de perfil não autorizado', async () => {
      autenticarComo(PERFIS.MOTORISTA_FROTA);

      const resposta = await request(app)
        .get('/api/multas')
        .set('Authorization', token);

      expect(resposta.status).toBe(403);
    });
  });

  describe('GET /api/multas/:id', () => {
    it('reconsulta a multa canônica usando a identidade autenticada', async () => {
      vi.mocked(multaService.buscarPorId).mockResolvedValueOnce({
        id: 12, veiculo_id: 1, motorista_id: null, data_infracao: '2026-11-05T10:00:00Z',
        precisao_data_infracao: 'INSTANTE', valor: 100, pontos: 0,
        versao_vinculo: 3, status_pagamento: 'PENDENTE',
      } as any);

      const resposta = await request(app).get('/api/multas/12').set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.body).toMatchObject({ id: 12, versao_vinculo: 3, precisao_data_infracao: 'INSTANTE' });
      expect(multaService.buscarPorId).toHaveBeenCalledWith(12, 1, PERFIS.GESTOR_FROTA);
    });
  });

  describe('POST /api/multas', () => {
    const multaValida = {
      veiculo_id: 1,
      motorista_id: 2,
      data_infracao: '2026-11-06T14:30:00Z',
      valor: 293.47,
      pontos: 7,
      status_pagamento: 'PENDENTE' as const,
      descricao: 'Avanço de sinal vermelho',
      vinculo: {
        origem_evidencia: 'VIAGEM_ADMINISTRATIVA' as const,
        evidencia_id: 50,
      },
    };

    it('deve cadastrar nova infração e retornar 201', async () => {
      vi.mocked(multaService.criar).mockResolvedValueOnce({
        id: 10,
        ...multaValida,
      });

      const resposta = await request(app)
        .post('/api/multas')
        .set('Authorization', token)
        .send(multaValida);

      expect(resposta.status).toBe(201);
      expect(resposta.headers.location).toBe('/api/multas/10');
      expect(resposta.body.id).toBe(10);
      expect(multaService.criar).toHaveBeenCalledWith(multaValida, 1, PERFIS.GESTOR_FROTA);
    });

    it('deve exigir a origem da evidência quando o motorista já é informado no registro', async () => {
      const { vinculo: _vinculo, ...semVinculo } = multaValida;

      const resposta = await request(app)
        .post('/api/multas')
        .set('Authorization', token)
        .send(semVinculo);

      expect(resposta.status).toBe(400);
      expect(resposta.body.detalhes[0].campo).toBe('vinculo');
      expect(multaService.criar).not.toHaveBeenCalled();
    });

    it('deve rejeitar dados de vínculo sem motorista', async () => {
      const { motorista_id: _motorista, ...semMotorista } = multaValida;

      const resposta = await request(app)
        .post('/api/multas')
        .set('Authorization', token)
        .send(semMotorista);

      expect(resposta.status).toBe(400);
      expect(multaService.criar).not.toHaveBeenCalled();
    });

    it('deve rejeitar evidência do sistema sem o registro que a sustenta', async () => {
      const resposta = await request(app)
        .post('/api/multas')
        .set('Authorization', token)
        .send({ ...multaValida, vinculo: { origem_evidencia: 'VIAGEM_ADMINISTRATIVA' } });

      expect(resposta.status).toBe(400);
      expect(resposta.body.detalhes[0].campo).toBe('vinculo.evidencia_id');
    });

    it('deve rejeitar multa com valor negativo', async () => {
      const resposta = await request(app)
        .post('/api/multas')
        .set('Authorization', token)
        .send({ ...multaValida, valor: -50 });

      expect(resposta.status).toBe(400);
    });
  });

  describe('PUT /api/multas/:id', () => {
    it('deve atualizar multa e retornar 200', async () => {
      vi.mocked(multaService.atualizar).mockResolvedValueOnce({
        id: 10,
        veiculo_id: 1,
        motorista_id: 3,
        data_infracao: '2026-11-06T14:30:00Z',
        valor: 293.47,
        pontos: 7,
        status_pagamento: 'PAGO',
      });

      const resposta = await request(app)
        .put('/api/multas/10')
        .set('Authorization', token)
        .send({ status_pagamento: 'PAGO', motorista_id: 3 });

      expect(resposta.status).toBe(200);
      expect(resposta.body.status_pagamento).toBe('PAGO');
      expect(multaService.atualizar).toHaveBeenCalledWith(
        10,
        { status_pagamento: 'PAGO', motorista_id: 3 },
        1, PERFIS.GESTOR_FROTA
      );
    });

    it('deve rejeitar corpo de requisição vazio', async () => {
      const resposta = await request(app)
        .put('/api/multas/10')
        .set('Authorization', token)
        .send({});

      expect(resposta.status).toBe(400);
      expect(resposta.body.erro).toBe('Dados inválidos');
      expect(resposta.body.detalhes[0].mensagem).toContain('Ao menos um campo deve ser informado');
      expect(multaService.atualizar).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /api/multas/:id', () => {
    it('deve excluir multa e retornar 204', async () => {
      vi.mocked(multaService.excluir).mockResolvedValueOnce(undefined);

      const resposta = await request(app)
        .delete('/api/multas/10')
        .set('Authorization', token);

      expect(resposta.status).toBe(204);
      expect(multaService.excluir).toHaveBeenCalledWith(10, 1, PERFIS.GESTOR_FROTA);
    });
  });

  describe('GET /api/multas/candidatos-motorista', () => {
    const sugestao = {
      veiculo_id: 1,
      modo: 'ADMINISTRATIVA' as const,
      instante_consultado: '2026-11-15T11:00:00.000Z',
      fuso: 'America/Sao_Paulo',
      candidatos: [],
      avisos: [{ codigo: 'NENHUM_CANDIDATO' as const, mensagem: 'Nenhum candidato' }],
      decisao_humana_obrigatoria: true as const,
    };

    it('deve devolver a sugestão para o veículo e horário informados', async () => {
      vi.mocked(multaService.sugerirMotoristas).mockResolvedValueOnce(sugestao);

      const resposta = await request(app)
        .get('/api/multas/candidatos-motorista')
        .query({ veiculo_id: 1, data_infracao: '2026-11-15T08:00' })
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.body.decisao_humana_obrigatoria).toBe(true);
      expect(multaService.sugerirMotoristas).toHaveBeenCalledWith(
        { veiculo_id: 1, data_infracao: '2026-11-15T08:00' },
        1, PERFIS.GESTOR_FROTA
      );
    });

    it('deve rejeitar horário inválido e veículo ausente', async () => {
      const horario = await request(app)
        .get('/api/multas/candidatos-motorista')
        .query({ veiculo_id: 1, data_infracao: '2026-02-31T08:00' })
        .set('Authorization', token);
      const veiculo = await request(app)
        .get('/api/multas/candidatos-motorista')
        .query({ data_infracao: '2026-11-15T08:00' })
        .set('Authorization', token);

      expect(horario.status).toBe(400);
      expect(veiculo.status).toBe(400);
      expect(multaService.sugerirMotoristas).not.toHaveBeenCalled();
    });

    it('deve barrar o Gestor de Frota em veículo SVO antes de chegar ao serviço', async () => {
      frota.tipo = 'SVO';

      const resposta = await request(app)
        .get('/api/multas/candidatos-motorista')
        .query({ veiculo_id: 3, data_infracao: '2026-11-15T08:00' })
        .set('Authorization', token);

      expect(resposta.status).toBe(403);
      expect(multaService.sugerirMotoristas).not.toHaveBeenCalled();
    });

    it('deve permitir ao Administrador consultar veículo SVO', async () => {
      frota.tipo = 'SVO';
      autenticarComo(PERFIS.ADMINISTRADOR);
      vi.mocked(multaService.sugerirMotoristas).mockResolvedValueOnce({ ...sugestao, modo: 'SVO' });

      const resposta = await request(app)
        .get('/api/multas/candidatos-motorista')
        .query({ veiculo_id: 3, data_infracao: '2026-11-15T08:00' })
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.body.modo).toBe('SVO');
    });

    it('não deve conceder acesso ao Gestor SVO', async () => {
      autenticarComo(PERFIS.GESTOR_SVO);

      const resposta = await request(app)
        .get('/api/multas/candidatos-motorista')
        .query({ veiculo_id: 1, data_infracao: '2026-11-15T08:00' })
        .set('Authorization', token);

      expect(resposta.status).toBe(403);
      expect(multaService.sugerirMotoristas).not.toHaveBeenCalled();
    });
  });

  describe('PUT /api/multas/:id/vinculo-motorista', () => {
    const decisao = {
      motorista_id: 10,
      versao_vinculo: 1,
      origem_evidencia: 'VIAGEM_ADMINISTRATIVA',
      evidencia_id: 50,
    };

    it('deve gravar a decisão confirmada pelo gestor', async () => {
      vi.mocked(multaService.decidirVinculo).mockResolvedValueOnce({
        id: 10,
        veiculo_id: 1,
        motorista_id: 10,
        data_infracao: '2026-11-15T08:00:00',
        valor: 195.23,
        pontos: 5,
        status_pagamento: 'PENDENTE',
        versao_vinculo: 2,
      });

      const resposta = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send(decisao);

      expect(resposta.status).toBe(200);
      expect(resposta.body.versao_vinculo).toBe(2);
      expect(multaService.decidirVinculo).toHaveBeenCalledWith(10, decisao, 1, PERFIS.GESTOR_FROTA);
    });

    it('deve exigir a versão exibida na tela e rejeitar campos desconhecidos', async () => {
      const { versao_vinculo: _versao, ...semVersao } = decisao;

      const faltando = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send(semVersao);
      const extra = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send({ ...decisao, autor_id: 99 });

      expect(faltando.status).toBe(400);
      expect(extra.status).toBe(400);
      expect(multaService.decidirVinculo).not.toHaveBeenCalled();
    });

    it('deve tratar remoção como decisão manual', async () => {
      const resposta = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send({ motorista_id: null, versao_vinculo: 2, origem_evidencia: 'VIAGEM_ADMINISTRATIVA', evidencia_id: 50 });

      expect(resposta.status).toBe(400);
      expect(resposta.body.detalhes[0].campo).toBe('origem_evidencia');
    });

    it('deve devolver 409 com a versão atual quando outro gestor decidiu antes', async () => {
      vi.mocked(multaService.decidirVinculo).mockRejectedValueOnce(
        new AppError('Outro gestor já decidiu o vínculo desta multa.', 409, 'VINCULO_DESATUALIZADO', {
          versao_atual: 2,
          motorista_id_atual: 20,
        })
      );

      const resposta = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send(decisao);

      expect(resposta.status).toBe(409);
      expect(resposta.body.codigo).toBe('VINCULO_DESATUALIZADO');
      expect(resposta.body.contexto).toEqual({ versao_atual: 2, motorista_id_atual: 20 });
    });

    it('deve barrar multa de veículo SVO para o Gestor de Frota e perfis sem acesso', async () => {
      frota.tipo = 'SVO';
      const outraFrota = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send(decisao);

      frota.tipo = 'ADMINISTRATIVA';
      autenticarComo(PERFIS.GESTOR_SVO);
      const semAcesso = await request(app)
        .put('/api/multas/10/vinculo-motorista')
        .set('Authorization', token)
        .send(decisao);

      expect(outraFrota.status).toBe(403);
      expect(semAcesso.status).toBe(403);
      expect(multaService.decidirVinculo).not.toHaveBeenCalled();
    });

    it('deve rejeitar ID inválido', async () => {
      const resposta = await request(app)
        .put('/api/multas/abc/vinculo-motorista')
        .set('Authorization', token)
        .send(decisao);

      expect(resposta.status).toBe(400);
    });
  });

  describe('GET /api/multas/:id/historico-vinculo', () => {
    it('deve listar o histórico saneado do vínculo', async () => {
      vi.mocked(multaService.listarHistoricoVinculo).mockResolvedValueOnce([
        {
          id: 1,
          tipo_decisao: 'CORRECAO',
          origem_evidencia: 'MANUAL',
          evidencia_id: null,
          motivo: 'Escala trocada',
          versao_anterior: 2,
          versao_nova: 3,
          decidido_em: new Date('2026-11-16T12:00:00Z'),
          veiculo_id: 5, instante_infracao: new Date(), evidencia_inicio: null, evidencia_fim: null,
          precisao_data_infracao: 'INSTANTE',
          motorista_anterior_id: 10,
          motorista_anterior_nome: 'Ana Souza',
          motorista_novo_id: 20,
          motorista_novo_nome: 'Bruno Lima',
          autor_id: 1,
          autor_nome: 'Gestor',
        },
      ]);

      const resposta = await request(app)
        .get('/api/multas/10/historico-vinculo')
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.body[0].tipo_decisao).toBe('CORRECAO');
      expect(Object.keys(resposta.body[0])).not.toContain('email');
      expect(multaService.listarHistoricoVinculo).toHaveBeenCalledWith(10, 1, PERFIS.GESTOR_FROTA);
    });

    it('deve barrar histórico de multa de veículo SVO para o Gestor de Frota', async () => {
      frota.tipo = 'SVO';

      const resposta = await request(app)
        .get('/api/multas/10/historico-vinculo')
        .set('Authorization', token);

      expect(resposta.status).toBe(403);
      expect(multaService.listarHistoricoVinculo).not.toHaveBeenCalled();
    });
  });
});
