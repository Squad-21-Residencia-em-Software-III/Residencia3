import { z } from 'zod';
import { coordenadasSchema } from './mapasSchemas';

const localSvoSchema = z.strictObject({
  endereco: z.string().trim().min(1).max(255),
  coordenadas: coordenadasSchema.nullish(),
});

export const etapaSvoSchema = localSvoSchema.extend({
  id: z.number().int().positive().optional(),
  tipo: z.enum(['COLETA', 'ENTREGA']),
  ordemId: z.number().int().positive(),
});

export const roteiroSvoSchema = z
  .strictObject({
    origem: localSvoSchema,
    etapas: z.array(etapaSvoSchema).min(2),
    destinoFinal: localSvoSchema,
  })
  .superRefine((roteiro, ctx) => {
    const coletadas = new Set<number>();
    const contagem = new Map<string, number>();

    for (const [idx, etapa] of roteiro.etapas.entries()) {
      const chave = `${etapa.tipo}-${etapa.ordemId}`;
      contagem.set(chave, (contagem.get(chave) ?? 0) + 1);
      if (etapa.tipo === 'COLETA') {
        coletadas.add(etapa.ordemId);
      } else if (!coletadas.has(etapa.ordemId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['etapas', idx],
          message: `A entrega da ordem #${etapa.ordemId} não pode ocorrer antes da coleta.`,
        });
      }
    }

    const ordens = new Set(roteiro.etapas.map((e) => e.ordemId));
    for (const ordemId of ordens) {
      if (contagem.get(`COLETA-${ordemId}`) !== 1 || contagem.get(`ENTREGA-${ordemId}`) !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['etapas'],
          message: `A ordem #${ordemId} deve possuir exatamente uma coleta e uma entrega.`,
        });
      }
    }
  });

export const atualizacaoRoteiroSvoSchema = z.strictObject({
  versao: z.number().int().positive(),
  justificativa: z.string().trim().min(3).max(500),
  roteiro: roteiroSvoSchema,
});

export type RoteiroSvoInput = z.infer<typeof roteiroSvoSchema>;
export type EtapaSvoInput = z.infer<typeof etapaSvoSchema>;
export type AtualizacaoRoteiroSvoInput = z.infer<typeof atualizacaoRoteiroSvoSchema>;
