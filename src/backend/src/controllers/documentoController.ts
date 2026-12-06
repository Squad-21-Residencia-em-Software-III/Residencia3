import type { Request, Response } from 'express';
import { AppError } from '../errors/AppError';
import { consultarComAutorizacao, permiteCapacidade } from '../services/autorizacaoService';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import type { TipoFrota } from '../models/documentoModel';
import { documentoService } from '../services/documentoService';
import { listarVencimentosSchema } from '../validators/documentoSchemas';
import { documentoVeiculoService } from '../services/documentoVeiculoService';
import {
  criarDocumentoVeiculoSchema,
  documentoParamsSchema,
  renovarDocumentoVeiculoSchema,
  veiculoDocumentoParamsSchema,
} from '../validators/documentoVeiculoSchemas';

export const documentoController = {
  async listarVencimentos(req: Request, res: Response): Promise<void> {
    const resultado = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      const codigo = 'documentos.consultar_vencimentos';
      const frotas: TipoFrota[] = [];
      if (permiteCapacidade(ator, codigo, { operacao: 'ADM' })) frotas.push('ADMINISTRATIVA');
      if (permiteCapacidade(ator, codigo, { operacao: 'SVO' })) frotas.push('SVO');
      if (frotas.length === 0) throw new AppError('Você não tem permissão para acessar este recurso', 403);
      return documentoService.listarVencimentos(frotas, listarVencimentosSchema.parse(req.query), trx);
    });
    res.set('Cache-Control', 'no-store').json(resultado);
  },

  // SCRUM-402: documentos de um veículo (cadastro, consulta e renovação)
  async listarDoVeiculo(req: Request, res: Response): Promise<void> {
    const { veiculoId } = veiculoDocumentoParamsSchema.parse(req.params);
    const autor = usuarioAutenticado(req);
    res.set('Cache-Control', 'no-store');
    res.json(await documentoVeiculoService.listar(veiculoId, { perfil: autor.perfil }));
  },

  async criarNoVeiculo(req: Request, res: Response): Promise<void> {
    const { veiculoId } = veiculoDocumentoParamsSchema.parse(req.params);
    const dados = criarDocumentoVeiculoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);
    res.status(201).json(await documentoVeiculoService.criar(veiculoId, dados, { id: autor.id, perfil: autor.perfil }));
  },

  async renovarNoVeiculo(req: Request, res: Response): Promise<void> {
    const { veiculoId, id } = documentoParamsSchema.parse(req.params);
    const dados = renovarDocumentoVeiculoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);
    res.json(await documentoVeiculoService.renovar(veiculoId, id, dados, { id: autor.id, perfil: autor.perfil }));
  },
};
