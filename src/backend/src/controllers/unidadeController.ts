import type { Request, Response } from 'express';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import type { Knex } from 'knex';
import { consultarComAutorizacao, exigirCapacidadeGlobal } from '../services/autorizacaoService';
import { unidadeService } from '../services/unidadeService';
import { idParamSchema } from '../validators/comuns';
import {
  associarGestorSchema,
  auditoriaLocalizacaoParamSchema,
  atualizarLocalizacaoUnidadeSchema,
  gestorUnidadeParamSchema,
} from '../validators/unidadeSchemas';

function consultarUnidades<T>(req: Request, codigo: string, consultar: (trx: Knex.Transaction) => Promise<T>) {
  return consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
    exigirCapacidadeGlobal(ator, codigo);
    return consultar(trx);
  });
}

export const unidadeController = {
  async listar(req: Request, res: Response): Promise<void> {
    res.json(await consultarUnidades(req, 'unidades.consultar', (trx) => unidadeService.listar(trx)));
  },

  async buscarLocalizacao(req: Request, res: Response): Promise<void> {
    const localizacao = await consultarUnidades(req, 'unidades.consultar_localizacao', (trx) => {
      const { id } = idParamSchema.parse(req.params);
      return unidadeService.buscarLocalizacao(id, trx);
    });
    res.set('Cache-Control', 'private, no-store').json(localizacao);
  },

  async buscarAuditoriaLocalizacao(req: Request, res: Response): Promise<void> {
    const auditoria = await consultarUnidades(req, 'unidades.consultar_historico', (trx) => {
      const { id, auditoriaId } = auditoriaLocalizacaoParamSchema.parse(req.params);
      return unidadeService.buscarAuditoriaLocalizacao(id, auditoriaId, trx);
    });
    res.set('Cache-Control', 'private, no-store').json(auditoria);
  },

  async atualizarLocalizacao(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = atualizarLocalizacaoUnidadeSchema.parse(req.body ?? {});
    res.json(await unidadeService.atualizarLocalizacao(id, dados, tokenDaRequisicao(req)));
  },

  async listarComGestores(req: Request, res: Response): Promise<void> {
    res.json(await consultarUnidades(req, 'unidades.consultar_gestores', (trx) => unidadeService.listarComGestores(trx)));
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
