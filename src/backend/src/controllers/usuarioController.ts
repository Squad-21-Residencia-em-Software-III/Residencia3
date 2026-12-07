import type { Request, Response } from 'express';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { AppError } from '../errors/AppError';
import { consultarComAutorizacao, exigirCapacidadeGlobal } from '../services/autorizacaoService';
import { usuarioService } from '../services/usuarioService';
import { idParamSchema } from '../validators/comuns';
import {
  atualizarUsuarioSchema,
  criarUsuarioSchema,
  listarUsuariosSchema,
  redefinirSenhaSchema,
  removerUsuarioSchema,
} from '../validators/usuarioSchemas';

export const usuarioController = {
  listarPerfis(_req: Request, res: Response): void {
    res.json(usuarioService.listarPerfis());
  },

  async listar(req: Request, res: Response): Promise<void> {
    const lista = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirCapacidadeGlobal(ator, 'usuarios.consultar');
      const filtros = listarUsuariosSchema.parse(req.query);
      if (filtros.somente_removidos && !ator.administradorOriginal) {
        throw new AppError('Você não tem permissão para consultar contas removidas', 403);
      }
      return usuarioService.listar(filtros, trx);
    });
    res.json(lista);
  },

  async buscarPorId(req: Request, res: Response): Promise<void> {
    const usuario = await consultarComAutorizacao(tokenDaRequisicao(req), (ator, trx) => {
      exigirCapacidadeGlobal(ator, 'usuarios.consultar');
      const { id } = idParamSchema.parse(req.params);
      return usuarioService.buscarPorId(id, trx, {
        bloquear: false, incluirRemovidos: ator.administradorOriginal,
      });
    });
    res.json(usuario);
  },

  async criar(req: Request, res: Response): Promise<void> {
    const dados = criarUsuarioSchema.parse(req.body);
    const usuario = await usuarioService.criar(dados, usuarioAutenticado(req).id, tokenDaRequisicao(req));
    res.status(201).location(`/api/usuarios/${usuario.id}`).json(usuario);
  },

  async atualizar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = atualizarUsuarioSchema.parse(req.body);
    res.json(await usuarioService.atualizar(id, dados, usuarioAutenticado(req).id, tokenDaRequisicao(req)));
  },

  async redefinirSenha(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const { senha } = redefinirSenhaSchema.parse(req.body);
    await usuarioService.redefinirSenha(id, senha, usuarioAutenticado(req).id, tokenDaRequisicao(req));
    res.status(204).send();
  },

  async avaliarElegibilidadeRemocao(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.json(await usuarioService.avaliarElegibilidadeRemocao(id, usuarioAutenticado(req).id));
  },

  async remover(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = removerUsuarioSchema.parse(req.body ?? {});
    res.json(await usuarioService.remover(id, dados, usuarioAutenticado(req).id, tokenDaRequisicao(req)));
  },
};
