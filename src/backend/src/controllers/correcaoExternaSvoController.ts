import type { Request, Response } from 'express';

import { AppError } from '../errors/AppError';

import {
  correcaoExternaSvoService,
} from '../services/correcaoExternaSvoService';

import {
  correcaoExternaSvoSchema,
  cabecalhosAlteracaoExternaSvoSchema,
} from '../validators/solicitacaoSvoExternaSchemas';

import {
  CABECALHO_CHAVE_IDEMPOTENCIA,
} from '../validators/acompanhamentoExternoSvoSchemas';

export const correcaoExternaSvoController = {
  async corrigir(
    req: Request,
    res: Response,
  ): Promise<void> {
    if (Object.keys(req.query ?? {}).length > 0) {
      throw new AppError(
        'Parâmetros de consulta na URL não são permitidos.',
        400,
        'CREDENCIAIS_NA_URL_PROIBIDAS',
      );
    }

    const dados = correcaoExternaSvoSchema.parse(
      req.body ?? {},
    );

    const cabecalhos =
      cabecalhosAlteracaoExternaSvoSchema.parse(req.headers);

    const chaveIdempotencia =
      cabecalhos[CABECALHO_CHAVE_IDEMPOTENCIA];

    const resultado =
      await correcaoExternaSvoService.corrigir(
        dados,
        chaveIdempotencia,
      );

    res.status(200).json(resultado);
  },
};