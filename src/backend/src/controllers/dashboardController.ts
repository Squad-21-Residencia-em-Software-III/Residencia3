import type { Request, Response } from 'express';
import { autorizacaoDaRequisicao } from '../middlewares/exigirCapacidade';
import { dashboardService } from '../services/dashboardService';
import { consultarDashboardSchema } from '../validators/dashboardSchemas';

export const dashboardController = {
  async consultar(req: Request, res: Response): Promise<void> {
    const filtros = consultarDashboardSchema.parse(req.query);
    // O escopo vem da classe e associação vigentes no servidor, nunca de parâmetro do cliente
    const autorizacao = await autorizacaoDaRequisicao(req, true);
    res.json(await dashboardService.consultar(filtros, autorizacao));
  },
};
