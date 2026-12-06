import type { Request, Response } from 'express';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { classesAcessoService } from '../services/classesAcessoService';
import { idParamSchema } from '../validators/comuns';
import {
  atribuicaoClasseAcessoSchema,
  atualizarClasseAcessoSchema,
  criarClasseAcessoSchema,
  delegacaoClasseAcessoSchema,
  duplicarClasseAcessoSchema,
  estadoClasseAcessoSchema,
  filtrosClassesAcessoSchema,
  paginacaoImpactoClasseAcessoSchema,
} from '../validators/classesAcessoSchemas';

function sessao(req: Request) {
  return { id: usuarioAutenticado(req).id, token: tokenDaRequisicao(req) };
}

export const classesAcessoController = {
  async catalogo(req: Request, res: Response): Promise<void> {
    res.json(await classesAcessoService.catalogo(sessao(req)));
  },

  async listar(req: Request, res: Response): Promise<void> {
    const filtros = filtrosClassesAcessoSchema.parse(req.query);
    res.json(await classesAcessoService.listar(sessao(req), filtros));
  },

  async buscar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.json(await classesAcessoService.buscar(sessao(req), id));
  },

  async impacto(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const paginacao = paginacaoImpactoClasseAcessoSchema.parse(req.query);
    res.json(await classesAcessoService.impacto(sessao(req), id, paginacao));
  },

  async criar(req: Request, res: Response): Promise<void> {
    const dados = criarClasseAcessoSchema.parse(req.body);
    const resultado = await classesAcessoService.criar(sessao(req), dados);
    res.status(201).location('/api/classes-acesso/' + resultado.classe.id).json(resultado);
  },

  async duplicar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = duplicarClasseAcessoSchema.parse(req.body);
    const resultado = await classesAcessoService.duplicar(sessao(req), id, dados);
    res.status(201).location('/api/classes-acesso/' + resultado.classe.id).json(resultado);
  },

  async atualizar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = atualizarClasseAcessoSchema.parse(req.body);
    res.json(await classesAcessoService.atualizar(sessao(req), id, dados));
  },

  async alterarEstado(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const { estado } = estadoClasseAcessoSchema.parse(req.body);
    res.json(await classesAcessoService.alterarEstado(sessao(req), id, estado));
  },

  async definirDelegacao(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = delegacaoClasseAcessoSchema.parse(req.body);
    res.json(await classesAcessoService.definirDelegacao(sessao(req), id, dados));
  },

  async atribuir(req: Request, res: Response): Promise<void> {
    const { id: usuarioId } = idParamSchema.parse({ id: req.params.usuarioId });
    const dados = atribuicaoClasseAcessoSchema.parse(req.body);
    res.json(await classesAcessoService.atribuir(sessao(req), usuarioId, dados));
  },
};