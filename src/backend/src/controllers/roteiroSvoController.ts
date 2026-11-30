import type { Request, Response } from 'express';
import { z } from 'zod';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { roteiroSvoService } from '../services/roteiroSvoService';
import { viagemService } from '../services/viagemService';
import {
  atualizacaoRoteiroSvoSchema, decisaoCorrecaoSvoSchema, pedidoCorrecaoSvoSchema,
} from '../validators/roteiroSvoSchemas';
import { finalizarViagemSchema } from '../validators/viagemSchemas';

const id = z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().max(2_147_483_647));

export const roteiroSvoController = {
  async sede(req: Request, res: Response) {
    res.json(await roteiroSvoService.consultarSede(usuarioAutenticado(req)));
  },
  async consultar(req: Request, res: Response) {
    res.json(await roteiroSvoService.consultar(id.parse(req.params.id), usuarioAutenticado(req)));
  },
  async consultarPorOrdem(req: Request, res: Response) {
    res.json(await roteiroSvoService.consultar(id.parse(req.params.id), usuarioAutenticado(req), true));
  },
  async publicar(req: Request, res: Response) {
    const entrada = atualizacaoRoteiroSvoSchema.parse(req.body);
    res.json(await roteiroSvoService.salvar(id.parse(req.params.id), entrada, usuarioAutenticado(req)));
  },
  async historico(req: Request, res: Response) {
    res.json(await roteiroSvoService.historico(id.parse(req.params.id), usuarioAutenticado(req)));
  },
  async listarCorrecoes(req: Request, res: Response) {
    res.json(await roteiroSvoService.listarCorrecoes(id.parse(req.params.id), usuarioAutenticado(req)));
  },
  async solicitarCorrecao(req: Request, res: Response) {
    const entrada = pedidoCorrecaoSvoSchema.parse(req.body);
    res.status(201).json(await roteiroSvoService.solicitarCorrecao(id.parse(req.params.id), entrada, usuarioAutenticado(req)));
  },
  async decidirCorrecao(req: Request, res: Response) {
    const entrada = decisaoCorrecaoSvoSchema.parse(req.body);
    res.json(await roteiroSvoService.decidirCorrecao(
      id.parse(req.params.id), id.parse(req.params.pedidoId), entrada, usuarioAutenticado(req),
    ));
  },
  async finalizar(req: Request, res: Response) {
    const { km_final, evidencia_id, marco_gps } = finalizarViagemSchema.omit({ tipo_operacao: true }).parse(req.body);
    res.json(await viagemService.finalizarDeslocamentoSvo(id.parse(req.params.id), km_final,
      { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) }, evidencia_id, marco_gps));
  },
};
