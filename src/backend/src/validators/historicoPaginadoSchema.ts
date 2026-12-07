import { z } from 'zod';

// SCRUM-404: histórico consolidado de abastecimentos e manutenções, paginado e filtrado no servidor.
export const LIMITE_PAGINA_HISTORICO = 500;

function ehDataCalendarioValida(valor: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!match) return false;
  const ano = Number(match[1]);
  const mes = Number(match[2]);
  const dia = Number(match[3]);
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  );
}

const dataIsoOpcionalSchema = z
  .string()
  .trim()
  .refine(ehDataCalendarioValida, 'Data inválida. Use o formato AAAA-MM-DD')
  .optional();

const buscaOpcionalSchema = z
  .string()
  .trim()
  .max(120, 'O termo de busca deve ter no máximo 120 caracteres')
  .transform((v) => (v.length > 0 ? v : undefined))
  .optional();

const historicoBaseCampos = {
  pagina: z.coerce.number().int().min(1).max(100000).default(1),
  limite: z.coerce.number().int().min(1).max(LIMITE_PAGINA_HISTORICO).default(100),
  veiculo_id: z.coerce.number().int().positive().max(2147483647).optional(),
  data_inicio: dataIsoOpcionalSchema,
  data_fim: dataIsoOpcionalSchema,
  busca: buscaOpcionalSchema,
};

function validarPeriodo(
  dados: { data_inicio?: string; data_fim?: string },
  ctx: z.RefinementCtx
): void {
  if (dados.data_inicio && dados.data_fim && dados.data_inicio > dados.data_fim) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['data_inicio'],
      message: 'A data inicial deve ser anterior ou igual à data final',
    });
  }
}

/** Colunas da tabela de abastecimentos que o cliente pode ordenar (sempre no servidor). */
export const COLUNAS_ORDENACAO_ABASTECIMENTO = [
  'codigo',
  'data',
  'veiculo',
  'condutor',
  'litros',
  'valor_total',
  'posto',
] as const;
export type ColunaOrdenacaoAbastecimento = (typeof COLUNAS_ORDENACAO_ABASTECIMENTO)[number];
export type DirecaoOrdenacao = 'asc' | 'desc';

export const historicoAbastecimentoQuerySchema = z
  .strictObject({
    ...historicoBaseCampos,
    // Padrão: os abastecimentos mais recentes primeiro
    ordenar: z.enum(COLUNAS_ORDENACAO_ABASTECIMENTO).default('data'),
    direcao: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine(validarPeriodo);

/** Colunas da tabela de manutenções que o cliente pode ordenar (sempre no servidor). */
export const COLUNAS_ORDENACAO_MANUTENCAO = [
  'codigo',
  'veiculo',
  'tipo',
  'data',
  'descricao',
  'custo',
  'status',
] as const;
export type ColunaOrdenacaoManutencao = (typeof COLUNAS_ORDENACAO_MANUTENCAO)[number];

export const historicoManutencaoQuerySchema = z
  .strictObject({
    ...historicoBaseCampos,
    tipo_manutencao: z.enum(['PREVENTIVA', 'CORRETIVA']).optional(),
    status: z.enum(['AGENDADA', 'EM_ANDAMENTO', 'CONCLUIDA']).optional(),
    // Padrão: as manutenções mais recentes primeiro
    ordenar: z.enum(COLUNAS_ORDENACAO_MANUTENCAO).default('data'),
    direcao: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine(validarPeriodo);

export const historicoPaginadoQuerySchema = historicoAbastecimentoQuerySchema;

export type HistoricoPaginadoQuery = z.infer<typeof historicoAbastecimentoQuerySchema>;
export type HistoricoAbastecimentoQuery = z.infer<typeof historicoAbastecimentoQuerySchema>;
export type HistoricoManutencaoQuery = z.infer<typeof historicoManutencaoQuerySchema>;

export interface FiltroHistorico {
  pagina: number;
  limite: number;
  veiculoId?: number;
  dataInicio?: string;
  dataFim?: string;
  busca?: string;
  /** null = todas as frotas (Administrador). */
  tiposFrota: string[] | null;
}

export interface FiltroHistoricoManutencao extends FiltroHistorico {
  tipoManutencao?: 'PREVENTIVA' | 'CORRETIVA';
  status?: 'AGENDADA' | 'EM_ANDAMENTO' | 'CONCLUIDA';
  ordenacao?: { coluna: ColunaOrdenacaoManutencao; direcao: DirecaoOrdenacao };
}

export interface EficienciaVeiculoResumo {
  veiculo_id: number;
  placa: string;
  consumo_kml: number;
}

export interface ResumoAbastecimentos {
  total_registros: number;
  gasto_total: number;
  volume_total_litros: number;
  custo_medio_litro: number | null;
  media_consumo_kml: number | null;
  veiculos_com_consumo: number;
  eficiencia_por_veiculo: EficienciaVeiculoResumo[];
  distribuicao_por_frota: {
    administrativa: { gasto: number; percentual: number };
    svo: { gasto: number; percentual: number };
  };
}

export interface ResumoManutencoes {
  total_registros: number;
  custo_total: number;
  custo_medio: number;
  por_status: {
    agendada: number;
    em_andamento: number;
    concluida: number;
  };
  por_tipo: {
    preventiva: number;
    corretiva: number;
  };
}

export interface Paginado<T, R = undefined> {
  dados: T[];
  paginacao: { pagina: number; limite: number; total: number; totalPaginas: number };
  resumo?: R;
}

/** Escapa curingas de LIKE/ILIKE para evitar interpretação indevida de `%`, `_` e `\`. */
export function escaparPadraoIlike(termo: string): string {
  return termo.replace(/[\\%_]/g, '\\$&');
}
