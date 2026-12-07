
import type { Request, Response } from 'express';
import { auditoriaService } from '../services/auditoriaService';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao } from '../middlewares/autenticar';
import { consultarComAutorizacao, exigirCapacidadeGlobal } from '../services/autorizacaoService';

export const auditoriaController = {
  async listar(req: Request, res: Response): Promise<void> {
    const registros = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirCapacidadeGlobal(ator, 'auditoria.consultar');
      const pagina = Number(req.query.pagina ?? 1);
      const limite = Number(req.query.limite ?? 20);

      if (!Number.isInteger(pagina) || pagina < 1) throw new AppError('Página inválida', 400);
      if (!Number.isInteger(limite) || limite < 1 || limite > 100) {
        throw new AppError('Limite inválido. Informe um valor entre 1 e 100', 400);
      }
      return auditoriaService.listar(pagina, limite, trx);
    });

    res.set('Cache-Control', 'private, no-store').json(registros);
  },
};
