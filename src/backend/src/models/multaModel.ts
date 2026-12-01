import type { OrigemEvidenciaDecisao } from '../services/sugestaoMotoristaMulta';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { FUSO_MULTAS, sqlInstanteIso, temOffset } from '../utils/dataMulta';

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
  placa_veiculo_origem?: OrigemPlacaMulta | null;
  aviso_duplicidade?: boolean;
  somente_leitura?: boolean;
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
    params: { veiculo_id: number; dataCivil: string; valor: number; excluirId?: number; apenasAdministrativa?: boolean },
    conexao: Knex = db
  ): Promise<boolean> {
    const consulta = conexao('multas')
      .select('id')
      .where({ veiculo_id: params.veiculo_id, valor: params.valor })
      .whereRaw("data_infracao >= (?::date::timestamp AT TIME ZONE ?)", [params.dataCivil, FUSO_MULTAS])
      .whereRaw("data_infracao < ((?::date + 1)::timestamp AT TIME ZONE ?)", [params.dataCivil, FUSO_MULTAS]);
    if (params.excluirId !== undefined) {
      consulta.whereNot('id', params.excluirId);
    }
    if (params.apenasAdministrativa) {
      consulta.where((q) => q.whereNull('motorista_id').orWhereIn(
        'motorista_id', conexao('motoristas').select('id').where('tipo_motorista', 'FROTA')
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

  async listar(limite = LIMITE_MAXIMO_MULTAS, apenasAdministrativa = false, conexao: Knex = db): Promise<Multa[]> {
    const multas: Multa[] = await conexao('multas')
      .select(colunasMulta(conexao))
      .modify((q) => {
        if (!apenasAdministrativa) return;
        q.whereIn('veiculo_id', conexao('veiculos').select('id').where('tipo_frota', 'ADMINISTRATIVA'));
        q.select(conexao.raw(`motorista_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM motoristas WHERE motoristas.id = multas.motorista_id AND tipo_motorista = 'FROTA'
        ) AS somente_leitura`));
      })
      .orderBy('data_infracao', 'desc')
      .orderBy('id', 'desc')
      .limit(normalizarLimite(limite));

    return multas.map((multa) => normalizar(multa.somente_leitura ? { ...multa, motorista_id: null } : multa));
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

  async listarHistoricoVinculo(multaId: number, conexao: Knex, apenasAdministrativa: boolean): Promise<HistoricoVinculo[]> {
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
        apenasAdministrativa
          ? conexao.raw("CASE WHEN ma.tipo_motorista = 'FROTA' THEN h.motorista_anterior_id ELSE NULL END AS motorista_anterior_id")
          : 'h.motorista_anterior_id',
        apenasAdministrativa
          ? conexao.raw("CASE WHEN ma.tipo_motorista = 'FROTA' THEN ua.nome ELSE NULL END AS motorista_anterior_nome")
          : 'ua.nome as motorista_anterior_nome',
        apenasAdministrativa
          ? conexao.raw("CASE WHEN mn.tipo_motorista = 'FROTA' THEN h.motorista_novo_id ELSE NULL END AS motorista_novo_id")
          : 'h.motorista_novo_id',
        apenasAdministrativa
          ? conexao.raw("CASE WHEN mn.tipo_motorista = 'FROTA' THEN un.nome ELSE NULL END AS motorista_novo_nome")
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
