import type { RegistroAcompanhamentoExternoRow } from '../models/acompanhamentoExternoSvoModel';

export const CAMPOS_CONTATO_SVO = [
  'telefone_solicitante',
  'email_solicitante',
] as const;

export const CAMPOS_LOCALIZACAO_SVO = [
  'local_ocorrencia',
  'numero_imovel',
  'sem_numero_imovel',
  'complemento_ocorrencia',
  'ponto_referencia',
] as const;

export const CAMPOS_CORRECAO_EXTERNA_SVO = [
  ...CAMPOS_CONTATO_SVO,
  ...CAMPOS_LOCALIZACAO_SVO,
] as const;

export const VERSAO_POLITICA_CORRECAO_SVO = 1;

type EstadoCorrecao = Pick<
  RegistroAcompanhamentoExternoRow,
  | 'status_solicitacao'
  | 'analise_iniciada_em'
  | 'cancelamento_status'
>;

export function podeCorrigirSolicitacaoExterna(
  registro: EstadoCorrecao,
): boolean {
  return (
    registro.status_solicitacao === 'EM_TRIAGEM' &&
    registro.analise_iniciada_em !== null &&
    registro.cancelamento_status !== 'ACEITO'
  );
}

// Até existir uma política de reabertura de pedidos, preserva-se a decisão anterior.
export function podePedirCancelamentoExterno(registro: Pick<EstadoCorrecao, 'status_solicitacao' | 'cancelamento_status'>): boolean {
  return ['EM_TRIAGEM', 'CONFIRMADA', 'EM_ANDAMENTO'].includes(registro.status_solicitacao)
    && registro.cancelamento_status === null;
}

export function alterouLocalizacao(
  camposAlterados: readonly string[],
): boolean {
  return CAMPOS_LOCALIZACAO_SVO.some(
    (campo) => camposAlterados.includes(campo),
  );
}

export function alterouContato(
  camposAlterados: readonly string[],
): boolean {
  return CAMPOS_CONTATO_SVO.some(
    (campo) => camposAlterados.includes(campo),
  );
}