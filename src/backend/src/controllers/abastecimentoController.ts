
import type { Request, Response } from 'express';
import { abastecimentoService } from '../services/abastecimentoService';
import { criarAbastecimentoSchema } from '../validators/abastecimentoSchemas';
import { AppError } from '../errors/AppError';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { historicoAbastecimentoQuerySchema } from '../validators/historicoPaginadoSchema';

export const abastecimentoController = {
  async criar(req: Request, res: Response): Promise<void> {
    const dados = criarAbastecimentoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);
    const abastecimento = await abastecimentoService.criar(dados, autor);

    res.status(201)
      .location(`/api/abastecimentos/${abastecimento.id}`)
      .json(abastecimento);
  },

  async listar(req: Request, res: Response): Promise<void> {
    const query = historicoAbastecimentoQuerySchema.parse(req.query);
    res.json(await abastecimentoService.listar(query, usuarioAutenticado(req)));
  },

  async listarPorVeiculo(req: Request, res: Response): Promise<void> {
    const veiculoId = Number(req.params.veiculoId);

    if (!Number.isInteger(veiculoId) || veiculoId <= 0) {
      throw new AppError('ID do veículo inválido', 400);
    }

    const autor = usuarioAutenticado(req);
    const abastecimentos =
      await abastecimentoService.listarPorVeiculo(veiculoId, autor);

    res.json(abastecimentos);
  },
};
