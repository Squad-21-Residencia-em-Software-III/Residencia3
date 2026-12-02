import type { BadgeTone } from '../components/ui/Badge';
import { RESULTADOS_LOCALIZADOS } from '../types/multa';
import type { NovaConferenciaInput, SituacaoVencimento, SituacaoVerificacao } from '../types/multa';

export const TOM_SITUACAO_VERIFICACAO: Record<SituacaoVerificacao, BadgeTone> = {
  NAO_VERIFICADA: 'neutral',
  CONFERIDA_MANUALMENTE: 'success',
  CONFERIDA_COM_DIVERGENCIA: 'danger',
  INCONCLUSIVA: 'warning',
  IDENTIFICACAO_ALTERADA: 'purple',
  CONFIRMADA_INTEGRACAO: 'info',
};

export const TOM_SITUACAO_VENCIMENTO: Record<SituacaoVencimento, BadgeTone> = {
  VENCIDA: 'danger',
  VENCE_HOJE: 'danger',
  PROXIMA: 'warning',
  NO_PRAZO: 'neutral',
  SEM_VENCIMENTO: 'purple',
  ENCERRADA: 'neutral',
};

export const REFERENCIA_MAXIMA = 120;
export const OBSERVACAO_MAXIMA = 500;

/** Mesma regra da API: referência e observação não carregam CPF, CNH ou Renavam. */
export function contemDocumentoPessoal(texto: string): boolean {
  return /(?<!\d)\d{3}[. -]\d{3}[. -]\d{3}[- .]\d{2}(?!\d)/.test(texto) ||
    /\b(?:CPF|CNH|RENAVAM)\s*[:#-]?\s*(?:\d[. -]?){10}\d(?!\d)/i.test(texto) ||
    /(?<!\d)\d{11}(?!\d)/.test(texto);
}

/**
 * Valida a conferência antes do envio (a API repete todas as regras). `agora` e `infracao` são
 * data e hora civis (YYYY-MM-DDTHH:mm) em America/Sao_Paulo.
 */
export function validarConferencia(
  dados: Omit<NovaConferenciaInput, 'versao_identificacao' | 'chave_idempotencia'>,
  agora: string,
  infracao: string,
): string | null {
  const localizado = RESULTADOS_LOCALIZADOS.includes(dados.resultado);
  if (!dados.consultado_em) return 'Informe a data e a hora da consulta.';
  if (dados.consultado_em.slice(0, 16) > agora.slice(0, 16)) return 'A data da consulta não pode ser futura.';
  if (dados.consultado_em.slice(0, 16) < infracao.slice(0, 16)) return 'A consulta não pode ser anterior à infração.';
  if (localizado && !dados.situacao_fonte) return 'Informe a situação exibida pela fonte.';
  if (dados.resultado === 'DIVERGENTE' && !dados.observacao?.trim()) return 'Descreva a divergência encontrada.';
  const referencia = dados.referencia?.trim() ?? '';
  const observacao = dados.observacao?.trim() ?? '';
  if (Array.from(referencia).length > REFERENCIA_MAXIMA) return `A referência deve ter no máximo ${REFERENCIA_MAXIMA} caracteres.`;
  if (Array.from(observacao).length > OBSERVACAO_MAXIMA) return `A observação deve ter no máximo ${OBSERVACAO_MAXIMA} caracteres.`;
  if (contemDocumentoPessoal(referencia) || contemDocumentoPessoal(observacao)) {
    return 'Não informe CPF, CNH ou Renavam na referência ou na observação.';
  }
  return null;
}
