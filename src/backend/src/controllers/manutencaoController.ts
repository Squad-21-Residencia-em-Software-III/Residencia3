import type { Request, Response } from 'express';
import { historicoManutencaoQuerySchema } from '../validators/historicoPaginadoSchema';
import { manutencaoService } from '../services/manutencaoService';
import {
  criarManutencaoSchema,
  atualizarManutencaoSchema,
  atualizarStatusManutencaoSchema,
} from '../validators/manutencaoSchemas';
import { idParamSchema } from '../validators/comuns';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { consultarComAutorizacao, type AutorizacaoAtual } from '../services/autorizacaoService';

function exigirConsulta(ator: AutorizacaoAtual): void {
  if (!ator.concessoes.some(({ codigo }) => codigo === 'manutencoes.consultar')) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
}

export const manutencaoController = {
  async criar(req: Request, res: Response): Promise<void> {
    const dados = criarManutencaoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);

    const manutencao = await manutencaoService.criar(dados, autor.id);

    res
      .status(201)
      .location(`/api/manutencoes/${manutencao.id}`)
      .json(manutencao);
  },

  async atualizar(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError('ID da manutenção inválido', 400);
    }

    const dados = atualizarManutencaoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);

    const manutencao = await manutencaoService.atualizar(id, dados, autor.id);
    res.json(manutencao);
  },

  async atualizarStatus(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError('ID da manutenção inválido', 400);
    }

    const { status } = atualizarStatusManutencaoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);

    const manutencao = await manutencaoService.atualizarStatus(id, status, autor.id);
    res.json(manutencao);
  },

  async excluir(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError('ID da manutenção inválido', 400);
    }

    const autor = usuarioAutenticado(req);
    await manutencaoService.excluir(id, autor.id);
    res.status(204).send();
  },

  async listar(req: Request, res: Response): Promise<void> {
    const historico = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirConsulta(ator);
      return manutencaoService.listar(historicoManutencaoQuerySchema.parse(req.query), ator, trx);
    });
    res.json(historico);
  },

  async listarPorVeiculo(req: Request, res: Response): Promise<void> {
    const manutencoes = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirConsulta(ator);
      const { id: veiculoId } = idParamSchema.parse({ id: req.params.veiculoId });
      return manutencaoService.listarPorVeiculo(veiculoId, ator, trx);
    });

    res.json(manutencoes);
  },
};
