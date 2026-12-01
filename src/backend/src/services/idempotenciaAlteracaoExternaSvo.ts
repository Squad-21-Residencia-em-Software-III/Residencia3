import { createHmac, timingSafeEqual } from 'node:crypto';

import type {
  CorrecaoExternaSvoInput,
  PedidoCancelamentoExternoSvoInput,
} from '../validators/solicitacaoSvoExternaSchemas';

interface ContextoAlteracao {
  solicitacaoId: number;
  chaveIdempotencia: string;
}

type OperacaoAlteracao = ContextoAlteracao & (
  | {
      tipo: 'CORRECAO';
      dados: CorrecaoExternaSvoInput;
    }
  | {
      tipo: 'PEDIDO_CANCELAMENTO';
      dados: PedidoCancelamentoExternoSvoInput;
    }
);

export interface DigestsAlteracaoExternaSvo {
  chaveDigest: string;
  payloadDigest: string;
}

function calcularHmac(
  credencial: string,
  finalidade: string,
  conteudo: unknown,
): string {
  return createHmac('sha256', credencial.trim())
    .update(
      JSON.stringify([
        'svo-alteracao-externa-v1',
        finalidade,
        conteudo,
      ]),
      'utf8',
    )
    .digest('hex');
}

export function calcularDigestsAlteracaoExterna(
  operacao: OperacaoAlteracao,
): DigestsAlteracaoExternaSvo {
  const {
    solicitacaoId,
    chaveIdempotencia,
    tipo,
    dados,
  } = operacao;

  const {
    protocolo,
    credencial,
    ...payload
  } = dados;

  const payloadCanonico = Object.fromEntries(
    Object.entries(payload)
      .filter(([, valor]) => valor !== undefined)
      .sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
  );

  return {
    chaveDigest: calcularHmac(
      credencial,
      'chave-idempotencia',
      [
        solicitacaoId,
        chaveIdempotencia.trim(),
      ],
    ),

    payloadDigest: calcularHmac(
      credencial,
      'payload',
      [
        solicitacaoId,
        tipo,
        payloadCanonico,
      ],
    ),
  };
}

export function digestsAlteracaoConferem(
  digestA: string,
  digestB: string,
): boolean {
  const formato = /^[0-9a-f]{64}$/;

  if (
    !formato.test(digestA) ||
    !formato.test(digestB)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(digestA, 'hex'),
    Buffer.from(digestB, 'hex'),
  );
}