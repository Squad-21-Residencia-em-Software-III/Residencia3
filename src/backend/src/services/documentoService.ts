import { hojeCivil } from '../constants/cnh';
import {
  DIAS_ALERTA_VENCIMENTO,
  documentoModel,
  type DocumentoComVencimento,
} from '../models/documentoModel';

export type StatusVencimento =
  | 'VENCIDO'
  | 'PROXIMO_VENCIMENTO'
  | 'VALIDO'
  | 'REVISAO_CADASTRAL';

export interface DocumentoComAlerta extends DocumentoComVencimento {
  status_vencimento: StatusVencimento;
}

function definirStatus(dias: number | null): StatusVencimento {
  if (dias === null) return 'REVISAO_CADASTRAL';
  if (dias < 0) {
    return 'VENCIDO';
  }

  if (dias <= DIAS_ALERTA_VENCIMENTO) {
    return 'PROXIMO_VENCIMENTO';
  }

  return 'VALIDO';
}

export const documentoService = {
  async listarVencimentos(agora: Date = new Date()): Promise<DocumentoComAlerta[]> {
    // Dia civil em Brasília, o mesmo da lista de motoristas e das operações
    const documentos = await documentoModel.listarVencimentos(hojeCivil(agora));

    return documentos.map((documento) => ({
      ...documento,
      status_vencimento: definirStatus(documento.dias_para_vencimento),
    }));
  },
};