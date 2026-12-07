import { request } from './http';

// SCRUM-404: históricos de abastecimento e manutenção com paginação, filtros e resumo no servidor.
export const LIMITE_PAGINA_HISTORICO = 500;
export const MAXIMO_PAGINAS_HISTORICO = 50;

export interface PaginacaoHistorico {
  pagina: number;
  limite: number;
  total: number;
  totalPaginas: number;
}

export interface PaginaHistorico<T, R = undefined> {
  dados: T[];
  paginacao: PaginacaoHistorico;
  resumo?: R;
}

export interface FiltrosHistoricoBase {
  pagina?: number;
  limite?: number;
  veiculo_id?: number;
  data_inicio?: string;
  data_fim?: string;
  busca?: string;
}

/** Consulta uma única página filtrada no backend, com suporte a cancelamento via AbortSignal. */
export async function consultarPaginaHistorico<T, R = undefined>(
  caminho: string,
  query: Record<string, string | number | boolean | undefined> = {},
  signal?: AbortSignal,
): Promise<PaginaHistorico<T, R>> {
  return request<PaginaHistorico<T, R>>('GET', caminho, {
    query,
    signal,
  });
}

/**
 * Percorre páginas em sequência com teto explícito de proteção (50 páginas x 500 itens).
 * Mantido apenas para consultas pontuais de um veículo (ex.: gaveta de detalhes e fluxo do motorista).
 * Telas gerenciais devem usar `consultarPaginaHistorico` com filtros e paginação no servidor.
 */
export async function listarHistoricoCompleto<T>(caminho: string, veiculoId?: number): Promise<T[]> {
  const itens: T[] = [];
  for (let pagina = 1; pagina <= MAXIMO_PAGINAS_HISTORICO; pagina++) {
    const resposta = await consultarPaginaHistorico<T>(caminho, {
      pagina,
      limite: LIMITE_PAGINA_HISTORICO,
      veiculo_id: veiculoId,
    });
    itens.push(...resposta.dados);
    if (pagina >= resposta.paginacao.totalPaginas) return itens;
  }
  throw new Error('Há registros demais para listar de uma vez. Filtre por veículo ou use os relatórios.');
}

/** Um veículo por vez, para o motorista (que só consulta os veículos vinculados). */
export async function listarHistoricoDosVeiculos<T>(caminho: string, veiculosIds: number[]): Promise<T[]> {
  const itens: T[] = [];
  for (const id of veiculosIds) itens.push(...(await listarHistoricoCompleto<T>(caminho, id)));
  return itens;
}
