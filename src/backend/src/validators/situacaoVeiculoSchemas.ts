import { z } from 'zod';

// SCRUM-407: inativar e reativar exigem motivo; nada mais é aceito no corpo.
export const motivoSituacaoVeiculoSchema = z.strictObject({
  motivo: z
    .string({ error: 'Informe o motivo' })
    .transform((valor) => valor.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(5, 'Descreva o motivo com ao menos 5 caracteres').max(500, 'O motivo deve ter até 500 caracteres')),
});

export type MotivoSituacaoVeiculoInput = z.infer<typeof motivoSituacaoVeiculoSchema>;
