import type { MetodoDistanciaRota } from '../../types/mapa';
import type { EtapaSvo, LocalSvo, RoteiroSvo } from '../../utils/roteiroSvo';
import { ApiError, request } from './http';

export interface RevisaoRoteiroSvo {
  versao: number;
  justificativa: string;
  roteiro: RoteiroSvo;
}

export interface AgendamentoRoteiroSvo extends RevisaoRoteiroSvo {
  deslocamentoId?: number;
}

export interface RoteiroSvoVigente {
  deslocamentoId: number;
  status: 'PLANEJADO' | 'EM_CURSO' | 'CONCLUIDO' | 'CANCELADO';
  versao: number;
  versaoSaida: number | null;
  encerramento: { ordemReferenciaId: number; kmInicial: number; kmMinimo: number } | null;
  roteiro: Omit<RoteiroSvo, 'etapas'> & { etapas: (EtapaSvo & { id: number; realizadaEm: string | null })[] };
  distanciaMetros: number | null;
  metodo: MetodoDistanciaRota;
  geometria: string | null;
}

type EtapaDesignada = Pick<EtapaSvo, 'ordemId' | 'tipo' | 'endereco' | 'coordenadas'>;

interface VersaoPersistida {
  versao: number;
  justificativa: string;
  criado_em: string;
  snapshot: Pick<RoteiroSvoVigente, 'roteiro' | 'distanciaMetros' | 'metodo' | 'geometria'>;
}

interface PedidoCorrecao {
  id: number;
  motivo: string;
  status: 'PENDENTE' | 'ATENDIDA' | 'RECUSADA';
  versao_solicitada: number;
  justificativa_decisao: string | null;
}

type DecisaoCorrecao =
  | { status: 'RECUSADA'; justificativa: string }
  | { status: 'ATENDIDA'; revisao: RevisaoRoteiroSvo };

const base = '/viagens/deslocamentos-svo';
const porOrdem = (ordemId: number) => '/viagens/ordens-svo/' + ordemId + '/roteiro';
const caminho = (id: number) => base + '/' + id + '/roteiro';
const correcoes = (id: number) => caminho(id) + '/correcoes';

async function consultarOpcional<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  try {
    return await request<T>('GET', url, { signal });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export const roteiroSvoApi = {
  sede: (signal?: AbortSignal) => request<LocalSvo | null>('GET', base + '/sede', { signal }),
  porOrdem: (ordemId: number, signal?: AbortSignal) => consultarOpcional<RoteiroSvoVigente>(porOrdem(ordemId), signal),
  designacao: (ordemId: number, signal?: AbortSignal) => consultarOpcional<{ etapas: EtapaDesignada[] }>(porOrdem(ordemId), signal),
  publicar: (id: number, body: RevisaoRoteiroSvo) =>
    request('PUT', caminho(id), { body }),
  versoes: (id: number) => request<VersaoPersistida[]>('GET', caminho(id) + '/versoes'),
  correcoes: (id: number) => request<PedidoCorrecao[]>('GET', correcoes(id)),
  solicitarCorrecao: (id: number, versao: number, motivo: string) =>
    request('POST', correcoes(id), { body: { versao, motivo } }),
  decidirCorrecao: (id: number, pedidoId: number, body: DecisaoCorrecao) =>
    request('PATCH', correcoes(id) + '/' + pedidoId, { body }),
};
