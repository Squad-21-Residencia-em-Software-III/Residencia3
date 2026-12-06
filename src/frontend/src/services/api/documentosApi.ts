import { request } from './http';

export type StatusVencimento = 'VENCIDO' | 'PROXIMO_VENCIMENTO' | 'VALIDO' | 'REVISAO_CADASTRAL';

export interface DocumentoComAlerta {
  id: string;
  documento_id: number;
  origem: 'MOTORISTA' | 'VEICULO';
  referencia_id: number;
  tipo_documento: string;
  data_vencimento: string | null;
  dias_para_vencimento: number | null;
  status_vencimento: StatusVencimento;
  identificacao: string;
}

export type ContagemPorStatus = Record<StatusVencimento, number>;

/**
 * SCRUM-403: o servidor devolve só os documentos da frota do perfil e um resumo calculado sobre o
 * escopo inteiro (não só a página), para os totais não pararem no limite da listagem.
 */
export interface PaginaVencimentos {
  itens: DocumentoComAlerta[];
  resumo: { total: number; por_status: ContagemPorStatus; cnh: ContagemPorStatus };
  pagina: number;
  limite: number;
  total_filtrado: number;
}

export interface FiltrosVencimentos {
  /** 'ALERTAS' = tudo menos VALIDO. */
  situacao?: StatusVencimento | 'ALERTAS';
  pagina?: number;
  limite?: number;
}

export const documentosApi = {
  listarVencimentos: (filtros: FiltrosVencimentos = {}) => {
    const params = new URLSearchParams();
    if (filtros.situacao) params.set('situacao', filtros.situacao);
    if (filtros.pagina) params.set('pagina', String(filtros.pagina));
    if (filtros.limite) params.set('limite', String(filtros.limite));
    const query = params.toString() ? `?${params.toString()}` : '';
    return request<PaginaVencimentos>('GET', `/documentos/vencimentos${query}`);
  },
};
