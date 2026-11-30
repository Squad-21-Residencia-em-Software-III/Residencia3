/**
 * Espelha a tabela `multas` do banco
 * (migrations 20261014000001, 20261024200606 e 20261026141312/20261026150236).
 * `motorista_id` é anulável: o vínculo é feito "quando aplicável" (RF10 / RN17).
 */
export type StatusPagamentoMulta = 'PENDENTE' | 'PAGO' | 'CANCELADO';
export type OrigemPlacaMulta = 'CADASTRO' | 'TROCA_VEICULO' | 'BACKFILL_LEGADO';

export const STATUS_MULTA: StatusPagamentoMulta[] = ['PENDENTE', 'PAGO', 'CANCELADO'];

export const LABELS_STATUS_MULTA: Record<StatusPagamentoMulta, string> = {
  PENDENTE: 'Pendente',
  PAGO: 'Paga',
  CANCELADO: 'Cancelada',
};

export interface Multa {
  id: number;
  veiculo_id: number; // FK veiculos.id
  motorista_id?: number | null; // FK motoristas.id (opcional)
  id_infracao?: string | null; // varchar(255) - código do Detran
  orgao_autuador?: string | null; // varchar(255)
  /** Placa histórica gravada na multa (somente leitura; usada na chave única definitiva). */
  readonly placa_veiculo?: string | null;
  /** Origem do registro da placa histórica (CADASTRO, TROCA_VEICULO ou BACKFILL_LEGADO). */
  readonly placa_veiculo_origem?: OrigemPlacaMulta | null;
  data_infracao: string; // timestamp (ISO, ex: 2026-10-15T14:30)
  data_vencimento?: string | null; // date (AAAA-MM-DD)
  status_pagamento: StatusPagamentoMulta; // padrão: PENDENTE
  valor: number; // decimal(10,2), > 0
  descricao?: string | null; // text
  pontos: number; // integer, >= 0
  aviso_duplicidade?: boolean;
  somente_leitura?: boolean;

  // Campos de exibição (joins), não existem na tabela
  /** Placa cadastral atual do veículo vinculado (pode diferir da placa histórica da multa). */
  veiculo_placa?: string;
  veiculo_modelo?: string;
  /** Frota do veículo (usada na regra de permissão por frota). */
  veiculo_tipo_frota?: string;
  motorista_nome?: string | null;
}

export interface NovaMultaInput {
  veiculo_id: number;
  motorista_id?: number | null;
  id_infracao?: string;
  orgao_autuador?: string;
  data_infracao: string;
  data_vencimento?: string | null;
  status_pagamento: StatusPagamentoMulta;
  valor: number;
  descricao?: string;
  pontos: number;
}

export type AtualizarMultaInput = Partial<NovaMultaInput>;
