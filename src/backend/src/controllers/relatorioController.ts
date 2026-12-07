import type { Request, Response } from 'express';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao } from '../middlewares/autenticar';
import { carregarAutorizacaoDaSessao, consultarComAutorizacao } from '../services/autorizacaoService';
import { relatorioService } from '../services/relatorioService';
import { exportarRelatorioQuerySchema, tipoRelatorioParamSchema } from '../validators/relatorioSchemas';

export const relatorioController = {
  async listar(req: Request, res: Response): Promise<void> {
    res.json(await consultarComAutorizacao(tokenDaRequisicao(req), async (ator) =>
      relatorioService.listarDisponiveis(ator)));
  },

  async exportar(req: Request, res: Response): Promise<void> {
    const arquivo = await db.transaction(async (trx) => {
      const ator = await carregarAutorizacaoDaSessao(tokenDaRequisicao(req), trx);
      if (!ator.concessoes.some(({ codigo }) => codigo.startsWith('relatorios.exportar_'))) {
        throw new AppError('Você não tem permissão para acessar os relatórios', 403);
      }
      const { tipo } = tipoRelatorioParamSchema.parse(req.params);
      const { formato, ...periodo } = exportarRelatorioQuerySchema.parse(req.query);
      return relatorioService.exportar(tipo, formato, periodo, ator, trx);
    });

    res.setHeader('Content-Type', arquivo.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${arquivo.nomeArquivo}"`);
    // Permite que o frontend (outra origem) leia o nome do arquivo ao baixar via fetch
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.setHeader('Cache-Control', 'no-store');
    res.send(arquivo.conteudo);
  },
};
