import type { Knex } from 'knex';
import { db } from '../config/database';
import {
  escaparPadraoIlike,
  type ColunaOrdenacaoManutencao,
  type FiltroHistoricoManutencao,
  type Paginado,
  type ResumoManutencoes,
} from '../validators/historicoPaginadoSchema';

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
  veiculo_tipo_frota?: 'ADMINISTRATIVA' | 'SVO';
  fornecedor_nome?: string;
}

// O PostgreSQL devolve colunas do tipo decimal/numeric como string, convertemos para number
function normalizar<T extends { custo?: any }>(manutencao: T): T {
  return {
    ...manutencao,
    custo: manutencao.custo !== undefined && manutencao.custo !== null ? Number(manutencao.custo) : 0,
  };
}

function paginar<T, R = undefined>(
  dados: T[],
  total: number,
  pagina: number,
  limite: number,
  resumo?: R
): Paginado<T, R> {
  return {
    dados,
    paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) },
    ...(resumo !== undefined ? { resumo } : {}),
  };
}

function aplicarFiltrosManutencao(
  query: Knex.QueryBuilder,
  filtro: Pick<
    FiltroHistoricoManutencao,
    'veiculoId' | 'tiposFrota' | 'dataInicio' | 'dataFim' | 'busca' | 'tipoManutencao' | 'status'
  >
): void {
  // Restrições de escopo aplicadas antes de qualquer filtro de consulta.
  if (filtro.tiposFrota) {
    query.whereIn('veiculos.tipo_frota', filtro.tiposFrota);
  }
  if (filtro.veiculoId) {
    query.where('manutencoes.veiculo_id', filtro.veiculoId);
  }
  if (filtro.tipoManutencao) {
    query.where('manutencoes.tipo_manutencao', filtro.tipoManutencao);
  }
  if (filtro.status) {
    query.where('manutencoes.status', filtro.status);
  }
  if (filtro.dataInicio) {
    query.where('manutencoes.data_manutencao', '>=', filtro.dataInicio);
  }
  if (filtro.dataFim) {
    query.where('manutencoes.data_manutencao', '<=', filtro.dataFim);
  }
  if (filtro.busca) {
    const padrao = `%${escaparPadraoIlike(filtro.busca)}%`;
    const matchId = /^#?0*(\d+)$/.exec(filtro.busca);
    const idBuscado =
      matchId && Number(matchId[1]) > 0 && Number(matchId[1]) <= 2147483647
        ? Number(matchId[1])
        : null;

    query.where((qb) => {
      qb.whereRaw("veiculos.placa ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("veiculos.modelo ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("COALESCE(manutencoes.descricao, '') ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("COALESCE(fornecedores.nome, '') ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("CAST(manutencoes.id AS TEXT) ILIKE ? ESCAPE '\\'", [padrao]);
      if (idBuscado !== null) {
        qb.orWhere('manutencoes.id', idBuscado);
      }
    });
  }
}

// Expressão SQL de cada coluna ordenável. O status segue o fluxo (Agendada → Em andamento → Concluída),
// não a ordem alfabética. Nulos (sem descrição/custo) ficam sempre no fim.
const EXPRESSAO_ORDENACAO: Record<ColunaOrdenacaoManutencao, string> = {
  codigo: 'manutencoes.id',
  veiculo: 'veiculos.placa',
  tipo: 'manutencoes.tipo_manutencao',
  data: 'manutencoes.data_manutencao',
  descricao: 'manutencoes.descricao',
  custo: 'manutencoes.custo',
  status:
    "CASE manutencoes.status WHEN 'AGENDADA' THEN 0 WHEN 'EM_ANDAMENTO' THEN 1 WHEN 'CONCLUIDA' THEN 2 ELSE 3 END",
};

export const manutencaoModel = {
  // SCRUM-404: consulta consolidada, filtrada, agregada e paginada no servidor (com snapshot transacional opcional).
  async listarPaginado(
    filtro: FiltroHistoricoManutencao,
    trx?: Knex.Transaction
  ): Promise<Paginado<ManutencaoDetalhada, ResumoManutencoes>> {
    const conexao = trx || db;
    const { pagina, limite, busca } = filtro;

    const baseResumo = conexao('manutencoes').join(
      'veiculos',
      'manutencoes.veiculo_id',
      'veiculos.id'
    );
    if (busca) {
      baseResumo.leftJoin('fornecedores', 'manutencoes.fornecedor_id', 'fornecedores.id');
    }
    aplicarFiltrosManutencao(baseResumo, filtro);

    const [totais] = await baseResumo.select<{
      total_registros: number;
      custo_total: string;
      agendada: number;
      em_andamento: number;
      concluida: number;
      preventiva: number;
      corretiva: number;
    }[]>(
      conexao.raw('COUNT(*)::int AS total_registros'),
      conexao.raw(
        'ROUND(COALESCE(SUM(COALESCE(manutencoes.custo, 0)), 0)::numeric, 2)::text AS custo_total'
      ),
      conexao.raw("COUNT(*) FILTER (WHERE manutencoes.status = 'AGENDADA')::int AS agendada"),
      conexao.raw(
        "COUNT(*) FILTER (WHERE manutencoes.status = 'EM_ANDAMENTO')::int AS em_andamento"
      ),
      conexao.raw("COUNT(*) FILTER (WHERE manutencoes.status = 'CONCLUIDA')::int AS concluida"),
      conexao.raw(
        "COUNT(*) FILTER (WHERE manutencoes.tipo_manutencao = 'PREVENTIVA')::int AS preventiva"
      ),
      conexao.raw(
        "COUNT(*) FILTER (WHERE manutencoes.tipo_manutencao = 'CORRETIVA')::int AS corretiva"
      )
    );

    const total = Number(totais?.total_registros ?? 0);
    const custoTotal = Number(totais?.custo_total ?? 0);
    const resumo: ResumoManutencoes = {
      total_registros: total,
      custo_total: custoTotal,
      custo_medio: total > 0 ? Number((custoTotal / total).toFixed(2)) : 0,
      por_status: {
        agendada: Number(totais?.agendada ?? 0),
        em_andamento: Number(totais?.em_andamento ?? 0),
        concluida: Number(totais?.concluida ?? 0),
      },
      por_tipo: {
        preventiva: Number(totais?.preventiva ?? 0),
        corretiva: Number(totais?.corretiva ?? 0),
      },
    };

    const offset = (pagina - 1) * limite;
    if (total === 0 || offset >= total) {
      return paginar([], total, pagina, limite, resumo);
    }

    const queryPagina = conexao('manutencoes')
      .join('veiculos', 'manutencoes.veiculo_id', 'veiculos.id')
      .leftJoin('fornecedores', 'manutencoes.fornecedor_id', 'fornecedores.id');
    aplicarFiltrosManutencao(queryPagina, filtro);

    // Coluna e direção vêm de enum validado; a expressão sai do mapa, nunca da requisição
    const { coluna, direcao } = filtro.ordenacao ?? { coluna: 'data', direcao: 'desc' };
    const sentido = direcao === 'asc' ? 'ASC' : 'DESC';
    queryPagina.orderByRaw(`${EXPRESSAO_ORDENACAO[coluna]} ${sentido} NULLS LAST`);
    // Desempate estável: a mais recente primeiro
    if (coluna !== 'data' && coluna !== 'codigo') queryPagina.orderBy('manutencoes.data_manutencao', 'desc');
    if (coluna !== 'codigo') queryPagina.orderBy('manutencoes.id', 'desc');

    const registros = await queryPagina
      .select(
        'manutencoes.*',
        'veiculos.placa as veiculo_placa',
        'veiculos.modelo as veiculo_modelo',
        'veiculos.tipo_frota as veiculo_tipo_frota',
        'fornecedores.nome as fornecedor_nome'
      )
      .limit(limite)
      .offset(offset);

    return paginar(registros.map(normalizar), total, pagina, limite, resumo);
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
    limite = LIMITE_MAXIMO_MANUTENCOES,
    conexao: Knex = db,
  ): Promise<ManutencaoDetalhada[]> {
    const registros = await conexao('manutencoes')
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
