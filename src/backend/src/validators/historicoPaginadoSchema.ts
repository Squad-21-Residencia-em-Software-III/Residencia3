import { z } from 'zod';

// SCRUM-404: histórico consolidado de abastecimentos e manutenções, paginado no servidor.
export const LIMITE_PAGINA_HISTORICO = 500;

export const historicoPaginadoQuerySchema = z.strictObject({
  pagina: z.coerce.number().int().min(1).max(100000).default(1),
  limite: z.coerce.number().int().min(1).max(LIMITE_PAGINA_HISTORICO).default(100),
  veiculo_id: z.coerce.number().int().positive().max(2147483647).optional(),
});

export type HistoricoPaginadoQuery = z.infer<typeof historicoPaginadoQuerySchema>;

export interface FiltroHistorico {
  pagina: number;
  limite: number;
  veiculoId?: number;
  /** null = todas as frotas (Administrador). */
  tiposFrota: string[] | null;
}

export interface Paginado<T> {
  dados: T[];
  paginacao: { pagina: number; limite: number; total: number; totalPaginas: number };
}
