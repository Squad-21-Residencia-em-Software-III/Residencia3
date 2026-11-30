import { estadoConferencia, type EstadoConferenciaCnh } from '../constants/conferenciaCnh';
import type { UltimaConferencia } from '../models/conferenciaCnhModel';

/** Resumo da última conferência mostrado na lista de motoristas (SCRUM-310). */
export interface ResumoConferenciaCnh {
  estado: EstadoConferenciaCnh;
  data_conferencia: string | null;
  fonte: UltimaConferencia['fonte'] | null;
  resultado: UltimaConferencia['resultado'] | null;
  modo: 'MANUAL' | null;
}

export function resumoSemConferencia(): ResumoConferenciaCnh {
  return { estado: 'NAO_VERIFICADA', data_conferencia: null, fonte: null, resultado: null, modo: null };
}

export function resumirConferencia(ultima: UltimaConferencia | undefined, revisaoAtual: number): ResumoConferenciaCnh {
  if (!ultima) return resumoSemConferencia();
  return {
    estado: estadoConferencia(ultima, revisaoAtual),
    data_conferencia: ultima.data_conferencia,
    fonte: ultima.fonte,
    resultado: ultima.resultado,
    modo: 'MANUAL',
  };
}
