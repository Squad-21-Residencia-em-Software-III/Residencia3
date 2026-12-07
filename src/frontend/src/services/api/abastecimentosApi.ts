import { request } from './http';
import {
  consultarPaginaHistorico,
  listarHistoricoCompleto,
  listarHistoricoDosVeiculos,
  type FiltrosHistoricoBase,
  type PaginaHistorico,
} from './historicoPaginado';
import type {
  Abastecimento,
  AtualizarAbastecimentoInput,
  ColunaOrdenacaoAbastecimento,
} from '../../types/abastecimento';

export interface CriarAbastecimentoPayload {
  veiculo_id: number;
  motorista_id: number;
  data_abastecimento: string;
  quilometragem: number;
  litros: number;
  valor_total: number;
  posto_combustivel: string;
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

export type FiltrosAbastecimentos = FiltrosHistoricoBase & {
  ordenar?: ColunaOrdenacaoAbastecimento;
  direcao?: 'asc' | 'desc';
};

export interface ResultadoExclusaoAbastecimento {
  id: number;
  excluido: true;
  excluido_em: string;
  excluido_por: number;
}
export type PaginaAbastecimentos = PaginaHistorico<Abastecimento, ResumoAbastecimentos>;

export const abastecimentosApi = {
  criar: (dados: CriarAbastecimentoPayload) => {
    // Sanitização para garantir estrita conformidade com o Zod .strict()
    const payload: CriarAbastecimentoPayload = {
      veiculo_id: Number(dados.veiculo_id),
      motorista_id: Number(dados.motorista_id),
      data_abastecimento: String(dados.data_abastecimento).slice(0, 10),
      quilometragem: Math.round(Number(dados.quilometragem)),
      litros: Number(dados.litros),
      valor_total: Number(dados.valor_total),
      posto_combustivel: String(dados.posto_combustivel).trim(),
    };
    return request<Abastecimento>('POST', '/abastecimentos', { body: payload });
  },

  /** Consulta paginada, filtrada e com indicadores consolidados calculados no servidor. */
  listarPaginado: (
    filtros: FiltrosAbastecimentos = {},
    opcoes: { signal?: AbortSignal } = {},
  ): Promise<PaginaAbastecimentos> =>
    consultarPaginaHistorico<Abastecimento, ResumoAbastecimentos>(
      '/abastecimentos',
      {
        pagina: filtros.pagina ?? 1,
        limite: filtros.limite ?? 20,
        veiculo_id: filtros.veiculo_id,
        data_inicio: filtros.data_inicio,
        data_fim: filtros.data_fim,
        busca: filtros.busca?.trim() || undefined,
        ordenar: filtros.ordenar,
        direcao: filtros.direcao,
      },
      opcoes.signal,
    ),

  /** Edita um abastecimento (o veículo não muda; o motorista não troca o condutor). */
  atualizar: (id: number, dados: AtualizarAbastecimentoInput) =>
    request<Abastecimento>('PATCH', `/abastecimentos/${id}`, { body: dados }),

  /** Exclusão lógica: o registro sai das listas e dos totais, mas fica no banco com autor e motivo. */
  excluir: (id: number, motivo: string) =>
    request<ResultadoExclusaoAbastecimento>('DELETE', `/abastecimentos/${id}`, {
      body: { motivo: motivo.trim() },
    }),

  /** Histórico completo de um veículo (sem o teto antigo de 200 registros). */
  listarPorVeiculo: (veiculoId: number) =>
    listarHistoricoCompleto<Abastecimento>('/abastecimentos', veiculoId),

  /**
   * Mantido para fluxos pontuais do motorista (um veículo vinculado por vez).
   * Telas gerenciais devem usar `listarPaginado`.
   */
  listarTodos: async (veiculosIds?: number[]): Promise<Abastecimento[]> => {
    const todos = veiculosIds
      ? await listarHistoricoDosVeiculos<Abastecimento>('/abastecimentos', veiculosIds)
      : await listarHistoricoCompleto<Abastecimento>('/abastecimentos');
    return todos.sort(
      (a, b) => new Date(b.data_abastecimento).getTime() - new Date(a.data_abastecimento).getTime(),
    );
  },
};
