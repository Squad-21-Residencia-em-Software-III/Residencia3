import type { Request, Response } from 'express';
import { tokenDaRequisicao } from '../middlewares/autenticar';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { carregarAutorizacaoDaSessao, consultarComAutorizacao, exigirCapacidadeGlobal } from '../services/autorizacaoService';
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

function alterarUnidade<T>(
  req: Request,
  codigo: string,
  alterar: (autorId: number, trx: Knex.Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (trx) => {
    const ator = await carregarAutorizacaoDaSessao(tokenDaRequisicao(req), trx);
    exigirCapacidadeGlobal(ator, codigo);
    return alterar(ator.id, trx);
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
    const localizacao = await alterarUnidade(req, 'unidades.editar_localizacao', (atorId, trx) => {
      const { id } = idParamSchema.parse(req.params);
      const dados = atualizarLocalizacaoUnidadeSchema.parse(req.body ?? {});
      return unidadeService.atualizarLocalizacao(id, dados, atorId, trx);
    });
    res.json(localizacao);
  },

  async listarComGestores(req: Request, res: Response): Promise<void> {
    res.json(await consultarUnidades(req, 'unidades.consultar_gestores', (trx) => unidadeService.listarComGestores(trx)));
  },

  async associarGestor(req: Request, res: Response): Promise<void> {
    const unidade = await alterarUnidade(req, 'unidades.associar_gestor', (atorId, trx) => {
      const { id } = idParamSchema.parse(req.params);
      const { gestor_id } = associarGestorSchema.parse(req.body ?? {});
      return unidadeService.associarGestor(id, gestor_id, atorId, trx);
    });
    res.status(201).json(unidade);
  },

  async removerGestor(req: Request, res: Response): Promise<void> {
    await alterarUnidade(req, 'unidades.remover_gestor', (atorId, trx) => {
      const { id, gestorId } = gestorUnidadeParamSchema.parse(req.params);
      return unidadeService.removerGestor(id, gestorId, atorId, trx);
    });
    res.status(204).send();
  },
};
