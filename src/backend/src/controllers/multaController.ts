import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { multaService } from '../services/multaService';
import { INTEIRO_MAXIMO_MULTA, criarMultaSchema, atualizarMultaSchema } from '../validators/multaSchemas';
import { AppError } from '../errors/AppError';

export const multaController = {
  async listar(req: Request, res: Response): Promise<void> {
    res.json(await multaService.listar(usuarioAutenticado(req).perfil));
  },

  async criar(req: Request, res: Response): Promise<void> {
    const autor = usuarioAutenticado(req);

    const multa = await multaService.criar(criarMultaSchema.parse(req.body), autor.id, autor.perfil);

    res.status(201).location(`/api/multas/${multa.id}`).json(multa);
  },

  async atualizar(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }

    const autor = usuarioAutenticado(req);

    const multa = await multaService.atualizar(id, atualizarMultaSchema.parse(req.body), autor.id, autor.perfil);
    res.json(multa);
  },

  async excluir(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }

    const autor = usuarioAutenticado(req);
    await multaService.excluir(id, autor.id, autor.perfil);
    res.status(204).send();
  },
};
