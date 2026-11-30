/**
 * Situação cadastral da CNH (SCRUM-309, docs/scrum-309-situacao-cnh.md). Fonte de verdade do backend:
 * lista, detalhe, dashboard, vencimentos e seleção de recursos usam este cálculo.
 *
 * É uma INDICAÇÃO CADASTRAL: compara a validade gravada com o dia civil em Brasília. Não é
 * conferência oficial (RENACH/órgão de trânsito), não conhece suspensão nem cassação e não decide
 * sozinha a elegibilidade para um veículo ou viagem. Essas regras dependem de fonte legítima e de
 * aprovação registrada (SCRUM-298) e ficam pendentes.
 */
import { CATEGORIAS_CNH_APROVADAS, dataCivilValida, hojeCivil, VALIDADE_CNH_MAXIMA, VALIDADE_CNH_MINIMA } from './cnh';

export type SituacaoCnh = 'VALIDA' | 'A_VENCER' | 'VENCIDA' | 'INCOMPLETA';
export type PendenciaCadastroCnh = 'NUMERO' | 'CATEGORIA' | 'VALIDADE';

/** Sem integração com fonte oficial, a conferência nunca é realizada. */
export type ConferenciaCnh = 'NAO_REALIZADA';

export interface IndicacaoCnh {
  situacao: SituacaoCnh;
  /** Impedimento operacional pela validade cadastrada, na data de referência. */
  impedido_por_validade: boolean;
  /** AAAA-MM-DD; null quando a validade gravada é ilegível ou fora dos limites do cadastro. */
  validade: string | null;
  /** Dias civis até a validade (0 = vence hoje, negativo = vencida); null sem validade utilizável. */
  dias_para_vencimento: number | null;
  pendencias: PendenciaCadastroCnh[];
  /** Dia civil (Brasília) usado no cálculo. */
  referencia: string;
  fonte: 'CADASTRO';
  conferencia: ConferenciaCnh;
}

/**
 * Janela do aviso "a vencer": a mesma do alerta de vencimentos já existente (RN15, 30 dias).
 * Outros intervalos ficam como opções pendentes de aprovação, sem efeito no sistema.
 */
export const DIAS_AVISO_CNH = 30;
export const INTERVALOS_AVISO_CNH_PENDENTES = [90, 60, 30, 15, 7] as const;

/** Diferença em dias entre duas datas civis AAAA-MM-DD, sem fuso. */
export function diasEntreDatasCivis(de: string, ate: string): number {
  const utc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((utc(ate) - utc(de)) / 86_400_000);
}

/**
 * Data civil de uma coluna `date` lida pelo driver pg. O driver cria o Date na meia-noite do fuso
 * do PROCESSO, então os componentes locais são o dia gravado; toISOString (UTC) recuaria um dia
 * em servidores com fuso positivo. Texto já vem como AAAA-MM-DD (to_char).
 */
export function dataCivilDoBanco(valor: Date | string | null | undefined): string | null {
  if (valor instanceof Date) {
    if (!Number.isFinite(valor.getTime())) return null;
    const doisDigitos = (n: number) => String(n).padStart(2, '0');
    const dia = `${String(valor.getFullYear()).padStart(4, '0')}-${doisDigitos(valor.getMonth() + 1)}-${doisDigitos(valor.getDate())}`;
    return dataCivilValida(dia) ? dia : null;
  }
  if (typeof valor === 'string' && dataCivilValida(valor)) return valor;
  return null;
}

export function validadeUtilizavel(validade: unknown): validade is string {
  return typeof validade === 'string' && dataCivilValida(validade) &&
    validade >= VALIDADE_CNH_MINIMA && validade <= VALIDADE_CNH_MAXIMA;
}

/**
 * Contrato de validade, o mesmo de agendamento, alocação, reprogramação e liberação: a CNH vale
 * até o fim do dia da validade, inclusive. Cobre o período se a validade for igual ou posterior
 * ao último dia civil (Brasília) do período.
 */
export function cnhCobreAte(validade: string, ultimoDia: string): boolean {
  return validade >= ultimoDia;
}

export interface DadosCadastroCnh {
  /** Resultado da checagem estrutural do número (11 dígitos, não repetidos); a lista não lê o número. */
  numero_estrutural: boolean;
  categoria_cnh: string | null;
  validade_cnh: string | null;
}

/**
 * Precedência:
 * 1. validade ilegível ou fora dos limites do cadastro (2000-01-01 a 2099-12-31) → INCOMPLETA, sem
 *    inferir vencimento; é o mesmo critério da "revisão cadastral" de /documentos/vencimentos e de
 *    `cnhVencida` (SCRUM-308). O bloqueio das operações continua comparando a data gravada;
 * 2. validade anterior a hoje → VENCIDA;
 * 3. outra pendência cadastral (número ou categoria) → INCOMPLETA;
 * 4. senão A_VENCER (até DIAS_AVISO_CNH dias, inclusive) ou VALIDA.
 */
export function indicarCnh(dados: DadosCadastroCnh, hoje: string = hojeCivil()): IndicacaoCnh {
  const pendencias: PendenciaCadastroCnh[] = [];
  if (!dados.numero_estrutural) pendencias.push('NUMERO');
  if (!dados.categoria_cnh || !(CATEGORIAS_CNH_APROVADAS as readonly string[]).includes(dados.categoria_cnh)) {
    pendencias.push('CATEGORIA');
  }
  const validadeRegistrada = dataCivilDoBanco(dados.validade_cnh);
  const validade = validadeUtilizavel(validadeRegistrada) ? validadeRegistrada : null;
  // Não confundir faixa cadastral com a barreira já usada pelo agendamento (data >= referência).
  // PostgreSQL aceita infinity: o comparador SQL de agendamento o considera posterior a qualquer dia.
  const impedidoPorValidade = dados.validade_cnh === 'infinity' ? false :
    validadeRegistrada === null || !cnhCobreAte(validadeRegistrada, hoje);
  if (!validade) pendencias.push('VALIDADE');

  const dias = validade ? diasEntreDatasCivis(hoje, validade) : null;
  let situacao: SituacaoCnh;
  if (dias === null) situacao = 'INCOMPLETA';
  else if (dias < 0) situacao = 'VENCIDA';
  else if (pendencias.length) situacao = 'INCOMPLETA';
  else situacao = dias <= DIAS_AVISO_CNH ? 'A_VENCER' : 'VALIDA';

  return {
    situacao,
    impedido_por_validade: impedidoPorValidade,
    validade,
    dias_para_vencimento: dias,
    pendencias,
    referencia: hoje,
    fonte: 'CADASTRO',
    conferencia: 'NAO_REALIZADA',
  };
}

/** Motivo de impedimento quando a CNH não cobre o período: usado na API e na tela. */
export const MOTIVO_CNH_VENCIDA_NO_PERIODO = 'CNH_VENCIDA_NO_PERIODO';

function formatarDataBr(data: string): string {
  return `${data.slice(8, 10)}/${data.slice(5, 7)}/${data.slice(0, 4)}`;
}

export function mensagemCnhVencidaNoPeriodo(validade: string | null, ultimoDia: string): string {
  return validade
    ? `A CNH do motorista vale até ${formatarDataBr(validade)}, antes do fim previsto (${formatarDataBr(ultimoDia)}).`
    : 'A validade da CNH do motorista não está cadastrada corretamente.';
}
