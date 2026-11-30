import type { BadgeTone } from '../components/ui/Badge';
import type { IndicacaoCnh, Motorista, PendenciaCadastroCnh } from '../types/motorista';
import type { DisponibilidadeSolicitacao } from '../types/solicitacao';

/**
 * Apresentação da situação da CNH (SCRUM-309). Quem decide é o backend (`situacao_cnh`); aqui só se
 * escolhe rótulo, tom e texto. O Badge já põe um ícone de forma distinta por tom, então o estado
 * não depende só da cor (tema claro, escuro e paletas inclusivas).
 */
export interface ApresentacaoCnh {
  rotulo: string;
  tom: BadgeTone;
  detalhe: string;
}

const PENDENCIA: Record<PendenciaCadastroCnh, string> = {
  NUMERO: 'número',
  CATEGORIA: 'categoria',
  VALIDADE: 'validade',
};

export const AVISO_FONTE_CNH = 'Indicação pelo cadastro do sistema; não há conferência com o órgão de trânsito.';

function listar(itens: string[]): string {
  return itens.length <= 1 ? (itens[0] ?? '') : `${itens.slice(0, -1).join(', ')} e ${itens[itens.length - 1]}`;
}

export function apresentarCnh(indicacao: IndicacaoCnh | undefined): ApresentacaoCnh {
  if (!indicacao) {
    return { rotulo: 'Situação indisponível', tom: 'neutral', detalhe: 'O servidor não informou a situação da CNH.' };
  }
  const pendencias = listar(indicacao.pendencias.map((p) => PENDENCIA[p]));
  const dias = indicacao.dias_para_vencimento;
  switch (indicacao.situacao) {
    case 'VENCIDA':
      return {
        rotulo: 'Vencida',
        tom: 'danger',
        detalhe: `Validade cadastrada já passou; o motorista não pode ser escalado.${pendencias ? ` Revise também: ${pendencias}.` : ''}`,
      };
    case 'A_VENCER':
      return {
        rotulo: dias === 0 ? 'Vence hoje' : dias === 1 ? 'Vence amanhã' : `Vence em ${dias} dias`,
        tom: 'warning',
        detalhe: 'Vale até o fim do dia da validade. Agendamento e reprogramação conferem o fim previsto; a liberação da fila SVO confere o dia atual.',
      };
    case 'INCOMPLETA':
      return {
        rotulo: 'Cadastro incompleto',
        tom: 'info',
        detalhe: `Revise ${pendencias || 'o cadastro da CNH'}. A situação oficial não é inferida.`,
      };
    default:
      return { rotulo: 'Válida', tom: 'success', detalhe: 'Dentro da validade cadastrada.' };
  }
}

export const AGUARDANDO_CNH_NO_PERIODO = 'Aguarde a confirmação da elegibilidade no período.';

export function impedimentoNoPeriodoAdministrativo(disponibilidade: DisponibilidadeSolicitacao, motoristaId: number): string | null {
  const impedido = disponibilidade.motoristas_impedidos?.find((m) => m.id === motoristaId);
  if (impedido) return impedido.mensagem;
  return disponibilidade.motoristas_disponiveis.some((m) => m.id === motoristaId)
    ? null : 'Motorista indisponível no período.';
}

/** Motivo da indisponibilidade de CNH na alocação imediata, sem período previsto no formulário. */
export function motivoImpedimentoCnh(motorista: Pick<Motorista, 'situacao_cnh'>): string | null {
  const indicacao = motorista.situacao_cnh;
  if (indicacao?.situacao === 'VENCIDA') return 'CNH vencida';
  return indicacao?.impedido_por_validade ? 'CNH não cobre a data atual' : null;
}
