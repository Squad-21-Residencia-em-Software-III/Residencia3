import type { Knex } from 'knex';
import { FUSO_MULTAS, temOffset } from '../utils/dataMulta';
import { db } from '../config/database';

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
  placa_veiculo_origem?: OrigemPlacaMulta | null;
  aviso_duplicidade?: boolean;
  somente_leitura?: boolean;
}

function dadosParaPersistir(dados: Partial<NovaMulta>, conexao: Knex) {
  const data = dados.data_infracao;
  if (!data || temOffset(data)) return dados;
  return { ...dados, data_infracao: conexao.raw('?::timestamp AT TIME ZONE ?', [data, FUSO_MULTAS]) };
}

function colunasMulta(conexao: Knex) {
  return ['*', conexao.raw("to_char(data_vencimento, 'YYYY-MM-DD') AS vencimento_civil")];
}

function normalizar({ vencimento_civil, ...multa }: Multa & { vencimento_civil?: string | null }): Multa {
  return {
    ...multa,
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

  async atualizar(
    id: number,
    dados: Partial<NovaMulta>,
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

  async listar(limite = LIMITE_MAXIMO_MULTAS, apenasAdministrativa = false): Promise<Multa[]> {
    const multas: Multa[] = await db('multas')
      .select(colunasMulta(db))
      .modify((q) => {
        if (!apenasAdministrativa) return;
        q.whereIn('veiculo_id', db('veiculos').select('id').where('tipo_frota', 'ADMINISTRATIVA'));
        q.select(db.raw(`motorista_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM motoristas WHERE motoristas.id = multas.motorista_id AND tipo_motorista = 'FROTA'
        ) AS somente_leitura`));
      })
      .orderBy('data_infracao', 'desc')
      .orderBy('id', 'desc')
      .limit(normalizarLimite(limite));

    return multas.map((multa) => normalizar(multa.somente_leitura ? { ...multa, motorista_id: null } : multa));
  },
};
