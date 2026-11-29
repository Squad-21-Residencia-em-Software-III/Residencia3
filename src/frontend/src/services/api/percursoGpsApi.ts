import type { AlvoCapturaPwa, AmostraPwa, ContextoCapturaPwa } from '../capturaPeriodicaGpsPwa';
import { request } from './http';

export interface LotePercursoGps extends AlvoCapturaPwa {
  chaveLote: string;
  geracao: string;
  amostras: AmostraPwa[];
}

export interface RecebimentoLoteGps {
  duplicado: boolean;
  chaveLote: string;
  recebidoEm: string;
  pontosAceitos: number;
  lacunasAceitas: number;
}

export const percursoGpsApi = {
  consultarCaptura: (signal: AbortSignal) =>
    request<ContextoCapturaPwa | null>('GET', '/percurso-gps/captura', { signal, cache: 'no-store' }),
  enviarLote: (lote: LotePercursoGps, signal: AbortSignal) =>
    request<RecebimentoLoteGps>('POST', '/percurso-gps/lotes', { body: lote, signal, cache: 'no-store' }),
};
