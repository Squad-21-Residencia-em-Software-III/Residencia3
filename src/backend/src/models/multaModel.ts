import type { OrigemEvidenciaDecisao } from '../services/sugestaoMotoristaMulta';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { FUSO_MULTAS, sqlInstanteIso, temOffset } from '../utils/dataMulta';
import {
  DIAS_VENCIMENTO_PROXIMO,
  ORIGENS_VERIFICACAO,
  SITUACOES_VENCIMENTO,
  SITUACOES_VERIFICACAO,
  type CanalConferencia,
  type ColunaOrdenacaoMultas,
  type FonteConferenciaManual,
  type OrdenacaoMultas,
  type OrigemVerificacao,
  type ResultadoConferencia,
  type SituacaoFonte,
  type SituacaoVencimento,
  type SituacaoVerificacao,
} from '../constants/conferenciaMulta';

export const LIMITE_MAXIMO_MULTAS = 200;

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_MULTAS;
  }
  return Math.min(limite, LIMITE_MAXIMO_MULTAS);
}

// Espelha a constraint chk_multas_status_pagamento
export const STATUS_PAGAMENTO_MULTA = ['PENDENTE', 'PAGO', 'CANCELADO'] as const;

export type StatusPagamentoMulta = (typeof STATUS_PAGAMENTO_MULTA)[number];

export interface NovaMulta {
  veiculo_id: number;
  motorista_id?: number | null;
  data_infracao: string;
  precisao_data_infracao?: 'DATA' | 'INSTANTE' | 'LEGADO_DESCONHECIDO';
  valor: number;
  descricao?: string | null;
  pontos: number;
  status_pagamento?: StatusPagamentoMulta;
  data_vencimento?: string | null;
  id_infracao?: string | null;
  orgao_autuador?: string | null;
  placa_veiculo?: string | null;
}

export type OrigemPlacaMulta = 'CADASTRO' | 'TROCA_VEICULO' | 'BACKFILL_LEGADO';

export interface Multa extends Omit<NovaMulta, 'data_infracao'> {
  data_infracao: string | Date;
  id: number;
  status_pagamento: StatusPagamentoMulta;
  versao_vinculo?: number;
  /** Versão dos identificadores (órgão, auto, placa); mantida pela trigger do banco. */
  versao_identificacao?: number;
  placa_veiculo_origem?: OrigemPlacaMulta | null;
  aviso_duplicidade?: boolean;
  somente_leitura?: boolean;
  /** Calculada no dia civil de America/Sao_Paulo (somente na listagem). */
  situacao_vencimento?: SituacaoVencimento;
  /** Conferência mais recente e situação derivada (somente na listagem). */
  verificacao?: VerificacaoMulta;
}

/** Resumo da conferência mais recente, sem referência nem observação (vão só para o histórico). */
export interface UltimaConferencia {
  id: number;
  fonte: FonteConferenciaManual;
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

export interface NovaConferencia {
  chave_idempotencia: string;
  hash_requisicao: string;
  multa_id: number;
  fonte: FonteConferenciaManual;
  resultado: ResultadoConferencia;
  situacao_fonte: SituacaoFonte | null;
  consultado_em: string;
  referencia: string | null;
  observacao: string | null;
  orgao_autuador_conferido: string | null;
  versao_identificacao: number;
  autor_id: number;
}

/** Registro do histórico de conferências: autor por nome, sem e-mail ou documentos. */
export interface ConferenciaMulta {
  id: number;
  multa_id: number;
  fonte: FonteConferenciaManual;
  canal: CanalConferencia;
  resultado: ResultadoConferencia;
  situacao_fonte: SituacaoFonte | null;
  consultado_em: string;
  registrado_em: string;
  referencia: string | null;
  observacao: string | null;
  orgao_autuador_conferido: string | null;
  auto_conferido: string | null;
  placa_conferida: string | null;
  veiculo_conferido_id: number | null;
  versao_identificacao: number;
  /** A conferência foi feita sobre os identificadores atuais da multa. */
  identificacao_vigente: boolean;
  autor_id: number;
  autor_nome: string | null;
}

export interface FiltrosListagemMultas {
  busca?: string;
  pagina?: number;
  status_pagamento?: StatusPagamentoMulta;
  situacao_vencimento?: SituacaoVencimento;
  situacao_verificacao?: SituacaoVerificacao;
  origem_verificacao?: OrigemVerificacao;
  /** Dia civil inicial (inclusivo) da infração. */
  de?: string;
  /** Dia civil final (inclusivo) da infração. */
  ate?: string;
  ordenar?: OrdenacaoMultas;
}

export interface ResumoMultas {
  /** Dia civil usado nas situações de vencimento. */
  data_referencia: string;
  fuso: string;
  dias_vencimento_proximo: number;
  limite_listagem: number;
  /** Multas no escopo do perfil, sem filtros. */
  total: number;
  /** Multas no escopo que atendem aos filtros (pode passar do limite da listagem). */
  total_filtrado: number;
  pendentes: number;
  valor_pendente: number;
  sem_condutor: number;
  por_situacao_vencimento: Record<SituacaoVencimento, number>;
  por_situacao_verificacao: Record<SituacaoVerificacao, number>;
  por_origem_verificacao: Record<OrigemVerificacao, number>;
}

// Espelha a constraint chk_multas_vinculos_historico_tipo
export const TIPOS_DECISAO_VINCULO = ['VINCULO', 'CORRECAO', 'REMOCAO', 'SEM_VINCULO'] as const;
export type TipoDecisaoVinculo = (typeof TIPOS_DECISAO_VINCULO)[number];

export interface NovoHistoricoVinculo {
  multa_id: number;
  motorista_anterior_id: number | null;
  motorista_novo_id: number | null;
  tipo_decisao: TipoDecisaoVinculo;
  origem_evidencia: OrigemEvidenciaDecisao;
  evidencia_id: number | null;
  motivo: string | null;
  veiculo_id: number;
  instante_infracao: Date;
  precisao_data_infracao: 'DATA' | 'INSTANTE' | 'LEGADO_DESCONHECIDO';
  evidencia_inicio: Date | string | null;
  evidencia_fim: Date | string | null;
  versao_anterior: number;
  versao_nova: number;
  autor_id: number;
}

/** Registro de histórico saneado: nomes e identificadores, sem e-mail ou outros dados pessoais. */
export interface HistoricoVinculo {
  id: number;
  tipo_decisao: TipoDecisaoVinculo;
  origem_evidencia: OrigemEvidenciaDecisao;
  evidencia_id: number | null;
  motivo: string | null;
  veiculo_id: number;
  instante_infracao: Date | string;
  precisao_data_infracao: 'DATA' | 'INSTANTE' | 'LEGADO_DESCONHECIDO';
  evidencia_inicio: Date | string | null;
  evidencia_fim: Date | string | null;
  versao_anterior: number;
  versao_nova: number;
  decidido_em: Date;
  motorista_anterior_id: number | null;
  motorista_anterior_nome: string | null;
  motorista_novo_id: number | null;
  motorista_novo_nome: string | null;
  autor_id: number;
  autor_nome: string | null;
}

function dadosParaPersistir(dados: Partial<NovaMulta>, conexao: Knex) {
  const data = dados.data_infracao;
  return data ? {
    ...dados,
    precisao_data_infracao: dados.precisao_data_infracao ?? (/^\d{4}-\d{2}-\d{2}$/.test(data) ? 'DATA' : 'INSTANTE'),
    data_infracao: expressaoInstante(data, conexao),
  } : dados;
}

function expressaoInstante(data: string, conexao: Knex) {
  return temOffset(data)
    ? conexao.raw('?::timestamptz', [data])
    : conexao.raw('?::timestamp AT TIME ZONE ?', [data, FUSO_MULTAS]);
}

function colunasMulta(conexao: Knex) {
  return [
    '*',
    conexao.raw("to_char(data_vencimento, 'YYYY-MM-DD') AS vencimento_civil"),
    conexao.raw(`${sqlInstanteIso('data_infracao')} AS infracao_iso`),
  ];
}

function normalizar({ vencimento_civil, infracao_iso, ...multa }: Multa & {
  vencimento_civil?: string | null;
  infracao_iso?: string;
}): Multa {
  return {
    ...multa,
    data_infracao: infracao_iso ?? multa.data_infracao,
    data_vencimento: vencimento_civil ?? multa.data_vencimento,
    valor: Number(multa.valor),
  };
}

// --- Acompanhamento: vencimento e verificação calculados no banco ----------------------------

type LinhaAcompanhamento = Multa & {
  vencimento_civil?: string | null;
  infracao_iso?: string;
  origem_verificacao: OrigemVerificacao;
  situacao_verificacao: SituacaoVerificacao;
  uc_id: number | null;
  uc_fonte: FonteConferenciaManual | null;
  uc_canal: CanalConferencia | null;
  uc_resultado: ResultadoConferencia | null;
  uc_situacao_fonte: SituacaoFonte | null;
  uc_consultado_em: string | null;
  uc_versao_identificacao: number | null;
};

/**
 * Multas no escopo do perfil com a conferência mais recente (por data da consulta) e as situações
 * derivadas. `hoje` (YYYY-MM-DD) substitui o dia civil atual apenas em testes.
 */
export type EscopoFrotaMulta = boolean | 'ADMINISTRATIVA' | 'SVO' | undefined;

function frotaRestritaDe(escopo: EscopoFrotaMulta): 'ADMINISTRATIVA' | 'SVO' | null {
  if (escopo === true || escopo === 'ADMINISTRATIVA') return 'ADMINISTRATIVA';
  if (escopo === 'SVO') return 'SVO';
  return null;
}

function tipoMotoristaDaFrota(frota: 'ADMINISTRATIVA' | 'SVO'): 'FROTA' | 'SVO' {
  return frota === 'SVO' ? 'SVO' : 'FROTA';
}

function consultaAcompanhamento(conexao: Knex, escopo: EscopoFrotaMulta, hoje?: string) {
  const frota = frotaRestritaDe(escopo);
  const dia = hoje ? '?::date' : '(CURRENT_TIMESTAMP AT TIME ZONE ?)::date';
  const valorDia = hoje ?? FUSO_MULTAS;
  return conexao('multas')
    .joinRaw(`LEFT JOIN LATERAL (
      SELECT c.id, c.fonte, c.canal, c.resultado, c.situacao_fonte, c.consultado_em, c.versao_identificacao
        FROM multas_conferencias c
       WHERE c.multa_id = multas.id
         AND (?::text IS NULL OR c.tipo_frota_conferido = ?::text)
       ORDER BY c.consultado_em DESC, c.id DESC
       LIMIT 1
    ) uc ON true`, [frota, frota])
    .select(
      'multas.*',
      conexao.raw("to_char(multas.data_vencimento, 'YYYY-MM-DD') AS vencimento_civil"),
      conexao.raw(`${sqlInstanteIso('multas.data_infracao')} AS infracao_iso`),
      conexao.raw(
        `CASE
           WHEN multas.status_pagamento <> 'PENDENTE' THEN 'ENCERRADA'
           WHEN multas.data_vencimento IS NULL THEN 'SEM_VENCIMENTO'
           WHEN multas.data_vencimento < ${dia} THEN 'VENCIDA'
           WHEN multas.data_vencimento = ${dia} THEN 'VENCE_HOJE'
           WHEN multas.data_vencimento <= ${dia} + ?::int THEN 'PROXIMA'
           ELSE 'NO_PRAZO'
         END AS situacao_vencimento`,
        [valorDia, valorDia, valorDia, DIAS_VENCIMENTO_PROXIMO]
      ),
      conexao.raw(`CASE
           WHEN uc.id IS NULL THEN 'NAO_VERIFICADA'
           WHEN uc.versao_identificacao <> multas.versao_identificacao THEN 'IDENTIFICACAO_ALTERADA'
           WHEN uc.resultado = 'CORRESPONDENTE' AND uc.canal = 'INTEGRACAO' THEN 'CONFIRMADA_INTEGRACAO'
           WHEN uc.resultado = 'CORRESPONDENTE' THEN 'CONFERIDA_MANUALMENTE'
           WHEN uc.resultado = 'DIVERGENTE' THEN 'CONFERIDA_COM_DIVERGENCIA'
           ELSE 'INCONCLUSIVA'
         END AS situacao_verificacao`),
      conexao.raw(`CASE
           WHEN uc.id IS NULL THEN 'REGISTRO_INTERNO'
           WHEN uc.canal = 'INTEGRACAO' THEN 'INTEGRACAO'
           ELSE 'CONFERENCIA_MANUAL'
         END AS origem_verificacao`),
      'uc.id as uc_id',
      'uc.fonte as uc_fonte',
      'uc.canal as uc_canal',
      'uc.resultado as uc_resultado',
      'uc.situacao_fonte as uc_situacao_fonte',
      conexao.raw(`${sqlInstanteIso('uc.consultado_em')} AS uc_consultado_em`),
      'uc.versao_identificacao as uc_versao_identificacao'
    )
    .modify((q) => {
      if (!frota) return;
      const tipoMot = tipoMotoristaDaFrota(frota);
      q.whereIn('multas.veiculo_id', conexao('veiculos').select('id').where('tipo_frota', frota));
      q.select(conexao.raw(`multas.motorista_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM motoristas WHERE motoristas.id = multas.motorista_id AND tipo_motorista = ?
      ) AS somente_leitura`, [tipoMot]));
    });
}

function aplicarFiltros(q: Knex.QueryBuilder, filtros: FiltrosListagemMultas, escopo: EscopoFrotaMulta = false): void {
  const frota = frotaRestritaDe(escopo);
  const tipoMot = frota ? tipoMotoristaDaFrota(frota) : null;
  if (filtros.busca) {
    const termo = filtros.busca.toLocaleLowerCase('pt-BR');
    q.whereRaw(`(strpos(lower(coalesce(m.id_infracao, '')), ?) > 0
      OR strpos(lower(coalesce(m.orgao_autuador, '')), ?) > 0
      OR strpos(lower(coalesce(m.placa_veiculo, '')), ?) > 0
      OR strpos(lower(coalesce(m.descricao, '')), ?) > 0
      OR strpos(m.id::text, ?) > 0
      OR EXISTS (SELECT 1 FROM veiculos v WHERE v.id = m.veiculo_id AND strpos(lower(v.placa), ?) > 0)
      OR EXISTS (SELECT 1 FROM motoristas mot JOIN usuarios mu ON mu.id = mot.usuario_id WHERE mot.id = m.motorista_id
          AND (?::text IS NULL OR mot.tipo_motorista = ?::text) AND strpos(lower(mu.nome), ?) > 0))`,
      [termo, termo, termo, termo, termo, termo, tipoMot, tipoMot, termo]);
  }
  if (filtros.status_pagamento) q.where('m.status_pagamento', filtros.status_pagamento);
  if (filtros.situacao_vencimento) q.where('m.situacao_vencimento', filtros.situacao_vencimento);
  if (filtros.situacao_verificacao) q.where('m.situacao_verificacao', filtros.situacao_verificacao);
  if (filtros.origem_verificacao) q.where('m.origem_verificacao', filtros.origem_verificacao);
  // Limites inclusivos no dia civil: [de 00:00, ate+1 00:00) em America/Sao_Paulo.
  if (filtros.de) q.whereRaw('m.data_infracao >= (?::date::timestamp AT TIME ZONE ?)', [filtros.de, FUSO_MULTAS]);
  if (filtros.ate) q.whereRaw('m.data_infracao < ((?::date + 1)::timestamp AT TIME ZONE ?)', [filtros.ate, FUSO_MULTAS]);
}

// Expressões fixas (nunca texto do cliente): o valor de `ordenar` já foi validado contra a whitelist.
const EXPRESSAO_ORDENACAO: Record<Exclude<ColunaOrdenacaoMultas, 'condutor'>, string> = {
  codigo: 'm.id',
  infracao: 'm.data_infracao',
  veiculo: 'm.placa_veiculo',
  descricao: "lower(coalesce(m.id_infracao, m.descricao, ''))",
  valor: 'm.valor',
  pontos: 'm.pontos',
  status: "CASE m.status_pagamento WHEN 'PENDENTE' THEN 0 WHEN 'PAGO' THEN 1 WHEN 'CANCELADO' THEN 2 ELSE 3 END",
  verificacao: `CASE m.situacao_verificacao
      WHEN 'NAO_VERIFICADA' THEN 0 WHEN 'IDENTIFICACAO_ALTERADA' THEN 1 WHEN 'INCONCLUSIVA' THEN 2
      WHEN 'CONFERIDA_COM_DIVERGENCIA' THEN 3 WHEN 'CONFERIDA_MANUALMENTE' THEN 4 WHEN 'CONFIRMADA_INTEGRACAO' THEN 5
      ELSE 6 END`,
};

function aplicarOrdenacao(q: Knex.QueryBuilder, ordenar: OrdenacaoMultas = 'infracao_desc', escopo: EscopoFrotaMulta = false): void {
  if (ordenar === 'vencimento_asc') {
    q.orderByRaw('m.data_vencimento ASC NULLS LAST').orderBy('m.data_infracao', 'desc').orderBy('m.id', 'desc');
    return;
  }
  const separador = ordenar.lastIndexOf('_');
  const coluna = ordenar.slice(0, separador) as ColunaOrdenacaoMultas;
  const sentido = ordenar.slice(separador + 1) === 'asc' ? 'ASC' : 'DESC';
  if (coluna === 'condutor') {
    const frota = frotaRestritaDe(escopo);
    const tipoMot = frota ? tipoMotoristaDaFrota(frota) : null;
    // Nome do condutor no escopo da classe: condutores fora da frota autorizada são vínculo
    // restrito e não podem influenciar a ordem (entram como sem nome, no fim).
    q.orderByRaw(
      `(SELECT lower(mu.nome) FROM motoristas mot JOIN usuarios mu ON mu.id = mot.usuario_id
         WHERE mot.id = m.motorista_id AND (?::text IS NULL OR mot.tipo_motorista = ?::text)) ${sentido} NULLS LAST`,
      [tipoMot, tipoMot]
    );
  } else if (coluna === 'infracao' || coluna === 'codigo') {
    // Colunas obrigatórias: mesma forma da ordenação padrão de antes (data_infracao DESC, id DESC).
    q.orderBy(EXPRESSAO_ORDENACAO[coluna], sentido === 'ASC' ? 'asc' : 'desc');
  } else {
    q.orderByRaw(`${EXPRESSAO_ORDENACAO[coluna]} ${sentido} NULLS LAST`);
  }
  // Desempate estável: infração mais recente primeiro (na própria coluna de data/código, segue a direção pedida)
  if (coluna === 'infracao') q.orderBy('m.id', sentido === 'ASC' ? 'asc' : 'desc');
  else if (coluna !== 'codigo') q.orderBy('m.data_infracao', 'desc').orderBy('m.id', 'desc');
}

function normalizarAcompanhamento({
  origem_verificacao,
  situacao_verificacao,
  uc_id,
  uc_fonte,
  uc_canal,
  uc_resultado,
  uc_situacao_fonte,
  uc_consultado_em,
  uc_versao_identificacao,
  ...multa
}: LinhaAcompanhamento): Multa {
  const normalizada = normalizar(multa);
  return {
    ...normalizada,
    verificacao: {
      situacao: situacao_verificacao,
      origem: origem_verificacao,
      versao_identificacao: multa.versao_identificacao ?? 1,
      ultima_conferencia:
        uc_id == null
          ? null
          : {
              id: uc_id,
              fonte: uc_fonte!,
              canal: uc_canal!,
              resultado: uc_resultado!,
              situacao_fonte: uc_situacao_fonte,
              consultado_em: uc_consultado_em!,
              versao_identificacao: uc_versao_identificacao!,
            },
    },
  };
}

function consultaConferencias(conexao: Knex, multaId: number, escopo: EscopoFrotaMulta = false) {
  const frota = frotaRestritaDe(escopo);
  return conexao('multas_conferencias as c')
    .innerJoin('multas as m', 'm.id', 'c.multa_id')
    .innerJoin('usuarios as autor', 'autor.id', 'c.autor_id')
    .where('c.multa_id', multaId)
    .modify((q) => { if (frota) q.where('c.tipo_frota_conferido', frota); })
    .select(
      'c.id',
      'c.multa_id',
      'c.fonte',
      'c.canal',
      'c.resultado',
      'c.situacao_fonte',
      conexao.raw(`${sqlInstanteIso('c.consultado_em')} AS consultado_em`),
      conexao.raw(`${sqlInstanteIso('c.registrado_em')} AS registrado_em`),
      'c.referencia',
      'c.observacao',
      'c.orgao_autuador_conferido',
      'c.auto_conferido',
      'c.placa_conferida',
      'c.veiculo_conferido_id',
      'c.versao_identificacao',
      conexao.raw('c.versao_identificacao = m.versao_identificacao AS identificacao_vigente'),
      'c.autor_id',
      'autor.nome as autor_nome'
    );
}

function normalizarConferencia(linha: ConferenciaMulta): ConferenciaMulta {
  return { ...linha, identificacao_vigente: Boolean(linha.identificacao_vigente) };
}

export const multaModel = {
  async cadastrar(dados: NovaMulta, trx?: Knex.Transaction): Promise<Multa> {
    const conexao = trx || db;

    const [multa] = await conexao('multas')
      .insert(dadosParaPersistir(dados, conexao))
      .returning(colunasMulta(conexao));

    return normalizar(multa);
  },

  async buscarPorId(id: number, conexao: Knex = db): Promise<Multa | undefined> {
    const multa = await conexao('multas').where({ id }).first(colunasMulta(conexao));

    return multa ? normalizar(multa) : undefined;
  },

  async buscarParaAtualizar(id: number, trx: Knex.Transaction): Promise<Multa | undefined> {
    const multa = await trx('multas').where({ id }).forUpdate().first(colunasMulta(trx));
    return multa ? normalizar(multa) : undefined;
  },

  async buscarPossivelDuplicidadeFraca(
    params: { veiculo_id: number; dataCivil: string; valor: number; excluirId?: number; apenasAdministrativa?: EscopoFrotaMulta },
    conexao: Knex = db
  ): Promise<boolean> {
    const frota = frotaRestritaDe(params.apenasAdministrativa);
    const consulta = conexao('multas')
      .select('id')
      .where({ veiculo_id: params.veiculo_id, valor: params.valor })
      .whereRaw("data_infracao >= (?::date::timestamp AT TIME ZONE ?)", [params.dataCivil, FUSO_MULTAS])
      .whereRaw("data_infracao < ((?::date + 1)::timestamp AT TIME ZONE ?)", [params.dataCivil, FUSO_MULTAS]);
    if (params.excluirId !== undefined) {
      consulta.whereNot('id', params.excluirId);
    }
    if (frota) {
      consulta.where((q) => q.whereNull('motorista_id').orWhereIn(
        'motorista_id', conexao('motoristas').select('id').where('tipo_motorista', tipoMotoristaDaFrota(frota))
      ));
    }
    const encontrada = await consulta.first();
    return Boolean(encontrada);
  },

  async mesmoInstante(id: number, data: string, trx: Knex.Transaction): Promise<boolean> {
    const expressao = expressaoInstante(data, trx);
    return Boolean(await trx('multas').where({ id }).where('data_infracao', expressao).first('id'));
  },

  async atualizar(
    id: number,
    dados: Partial<NovaMulta> & { versao_vinculo?: number },
    trx?: Knex.Transaction
  ): Promise<Multa | undefined> {
    const conexao = trx || db;
    const [atualizada] = await conexao('multas')
      .where({ id })
      .update(dadosParaPersistir(dados, conexao))
      .returning(colunasMulta(conexao));

    return atualizada ? normalizar(atualizada) : undefined;
  },

  async excluir(id: number, trx?: Knex.Transaction): Promise<boolean> {
    const conexao = trx || db;
    const rows = await conexao('multas').where({ id }).delete();
    return rows > 0;
  },


  async listar(
    limite = LIMITE_MAXIMO_MULTAS,
    apenasAdministrativa: EscopoFrotaMulta = false,
    filtros: FiltrosListagemMultas = {},
    hoje?: string,
    conexao: Knex = db
  ): Promise<Multa[]> {
    const multas: LinhaAcompanhamento[] = await conexao
      .from(consultaAcompanhamento(conexao, apenasAdministrativa, hoje).as('m'))
      .select('m.*')
      .modify((q) => aplicarFiltros(q, filtros, apenasAdministrativa))
      .modify((q) => aplicarOrdenacao(q, filtros.ordenar, apenasAdministrativa))

      .modify((q) => { if (filtros.pagina && filtros.pagina > 1) q.offset((filtros.pagina - 1) * normalizarLimite(limite)); })
      .limit(normalizarLimite(limite));

    return multas.map((multa) =>
      normalizarAcompanhamento(multa.somente_leitura ? { ...multa, motorista_id: null } : multa)
    );
  },

  /** Contagens no escopo do perfil; `total_filtrado` usa os mesmos filtros da listagem. */
  async resumo(apenasAdministrativa: EscopoFrotaMulta = false, filtros: FiltrosListagemMultas = {}, hoje?: string, conexao: Knex = db): Promise<ResumoMultas> {
    return conexao.transaction(async (trx) => {
      const base = () => trx.from(consultaAcompanhamento(trx, apenasAdministrativa, hoje).as('m'));
      const [totais] = await base().select(
        trx.raw('count(*)::int AS total'),
        trx.raw("count(*) FILTER (WHERE m.status_pagamento = 'PENDENTE')::int AS pendentes"),
        trx.raw("COALESCE(sum(m.valor) FILTER (WHERE m.status_pagamento = 'PENDENTE'), 0)::text AS valor_pendente"),
        trx.raw("count(*) FILTER (WHERE m.motorista_id IS NULL AND m.status_pagamento <> 'CANCELADO')::int AS sem_condutor")
      );
      const [filtrado] = await base().modify((q) => aplicarFiltros(q, filtros, apenasAdministrativa)).select(trx.raw('count(*)::int AS total'));
      const agrupar = async <T extends string>(coluna: string, valores: readonly T[]): Promise<Record<T, number>> => {
        const linhas: { chave: T; total: number }[] = await base()
          .select(`m.${coluna} as chave`, trx.raw('count(*)::int AS total'))
          .groupBy(`m.${coluna}`);
        const contagem = Object.fromEntries(valores.map((v) => [v, 0])) as Record<T, number>;
        for (const linha of linhas) contagem[linha.chave] = linha.total;
        return contagem;
      };
      const {
        rows: [referencia],
      } = await trx.raw(`SELECT to_char(${hoje ? '?::date' : '(CURRENT_TIMESTAMP AT TIME ZONE ?)::date'}, 'YYYY-MM-DD') AS dia`, [
        hoje ?? FUSO_MULTAS,
      ]);
      return {
        data_referencia: referencia.dia,
        fuso: FUSO_MULTAS,
        dias_vencimento_proximo: DIAS_VENCIMENTO_PROXIMO,
        limite_listagem: LIMITE_MAXIMO_MULTAS,
        total: totais.total,
        total_filtrado: filtrado.total,
        pendentes: totais.pendentes,
        valor_pendente: Number(totais.valor_pendente),
        sem_condutor: totais.sem_condutor,
        por_situacao_vencimento: await agrupar('situacao_vencimento', SITUACOES_VENCIMENTO),
        por_situacao_verificacao: await agrupar('situacao_verificacao', SITUACOES_VERIFICACAO),
        por_origem_verificacao: await agrupar('origem_verificacao', ORIGENS_VERIFICACAO),
      };
    });
  },

  /** Situação consolidada da verificação de uma multa (mesma regra da listagem). */
  async buscarVerificacao(id: number, conexao: Knex = db, apenasAdministrativa: EscopoFrotaMulta = false): Promise<VerificacaoMulta | undefined> {
    const linha: LinhaAcompanhamento | undefined = await conexao
      .from(consultaAcompanhamento(conexao, apenasAdministrativa).as('m'))
      .select('m.*')
      .where('m.id', id)
      .first();
    return linha ? normalizarAcompanhamento(linha).verificacao : undefined;
  },

  /** Compara o instante informado com a infração e com o relógio do banco (fuso civil se sem offset). */
  async avaliarInstanteConsulta(
    id: number,
    consultadoEm: string,
    trx: Knex.Transaction
  ): Promise<{ no_futuro: boolean; anterior_infracao: boolean }> {
    const instante = temOffset(consultadoEm) ? '?::timestamptz' : '(?::timestamp AT TIME ZONE ?)';
    const valores = temOffset(consultadoEm) ? [consultadoEm] : [consultadoEm, FUSO_MULTAS];
    const linha = await trx('multas')
      .where({ id })
      .first(
        trx.raw(`${instante} > CURRENT_TIMESTAMP + interval '5 minutes' AS no_futuro`, valores),
        trx.raw(`CASE WHEN precisao_data_infracao = 'INSTANTE' THEN ${instante} < data_infracao ELSE (${instante} AT TIME ZONE 'America/Sao_Paulo')::date < (data_infracao AT TIME ZONE 'America/Sao_Paulo')::date END AS anterior_infracao`, [...valores, ...valores])
      );
    return { no_futuro: Boolean(linha?.no_futuro), anterior_infracao: Boolean(linha?.anterior_infracao) };
  },

  async buscarConferenciaPorChave(autorId: number, chave: string, trx: Knex.Transaction) {
    return trx('multas_conferencias').where({ autor_id: autorId, chave_idempotencia: chave })
      .first<{ id: number; multa_id: number; hash_requisicao: string }>('id', 'multa_id', 'hash_requisicao');
  },

  async buscarConferencia(id: number, multaId: number, trx: Knex.Transaction, apenasAdministrativa: EscopoFrotaMulta = false): Promise<ConferenciaMulta | undefined> {
    const [conferencia] = await consultaConferencias(trx, multaId, apenasAdministrativa).where('c.id', id);
    return conferencia ? normalizarConferencia(conferencia) : undefined;
  },

  async registrarConferencia(dados: NovaConferencia, trx: Knex.Transaction): Promise<ConferenciaMulta> {
    const [criada] = await trx('multas_conferencias')
      .insert({ ...dados, canal: 'MANUAL', consultado_em: expressaoInstante(dados.consultado_em, trx) })
      .returning('id');
    const [conferencia] = await consultaConferencias(trx, dados.multa_id).where('c.id', criada.id);
    return normalizarConferencia(conferencia);
  },

  async listarConferencias(multaId: number, conexao: Knex = db, cursor?: { antes_em: string; antes_id: number }, apenasAdministrativa: EscopoFrotaMulta = false): Promise<ConferenciaMulta[]> {
    const linhas = await consultaConferencias(conexao, multaId, apenasAdministrativa)
      .modify((q) => { if (cursor) q.whereRaw('(c.consultado_em, c.id) < (?::timestamptz, ?)', [cursor.antes_em, cursor.antes_id]); })
      .orderBy('c.consultado_em', 'desc')
      .orderBy('c.id', 'desc')
      .limit(LIMITE_MAXIMO_MULTAS);
    return linhas.map(normalizarConferencia);
  },

  async possuiConferencia(multaId: number, conexao: Knex = db): Promise<boolean> {
    const linha = await conexao('multas_conferencias').where({ multa_id: multaId }).first('id');
    return Boolean(linha);
  },

  /**
   * Grava o vínculo só se a versão ainda for a que o gestor viu. Sem linha afetada, outra decisão
   * foi gravada antes (corrida) e o chamador deve recusar com 409, sem sobrescrever.
   */
  async aplicarVinculo(
    id: number,
    motoristaId: number | null,
    versaoEsperada: number,
    trx: Knex.Transaction
  ): Promise<Multa | undefined> {
    const [atualizada] = await trx('multas')
      .where({ id, versao_vinculo: versaoEsperada })
      .update({ motorista_id: motoristaId, versao_vinculo: trx.raw('versao_vinculo + 1') })
      .returning(colunasMulta(trx));

    return atualizada ? normalizar(atualizada) : undefined;
  },

  async registrarHistoricoVinculo(dados: NovoHistoricoVinculo, trx: Knex.Transaction): Promise<void> {
    await trx('multas_vinculos_historico').insert({
      ...dados,
      instante_infracao: trx('multas').select('data_infracao').where({ id: dados.multa_id }),
    });
  },

  async listarHistoricoVinculo(multaId: number, conexao: Knex, escopo: EscopoFrotaMulta): Promise<HistoricoVinculo[]> {
    const frota = frotaRestritaDe(escopo);
    const tipoMot = frota ? tipoMotoristaDaFrota(frota) : null;
    return conexao('multas_vinculos_historico as h')
      .innerJoin('usuarios as autor', 'autor.id', 'h.autor_id')
      .leftJoin('motoristas as ma', 'ma.id', 'h.motorista_anterior_id')
      .leftJoin('usuarios as ua', 'ua.id', 'ma.usuario_id')
      .leftJoin('motoristas as mn', 'mn.id', 'h.motorista_novo_id')
      .leftJoin('usuarios as un', 'un.id', 'mn.usuario_id')
      .where('h.multa_id', multaId)
      .select(
        'h.id',
        'h.tipo_decisao',
        'h.origem_evidencia',
        'h.evidencia_id',
        'h.veiculo_id',
        conexao.raw(`${sqlInstanteIso('h.instante_infracao')} AS instante_infracao`),
        'h.precisao_data_infracao',
        conexao.raw(`CASE WHEN h.evidencia_inicio IS NULL THEN NULL ELSE ${sqlInstanteIso('h.evidencia_inicio')} END AS evidencia_inicio`),
        conexao.raw(`CASE WHEN h.evidencia_fim IS NULL THEN NULL ELSE ${sqlInstanteIso('h.evidencia_fim')} END AS evidencia_fim`),
        'h.motivo',
        'h.versao_anterior',
        'h.versao_nova',
        'h.decidido_em',
        tipoMot
          ? conexao.raw(`CASE WHEN ma.tipo_motorista = ? THEN h.motorista_anterior_id ELSE NULL END AS motorista_anterior_id`, [tipoMot])
          : 'h.motorista_anterior_id',
        tipoMot
          ? conexao.raw(`CASE WHEN ma.tipo_motorista = ? THEN ua.nome ELSE NULL END AS motorista_anterior_nome`, [tipoMot])
          : 'ua.nome as motorista_anterior_nome',
        tipoMot
          ? conexao.raw(`CASE WHEN mn.tipo_motorista = ? THEN h.motorista_novo_id ELSE NULL END AS motorista_novo_id`, [tipoMot])
          : 'h.motorista_novo_id',
        tipoMot
          ? conexao.raw(`CASE WHEN mn.tipo_motorista = ? THEN un.nome ELSE NULL END AS motorista_novo_nome`, [tipoMot])
          : 'un.nome as motorista_novo_nome',
        'h.autor_id',
        'autor.nome as autor_nome'
      )
      .orderBy('h.decidido_em', 'desc')
      .orderBy('h.id', 'desc')
      .limit(LIMITE_MAXIMO_MULTAS);
  },

  async possuiHistoricoVinculo(multaId: number, conexao: Knex = db): Promise<boolean> {
    const linha = await conexao('multas_vinculos_historico').where({ multa_id: multaId }).first('id');
    return Boolean(linha);
  },
};
