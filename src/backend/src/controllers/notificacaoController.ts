import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import type { EscopoNotificacoes } from '../models/notificacaoModel';
import { carregarAutorizacaoDaSessao, consultarComAutorizacao, permiteCapacidade, type AutorizacaoAtual } from '../services/autorizacaoService';
import { env } from '../config/env';
import { configNotificacoes } from '../config/notificacoes';
import { pushService } from '../services/pushService';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { escopoDosAvisos, notificacaoService } from '../services/notificacaoService';
import {
  lerReferenciaSchema,
  lerTodasSchema,
  listarNotificacoesSchema,
  notificacaoParamSchema,
} from '../validators/notificacaoSchemas';

function comEscopoDosAvisos<T>(
  req: Request,
  acao: 'consultar' | 'marcar_lidas',
  executar: (escopo: EscopoNotificacoes, trx: Knex.Transaction) => Promise<T>,
): Promise<T> {
  const token = tokenDaRequisicao(req);
  const autorizar = async (ator: AutorizacaoAtual, trx: Knex.Transaction) => {
    if (!permiteCapacidade(ator, 'notificacoes.' + acao, { operacao: 'GLOBAL', titularId: ator.id })) {
      throw new AppError('Você não tem permissão para acessar este recurso', 403);
    }
    return executar(await escopoDosAvisos(ator, trx), trx);
  };
  if (acao === 'consultar') return consultarComAutorizacao(token, autorizar);
  return db.transaction(async (trx) => autorizar(await carregarAutorizacaoDaSessao(token, trx), trx));
}

export const notificacaoController = {
  async obterAutorizada(req: Request, res: Response): Promise<void> {
    const { id } = notificacaoParamSchema.parse(req.params);
    res.json(await comEscopoDosAvisos(req, 'consultar', (escopo, trx) => notificacaoService.obterAutorizada(escopo, id, trx)));
  },

  async badge(req: Request, res: Response): Promise<void> {
    if (!configNotificacoes.ativas || !env.webPush) {
      res.json({ elegiveis: 0 });
      return;
    }
    const autor = usuarioAutenticado(req);
    const { categorias } = await pushService.preferencias(autor);
    const ativas = categorias.filter(({ push }) => push).map(({ codigo }) => codigo);
    res.json(await comEscopoDosAvisos(req, 'consultar', (escopo, trx) => notificacaoService.badge(escopo, ativas, trx)));
  },

  async listar(req: Request, res: Response): Promise<void> {
    const filtros = listarNotificacoesSchema.parse(req.query);
    res.json(await comEscopoDosAvisos(req, 'consultar', (escopo, trx) => notificacaoService.listar(escopo, filtros, trx)));
  },

  async contador(req: Request, res: Response): Promise<void> {
    res.json(await comEscopoDosAvisos(req, 'consultar', (escopo, trx) => notificacaoService.contador(escopo, trx)));
  },

  async marcarLida(req: Request, res: Response): Promise<void> {
    const { id } = notificacaoParamSchema.parse(req.params);
    res.json(await comEscopoDosAvisos(req, 'marcar_lidas', (escopo, trx) => notificacaoService.marcarLida(escopo, id, trx)));
  },

  async marcarTodasLidas(req: Request, res: Response): Promise<void> {
    const { ids } = lerTodasSchema.parse(req.body ?? {});
    res.json(await comEscopoDosAvisos(req, 'marcar_lidas', (escopo, trx) => notificacaoService.marcarTodasLidas(escopo, ids, trx)));
  },

  async marcarReferenciaLida(req: Request, res: Response): Promise<void> {
    const { referencia_tipo, referencia_id } = lerReferenciaSchema.parse(req.body ?? {});
    res.json(await comEscopoDosAvisos(req, 'marcar_lidas', (escopo, trx) =>
      notificacaoService.marcarReferenciaLida(escopo, referencia_tipo, referencia_id, trx)));
  },
};
