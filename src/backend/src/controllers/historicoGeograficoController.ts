import type { Request, Response } from 'express';
import { z } from 'zod';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { historicoGeograficoService } from '../services/historicoGeograficoService';
import { queryHistoricoSchema, referenciaHistoricoSchema } from '../validators/historicoGeograficoSchemas';
import type { TipoOperacao } from '../validators/viagemSchemas';

const queryVaziaSchema = z.strictObject({});

function autorDaRequisicao(req: Request) {
  const usuario = usuarioAutenticado(req);
  return { id: usuario.id, perfil: usuario.perfil };
}

function aplicarCabecalhosPrivados(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Authorization');
}

function criarHandlers(operacao: TipoOperacao) {
  return {
    async consultar(req: Request, res: Response): Promise<void> {
      const { id } = referenciaHistoricoSchema.parse({ operacao, id: req.params.id });
      const { cursor, limite } = queryHistoricoSchema.parse(req.query);
      const controle = new AbortController();
      const cancelar = () => { if (!res.writableEnded) controle.abort(); };
      req.once('aborted', cancelar);
      res.once('close', cancelar);
      let resultado;
      try {
        resultado = await historicoGeograficoService.consultar(
          { operacao, id, ...(cursor !== undefined ? { cursor } : {}), limite },
          autorDaRequisicao(req),
          controle.signal,
        );
      } finally {
        req.off('aborted', cancelar);
        res.off('close', cancelar);
      }
      aplicarCabecalhosPrivados(res);
      res.json(resultado);
    },

    async exportar(req: Request, res: Response): Promise<void> {
      const { id } = referenciaHistoricoSchema.parse({ operacao, id: req.params.id });
      queryVaziaSchema.parse(req.query);
      const arquivo = await historicoGeograficoService.exportar(
        { operacao, id },
        autorDaRequisicao(req),
      );
      aplicarCabecalhosPrivados(res);
      res.setHeader('Content-Type', arquivo.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${arquivo.nomeArquivo}"`);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(arquivo.conteudo);
    },
  };
}

export const historicoGeograficoController = {
  administrativa: criarHandlers('ADMINISTRATIVA'),
  svo: criarHandlers('SVO'),
};
