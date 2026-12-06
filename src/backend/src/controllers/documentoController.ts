import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { documentoService } from '../services/documentoService';
import { listarVencimentosSchema } from '../validators/documentoSchemas';

export const documentoController = {
  async listarVencimentos(req: Request, res: Response): Promise<void> {
    const filtros = listarVencimentosSchema.parse(req.query);
    // SCRUM-403: o escopo vem do usuário autenticado, nunca de parâmetro do cliente
    res.json(await documentoService.listarVencimentos(usuarioAutenticado(req), filtros));
  },
};
