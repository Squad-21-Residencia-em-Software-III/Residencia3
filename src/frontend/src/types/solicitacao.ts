/**
 * Espelha a tabela `solicitacoes_viagem` do banco (migrations 20261014000001 e 20261104133113).
 * `solicitante_nome` vem de `usuarios.nome` via `solicitante_id`.
 */

export type StatusSolicitacao =
  | 'PENDENTE_APROVACAO'
  | 'APROVADA'
  | 'AGENDADA'
  | 'CONCLUIDA'
  | 'RECUSADA'
  | 'CANCELADA'
  | 'EXPIRADA';

export const LABELS_STATUS_SOLICITACAO: Record<StatusSolicitacao, string> = {
  PENDENTE_APROVACAO: 'Pendente',
  APROVADA: 'Aprovada',
  EXPIRADA: 'Expirada',
  AGENDADA: 'Agendada',
  CONCLUIDA: 'Concluída',
  RECUSADA: 'Recusada',
  CANCELADA: 'Cancelada',
};

export interface SolicitacaoViagem {
  id: number;
  solicitante_id: number;
  solicitante_nome: string; // join com usuarios.nome
  origem: string; // varchar(255)
  destino: string; // varchar(255)
  finalidade: string; // text
  material_sensivel?: boolean | null;
  data_saida_desejada: string; // timestamp (ISO string YYYY-MM-DDTHH:mm:ss)
  data_chegada_desejada?: string | null; // timestamp
  inicio_planejado?: string | null;
  fim_planejado?: string | null;
  criado_em?: string | null;
  status: StatusSolicitacao; // padrão: PENDENTE_APROVACAO
  motivo_recusa?: string | null; // preenchido apenas quando status = RECUSADA
  unidade_id?: number | null; // nula nas solicitações anteriores à escolha de unidade
  unidade_nome?: string | null; // join com unidades.nome
  viagem_id?: number | null; // preenchido em /minhas quando houver viagem ativa
  /** Indica se existe qualquer viagem vinculada (ativa ou histórica/cancelada), bloqueando exclusão lógica (SCRUM-317). */
  possui_vinculo_operacional?: boolean;
}

export type NovaSolicitacaoInput = Omit<SolicitacaoViagem, 'id' | 'status' | 'motivo_recusa'>;

/** Corpo de POST /solicitacoes-viagem; o solicitante vem do usuário autenticado. */
export interface NovaSolicitacaoApiInput {
  material_sensivel?: boolean;
  unidade_id: number;
  origem: string;
  destino: string;
  finalidade: string;
  data_saida_desejada: string;
  data_chegada_desejada?: string;
  /** SCRUM-281/282: só com a chave `multiplasParadas`. Latitude e longitude vão juntas. */
  origem_lat?: number;
  origem_lng?: number;
  destino_lat?: number;
  destino_lng?: number;
  roteiro?: {
    paradas: { endereco: string; coordenadas: { latitude: number; longitude: number } | null }[];
    retornarOrigem: boolean;
  };
}

/** Resposta de GET /solicitacoes-viagem/:id/disponibilidade. */
export interface DisponibilidadeSolicitacao {
  solicitacao_id?: number;
  periodo?: { inicio: string; fim: string };
  veiculos_disponiveis: VeiculoDisponivel[];
  motoristas_disponiveis: { id: number }[];
  /** Último dia civil (Brasília) do período, usado na validade da CNH (SCRUM-309). */
  ultimo_dia?: string;
  /** Livres no período, mas fora pela CNH; o motivo vem pronto do backend. */
  motoristas_impedidos?: MotoristaImpedido[];
}

export interface MotoristaImpedido {
  id: number;
  nome: string | null;
  motivo: 'CNH_VENCIDA_NO_PERIODO';
  mensagem: string;
}

/** Veículo livre no período, como devolvido pela API de disponibilidade. */
export interface VeiculoDisponivel {
  id: number;
  placa: string;
  modelo: string;
  capacidade_maxima: number;
  status: string;
}
