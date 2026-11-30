import type { IndicacaoCnh, TipoMotorista } from './motorista';

/** SCRUM-310: conferência manual da CNH. Integração oficial não está ativada. */
export type FonteConferenciaCnh = 'PORTAL_SENATRAN' | 'CNH_DIGITAL_APRESENTADA' | 'DOCUMENTO_FISICO_APRESENTADO';
export type ResultadoConferenciaCnh = 'CONFERE' | 'DIVERGENTE' | 'INCONCLUSIVA' | 'FONTE_INDISPONIVEL';
export type EstadoConferenciaCnh =
  | 'NAO_VERIFICADA'
  | 'CONFERIDA_MANUALMENTE'
  | 'DIVERGENTE'
  | 'INCONCLUSIVA'
  | 'FONTE_INDISPONIVEL'
  | 'NAO_APLICAVEL_APOS_ALTERACAO';

/** Resumo da última conferência na lista de motoristas (só com a conferência ativada no servidor). */
export interface ResumoConferenciaCnh {
  estado: EstadoConferenciaCnh;
  data_conferencia: string | null;
  fonte: FonteConferenciaCnh | null;
  resultado: ResultadoConferenciaCnh | null;
  modo: 'MANUAL' | null;
}

export interface ConferenciaCnh {
  id: number;
  motorista_id: number;
  revisao_cnh: number;
  modo: 'MANUAL';
  fonte: FonteConferenciaCnh;
  resultado: ResultadoConferenciaCnh;
  /** Data civil em que a conferência foi feita (informada pelo responsável). */
  data_conferencia: string;
  /** Instante em que o registro foi gravado (UTC). */
  registrado_em: string;
  autor_id: number;
  autor_nome: string;
  justificativa: string | null;
  /** false quando a CNH foi editada depois desta conferência. */
  aplicavel: boolean;
}

export interface HistoricoConferenciasCnh {
  motorista: {
    id: number;
    nome: string;
    tipo_motorista: TipoMotorista;
    situacao_cnh: IndicacaoCnh;
    versao_cnh: string;
  };
  estado: EstadoConferenciaCnh;
  historico: ConferenciaCnh[];
}

export interface RegistrarConferenciaInput {
  fonte: FonteConferenciaCnh;
  resultado: ResultadoConferenciaCnh;
  data_conferencia: string;
  justificativa?: string;
}
