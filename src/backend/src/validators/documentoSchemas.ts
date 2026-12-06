import { z } from 'zod';
import { LIMITE_MAXIMO_DOCUMENTOS } from '../models/documentoModel';

// SCRUM-403: paginação estável e filtro por situação; o resumo sempre cobre o escopo inteiro
export const listarVencimentosSchema = z.object({
  situacao: z
    .enum(['VENCIDO', 'PROXIMO_VENCIMENTO', 'VALIDO', 'REVISAO_CADASTRAL', 'ALERTAS'], {
      error: 'Situação inválida',
    })
    .optional(),
  pagina: z.coerce.number().int().min(1, { error: 'A página deve ser 1 ou maior' }).optional(),
  limite: z.coerce
    .number()
    .int()
    .min(1, { error: 'O limite deve ser 1 ou maior' })
    .max(LIMITE_MAXIMO_DOCUMENTOS, { error: `O limite máximo é ${LIMITE_MAXIMO_DOCUMENTOS}` })
    .optional(),
});

export type ListarVencimentosInput = z.infer<typeof listarVencimentosSchema>;
