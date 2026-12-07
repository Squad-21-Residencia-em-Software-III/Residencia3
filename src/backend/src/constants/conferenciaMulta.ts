/**
 * Acompanhamento e conferência de multas por órgão (BL25/RF10/RN17).
 *
 * A conferência é uma dimensão separada do pagamento interno (`status_pagamento`): registra se,
 * quando e em qual fonte oficial a multa foi conferida. Os valores espelham as constraints da
 * migration `20261201120000_multas_conferencias_orgao.js`.
 */

/** Fontes com procedimento manual habilitado (espelha chk_multas_conferencias_fonte). */
export const FONTES_CONFERENCIA_MANUAL = ['DER_MG', 'PORTAL_MG', 'ORGAO_AUTUADOR'] as const;
export type FonteConferenciaManual = (typeof FONTES_CONFERENCIA_MANUAL)[number];

/** Inclui fontes catalogadas que ainda não podem ser usadas (integração não habilitada). */
export type CodigoFonteConferencia = FonteConferenciaManual | 'SENATRAN_SERPRO';

export const CANAIS_CONFERENCIA = ['MANUAL', 'INTEGRACAO'] as const;
export type CanalConferencia = (typeof CANAIS_CONFERENCIA)[number];

/** O que o gestor encontrou na fonte (espelha chk_multas_conferencias_resultado). */
export const RESULTADOS_CONFERENCIA = [
  'CORRESPONDENTE',
  'DIVERGENTE',
  'SEM_CORRESPONDENCIA',
  'FONTE_INDISPONIVEL',
  'FORA_DA_COMPETENCIA',
] as const;
export type ResultadoConferencia = (typeof RESULTADOS_CONFERENCIA)[number];

/** Resultados em que o registro foi localizado na fonte e há situação exibida por ela. */
export const RESULTADOS_LOCALIZADOS: readonly ResultadoConferencia[] = ['CORRESPONDENTE', 'DIVERGENTE'];

/** Situação exibida pela fonte. Nunca é inferida do pagamento interno. */
export const SITUACOES_FONTE = [
  'EM_ABERTO',
  'QUITADA',
  'SUSPENSA_OU_EM_RECURSO',
  'BAIXADA_OU_CANCELADA',
  'NAO_EXIBIDA',
] as const;
export type SituacaoFonte = (typeof SITUACOES_FONTE)[number];

/**
 * Situação consolidada da verificação, derivada da conferência mais recente (por data da consulta):
 * - NAO_VERIFICADA: só o registro interno, sem conferência;
 * - CONFERIDA_MANUALMENTE / CONFERIDA_COM_DIVERGENCIA: localizada na fonte manual;
 * - INCONCLUSIVA: sem correspondência, fonte indisponível ou fora da competência (não prova ausência);
 * - IDENTIFICACAO_ALTERADA: a última conferência foi feita sobre identificadores anteriores;
 * - CONFIRMADA_INTEGRACAO: reservado para integração oficial comprovada (ainda não habilitada).
 */
export const SITUACOES_VERIFICACAO = [
  'NAO_VERIFICADA',
  'CONFERIDA_MANUALMENTE',
  'CONFERIDA_COM_DIVERGENCIA',
  'INCONCLUSIVA',
  'IDENTIFICACAO_ALTERADA',
  'CONFIRMADA_INTEGRACAO',
] as const;
export type SituacaoVerificacao = (typeof SITUACOES_VERIFICACAO)[number];

/** Origem da informação exibida: registro interno, conferência manual ou integração. */
export const ORIGENS_VERIFICACAO = ['REGISTRO_INTERNO', 'CONFERENCIA_MANUAL', 'INTEGRACAO'] as const;
export type OrigemVerificacao = (typeof ORIGENS_VERIFICACAO)[number];

/**
 * Situação do vencimento no dia civil de America/Sao_Paulo. Só multas PENDENTES têm prazo;
 * PAGO e CANCELADO ficam ENCERRADA (controle interno, sem efeito na situação externa).
 * Registros legados sem data de vencimento ficam SEM_VENCIMENTO.
 */
export const SITUACOES_VENCIMENTO = [
  'VENCIDA',
  'VENCE_HOJE',
  'PROXIMA',
  'NO_PRAZO',
  'SEM_VENCIMENTO',
  'ENCERRADA',
] as const;
export type SituacaoVencimento = (typeof SITUACOES_VENCIMENTO)[number];

/** Janela de "próxima do vencimento" (dias corridos, inclusiva). Provisória até aprovação da matriz de avisos. */
export const DIAS_VENCIMENTO_PROXIMO = 7;

/** Colunas da listagem de multas que a API ordena (`infracao` = data/hora da infração). */
export const COLUNAS_ORDENACAO_MULTAS = [
  'codigo',
  'infracao',
  'veiculo',
  'condutor',
  'descricao',
  'valor',
  'pontos',
  'status',
  'verificacao',
] as const;
export type ColunaOrdenacaoMultas = (typeof COLUNAS_ORDENACAO_MULTAS)[number];

/**
 * Valores de `ordenar`: `<coluna>_<asc|desc>` para cada coluna da tabela, além de `vencimento_asc`.
 * Os valores antigos (`infracao_desc`, `infracao_asc`, `vencimento_asc`, `valor_desc`) seguem válidos.
 */
export const ORDENACOES_MULTAS = [
  ...COLUNAS_ORDENACAO_MULTAS.flatMap((c) => [`${c}_asc`, `${c}_desc`] as const),
  'vencimento_asc',
] as const satisfies readonly string[];
export type OrdenacaoMultas = `${ColunaOrdenacaoMultas}_${'asc' | 'desc'}` | 'vencimento_asc';

export interface FonteConferenciaInfo {
  codigo: CodigoFonteConferencia;
  nome: string;
  canal: CanalConferencia;
  /** Só fontes habilitadas aceitam registro de conferência. */
  habilitada: boolean;
  /** Escopo de autos que a fonte cobre. */
  competencia: string;
  /** Dados que o gestor usa na consulta (não são gravados no sistema). */
  dados_consulta: string[];
  acesso: string;
  /** Quando a conferência deve ser encaminhada ao órgão autuador. */
  encaminhamento: string | null;
  /** Confirmações institucionais ainda pendentes. */
  pendencias: string[];
}

/**
 * Inventário das fontes oficiais consideradas para a frota. Fonte com `habilitada: false` só aparece
 * para orientação: a API recusa conferências nela e o banco não aceita o canal.
 */
export const CATALOGO_FONTES_CONFERENCIA: readonly FonteConferenciaInfo[] = [
  {
    codigo: 'ORGAO_AUTUADOR',
    nome: 'Canal oficial do órgão autuador',
    canal: 'MANUAL',
    habilitada: true,
    competencia: 'Autos lavrados pelo próprio órgão indicado na notificação (ex.: DETRAN, DER, SMTT, PRF).',
    dados_consulta: ['Número do auto de infração', 'Placa do veículo'],
    acesso: 'Portal ou atendimento oficial indicado na notificação de autuação.',
    encaminhamento: null,
    pendencias: ['Confirmar, por órgão, o canal oficial, o acesso institucional e o custo da consulta.'],
  },
  {
    codigo: 'DER_MG',
    nome: 'DER/MG (consulta por placa/Renavam)',
    canal: 'MANUAL',
    habilitada: true,
    competencia: 'Somente autos de competência do DER/MG; a cobertura institucional ainda depende de confirmação.',
    dados_consulta: ['Placa do veículo', 'Renavam (usado na consulta, não registrado no sistema)'],
    acesso: 'Consulta documentada pelo DER/MG para os autos de sua competência.',
    encaminhamento: 'Auto de outro órgão: registrar FORA_DA_COMPETENCIA e conferir no canal do órgão autuador.',
    pendencias: ['Confirmar acesso institucional e ausência de custo para a FSPH.'],
  },
  {
    codigo: 'PORTAL_MG',
    nome: 'Portal MG (situação do veículo)',
    canal: 'MANUAL',
    habilitada: true,
    competencia: 'Cobertura por órgão não comprovada para esta instituição. Confirme a elegibilidade no canal oficial antes da declaração manual.',
    dados_consulta: ['Placa do veículo', 'Renavam (usado na consulta, não registrado no sistema)'],
    acesso: 'Consulta pública da situação do veículo no Portal MG.',
    encaminhamento: 'Multa de outra autoridade: registrar FORA_DA_COMPETENCIA e conferir no canal do órgão autuador.',
    pendencias: ['Confirmar elegibilidade dos veículos da frota e acesso institucional.'],
  },
  {
    codigo: 'SENATRAN_SERPRO',
    nome: 'API nacional Serpro/SENATRAN',
    canal: 'INTEGRACAO',
    habilitada: false,
    competencia: 'Cobertura conforme a base e o órgão integrado.',
    dados_consulta: [],
    acesso: 'Oferta contratada pelo Serpro, com preço publicado. Gratuidade sem cartão não comprovada.',
    encaminhamento: null,
    pendencias: [
      'Autorização institucional e autenticação própria.',
      'Comprovar gratuidade, segurança e cobertura por órgão antes de qualquer ativação.',
    ],
  },
];

const PADROES_DOCUMENTO_PESSOAL = [
  /(?<!\d)\d{3}[. -]\d{3}[. -]\d{3}[- .]\d{2}(?!\d)/, // CPF com separadores
  /\b(?:CPF|CNH|RENAVAM)\s*[:#-]?\s*(?:\d[. -]?){10}\d(?!\d)/i,
  /(?<!\d)\d{11}(?!\d)/, // CPF, CNH ou Renavam sem formatação
];

/** A referência e a observação não devem carregar CPF, CNH ou Renavam. */
export function contemDocumentoPessoal(texto: string): boolean {
  return PADROES_DOCUMENTO_PESSOAL.some((padrao) => padrao.test(texto));
}
