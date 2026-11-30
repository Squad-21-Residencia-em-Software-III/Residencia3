import { z } from 'zod';
import { dataCivilValida, hojeCivil } from '../constants/cnh';
import {
  contemSequenciaDeDigitos,
  DATA_MINIMA_CONFERENCIA,
  FONTES_CONFERENCIA_CNH,
  RESULTADOS_CONFERENCIA_CNH,
  TAMANHO_MAXIMO_JUSTIFICATIVA,
} from '../constants/conferenciaCnh';

const AVISO_DADOS = 'Não informe CPF, número da CNH, código de segurança, senhas ou outros dados pessoais na justificativa';

// .strict(): modo, autor, revisão, CPF ou qualquer campo extra são rejeitados, não ignorados.
export const registrarConferenciaSchema = z
  .object({
    fonte: z.enum(FONTES_CONFERENCIA_CNH, {
      error: `Fonte inválida. Valores aceitos: ${FONTES_CONFERENCIA_CNH.join(', ')}`,
    }),
    resultado: z.enum(RESULTADOS_CONFERENCIA_CNH, {
      error: `Resultado inválido. Valores aceitos: ${RESULTADOS_CONFERENCIA_CNH.join(', ')}`,
    }),
    data_conferencia: z
      .string({ error: 'Informe a data da conferência no formato AAAA-MM-DD' })
      .refine(dataCivilValida, { error: 'Data da conferência inválida (use AAAA-MM-DD com uma data existente)' })
      .refine((valor) => valor >= DATA_MINIMA_CONFERENCIA, { error: `A data deve ser a partir de ${DATA_MINIMA_CONFERENCIA}` })
      .refine((valor) => valor <= hojeCivil(), { error: 'A data da conferência não pode estar no futuro' }),
    justificativa: z
      .string({ error: 'Justificativa inválida' })
      .trim()
      .max(TAMANHO_MAXIMO_JUSTIFICATIVA, { error: `Use no máximo ${TAMANHO_MAXIMO_JUSTIFICATIVA} caracteres` })
      .refine((valor) => !contemSequenciaDeDigitos(valor), { error: AVISO_DADOS })
      .optional()
      .transform((valor) => (valor ? valor : undefined)),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.resultado !== 'CONFERE' && !dados.justificativa) {
      ctx.addIssue({
        code: 'custom',
        path: ['justificativa'],
        message: 'Descreva brevemente o motivo quando o resultado não for "confere"',
      });
    }
  });

export type RegistrarConferenciaInput = z.infer<typeof registrarConferenciaSchema>;

export const chaveIdempotenciaSchema = z.uuid({ error: 'Informe o header Idempotency-Key com um UUID' });
