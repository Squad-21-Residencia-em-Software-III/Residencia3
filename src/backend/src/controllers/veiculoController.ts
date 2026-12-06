import type { Knex } from 'knex';
import type { Request, Response } from 'express';
import { consultarComAutorizacao, permiteCapacidade, vinculacaoUnidadeSvo } from '../services/autorizacaoService';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { veiculoService } from '../services/veiculoService';
import { atualizarVeiculoSchema } from '../validators/veiculoSchemas';
import { AppError } from '../errors/AppError';

function consultarVeiculosSvo(req: Request, codigo: string, listar: (trx: Knex.Transaction) => Promise<unknown>) {
  return consultarComAutorizacao(tokenDaRequisicao(req), async (ator, trx) => {
    if (!permiteCapacidade(ator, codigo, { operacao: 'SVO' })) {
      if (!ator.concessoes.some((c) => c.codigo === codigo && c.operacao === 'SVO' && c.alcance === 'UNIDADES')) {
        throw new AppError('Você não tem permissão para acessar este recurso', 403);
      }
      const unidadeAssociada = await vinculacaoUnidadeSvo(ator, trx);
      if (!permiteCapacidade(ator, codigo, { operacao: 'SVO', unidadeAssociada })) {
        throw new AppError('Você não está associado à unidade SVO', 403);
      }
    }
    return listar(trx);
  });
}

export const veiculoController = {
  async listar(req: Request, res: Response): Promise<void> {
    res.json(await veiculoService.listar(usuarioAutenticado(req)));
  },

  async listarVeiculosSvoDisponiveis(req: Request, res: Response): Promise<void> {
    res.json(await consultarVeiculosSvo(req, 'veiculos.disponiveis', veiculoService.listarSvoDisponiveis));
  },

  async listarOcupacaoSvo(req: Request, res: Response): Promise<void> {
    res.json(await consultarVeiculosSvo(req, 'veiculos.ocupacao', veiculoService.listarOcupacaoSvo));
  },

  async criar(req: Request, res: Response): Promise<void> {
    const veiculo = await veiculoService.criar(req.body, tokenDaRequisicao(req));

    res.status(201).location(`/api/veiculos/${veiculo.id}`).json(veiculo);
  },

  async atualizar(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError('ID do veículo inválido', 400);
    }
    const dados = atualizarVeiculoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);

    const veiculo = await veiculoService.atualizar(id, dados, autor.id, autor.perfil);
    res.json(veiculo);
  },
};
