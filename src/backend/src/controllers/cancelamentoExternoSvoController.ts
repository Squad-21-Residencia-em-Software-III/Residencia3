import type { Request, Response } from 'express';
import { AppError } from '../errors/AppError';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { cancelamentoExternoSvoService } from '../services/cancelamentoExternoSvoService';
import { CABECALHO_CHAVE_IDEMPOTENCIA } from '../validators/acompanhamentoExternoSvoSchemas';
import { idParamSchema } from '../validators/comuns';
import { cabecalhosAlteracaoExternaSvoSchema, pedidoCancelamentoExternoSvoSchema } from '../validators/solicitacaoSvoExternaSchemas';
import { decisaoCancelamentoExternoSvoSchema } from '../validators/solicitacaoSvoSchemas';

export const cancelamentoExternoSvoController = {
  async pedir(req: Request, res: Response): Promise<void> {
    if (Object.keys(req.query ?? {}).length) throw new AppError('Parâmetros de consulta na URL não são permitidos.', 400, 'CREDENCIAIS_NA_URL_PROIBIDAS');
    const dados = pedidoCancelamentoExternoSvoSchema.parse(req.body ?? {});
    const headers = cabecalhosAlteracaoExternaSvoSchema.parse(req.headers);
    res.status(200).json(await cancelamentoExternoSvoService.pedir(dados, headers[CABECALHO_CHAVE_IDEMPOTENCIA]));
  },
  async decidir(req: Request, res: Response): Promise<void> {
    const { id } = idParamSchema.parse(req.params);
    const dados = decisaoCancelamentoExternoSvoSchema.parse(req.body ?? {});
    res.status(200).json(await cancelamentoExternoSvoService.decidir(
      id,
      dados,
      usuarioAutenticado(req),
      () => { res.locals.operacaoViagem = 'SVO'; },
    ));
  },
};
