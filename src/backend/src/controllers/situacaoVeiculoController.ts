import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { situacaoVeiculoService } from '../services/situacaoVeiculoService';
import { idParamSchema } from '../validators/comuns';
import { motivoSituacaoVeiculoSchema } from '../validators/situacaoVeiculoSchemas';

// SCRUM-407: inativar e reativar veículo (ações explícitas, com motivo)
export const situacaoVeiculoController = {
  async inativar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse({ id: req.params.id });
    const { motivo } = motivoSituacaoVeiculoSchema.parse(req.body);
    const usuario = usuarioAutenticado(req);
    res.json(await situacaoVeiculoService.inativar(id, motivo, { id: usuario.id, perfil: usuario.perfil }));
  },

  async reativar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse({ id: req.params.id });
    const { motivo } = motivoSituacaoVeiculoSchema.parse(req.body);
    const usuario = usuarioAutenticado(req);
    res.json(await situacaoVeiculoService.reativar(id, motivo, { id: usuario.id, perfil: usuario.perfil }));
  },
};
