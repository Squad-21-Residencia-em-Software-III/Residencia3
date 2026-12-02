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
  aviso_duplicidade?: boolean;
  somente_leitura?: boolean;
  veiculo_id: number; // FK veiculos.id
  motorista_id?: number | null; // FK motoristas.id (opcional)
  id_infracao?: string | null; // varchar(255) - código do Detran
  orgao_autuador?: string | null; // varchar(255)
  /** Placa histórica gravada na multa (somente leitura; usada na chave única definitiva). */
  readonly placa_veiculo?: string | null;
  /** Origem do registro da placa histórica (CADASTRO, TROCA_VEICULO ou BACKFILL_LEGADO). */
  readonly placa_veiculo_origem?: OrigemPlacaMulta | null;
  data_infracao: string; // timestamp (ISO, ex: 2026-10-15T14:30)
  precisao_data_infracao?: 'DATA' | 'INSTANTE' | 'LEGADO_DESCONHECIDO';
  data_vencimento?: string | null; // date (AAAA-MM-DD)
  status_pagamento: StatusPagamentoMulta; // padrão: PENDENTE
  valor: number; // decimal(10,2), > 0
  descricao?: string | null; // text
  pontos: number; // integer, >= 0

  // Campos de exibição (joins), não existem na tabela
  /** Placa cadastral atual do veículo vinculado (pode diferir da placa histórica da multa). */
  veiculo_placa?: string;
  veiculo_modelo?: string;
  /** Frota do veículo (usada na regra de permissão por frota). */
  veiculo_tipo_frota?: string;
  motorista_nome?: string | null;

  /** Versão da decisão de vínculo exibida; enviada de volta para detectar decisão concorrente. */
  versao_vinculo?: number;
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
  /** Obrigatório quando já se informa `motorista_id` ao registrar a multa. */
  vinculo?: VinculoNaCriacao;
}

export type AtualizarMultaInput = Partial<NovaMultaInput>;

// --- BL25/RN17: sugestão de motorista e auditoria da decisão de vínculo -----------------------

/** `MANUAL` é a decisão humana sem evidência de viagem ou ordem. */
export type OrigemEvidenciaVinculo = 'VIAGEM_ADMINISTRATIVA' | 'ORDEM_SVO' | 'DESLOCAMENTO_SVO' | 'MANUAL';
export type OrigemJanela = Exclude<OrigemEvidenciaVinculo, 'MANUAL'>;

export const LABELS_ORIGEM_EVIDENCIA: Record<OrigemEvidenciaVinculo, string> = {
  VIAGEM_ADMINISTRATIVA: 'Viagem administrativa',
  ORDEM_SVO: 'Ordem SVO',
  DESLOCAMENTO_SVO: 'Deslocamento SVO',
  MANUAL: 'Decisão manual',
};

export type ConfiancaCandidato = 'JANELA_COMPLETA' | 'JANELA_INCOMPLETA';

export const LABELS_CONFIANCA_CANDIDATO: Record<ConfiancaCandidato, string> = {
  JANELA_COMPLETA: 'Janela completa',
  JANELA_INCOMPLETA: 'Dados insuficientes',
};

export interface EvidenciaCandidato {
  origem: OrigemJanela;
  registro_id: number;
  confianca: ConfiancaCandidato;
  no_limite_da_janela: boolean;
  janela: { inicio: string; fim: string | null };
  justificativa: string;
}

export interface CandidatoMotorista {
  motorista_id: number;
  motorista_nome: string | null;
  confianca: ConfiancaCandidato;
  no_limite_da_janela: boolean;
  origem: OrigemJanela;
  janela: { inicio: string; fim: string | null };
  evidencias: EvidenciaCandidato[];
  justificativa: string;
}

export type CodigoAvisoSugestao =
  | 'HORARIO_INSUFICIENTE'
  | 'NENHUM_CANDIDATO'
  | 'CANDIDATO_UNICO'
  | 'MULTIPLOS_CANDIDATOS'
  | 'JANELA_INCOMPLETA'
  | 'SOMENTE_PLANEJAMENTO'
  | 'RESULTADO_LIMITADO';

export interface AvisoSugestao {
  codigo: CodigoAvisoSugestao;
  mensagem: string;
}

/** Resposta de GET /multas/candidatos-motorista. Somente sugestão: nada é vinculado por ela. */
export interface SugestaoMotoristas {
  veiculo_id: number;
  modo: 'ADMINISTRATIVA' | 'SVO';
  instante_consultado: string | null;
  fuso: string;
  candidatos: CandidatoMotorista[];
  avisos: AvisoSugestao[];
  decisao_humana_obrigatoria: true;
}

export interface VinculoNaCriacao {
  origem_evidencia: OrigemEvidenciaVinculo;
  evidencia_id?: number | null;
  motivo?: string | null;
}

/** `motorista_id: null` remove o vínculo ou mantém a multa sem condutor (sempre manual). */
export interface DecisaoVinculoInput extends VinculoNaCriacao {
  motorista_id: number | null;
  versao_vinculo: number;
}

export type TipoDecisaoVinculo = 'VINCULO' | 'CORRECAO' | 'REMOCAO' | 'SEM_VINCULO';

export const LABELS_TIPO_DECISAO_VINCULO: Record<TipoDecisaoVinculo, string> = {
  VINCULO: 'Vínculo',
  CORRECAO: 'Correção',
  REMOCAO: 'Remoção do vínculo',
  SEM_VINCULO: 'Mantida sem vínculo',
};

export interface HistoricoVinculo {
  id: number;
  tipo_decisao: TipoDecisaoVinculo;
  origem_evidencia: OrigemEvidenciaVinculo;
  evidencia_id: number | null;
  motivo: string | null;
  versao_anterior: number;
  versao_nova: number;
  decidido_em: string;
  motorista_anterior_id: number | null;
  motorista_anterior_nome: string | null;
  motorista_novo_id: number | null;
  motorista_novo_nome: string | null;
  autor_id: number;
  autor_nome: string | null;
}
