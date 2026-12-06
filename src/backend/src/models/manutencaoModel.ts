import type { Knex } from 'knex';
import { db } from '../config/database';
import type { FiltroHistorico, Paginado } from '../validators/historicoPaginadoSchema';

export const LIMITE_MAXIMO_MANUTENCOES = 200;

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_MANUTENCOES;
  }
  return Math.min(limite, LIMITE_MAXIMO_MANUTENCOES);
}

export type TipoManutencao = 'PREVENTIVA' | 'CORRETIVA';
export type StatusManutencao = 'AGENDADA' | 'EM_ANDAMENTO' | 'CONCLUIDA';

export interface NovaManutencao {
  veiculo_id: number;
  fornecedor_id?: number | null;
  tipo_manutencao: TipoManutencao;
  data_manutencao: string;
  descricao?: string | null;
  custo?: number | null;
  status?: StatusManutencao;
}

export interface Manutencao extends NovaManutencao {
  id: number;
  status: StatusManutencao;
}

export interface ManutencaoDetalhada extends Manutencao {
  veiculo_placa?: string;
  veiculo_modelo?: string;
  fornecedor_nome?: string;
}

// O PostgreSQL devolve colunas do tipo decimal/numeric como string, convertemos para number
function normalizar<T extends { custo?: any }>(manutencao: T): T {
  return {
    ...manutencao,
    custo: manutencao.custo !== undefined && manutencao.custo !== null ? Number(manutencao.custo) : 0,
  };
}


function paginar<T>(dados: T[], total: number, pagina: number, limite: number): Paginado<T> {
  return { dados, paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) } };
}

export const manutencaoModel = {
  // SCRUM-404: todas as frotas do escopo numa consulta só, sem o teto de 200 por veículo
  async listarPaginado({ pagina, limite, veiculoId, tiposFrota }: FiltroHistorico): Promise<Paginado<ManutencaoDetalhada>> {
    const base = db('manutencoes').join('veiculos', 'manutencoes.veiculo_id', 'veiculos.id');
    if (veiculoId) base.where('manutencoes.veiculo_id', veiculoId);
    if (tiposFrota) base.whereIn('veiculos.tipo_frota', tiposFrota);
    const [{ total }] = await base.clone().count<{ total: string }[]>({ total: '*' });
    const registros = await base.clone()
      .leftJoin('fornecedores', 'manutencoes.fornecedor_id', 'fornecedores.id')
      .select('manutencoes.*', 'veiculos.placa as veiculo_placa', 'veiculos.modelo as veiculo_modelo', 'fornecedores.nome as fornecedor_nome')
      .orderBy('manutencoes.data_manutencao', 'desc').orderBy('manutencoes.id', 'desc')
      .limit(limite).offset((pagina - 1) * limite);
    return paginar(registros.map(normalizar), Number(total), pagina, limite);
  },

  async cadastrar(
    dados: NovaManutencao,
    trx?: Knex.Transaction
  ): Promise<Manutencao> {
    const conexao = trx || db;

    const [manutencao] = await conexao('manutencoes')
      .insert(dados)
      .returning('*');

    return normalizar(manutencao);
  },

  async listarPorVeiculo(
    veiculoId: number,
    limite = LIMITE_MAXIMO_MANUTENCOES
  ): Promise<ManutencaoDetalhada[]> {
    const registros = await db('manutencoes')
      .leftJoin('fornecedores', 'manutencoes.fornecedor_id', 'fornecedores.id')
      .leftJoin('veiculos', 'manutencoes.veiculo_id', 'veiculos.id')
      .where('manutencoes.veiculo_id', veiculoId)
      .select(
        'manutencoes.*',
        'veiculos.placa as veiculo_placa',
        'veiculos.modelo as veiculo_modelo',
        'fornecedores.nome as fornecedor_nome'
      )
      .orderBy('manutencoes.data_manutencao', 'desc')
      .orderBy('manutencoes.id', 'desc')
      .limit(normalizarLimite(limite));

    return registros.map(normalizar);
  },

  async buscarPorId(
    id: number,
    trx?: Knex.Transaction
  ): Promise<ManutencaoDetalhada | undefined> {
    const conexao = trx || db;
    const registro = await conexao('manutencoes')
      .leftJoin('fornecedores', 'manutencoes.fornecedor_id', 'fornecedores.id')
      .leftJoin('veiculos', 'manutencoes.veiculo_id', 'veiculos.id')
      .where('manutencoes.id', id)
      .select(
        'manutencoes.*',
        'veiculos.placa as veiculo_placa',
        'veiculos.modelo as veiculo_modelo',
        'fornecedores.nome as fornecedor_nome'
      )
      .first();

    if (!registro) return undefined;

    return normalizar(registro);
  },

  async buscarParaAtualizar(id: number, trx: Knex.Transaction) {
    return trx<Manutencao>('manutencoes').where({ id }).forUpdate().first('veiculo_id', 'status');
  },

  async atualizar(
    id: number,
    dados: Partial<NovaManutencao>,
    trx?: Knex.Transaction
  ): Promise<Manutencao | undefined> {
    const conexao = trx || db;
    const [atualizado] = await conexao('manutencoes')
      .where({ id })
      .update(dados)
      .returning('*');

    if (!atualizado) return undefined;
    return normalizar(atualizado);
  },

  async atualizarStatus(
    id: number,
    status: StatusManutencao,
    trx?: Knex.Transaction
  ): Promise<Manutencao | undefined> {
    const conexao = trx || db;
    const [atualizado] = await conexao('manutencoes')
      .where({ id })
      .update({ status })
      .returning('*');

    if (!atualizado) return undefined;

    return normalizar(atualizado);
  },

  async excluir(id: number, trx?: Knex.Transaction): Promise<boolean> {
    const conexao = trx || db;
    const rows = await conexao('manutencoes').where({ id }).delete();
    return rows > 0;
  },

  async temManutencaoEmAndamento(
    veiculoId: number,
    excluirId?: number,
    trx?: Knex.Transaction
  ): Promise<boolean> {
    return this.temManutencaoAtiva(veiculoId, excluirId, trx);
  },

  async temManutencaoAtiva(
    veiculoId: number,
    excluirId?: number,
    trx?: Knex.Transaction
  ): Promise<boolean> {
    const conexao = trx || db;
    const query = conexao('manutencoes')
      .where({ veiculo_id: veiculoId, status: 'EM_ANDAMENTO' });

    if (excluirId) {
      query.whereNot({ id: excluirId });
    }

    const registro = await query.first();
    return !!registro;
  },
};
