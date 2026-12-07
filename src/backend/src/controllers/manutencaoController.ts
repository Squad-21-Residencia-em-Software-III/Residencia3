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
import { usuarioAutenticado } from '../middlewares/autenticar';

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
    const query = historicoManutencaoQuerySchema.parse(req.query);
    res.json(await manutencaoService.listar(query, usuarioAutenticado(req)));
  },

  async listarPorVeiculo(req: Request, res: Response): Promise<void> {
    const { id: veiculoId } = idParamSchema.parse({ id: req.params.veiculoId });

    const manutencoes = await manutencaoService.listarPorVeiculo(veiculoId);
    res.json(manutencoes);
  },
};
