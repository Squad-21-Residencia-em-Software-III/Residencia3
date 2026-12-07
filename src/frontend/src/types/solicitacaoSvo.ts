/**
 * Espelha as respostas de /solicitacoes-svo (BL26 / BL27).
 * Não adicionar campos que a API não retorna.
 */
export type StatusSolicitacaoSvo =
  'EM_TRIAGEM' | 'CONFIRMADA' | 'EM_ANDAMENTO' | 'CONCLUIDA' | 'RECUSADA' | 'CANCELADA';

export type StatusOrdemSvo =
  'AGUARDANDO_ALOCACAO' | 'ALOCADA' | 'EM_DESLOCAMENTO' | 'NO_LOCAL' | 'CONCLUIDA' | 'CANCELADA';

export type CanalOrigemSolicitacaoSvo = 'INTERNA' | 'EXTERNA';

export interface LocalizacoesSolicitacaoSvo {
  local_ocorrencia: string;
  local_lat?: number | null;
  local_lng?: number | null;
  destino?: string | null;
  destino_lat?: number | null;
  destino_lng?: number | null;
}

export interface SolicitacaoSvo extends LocalizacoesSolicitacaoSvo {
  id: number;
  registrante_id: number | null;
  canal_origem?: CanalOrigemSolicitacaoSvo;
  protocolo?: string | null;
  dados_solicitante: string;
  material_sensivel: boolean;
  status: StatusSolicitacaoSvo;
  observacoes?: string | null;
  criado_em?: string;
  confirmado_por?: number | null; // nulo em dados legados e quando volta à triagem
  confirmado_em?: string | null;
  /** Justificativa da recusa (coluna já existente; preenchida pela recusa da SCRUM-178). */
  motivo_recusa?: string | null;
}

/** Ordem de coleta gerada na confirmação; nasce sem veículo, motorista ou equipe. */
export interface OrdemSvo {
  id: number;
  solicitacao_id: number;
  status: StatusOrdemSvo;
  veiculo_id: number | null;
  motorista_id: number | null;
  equipe_id: number | null;
  capacidade_utilizada: number;
}

/** GET /solicitacoes-svo/:id: a solicitação com a ordem ativa, quando houver. */
export interface SolicitacaoSvoDetalhada extends SolicitacaoSvo {
  analise_iniciada_em?: string | null;
  possivel_duplicidade?: boolean;
  /** Indica para o atendente autorizado se a credencial externa foi revogada administrativamente (SCRUM-322). */
  credencial_externa_revogada?: boolean;
  pedido_cancelamento?: {
    cancelamento_status: 'PENDENTE' | 'ACEITO' | 'NEGADO';
    cancelamento_motivo: string | null;
    cancelamento_solicitado_em: string | null;
    cancelamento_justificativa_decisao: string | null;
    cancelamento_mensagem_publica: string | null;
  };
  ordem: OrdemSvo | null;
  /** Indica se existe qualquer ordem SVO vinculada (ativa ou histórica/cancelada), bloqueando exclusão lógica (SCRUM-317). */
  possui_vinculo_operacional?: boolean;
}

/** GET /solicitacoes-svo?pagina=&limite=&status= (limite máximo 100). */
export interface ListaSolicitacoesSvo {
  dados: SolicitacaoSvo[];
  paginacao: {
    pagina: number;
    limite: number;
    total: number;
    totalPaginas: number;
  };
}

/** PATCH /solicitacoes-svo/:id/confirmar */
export interface ConfirmacaoSvo {
  solicitacao: SolicitacaoSvo;
  ordem: OrdemSvo;
}

/** PATCH /solicitacoes-svo/:id/iniciar-analise (SCRUM-266): só solicitações externas em triagem. */
export interface InicioAnaliseSvo {
  solicitacao: SolicitacaoSvo;
  analise_iniciada_em: string | null;
}

/** Registros antigos não trazem `canal_origem`: foram feitos pela equipe, ou seja, INTERNA. */
export const canalDaSolicitacaoSvo = (s: Pick<SolicitacaoSvo, 'canal_origem'>): CanalOrigemSolicitacaoSvo =>
  s.canal_origem === 'EXTERNA' ? 'EXTERNA' : 'INTERNA';

export const LABELS_CANAL_ORIGEM_SVO: Record<CanalOrigemSolicitacaoSvo, string> = {
  INTERNA: 'Interna',
  EXTERNA: 'Externa',
};

export const LABELS_STATUS_SOLICITACAO_SVO: Record<StatusSolicitacaoSvo, string> = {
  EM_TRIAGEM: 'Aguardando análise',
  CONFIRMADA: 'Confirmada',
  EM_ANDAMENTO: 'Em andamento',
  CONCLUIDA: 'Concluída',
  RECUSADA: 'Recusada',
  CANCELADA: 'Cancelada',
};

export const LABELS_STATUS_ORDEM_SVO: Record<StatusOrdemSvo, string> = {
  AGUARDANDO_ALOCACAO: 'Aguardando alocação',
  ALOCADA: 'Alocada',
  EM_DESLOCAMENTO: 'Em deslocamento',
  NO_LOCAL: 'No local',
  CONCLUIDA: 'Concluída',
  CANCELADA: 'Cancelada',
};
