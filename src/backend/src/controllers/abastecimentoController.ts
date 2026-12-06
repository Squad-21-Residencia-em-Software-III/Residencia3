
import type { Request, Response } from 'express';
import { abastecimentoService } from '../services/abastecimentoService';
import { criarAbastecimentoSchema } from '../validators/abastecimentoSchemas';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { consultarComAutorizacao } from '../services/autorizacaoService';

export const abastecimentoController = {
  async criar(req: Request, res: Response): Promise<void> {
    const dados = criarAbastecimentoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);
    const abastecimento = await abastecimentoService.criar(dados, autor);

    res.status(201)
      .location(`/api/abastecimentos/${abastecimento.id}`)
      .json(abastecimento);
  },

  async listarPorVeiculo(req: Request, res: Response): Promise<void> {
    const abastecimentos = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      if (!ator.concessoes.some(({ codigo }) => codigo === 'abastecimentos.consultar')) {
        throw new AppError('Você não tem permissão para acessar este recurso', 403);
      }

      const veiculoId = Number(req.params.veiculoId);
      if (!Number.isInteger(veiculoId) || veiculoId <= 0 || veiculoId > 2147483647) {
        throw new AppError('ID do veículo inválido', 400);
      }
      return abastecimentoService.listarPorVeiculo(veiculoId, ator, trx);
    });

    res.json(abastecimentos);
  },
};
