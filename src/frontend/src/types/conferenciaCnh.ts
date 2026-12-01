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

/**
 * Resumo da conferência que prevalece, na lista de motoristas. Só vem com a conferência ativada no servidor
 * e só nas linhas que o usuário pode consultar; ausente significa sem acesso ou indisponível, nunca "não verificada".
 */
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
  /** true na conferência que define a situação atual (observação mais recente sobre a revisão atual). */
  prevalente: boolean;
}

export interface HistoricoConferenciasCnh {
  motorista: {
    id: number;
    nome: string;
    tipo_motorista: TipoMotorista;
    situacao_cnh: IndicacaoCnh;
    versao_cnh: string;
    revisao_cnh: number;
    /** Dia civil em que a revisão atual da CNH começou; null na revisão 1. */
    cnh_revisada_em: string | null;
  };
  estado: EstadoConferenciaCnh;
  /** Mais recente primeiro, até `limite_historico` registros. */
  historico: ConferenciaCnh[];
  total_registros: number;
  limite_historico: number;
}

export interface RegistrarConferenciaInput {
  fonte: FonteConferenciaCnh;
  resultado: ResultadoConferenciaCnh;
  data_conferencia: string;
  justificativa?: string;
}
