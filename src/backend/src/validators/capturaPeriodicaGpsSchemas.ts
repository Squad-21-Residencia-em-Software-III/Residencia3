import { z } from 'zod';
import { coordenadasSchema } from './mapasSchemas';

export const LIMITE_AMOSTRAS_POR_LOTE_GPS = 50;
export const INTERVALO_MAXIMO_CONTINUIDADE_SEGUNDOS = 120;

export const MOTIVOS_LACUNA_GPS = [
  'GPS_INDISPONIVEL',
  'PWA_SUSPENSO',
  'SEM_PERMISSAO_GPS',
  'SINAL_PERDIDO',
] as const;

export type MotivoLacunaGps = (typeof MOTIVOS_LACUNA_GPS)[number];

const pontoAmostraSchema = z.strictObject({
  tipo: z.literal('PONTO'),
  sequencia: z.number().int().positive(),
  coordenadas: coordenadasSchema,
  precisaoMetros: z.number().nonnegative().max(10000),
  capturadoEm: z.iso.datetime({ offset: true }),
});

const lacunaAmostraSchema = z
  .strictObject({
    tipo: z.literal('LACUNA'),
    sequencia: z.number().int().positive(),
    motivo: z.enum(MOTIVOS_LACUNA_GPS),
    inicioEm: z.iso.datetime({ offset: true }),
    fimEm: z.iso.datetime({ offset: true }),
  })
  .superRefine((lacuna, ctx) => {
    if (Date.parse(lacuna.fimEm) < Date.parse(lacuna.inicioEm)) {
      ctx.addIssue({
        code: 'custom',
        path: ['fimEm'],
        message: 'O término da lacuna não pode ser anterior ao início.',
      });
    }
  });

export const amostraPercursoGpsSchema = z.discriminatedUnion('tipo', [
  pontoAmostraSchema,
  lacunaAmostraSchema,
]);

export const batchCapturaPeriodicaGpsSchema = z
  .strictObject({
    operacao: z.enum(['ADMINISTRATIVA', 'SVO']),
    viagemId: z.number().int().positive(),
    chaveLote: z
      .string()
      .trim()
      .min(8, 'A chave de idempotência do lote deve ter ao menos 8 caracteres.')
      .max(120, 'A chave de idempotência do lote deve ter no máximo 120 caracteres.')
      .regex(/^[A-Za-z0-9._:-]+$/, 'Formato inválido de chave do lote.'),
    amostras: z
      .array(amostraPercursoGpsSchema)
      .min(1, 'O lote deve conter ao menos uma amostra.')
      .max(
        LIMITE_AMOSTRAS_POR_LOTE_GPS,
        `O lote excede o limite máximo de ${LIMITE_AMOSTRAS_POR_LOTE_GPS} amostras.`
      ),
  })
  .superRefine((lote, ctx) => {
    const sequencias = new Set<number>();
    for (const [idx, amostra] of lote.amostras.entries()) {
      if (sequencias.has(amostra.sequencia)) {
        ctx.addIssue({
          code: 'custom',
          path: ['amostras', idx, 'sequencia'],
          message: `Sequência duplicada no lote: ${amostra.sequencia}.`,
        });
      }
      sequencias.add(amostra.sequencia);
    }
  });

export type AmostraPercursoGps = z.infer<typeof amostraPercursoGpsSchema>;
export type BatchCapturaPeriodicaGpsInput = z.infer<typeof batchCapturaPeriodicaGpsSchema>;
