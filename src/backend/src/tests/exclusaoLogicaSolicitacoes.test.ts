import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';

const { trxMock, associadoAoSvo } = vi.hoisted(() => ({
  trxMock: Object.assign(vi.fn(), { fn: { now: vi.fn(() => 'NOW()') } }),
  associadoAoSvo: { valor: true },
}));

vi.mock('../config/database', () => ({
  db: Object.assign(vi.fn(), {
    transaction: vi.fn(async (cb: (trx: unknown) => Promise<unknown>) => cb(trxMock)),
  }),
}));

vi.mock('../services/authService', () => ({
  authService: { usuarioDoToken: vi.fn() },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: { estaAssociadoPorNome: vi.fn(async () => associadoAoSvo.valor) },
}));

vi.mock('../models/auditoriaModel', async (orig) => {
  const real = await orig<typeof import('../models/auditoriaModel')>();
  return {
    ...real,
    auditoriaModel: { ...real.auditoriaModel, registrar: vi.fn().mockResolvedValue(undefined) },
  };
});

vi.mock('../models/solicitacaoViagemModel', () => ({
  solicitacaoViagemModel: {
    buscarParaAtualizar: vi.fn(),
    possuiViagemVinculada: vi.fn(),
    marcarExcluida: vi.fn(),
    atualizarStatus: vi.fn(),
    listar: vi.fn(),
    listarDoSolicitante: vi.fn(),
  },
}));

vi.mock('../models/solicitacaoSvoModel', () => ({
  STATUS_SOLICITACAO_SVO: ['EM_TRIAGEM', 'CONFIRMADA', 'EM_ANDAMENTO', 'CONCLUIDA', 'RECUSADA', 'CANCELADA'],
  CANAIS_ORIGEM_SOLICITACAO_SVO: ['INTERNA', 'EXTERNA'],
  ORDENS_SVO_ATIVAS: ['AGUARDANDO_ALOCACAO', 'ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL'],
  solicitacaoSvoModel: {
    buscarParaAtualizar: vi.fn(),
    possuiOrdemVinculada: vi.fn(),
    marcarExcluida: vi.fn(),
    buscarOrdemAtiva: vi.fn(),
    confirmar: vi.fn(),
    recusar: vi.fn(),
    listar: vi.fn(),
    buscarPorId: vi.fn(),
  },
}));

import { app } from '../app';
import { comSessaoTeste } from './helpers/rbacCatalogoTeste';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { solicitacaoSvoModel } from '../models/solicitacaoSvoModel';
import { solicitacaoViagemModel } from '../models/solicitacaoViagemModel';
import { authService } from '../services/authService';
import { solicitacaoSvoService } from '../services/solicitacaoSvoService';
import { solicitacaoViagemService } from '../services/solicitacaoViagemService';

const autenticarComo = (id: number, perfil: Perfil) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue(comSessaoTeste({
    id,
    nome: 'Usuário Sintético',
    email: 'sintetico@exemplo.invalid',
    perfil,
    tipo_usuario: perfil,
    ativo: true,
  }) as never);

describe('SCRUM-317 — Exclusão lógica de solicitações (ADM e SVO)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    associadoAoSvo.valor = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  describe('Solicitações Administrativas (DELETE /api/solicitacoes-viagem/:id)', () => {
    it('valida corpo estrito e motivo obrigatório (5 a 200 caracteres, sem controle)', async () => {
      autenticarComo(10, PERFIS.ADMINISTRADOR);

      const semMotivo = await request(app)
        .delete('/api/solicitacoes-viagem/42')
        .set('Authorization', 'Bearer tok')
        .send({});
      expect(semMotivo.status).toBe(400);

      const curto = await request(app)
        .delete('/api/solicitacoes-viagem/42')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'abc' });
      expect(curto.status).toBe(400);

      const campoExtra = await request(app)
        .delete('/api/solicitacoes-viagem/42')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Solicitação duplicada por engano', status: 'CANCELADA' });
      expect(campoExtra.status).toBe(400);

      const comControle = await request(app)
        .delete('/api/solicitacoes-viagem/42')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Motivo com\u0007controle' });
      expect(comControle.status).toBe(400);
    });

    it('permite ao solicitante excluir a própria solicitação pendente e registra auditoria na mesma transação', async () => {
      autenticarComo(7, PERFIS.SOLICITANTE);
      vi.mocked(solicitacaoViagemModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 42,
        solicitante_id: 7,
        status: 'PENDENTE_APROVACAO',
        excluida_em: null,
      } as never);
      vi.mocked(solicitacaoViagemModel.possuiViagemVinculada).mockResolvedValueOnce(false);
      vi.mocked(solicitacaoViagemModel.marcarExcluida).mockResolvedValueOnce({
        id: 42,
        excluida_em: '2026-12-06T12:00:00.000Z',
        excluida_por: 7,
      });

      const res = await request(app)
        .delete('/api/solicitacoes-viagem/42')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Pedido aberto em duplicidade por engano' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: 42,
        excluida: true,
        excluida_em: '2026-12-06T12:00:00.000Z',
        excluida_por: 7,
      });
      expect(solicitacaoViagemModel.marcarExcluida).toHaveBeenCalledWith(
        42,
        7,
        'Pedido aberto em duplicidade por engano',
        trxMock,
      );
      expect(auditoriaModel.registrar).toHaveBeenCalledWith(
        {
          usuario_id: 7,
          acao: 'EXCLUIU_LOGICAMENTE_SOLICITACAO_VIAGEM id=42 status=PENDENTE_APROVACAO motivo="Pedido aberto em duplicidade por engano"',
          modulo: MODULOS_AUDITORIA.SOLICITACOES_VIAGEM,
        },
        trxMock,
      );
    });

    it('nega 403 quando solicitante tenta excluir solicitação de outro usuário (sem vazar se já excluída)', async () => {
      autenticarComo(7, PERFIS.SOLICITANTE);
      vi.mocked(solicitacaoViagemModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 50,
        solicitante_id: 99,
        status: 'PENDENTE_APROVACAO',
        excluida_em: '2026-12-06T10:00:00.000Z',
      } as never);

      const res = await request(app)
        .delete('/api/solicitacoes-viagem/50')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Tentativa indevida em terceiro' });

      expect(res.status).toBe(403);
      expect(solicitacaoViagemModel.marcarExcluida).not.toHaveBeenCalled();
      expect(auditoriaModel.registrar).not.toHaveBeenCalled();
    });

    it('rejeita 409 em status não elegível, viagem vinculada ou tentativa duplicada', async () => {
      autenticarComo(1, PERFIS.GESTOR_FROTA);

      for (const status of ['APROVADA', 'AGENDADA', 'CONCLUIDA']) {
        vi.mocked(solicitacaoViagemModel.buscarParaAtualizar).mockResolvedValueOnce({
          id: 10,
          solicitante_id: 2,
          status,
          excluida_em: null,
        } as never);
        const res = await request(app)
          .delete('/api/solicitacoes-viagem/10')
          .set('Authorization', 'Bearer tok')
          .send({ motivo: 'Tentativa em status bloqueado' });
        expect(res.status).toBe(409);
        expect(res.body.codigo).toBe('STATUS_NAO_PERMITIDO_EXCLUSAO');
      }

      vi.mocked(solicitacaoViagemModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 11,
        solicitante_id: 2,
        status: 'CANCELADA',
        excluida_em: null,
      } as never);
      vi.mocked(solicitacaoViagemModel.possuiViagemVinculada).mockResolvedValueOnce(true);
      const comViagem = await request(app)
        .delete('/api/solicitacoes-viagem/11')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Tentativa com viagem vinculada' });
      expect(comViagem.status).toBe(409);
      expect(comViagem.body.codigo).toBe('SOLICITACAO_COM_VIAGEM_VINCULADA');

      vi.mocked(solicitacaoViagemModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 12,
        solicitante_id: 2,
        status: 'RECUSADA',
        excluida_em: '2026-12-06T10:00:00.000Z',
      } as never);
      const duplicada = await request(app)
        .delete('/api/solicitacoes-viagem/12')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Segunda tentativa de exclusão' });
      expect(duplicada.status).toBe(409);
      expect(duplicada.body.codigo).toBe('SOLICITACAO_JA_EXCLUIDA');
    });

    it('impede aprovar ou recusar solicitação administrativa já excluída logicamente (404)', async () => {
      vi.mocked(solicitacaoViagemModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 15,
        solicitante_id: 2,
        status: 'PENDENTE_APROVACAO',
        excluida_em: '2026-12-06T10:00:00.000Z',
      } as never);

      await expect(
        solicitacaoViagemService.aprovar(15, { id: 1, perfil: PERFIS.ADMINISTRADOR }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe('Solicitações SVO (DELETE /api/solicitacoes-svo/:id)', () => {
    it('exclui logicamente solicitação SVO interna elegível sem ordem e grava auditoria na mesma transação', async () => {
      autenticarComo(3, PERFIS.GESTOR_SVO);
      vi.mocked(solicitacaoSvoModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 77,
        canal_origem: 'INTERNA',
        status: 'EM_TRIAGEM',
        excluida_em: null,
      } as never);
      vi.mocked(solicitacaoSvoModel.possuiOrdemVinculada).mockResolvedValueOnce(false);
      vi.mocked(solicitacaoSvoModel.marcarExcluida).mockResolvedValueOnce({
        id: 77,
        excluida_em: '2026-12-06T12:10:00.000Z',
        excluida_por: 3,
      });

      const res = await request(app)
        .delete('/api/solicitacoes-svo/77')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Chamado interno lançado em duplicidade' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: 77,
        excluida: true,
        excluida_em: '2026-12-06T12:10:00.000Z',
        excluida_por: 3,
      });
      expect(auditoriaModel.registrar).toHaveBeenCalledWith(
        {
          usuario_id: 3,
          acao: 'EXCLUIU_LOGICAMENTE_SOLICITACAO_SVO id=77 status=EM_TRIAGEM motivo="Chamado interno lançado em duplicidade"',
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trxMock,
      );
    });

    it('bloqueia 409 para solicitação SVO EXTERNA, com ordem vinculada, status ativo ou duplicada', async () => {
      autenticarComo(1, PERFIS.ADMINISTRADOR);

      vi.mocked(solicitacaoSvoModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 80,
        canal_origem: 'EXTERNA',
        status: 'EM_TRIAGEM',
        excluida_em: null,
      } as never);
      const externa = await request(app)
        .delete('/api/solicitacoes-svo/80')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Tentativa em solicitação externa' });
      expect(externa.status).toBe(409);
      expect(externa.body.codigo).toBe('EXCLUSAO_EXTERNA_PROIBIDA');

      vi.mocked(solicitacaoSvoModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 81,
        canal_origem: 'INTERNA',
        status: 'CONFIRMADA',
        excluida_em: null,
      } as never);
      const confirmada = await request(app)
        .delete('/api/solicitacoes-svo/81')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Tentativa em solicitação confirmada' });
      expect(confirmada.status).toBe(409);
      expect(confirmada.body.codigo).toBe('STATUS_NAO_PERMITIDO_EXCLUSAO');

      vi.mocked(solicitacaoSvoModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 82,
        canal_origem: 'INTERNA',
        status: 'CANCELADA',
        excluida_em: null,
      } as never);
      vi.mocked(solicitacaoSvoModel.possuiOrdemVinculada).mockResolvedValueOnce(true);
      const comOrdem = await request(app)
        .delete('/api/solicitacoes-svo/82')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Tentativa com ordem vinculada' });
      expect(comOrdem.status).toBe(409);
      expect(comOrdem.body.codigo).toBe('SOLICITACAO_COM_ORDEM_VINCULADA');

      vi.mocked(solicitacaoSvoModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 83,
        canal_origem: 'INTERNA',
        status: 'RECUSADA',
        excluida_em: '2026-12-06T10:00:00.000Z',
      } as never);
      const duplicada = await request(app)
        .delete('/api/solicitacoes-svo/83')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Segunda tentativa em SVO excluída' });
      expect(duplicada.status).toBe(409);
      expect(duplicada.body.codigo).toBe('SOLICITACAO_JA_EXCLUIDA');
    });

    it('nega 403 para GESTOR_SVO sem associação à unidade SVO e impede confirmar SVO excluída (404)', async () => {
      autenticarComo(3, PERFIS.GESTOR_SVO);
      associadoAoSvo.valor = false;

      const negado = await request(app)
        .delete('/api/solicitacoes-svo/77')
        .set('Authorization', 'Bearer tok')
        .send({ motivo: 'Sem associação SVO' });
      expect(negado.status).toBe(403);

      vi.mocked(solicitacaoSvoModel.buscarParaAtualizar).mockResolvedValueOnce({
        id: 77,
        canal_origem: 'INTERNA',
        status: 'EM_TRIAGEM',
        excluida_em: '2026-12-06T12:10:00.000Z',
      } as never);
      await expect(
        solicitacaoSvoService.confirmar(77, { id: 1, perfil: PERFIS.ADMINISTRADOR }),
      ).rejects.toBeInstanceOf(AppError);
    });
  });
});
