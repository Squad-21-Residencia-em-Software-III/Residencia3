import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { solicitacaoSvoService } from '../services/solicitacaoSvoService';
import { idParamSchema } from '../validators/comuns';
import {
  confirmarSolicitacaoSvoSchema,
  criarSolicitacaoSvoSchema,
  excluirSolicitacaoSvoSchema,
  listarSolicitacoesSvoQuerySchema,
  recusarSolicitacaoSvoSchema,
} from '../validators/solicitacaoSvoSchemas';

export const solicitacaoSvoController = {
  async registrar(req: Request, res: Response): Promise<void> {
    const dados = criarSolicitacaoSvoSchema.parse(req.body ?? {});
    const registrante = usuarioAutenticado(req);

    const solicitacao = await solicitacaoSvoService.registrar(dados, registrante.id);

    res.status(201).location(`/api/solicitacoes-svo/${solicitacao.id}`).json(solicitacao);
  },

  async listar(req: Request, res: Response): Promise<void> {
    const filtros = listarSolicitacoesSvoQuerySchema.parse(req.query);
    res.json(await solicitacaoSvoService.listar(filtros));
  },

  async buscarPorId(req: Request, res: Response): Promise<void> {
    res.set('Cache-Control', 'private, no-store');
    const { id } = idParamSchema.parse(req.params);
    res.json(await solicitacaoSvoService.buscarPorId(id));
  },

  async iniciarAnalise(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    res.status(200).json(await solicitacaoSvoService.iniciarAnalise(id, usuarioAutenticado(req)));
  },

  // 201 quando a ordem é gerada agora; 200 quando a confirmação já tinha sido feita
  async confirmar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    confirmarSolicitacaoSvoSchema.parse(req.body ?? {});
    const { criada, ...resultado } = await solicitacaoSvoService.confirmar(id, usuarioAutenticado(req));
    res.status(criada ? 201 : 200).json(resultado);
  },

  async recusar(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const { motivo_recusa, motivo_recusa_publico } = recusarSolicitacaoSvoSchema.parse(req.body ?? {});
    const resultado = await solicitacaoSvoService.recusar(id, motivo_recusa, usuarioAutenticado(req), motivo_recusa_publico);
    res.status(200).json(resultado);
  },

  async excluir(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const { motivo } = excluirSolicitacaoSvoSchema.parse(req.body ?? {});
    res.status(200).json(await solicitacaoSvoService.excluir(id, motivo, usuarioAutenticado(req)));
  },
};