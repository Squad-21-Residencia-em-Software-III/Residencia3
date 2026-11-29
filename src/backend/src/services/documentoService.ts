import { hojeCivil } from '../constants/cnh';
import { DIAS_AVISO_CNH } from '../constants/situacaoCnh';
import {
  documentoModel,
  type DocumentoComVencimento,
} from '../models/documentoModel';

export type StatusVencimento =
  | 'VENCIDO'
  | 'PROXIMO_VENCIMENTO'
  | 'VALIDO';

export interface DocumentoComAlerta extends DocumentoComVencimento {
  status_vencimento: StatusVencimento;
}

// RN15: mesma janela do aviso de CNH a vencer (SCRUM-309); novos intervalos dependem de aprovação.
const DIAS_ALERTA_VENCIMENTO = DIAS_AVISO_CNH;

function definirStatus(dias: number): StatusVencimento {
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
      dias_para_vencimento: Number(documento.dias_para_vencimento),
      status_vencimento: definirStatus(
        Number(documento.dias_para_vencimento)
      ),
    }));
  },
};