
import type { Request, Response } from 'express';
import { abastecimentoService } from '../services/abastecimentoService';
import { criarAbastecimentoSchema } from '../validators/abastecimentoSchemas';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { consultarComAutorizacao, type AutorizacaoAtual } from '../services/autorizacaoService';
import { historicoAbastecimentoQuerySchema } from '../validators/historicoPaginadoSchema';

function exigirConsulta(ator: AutorizacaoAtual): void {
  if (!ator.concessoes.some(({ codigo }) => codigo === 'abastecimentos.consultar')) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
}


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
    const historico = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirConsulta(ator);
      return abastecimentoService.listar(historicoAbastecimentoQuerySchema.parse(req.query), ator, trx);
    });
    res.json(historico);
  },

  async listarPorVeiculo(req: Request, res: Response): Promise<void> {
    const abastecimentos = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirConsulta(ator);

      const veiculoId = Number(req.params.veiculoId);
      if (!Number.isInteger(veiculoId) || veiculoId <= 0 || veiculoId > 2147483647) {
        throw new AppError('ID do veículo inválido', 400);
      }
      return abastecimentoService.listarPorVeiculo(veiculoId, ator, trx);
    });

    res.json(abastecimentos);
  },
};
