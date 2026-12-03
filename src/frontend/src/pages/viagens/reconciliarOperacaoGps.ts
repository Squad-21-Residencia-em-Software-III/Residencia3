import { marcoGpsApi } from '../../services/api/marcoGpsApi';
import { roteiroSvoApi } from '../../services/api/roteiroSvoApi';
import { viagensApi } from '../../services/api/viagensApi';
import type { Viagem } from '../../types/viagem';
import type { ContextoReconciliacaoOperacao, EstadoReconciliacaoOperacao } from './useMarcoGps';

function transicaoConcluida(
  etapa: ContextoReconciliacaoOperacao['etapa'],
  status: Viagem['status'],
) {
  if (etapa === 'SAIDA') return status !== 'AGENDADA' && status !== 'CANCELADA';
  if (etapa === 'CHEGADA') return status === 'NO_LOCAL' || status === 'CONCLUIDA';
  return status === 'CONCLUIDA';
}

function transicaoPendente(
  contexto: ContextoReconciliacaoOperacao,
  status: Viagem['status'],
  gpsObrigatorio: boolean,
): boolean {
  if (contexto.etapa === 'SAIDA') return status === 'AGENDADA';
  if (contexto.etapa === 'CHEGADA') return status === 'EM_ANDAMENTO';
  if (contexto.etapa === 'ENTREGA' || contexto.etapa === 'FINAL') {
    if (contexto.operacao === 'ADMINISTRATIVA' && contexto.etapa === 'FINAL') {
      return status === 'EM_ANDAMENTO';
    }
    if (contexto.operacao === 'SVO' && gpsObrigatorio) return status === 'NO_LOCAL';
    return status === 'EM_ANDAMENTO' || status === 'NO_LOCAL';
  }
  return false;
}

export async function reconciliarOperacaoGps(
  registro: Viagem,
  contexto: ContextoReconciliacaoOperacao,
  signal: AbortSignal,
): Promise<EstadoReconciliacaoOperacao> {
  const [viagens, politica] = await Promise.all([
    viagensApi.listar(signal),
    marcoGpsApi.consultarPolitica(contexto.operacao, contexto.registroId, signal),
  ]);
  const identidade = {
    operacao: contexto.operacao,
    registroId: contexto.registroId,
    etapa: contexto.etapa,
    versao: politica.versao,
    deslocamentoId: politica.deslocamentoId,
  };
  const atual = viagens.find(
    (item) => item.id === contexto.registroId && item.tipo_operacao === contexto.operacao,
  );

  if (
    !atual ||
    atual.solicitacao_id !== registro.solicitacao_id ||
    atual.veiculo_id !== registro.veiculo_id ||
    atual.motorista_id !== registro.motorista_id
  ) {
    return { ...identidade, ...(atual && { registroAtual: atual }), status: 'OBSOLETO' };
  }
  if (atual.status === 'CANCELADA')
    return { ...identidade, registroAtual: atual, status: 'OBSOLETO' };
  if (transicaoConcluida(contexto.etapa, atual.status)) {
    return { ...identidade, registroAtual: atual, status: 'CONCLUIDO' };
  }
  if (transicaoPendente(contexto, atual.status, politica.gpsObrigatorio)) {
    if (contexto.deslocamentoId !== politica.deslocamentoId) {
      return { ...identidade, registroAtual: atual, status: 'OBSOLETO' };
    }
    return { ...identidade, registroAtual: atual, status: 'PENDENTE' };
  }
  if (
    atual.status === 'AGENDADA' ||
    atual.status === 'EM_ANDAMENTO' ||
    atual.status === 'NO_LOCAL'
  ) {
    return { ...identidade, registroAtual: atual, status: 'OBSOLETO' };
  }
  return { ...identidade, registroAtual: atual, status: 'INDETERMINADO' };
}

export interface ContextoReconciliacaoDeslocamentoSvo {
  deslocamentoId: number;
  ordemReferenciaId: number;
  versaoEsperada?: number;
  registro: Pick<Viagem, 'id' | 'tipo_operacao' | 'solicitacao_id' | 'veiculo_id' | 'motorista_id'>;
}

/**
 * Reconciliação canônica específica do encerramento físico de um deslocamento SVO:
 * consulta `roteiroSvoApi.porOrdem`, `viagensApi.listar` e `marcoGpsApi.consultarPolitica`.
 * Nunca conclui o encerramento apenas porque a ordem de referência está `CONCLUIDA`.
 */
export async function reconciliarDeslocamentoSvo(
  contexto: ContextoReconciliacaoDeslocamentoSvo,
  signal: AbortSignal,
): Promise<EstadoReconciliacaoOperacao> {
  const [roteiro, viagens, politica] = await Promise.all([
    roteiroSvoApi.porOrdem(contexto.ordemReferenciaId, signal),
    viagensApi.listar(signal),
    marcoGpsApi.consultarPolitica('SVO', contexto.ordemReferenciaId, signal),
  ]);
  const atual = viagens.find(
    (item) => item.id === contexto.ordemReferenciaId && item.tipo_operacao === 'SVO',
  );
  const identidade = {
    operacao: 'SVO' as const,
    registroId: contexto.ordemReferenciaId,
    etapa: 'FINAL' as const,
    versao: roteiro?.versao ?? politica.versao,
    deslocamentoId: roteiro?.deslocamentoId ?? politica.deslocamentoId,
    ...(atual && { registroAtual: atual }),
  };

  if (
    !roteiro ||
    roteiro.deslocamentoId !== contexto.deslocamentoId ||
    roteiro.status === 'CANCELADO'
  ) {
    return { ...identidade, status: 'OBSOLETO' };
  }
  if (
    !atual ||
    (contexto.registro.id === contexto.ordemReferenciaId &&
      atual.solicitacao_id !== contexto.registro.solicitacao_id) ||
    atual.veiculo_id !== contexto.registro.veiculo_id ||
    atual.motorista_id !== contexto.registro.motorista_id ||
    atual.status === 'CANCELADA'
  ) {
    return { ...identidade, status: 'OBSOLETO' };
  }
  if (roteiro.status === 'CONCLUIDO') {
    return { ...identidade, status: 'CONCLUIDO' };
  }
  if (roteiro.status === 'EM_CURSO') {
    if (contexto.versaoEsperada !== undefined && roteiro.versao !== contexto.versaoEsperada) {
      return { ...identidade, status: 'OBSOLETO' };
    }
    if (roteiro.encerramento?.ordemReferenciaId !== contexto.ordemReferenciaId) {
      return { ...identidade, status: 'OBSOLETO' };
    }
    return { ...identidade, status: 'PENDENTE' };
  }
  if (roteiro.status === 'PLANEJADO') {
    return { ...identidade, status: 'OBSOLETO' };
  }
  return { ...identidade, status: 'INDETERMINADO' };
}
