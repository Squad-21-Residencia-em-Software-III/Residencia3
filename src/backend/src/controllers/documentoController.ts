import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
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
    const filtros = listarVencimentosSchema.parse(req.query);
    // SCRUM-403: o escopo vem do usuário autenticado, nunca de parâmetro do cliente
    res.json(await documentoService.listarVencimentos(usuarioAutenticado(req), filtros));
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
