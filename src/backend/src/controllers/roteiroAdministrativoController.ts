import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { roteiroAdministrativoService } from '../services/roteiroAdministrativoService';
import { idParamSchema } from '../validators/comuns';

export const roteiroAdministrativoController = {
  async consultar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.json(await roteiroAdministrativoService.consultar(id, usuarioAutenticado(req)));
  },

  async historico(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.json(await roteiroAdministrativoService.listarVersoes(id, usuarioAutenticado(req)));
  },

  async revisar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.json(await roteiroAdministrativoService.revisar(id, req.body, usuarioAutenticado(req)));
  },
};
