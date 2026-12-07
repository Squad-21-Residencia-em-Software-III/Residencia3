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

  /** Versão dos identificadores (órgão, auto, placa); enviada na conferência para detectar alteração. */
  readonly versao_identificacao?: number;
  /** Calculada pela API no dia civil de America/Sao_Paulo. */
  readonly situacao_vencimento?: SituacaoVencimento;
  /** Conferência mais recente e situação derivada (dimensão separada do pagamento). */
  readonly verificacao?: VerificacaoMulta;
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

// --- Acompanhamento e conferência por órgão ----------------------------------------------------

export type FonteConferencia = 'DER_MG' | 'PORTAL_MG' | 'ORGAO_AUTUADOR';
export type CodigoFonteConferencia = FonteConferencia | 'SENATRAN_SERPRO';
export type CanalConferencia = 'MANUAL' | 'INTEGRACAO';

export type ResultadoConferencia =
  | 'CORRESPONDENTE'
  | 'DIVERGENTE'
  | 'SEM_CORRESPONDENCIA'
  | 'FONTE_INDISPONIVEL'
  | 'FORA_DA_COMPETENCIA';

export const RESULTADOS_CONFERENCIA: ResultadoConferencia[] = [
  'CORRESPONDENTE',
  'DIVERGENTE',
  'SEM_CORRESPONDENCIA',
  'FONTE_INDISPONIVEL',
  'FORA_DA_COMPETENCIA',
];

/** Resultados em que o registro foi localizado e a situação exibida pela fonte é informada. */
export const RESULTADOS_LOCALIZADOS: ResultadoConferencia[] = ['CORRESPONDENTE', 'DIVERGENTE'];

export const LABELS_RESULTADO_CONFERENCIA: Record<ResultadoConferencia, string> = {
  CORRESPONDENTE: 'Localizada e confere',
  DIVERGENTE: 'Localizada com divergência',
  SEM_CORRESPONDENCIA: 'Sem correspondência na fonte',
  FONTE_INDISPONIVEL: 'Fonte indisponível',
  FORA_DA_COMPETENCIA: 'Fora da competência da fonte',
};

export type SituacaoFonte = 'EM_ABERTO' | 'QUITADA' | 'SUSPENSA_OU_EM_RECURSO' | 'BAIXADA_OU_CANCELADA' | 'NAO_EXIBIDA';

export const SITUACOES_FONTE: SituacaoFonte[] = [
  'EM_ABERTO',
  'QUITADA',
  'SUSPENSA_OU_EM_RECURSO',
  'BAIXADA_OU_CANCELADA',
  'NAO_EXIBIDA',
];

export const LABELS_SITUACAO_FONTE: Record<SituacaoFonte, string> = {
  EM_ABERTO: 'Em aberto na fonte',
  QUITADA: 'Quitada na fonte',
  SUSPENSA_OU_EM_RECURSO: 'Suspensa ou em recurso',
  BAIXADA_OU_CANCELADA: 'Baixada ou cancelada na fonte',
  NAO_EXIBIDA: 'Situação não exibida',
};

export type SituacaoVerificacao =
  | 'NAO_VERIFICADA'
  | 'CONFERIDA_MANUALMENTE'
  | 'CONFERIDA_COM_DIVERGENCIA'
  | 'INCONCLUSIVA'
  | 'IDENTIFICACAO_ALTERADA'
  | 'CONFIRMADA_INTEGRACAO';

export const LABELS_SITUACAO_VERIFICACAO: Record<SituacaoVerificacao, string> = {
  NAO_VERIFICADA: 'Registro interno (não verificado)',
  CONFERIDA_MANUALMENTE: 'Conferida manualmente',
  CONFERIDA_COM_DIVERGENCIA: 'Conferida com divergência',
  INCONCLUSIVA: 'Conferência inconclusiva',
  IDENTIFICACAO_ALTERADA: 'Identificação alterada após conferência',
  CONFIRMADA_INTEGRACAO: 'Confirmada por integração oficial',
};

export type OrigemVerificacao = 'REGISTRO_INTERNO' | 'CONFERENCIA_MANUAL' | 'INTEGRACAO';

export const LABELS_ORIGEM_VERIFICACAO: Record<OrigemVerificacao, string> = {
  REGISTRO_INTERNO: 'Registro interno',
  CONFERENCIA_MANUAL: 'Conferência manual',
  INTEGRACAO: 'Integração oficial',
};

export type SituacaoVencimento = 'VENCIDA' | 'VENCE_HOJE' | 'PROXIMA' | 'NO_PRAZO' | 'SEM_VENCIMENTO' | 'ENCERRADA';

export const LABELS_SITUACAO_VENCIMENTO: Record<SituacaoVencimento, string> = {
  VENCIDA: 'Vencida',
  VENCE_HOJE: 'Vence hoje',
  PROXIMA: 'Próxima do vencimento',
  NO_PRAZO: 'No prazo',
  SEM_VENCIMENTO: 'Sem vencimento (legado)',
  ENCERRADA: 'Paga ou cancelada',
};

/** Colunas da tabela de multas ordenáveis pela API (`infracao` = data/hora da infração). */
export type ColunaOrdenacaoMultas =
  | 'codigo'
  | 'infracao'
  | 'veiculo'
  | 'condutor'
  | 'descricao'
  | 'valor'
  | 'pontos'
  | 'status'
  | 'verificacao';

/** `<coluna>_<asc|desc>` ou `vencimento_asc`; a ordenação é sempre feita no servidor. */
export type OrdenacaoMultas = `${ColunaOrdenacaoMultas}_${'asc' | 'desc'}` | 'vencimento_asc';

export interface UltimaConferencia {
  id: number;
  fonte: FonteConferencia;
  canal: CanalConferencia;
  resultado: ResultadoConferencia;
  situacao_fonte: SituacaoFonte | null;
  consultado_em: string;
  versao_identificacao: number;
}

export interface VerificacaoMulta {
  situacao: SituacaoVerificacao;
  origem: OrigemVerificacao;
  versao_identificacao: number;
  ultima_conferencia: UltimaConferencia | null;
}

export interface ConferenciaMulta {
  id: number;
  multa_id: number;
  fonte: FonteConferencia;
  canal: CanalConferencia;
  resultado: ResultadoConferencia;
  situacao_fonte: SituacaoFonte | null;
  consultado_em: string;
  registrado_em: string;
  referencia: string | null;
  observacao: string | null;
  orgao_autuador_conferido: string | null;
  auto_conferido?: string | null;
  placa_conferida?: string | null;
  veiculo_conferido_id?: number | null;
  versao_identificacao: number;
  identificacao_vigente: boolean;
  autor_id: number;
  autor_nome: string | null;
}

export interface NovaConferenciaInput {
  chave_idempotencia: string;
  fonte: FonteConferencia;
  resultado: ResultadoConferencia;
  situacao_fonte: SituacaoFonte | null;
  /** Data e hora civis (datetime-local) da consulta na fonte. */
  consultado_em: string;
  referencia?: string | null;
  observacao?: string | null;
  versao_identificacao: number;
}

export interface ResultadoRegistroConferencia {
  conferencia: ConferenciaMulta;
  verificacao: VerificacaoMulta;
}

export interface FonteConferenciaInfo {
  codigo: CodigoFonteConferencia;
  nome: string;
  canal: CanalConferencia;
  habilitada: boolean;
  competencia: string;
  dados_consulta: string[];
  acesso: string;
  encaminhamento: string | null;
  pendencias: string[];
}

export interface FiltrosMultas {
  busca?: string;
  pagina?: string;
  status_pagamento?: StatusPagamentoMulta;
  situacao_vencimento?: SituacaoVencimento;
  situacao_verificacao?: SituacaoVerificacao;
  origem_verificacao?: OrigemVerificacao;
  de?: string;
  ate?: string;
  ordenar?: OrdenacaoMultas;
}

/** Resposta de GET /multas/resumo: contagens no escopo do perfil, além do limite da listagem. */
export interface ResumoMultas {
  data_referencia: string;
  fuso: string;
  dias_vencimento_proximo: number;
  limite_listagem: number;
  total: number;
  total_filtrado: number;
  pendentes: number;
  valor_pendente: number;
  sem_condutor: number;
  por_situacao_vencimento: Record<SituacaoVencimento, number>;
  por_situacao_verificacao: Record<SituacaoVerificacao, number>;
  por_origem_verificacao: Record<OrigemVerificacao, number>;
}
