import type { Request, Response } from 'express';
import { z } from 'zod';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { autorizacaoDaRequisicao } from '../middlewares/exigirCapacidade';
import { fichaViagemService } from '../services/fichaViagemService';
import { referenciaHistoricoSchema } from '../validators/historicoGeograficoSchemas';
import type { TipoOperacao } from '../validators/viagemSchemas';

const queryVaziaSchema = z.strictObject({});

function criarHandler(operacao: TipoOperacao) {
  return async (req: Request, res: Response): Promise<void> => {
    const { id } = referenciaHistoricoSchema.parse({ operacao, id: req.params.id });
    queryVaziaSchema.parse(req.query);
    const usuario = usuarioAutenticado(req);
    const { ator } = await autorizacaoDaRequisicao(req);
    const arquivo = await fichaViagemService.exportar(operacao, id, {
      id: usuario.id,
      perfil: usuario.perfil,
      autorizacao: ator,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'Authorization');
    res.setHeader('Content-Type', arquivo.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${arquivo.nomeArquivo}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(arquivo.conteudo);
  };
}

// SCRUM-398: ficha (resumo individual) da viagem em PDF
export const fichaViagemController = {
  administrativa: criarHandler('ADMINISTRATIVA'),
  svo: criarHandler('SVO'),
};
