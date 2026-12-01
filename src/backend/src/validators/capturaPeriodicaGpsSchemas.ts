import { z } from 'zod';
import { coordenadasSchema } from './mapasSchemas';

export const LIMITE_AMOSTRAS_POR_LOTE_GPS = 50;
const inteiroPostgres = z.number().int().positive().max(2_147_483_647);
const instanteGps = z.iso.datetime({ offset: true })
  .refine((valor) => Number.isFinite(Date.parse(valor)) && !/\.\d{4}/.test(valor), 'Instante GPS inválido.')
  .transform((valor) => new Date(valor).toISOString());

export const MOTIVOS_LACUNA_GPS = [
  'GPS_INDISPONIVEL',
  'PWA_SUSPENSO',
  'SEM_PERMISSAO_GPS',
  'SINAL_PERDIDO',
] as const;

export type MotivoLacunaGps = (typeof MOTIVOS_LACUNA_GPS)[number];

const pontoAmostraSchema = z.strictObject({
  tipo: z.literal('PONTO'),
  sequencia: inteiroPostgres,
  coordenadas: coordenadasSchema.strict(),
  precisaoMetros: z.number().finite().nonnegative(),
  capturadoEm: instanteGps,
});

const lacunaAmostraSchema = z
  .strictObject({
    tipo: z.literal('LACUNA'),
    sequencia: inteiroPostgres,
    motivo: z.enum(MOTIVOS_LACUNA_GPS),
    inicioEm: instanteGps,
    fimEm: instanteGps,
  })
  .superRefine((lacuna, ctx) => {
    if (Date.parse(lacuna.fimEm) <= Date.parse(lacuna.inicioEm)) {
      ctx.addIssue({
        code: 'custom',
        path: ['fimEm'],
        message: 'O término da lacuna deve ser posterior ao início.',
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
    viagemId: inteiroPostgres,
    chaveLote: z.uuid().transform((valor) => valor.toLowerCase()),
    geracao: z.uuid().transform((valor) => valor.toLowerCase()),
    sessao: z.uuid().transform((valor) => valor.toLowerCase()),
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
