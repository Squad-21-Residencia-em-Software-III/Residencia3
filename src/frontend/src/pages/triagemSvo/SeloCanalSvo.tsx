import { Badge } from '../../components/ui';
import type { SolicitacaoSvo } from '../../types/solicitacaoSvo';
import { canalDaSolicitacaoSvo, LABELS_CANAL_ORIGEM_SVO } from '../../types/solicitacaoSvo';
import { toneCanalOrigem } from './formatacao';

/** Selo do canal de origem (interna ou externa); o texto distingue o canal sem depender da cor. */
export function SeloCanalSvo({ solicitacao }: { solicitacao: Pick<SolicitacaoSvo, 'canal_origem'> }) {
  const canal = canalDaSolicitacaoSvo(solicitacao);
  return <Badge tone={toneCanalOrigem(canal)}>{LABELS_CANAL_ORIGEM_SVO[canal]}</Badge>;
}
