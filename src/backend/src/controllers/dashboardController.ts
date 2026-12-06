import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { dashboardService } from '../services/dashboardService';
import { consultarDashboardSchema } from '../validators/dashboardSchemas';

export const dashboardController = {
  async consultar(req: Request, res: Response): Promise<void> {
    const filtros = consultarDashboardSchema.parse(req.query);
    // SCRUM-400: o escopo vem do usuário autenticado, nunca de parâmetro do cliente
    res.json(await dashboardService.consultar(filtros, usuarioAutenticado(req).perfil));
  },
};
