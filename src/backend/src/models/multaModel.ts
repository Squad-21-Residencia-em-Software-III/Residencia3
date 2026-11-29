import type { Knex } from 'knex';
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
}

export interface Multa extends NovaMulta {
  id: number;
  status_pagamento: StatusPagamentoMulta;
  aviso_duplicidade?: boolean;
}

function normalizar(multa: Multa): Multa {
  return {
    ...multa,
    valor: Number(multa.valor),
  };
}

export const multaModel = {
  async cadastrar(dados: NovaMulta, trx?: Knex.Transaction): Promise<Multa> {
    const conexao = trx || db;

    const [multa] = await conexao('multas')
      .insert(dados)
      .returning('*');

    return normalizar(multa);
  },

  async buscarPorId(id: number, conexao: Knex = db): Promise<Multa | undefined> {
    const multa = await conexao('multas').where({ id }).first();

    return multa ? normalizar(multa) : undefined;
  },

  async buscarParaAtualizar(id: number, trx: Knex.Transaction): Promise<Multa | undefined> {
    const multa = await trx('multas').where({ id }).forUpdate().first();
    return multa ? normalizar(multa) : undefined;
  },

  async buscarPossivelDuplicidadeFraca(
    params: { veiculo_id: number; data_infracao: string; valor: number; excluirId?: number },
    conexao: Knex = db
  ): Promise<boolean> {
    const dataCivil = params.data_infracao.trim().slice(0, 10);
    const consulta = conexao('multas')
      .select('id')
      .where({ veiculo_id: params.veiculo_id, valor: params.valor })
      .whereRaw("to_char(data_infracao AT TIME ZONE 'UTC', 'YYYY-MM-DD') = ?", [dataCivil]);
    if (params.excluirId !== undefined) {
      consulta.whereNot('id', params.excluirId);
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
      .update(dados)
      .returning('*');

    return atualizada ? normalizar(atualizada) : undefined;
  },

  async excluir(id: number, trx?: Knex.Transaction): Promise<boolean> {
    const conexao = trx || db;
    const rows = await conexao('multas').where({ id }).delete();
    return rows > 0;
  },

  async listar(limite = LIMITE_MAXIMO_MULTAS, apenasAdministrativa = false): Promise<Multa[]> {
    const multas: Multa[] = await db('multas')
      .select('*')
      .modify((q) => {
        if (apenasAdministrativa) q.whereIn('veiculo_id', db('veiculos').select('id').where('tipo_frota', 'ADMINISTRATIVA'));
      })
      .orderBy('data_infracao', 'desc')
      .orderBy('id', 'desc')
      .limit(normalizarLimite(limite));

    return multas.map(normalizar);
  },
};
