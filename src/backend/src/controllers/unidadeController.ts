import type { Request, Response } from 'express';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { unidadeService } from '../services/unidadeService';
import { idParamSchema } from '../validators/comuns';
import {
  associarGestorSchema,
  auditoriaLocalizacaoParamSchema,
  atualizarLocalizacaoUnidadeSchema,
  gestorUnidadeParamSchema,
} from '../validators/unidadeSchemas';

export const unidadeController = {
  async listar(_req: Request, res: Response): Promise<void> {
    res.json(await unidadeService.listar());
  },

  async buscarLocalizacao(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.set('Cache-Control', 'private, no-store').json(await unidadeService.buscarLocalizacao(id));
  },

  async buscarAuditoriaLocalizacao(req: Request, res: Response): Promise<void> {
    const { id, auditoriaId } = auditoriaLocalizacaoParamSchema.parse(req.params);
    res.set('Cache-Control', 'private, no-store').json(await unidadeService.buscarAuditoriaLocalizacao(id, auditoriaId));
  },

  async atualizarLocalizacao(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = atualizarLocalizacaoUnidadeSchema.parse(req.body ?? {});
    res.json(await unidadeService.atualizarLocalizacao(id, dados, tokenDaRequisicao(req)));
  },

  async listarComGestores(_req: Request, res: Response): Promise<void> {
    res.json(await unidadeService.listarComGestores());
  },

  async associarGestor(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const { gestor_id } = associarGestorSchema.parse(req.body ?? {});
    const autor = usuarioAutenticado(req);

    res.status(201).json(await unidadeService.associarGestor(id, gestor_id, autor.id));
  },

  async removerGestor(req: Request, res: Response): Promise<void> {
    const { id, gestorId } = gestorUnidadeParamSchema.parse(req.params);
    const autor = usuarioAutenticado(req);

    await unidadeService.removerGestor(id, gestorId, autor.id);
    res.status(204).send();
  },
};
