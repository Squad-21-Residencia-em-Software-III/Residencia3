import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { env, HOSTS_PUSH_PADRAO } from '../config/env';
import { carregarAutorizacaoDaSessao, consultarComAutorizacao, exigirCapacidadeGlobal, exigirCapacidadePropria, type AutorizacaoAtual } from '../services/autorizacaoService';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { metricasNotificacoes } from '../services/metricasNotificacoes';
import { pushService } from '../services/pushService';
import {
  codigoCategoriaSchema,
  criarSchemasPush,
  cancelarPushSchema,
  situacaoPushSchema,
  preferenciaPushSchema,
} from '../validators/pushSchemas';

function comPushProprio<T>(
  req: Request,
  acao: 'consultar_push' | 'assinar_push' | 'cancelar_push' | 'consultar_preferencias' | 'editar_preferencias',
  executar: (autor: { id: number; perfil: string; autorizacao?: AutorizacaoAtual }, trx: Knex.Transaction) => Promise<T>,
): Promise<T> {
  const token = tokenDaRequisicao(req);
  const autorizar = (ator: AutorizacaoAtual, trx: Knex.Transaction) => {
    exigirCapacidadePropria(ator, 'notificacoes.' + acao);
    return executar({ id: ator.id, perfil: ator.perfilLegado, autorizacao: ator }, trx);
  };
  if (acao === 'consultar_push' || acao === 'consultar_preferencias') return consultarComAutorizacao(token, autorizar);
  return db.transaction(async (trx) => {
    if (acao === 'assinar_push') {
      // O gatilho de limite também trava o usuário para escrita. Trave antes do upsert.
      await trx('usuarios').where({ id: usuarioAutenticado(req).id }).forUpdate().first('id');
    }
    return autorizar(await carregarAutorizacaoDaSessao(token, trx), trx);
  });
}

export const pushController = {
  chavePublica(_req: Request, res: Response) {
    res.json(pushService.chavePublica());
  },

  async assinar(req: Request, res: Response) {
    const { criada } = await comPushProprio(req, 'assinar_push', (autor, trx) => {
      // Desligado, responde 503 antes de validar o corpo
      pushService.chavePublica();
      const dados = criarSchemasPush(env.webPush?.hostsPermitidos ?? HOSTS_PUSH_PADRAO).assinatura.parse(req.body ?? {});
      return pushService.assinar(autor, dados, req.get('user-agent'), trx);
    });
    res.status(criada ? 201 : 204).end();
  },

  async situacao(req: Request, res: Response) {
    const { endpoint, keys } = situacaoPushSchema.parse(req.body ?? {});
    res.json(await comPushProprio(req, 'consultar_push', (autor, trx) => pushService.situacao(autor, endpoint, trx, keys)));
  },

  async cancelar(req: Request, res: Response) {
    const { endpoint, vinculo } = cancelarPushSchema.parse(req.body ?? {});
    await comPushProprio(req, 'cancelar_push', (autor, trx) => pushService.cancelar(autor, endpoint, trx, vinculo));
    res.status(204).end();
  },

  async metricas(req: Request, res: Response) {
    const dados = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirCapacidadeGlobal(ator, 'notificacoes.consultar_metricas');
      return metricasNotificacoes.obter(trx);
    });
    res.set('Cache-Control', 'no-store').json(dados);
  },

  async preferencias(req: Request, res: Response) {
    res.json(await comPushProprio(req, 'consultar_preferencias', (autor, trx) => pushService.preferencias(autor, trx)));
  },

  async salvarPreferencia(req: Request, res: Response) {
    const { codigo } = codigoCategoriaSchema.parse(req.params);
    const { push } = preferenciaPushSchema.parse(req.body ?? {});
    res.json(await comPushProprio(req, 'editar_preferencias', (autor, trx) => pushService.salvarPreferencia(autor, codigo, push, trx)));
  },
};
