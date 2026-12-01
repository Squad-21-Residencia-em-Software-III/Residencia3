/**
 * SCRUM-310: conferência da CNH. Só existe o modo MANUAL: o responsável declara a fonte consultada e
 * o resultado. Integração oficial (API Serpro/SENATRAN) não está contratada nem homologada e não é
 * aceita (docs/scrum-310-conferencia-cnh.md).
 */
export const FONTES_CONFERENCIA_CNH = ['PORTAL_SENATRAN', 'CNH_DIGITAL_APRESENTADA', 'DOCUMENTO_FISICO_APRESENTADO'] as const;
export const RESULTADOS_CONFERENCIA_CNH = ['CONFERE', 'DIVERGENTE', 'INCONCLUSIVA', 'FONTE_INDISPONIVEL'] as const;
export const MODO_CONFERENCIA_CNH = 'MANUAL' as const;
export const TAMANHO_MAXIMO_JUSTIFICATIVA = 280;
export const DATA_MINIMA_CONFERENCIA = '2000-01-01';
export const LIMITE_HISTORICO_CONFERENCIAS = 100;

export type FonteConferenciaCnh = (typeof FONTES_CONFERENCIA_CNH)[number];
export type ResultadoConferenciaCnh = (typeof RESULTADOS_CONFERENCIA_CNH)[number];

/**
 * Estado derivado da última conferência. Só CONFERIDA_MANUALMENTE é positivo, e mesmo ele é um
 * resultado declarado, não uma condição oficial. Inconclusiva, fonte indisponível, divergente e
 * conferência de uma revisão anterior da CNH nunca são positivos.
 */
export type EstadoConferenciaCnh =
  | 'NAO_VERIFICADA'
  | 'CONFERIDA_MANUALMENTE'
  | 'DIVERGENTE'
  | 'INCONCLUSIVA'
  | 'FONTE_INDISPONIVEL'
  | 'NAO_APLICAVEL_APOS_ALTERACAO';

const ESTADO_DO_RESULTADO: Record<ResultadoConferenciaCnh, EstadoConferenciaCnh> = {
  CONFERE: 'CONFERIDA_MANUALMENTE',
  DIVERGENTE: 'DIVERGENTE',
  INCONCLUSIVA: 'INCONCLUSIVA',
  FONTE_INDISPONIVEL: 'FONTE_INDISPONIVEL',
};

export function estadoConferencia(
  ultima: { resultado: ResultadoConferenciaCnh; revisao_cnh: number } | null | undefined,
  revisaoAtual: number,
): EstadoConferenciaCnh {
  if (!ultima) return 'NAO_VERIFICADA';
  if (ultima.revisao_cnh !== revisaoAtual) return 'NAO_APLICAVEL_APOS_ALTERACAO';
  return ESTADO_DO_RESULTADO[ultima.resultado] ?? 'INCONCLUSIVA';
}

/** Seis ou mais dígitos seguidos (ignorando separadores) sugerem CPF, número da CNH ou código de segurança. */
export function contemSequenciaDeDigitos(texto: string): boolean {
  // Barras ficam: datas como 31/12/2030 são legítimas na justificativa
  return /\d{6,}/.test(texto.replace(/[\s.-]/g, ''));
}
