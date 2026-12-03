import { marcoGpsApi } from '../../services/api/marcoGpsApi';
import { viagensApi } from '../../services/api/viagensApi';
import type { Viagem } from '../../types/viagem';
import type { ContextoReconciliacaoOperacao, EstadoReconciliacaoOperacao } from './useMarcoGps';

function transicaoConcluida(etapa: ContextoReconciliacaoOperacao['etapa'], status: Viagem['status']) {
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
  if (atual.status === 'CANCELADA') return { ...identidade, registroAtual: atual, status: 'OBSOLETO' };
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
