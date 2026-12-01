import { z } from 'zod';
import { AppError } from '../errors/AppError';
import { evidenciaCheckpointGpsSchema } from './checkpointGps';

const id = z.number().int().positive().max(2_147_483_647);
const referencia = {
  paradaId: id,
  versaoRoteiro: z.number().int().positive().max(2_147_483_647),
  chaveIdempotencia: z.uuid().transform((chave) => chave.toLowerCase()),
};

export const decisaoManualParadaSchema = z.discriminatedUnion('decisao', [
  z.strictObject({
    ...referencia,
    decisao: z.literal('REALIZADA'),
    // Contrato tipado da SCRUM-288; segue obrigatoriamente para o validador de checkpoint na mesma transação.
    evidencia: evidenciaCheckpointGpsSchema,
  }),
  z.strictObject({
    ...referencia,
    decisao: z.literal('NAO_REALIZADA'),
    motivo: z.string().trim().min(1).max(500),
  }),
]);

export type DecisaoManualParadaInput = z.infer<typeof decisaoManualParadaSchema>;

export function validarDecisaoManualParada(
  entrada: unknown,
  estado: {
    viagemAtiva: boolean;
    motoristaId: number;
    atorId: number;
    proximaParadaId: number | null;
    versaoRoteiro: number;
  },
): DecisaoManualParadaInput {
  if (estado.atorId !== estado.motoristaId) {
    throw new AppError('Motorista sem vínculo com a viagem.', 403, 'PARADA_MOTORISTA_INDEVIDO');
  }
  const decisao = decisaoManualParadaSchema.parse(entrada);
  if (
    !estado.viagemAtiva ||
    estado.versaoRoteiro !== decisao.versaoRoteiro ||
    estado.proximaParadaId !== decisao.paradaId
  ) {
    throw new AppError('A parada ou roteiro diverge do andamento atual.', 409, 'PARADA_ESTADO_DESATUALIZADO');
  }
  return decisao;
}
