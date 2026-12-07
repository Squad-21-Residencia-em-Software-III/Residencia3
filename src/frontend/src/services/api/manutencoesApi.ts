import { request } from './http';
import {
  consultarPaginaHistorico,
  listarHistoricoCompleto,
  type FiltrosHistoricoBase,
  type PaginaHistorico,
} from './historicoPaginado';
import type {
  Manutencao,
  NovaManutencaoInput,
  StatusManutencao,
  TipoManutencao,
} from '../../types/manutencao';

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

/** Colunas que a API de manutenções sabe ordenar (sempre no servidor). */
export type ColunaOrdenacaoManutencao =
  | 'codigo'
  | 'veiculo'
  | 'tipo'
  | 'data'
  | 'descricao'
  | 'custo'
  | 'status';

export interface FiltrosManutencoes extends FiltrosHistoricoBase {
  tipo_manutencao?: TipoManutencao;
  status?: StatusManutencao;
  ordenar?: ColunaOrdenacaoManutencao;
  direcao?: 'asc' | 'desc';
}

export type PaginaManutencoes = PaginaHistorico<Manutencao, ResumoManutencoes>;

export const manutencoesApi = {
  criar: (dados: NovaManutencaoInput) => {
    const payload = {
      veiculo_id: Number(dados.veiculo_id),
      fornecedor_id: dados.fornecedor_id ? Number(dados.fornecedor_id) : null,
      tipo_manutencao: dados.tipo_manutencao,
      data_manutencao: dados.data_manutencao,
      descricao: dados.descricao?.trim() || null,
      custo: dados.custo !== undefined && dados.custo !== null ? Number(dados.custo) : null,
      status: dados.status || 'AGENDADA',
    };
    return request<Manutencao>('POST', '/manutencoes', { body: payload });
  },

  atualizar: (id: number, dados: Partial<NovaManutencaoInput>) =>
    request<Manutencao>('PUT', `/manutencoes/${id}`, { body: dados }),

  atualizarStatus: (id: number, status: StatusManutencao) =>
    request<Manutencao>('PATCH', `/manutencoes/${id}/status`, { body: { status } }),

  excluir: (id: number) => request<void>('DELETE', `/manutencoes/${id}`),

  /** Consulta paginada, filtrada e com indicadores consolidados calculados no servidor. */
  listarPaginado: (
    filtros: FiltrosManutencoes = {},
    opcoes: { signal?: AbortSignal } = {},
  ): Promise<PaginaManutencoes> =>
    consultarPaginaHistorico<Manutencao, ResumoManutencoes>(
      '/manutencoes',
      {
        pagina: filtros.pagina ?? 1,
        limite: filtros.limite ?? 10,
        veiculo_id: filtros.veiculo_id,
        tipo_manutencao: filtros.tipo_manutencao,
        status: filtros.status,
        data_inicio: filtros.data_inicio,
        data_fim: filtros.data_fim,
        busca: filtros.busca?.trim() || undefined,
        ordenar: filtros.ordenar,
        direcao: filtros.direcao,
      },
      opcoes.signal,
    ),

  /** Histórico completo de um veículo (sem o teto antigo de 200 registros). */
  listarPorVeiculo: (veiculoId: number) =>
    listarHistoricoCompleto<Manutencao>('/manutencoes', veiculoId),

  /** Mantido para compatibilidade; telas gerenciais devem usar `listarPaginado`. */
  listarTodas: async (): Promise<Manutencao[]> => {
    const todas = await listarHistoricoCompleto<Manutencao>('/manutencoes');
    return todas.sort(
      (a, b) => new Date(b.data_manutencao).getTime() - new Date(a.data_manutencao).getTime(),
    );
  },
};
