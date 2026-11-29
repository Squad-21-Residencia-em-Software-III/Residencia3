import { sqlFinalCnh, VALIDADE_CNH_MAXIMA, VALIDADE_CNH_MINIMA } from '../constants/cnh';
import { db } from '../config/database';

export const LIMITE_MAXIMO_DOCUMENTOS = 200;
export const DIAS_ALERTA_VENCIMENTO = 30;

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_DOCUMENTOS;
  }
  return Math.min(limite, LIMITE_MAXIMO_DOCUMENTOS);
}

export interface DocumentoComVencimento {
  // Chave única entre as origens (ex.: VEICULO-3, MOTORISTA-3)
  id: string;
  documento_id: number;
  tipo_documento: string;
  origem: 'VEICULO' | 'MOTORISTA';
  referencia_id: number;
  identificacao: string;
  // AAAA-MM-DD
  data_vencimento: string | null;
  dias_para_vencimento: number | null;
}

export const documentoModel = {
  async listarVencimentos(
    limite = LIMITE_MAXIMO_DOCUMENTOS
  ): Promise<DocumentoComVencimento[]> {
    // A data é formatada no SQL porque o pg converte DATE em Date com fuso,
    // o que serializa como ISO e pode deslocar o dia no front
    const resultado = await db.raw<{
      rows: DocumentoComVencimento[];
    }>(
      `
      SELECT
        documentos.origem || '-' || documentos.documento_id AS id,
        documentos.documento_id,
        documentos.tipo_documento,
        documentos.origem,
        documentos.referencia_id,
        documentos.identificacao,
        to_char(documentos.data_vencimento, 'YYYY-MM-DD') AS data_vencimento,
        (documentos.data_vencimento - CURRENT_DATE)::int AS dias_para_vencimento
      FROM (
        SELECT
          dv.id AS documento_id,
          dv.tipo AS tipo_documento,
          'VEICULO' AS origem,
          dv.veiculo_id AS referencia_id,
          v.placa AS identificacao,
          CASE WHEN isfinite(dv.data_vencimento) THEN dv.data_vencimento END AS data_vencimento
        FROM documentos_veiculo dv
        INNER JOIN veiculos v ON v.id = dv.veiculo_id

        UNION ALL

        SELECT
          m.id AS documento_id,
          'CNH' AS tipo_documento,
          'MOTORISTA' AS origem,
          m.id AS referencia_id,
          -- SCRUM-308: a lista mostra só os 4 dígitos finais da CNH
          '•••••••' || ${sqlFinalCnh('m.numero_cnh')} AS identificacao,
          CASE WHEN m.validade_cnh BETWEEN ?::date AND ?::date THEN m.validade_cnh END AS data_vencimento
        FROM motoristas m
      ) AS documentos
      ORDER BY
        CASE
          WHEN documentos.data_vencimento <= CURRENT_DATE + ?::int THEN 0
          WHEN documentos.data_vencimento IS NULL THEN 1
          ELSE 2
        END,
        documentos.data_vencimento ASC, id ASC
      LIMIT ?
    `,
      [VALIDADE_CNH_MINIMA, VALIDADE_CNH_MAXIMA, DIAS_ALERTA_VENCIMENTO, normalizarLimite(limite)]
    );

    return resultado.rows;
  },
};
