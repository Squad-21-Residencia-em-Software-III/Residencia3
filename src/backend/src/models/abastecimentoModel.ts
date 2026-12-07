
import type { Knex } from 'knex';
import { db } from '../config/database';
import {
  escaparPadraoIlike,
  type EficienciaVeiculoResumo,
  type FiltroHistorico,
  type Paginado,
  type ResumoAbastecimentos,
} from '../validators/historicoPaginadoSchema';

export const LIMITE_MAXIMO_ABASTECIMENTOS = 200;

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_ABASTECIMENTOS;
  }
  return Math.min(limite, LIMITE_MAXIMO_ABASTECIMENTOS);
}

export interface NovoAbastecimento {
  veiculo_id: number;
  motorista_id: number;
  fornecedor_id?: number | null;
  data_abastecimento: string;
  quilometragem: number;
  litros: number;
  valor_total: number;
  posto_combustivel?: string;
}

export interface Abastecimento extends NovoAbastecimento {
  id: number;
}

export interface AbastecimentoComPreco extends Abastecimento {
  preco_por_litro: number;
  veiculo_placa?: string;
  veiculo_modelo?: string;
  veiculo_tipo_frota?: 'ADMINISTRATIVA' | 'SVO';
  motorista_nome?: string | null;
}

function calcularPrecoPorLitro(
  abastecimento: Abastecimento & {
    veiculo_placa?: string;
    veiculo_modelo?: string;
    veiculo_tipo_frota?: 'ADMINISTRATIVA' | 'SVO';
    motorista_nome?: string | null;
  }
): AbastecimentoComPreco {
  const litros = Number(abastecimento.litros);
  const valorTotal = Number(abastecimento.valor_total);

  return {
    ...abastecimento,
    preco_por_litro: litros > 0 ? Number((valorTotal / litros).toFixed(3)) : 0,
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

function aplicarFiltrosAbastecimento(
  query: Knex.QueryBuilder,
  filtro: Pick<FiltroHistorico, 'veiculoId' | 'tiposFrota' | 'dataInicio' | 'dataFim' | 'busca'>
): void {
  // Restrições de escopo aplicadas antes de qualquer filtro de consulta.
  if (filtro.tiposFrota) {
    query.whereIn('v.tipo_frota', filtro.tiposFrota);
  }
  if (filtro.veiculoId) {
    query.where('a.veiculo_id', filtro.veiculoId);
  }
  if (filtro.dataInicio) {
    query.where('a.data_abastecimento', '>=', filtro.dataInicio);
  }
  if (filtro.dataFim) {
    query.where('a.data_abastecimento', '<=', filtro.dataFim);
  }
  if (filtro.busca) {
    const padrao = `%${escaparPadraoIlike(filtro.busca)}%`;
    const matchCodigo = /^(?:abs-?)?0*(\d+)$/i.exec(filtro.busca);
    const idBuscado =
      matchCodigo && Number(matchCodigo[1]) > 0 && Number(matchCodigo[1]) <= 2147483647
        ? Number(matchCodigo[1])
        : null;

    query.where((qb) => {
      qb.whereRaw("v.placa ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("v.modelo ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("COALESCE(u.nome, '') ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("COALESCE(a.posto_combustivel, '') ILIKE ? ESCAPE '\\'", [padrao])
        .orWhereRaw("CAST(a.id AS TEXT) ILIKE ? ESCAPE '\\'", [padrao]);
      if (idBuscado !== null) {
        qb.orWhere('a.id', idBuscado);
      }
    });
  }
}

export const abastecimentoModel = {
  // SCRUM-404: consulta consolidada, filtrada, agregada e paginada no servidor (com snapshot transacional opcional).
  async listarPaginado(
    filtro: FiltroHistorico,
    trx?: Knex.Transaction
  ): Promise<Paginado<AbastecimentoComPreco, ResumoAbastecimentos>> {
    const conexao = trx || db;
    const { pagina, limite, busca } = filtro;
    const usaBusca = Boolean(busca);

    const baseResumo = conexao('abastecimentos as a').join('veiculos as v', 'v.id', 'a.veiculo_id');
    if (usaBusca) {
      baseResumo
        .leftJoin('motoristas as m', 'm.id', 'a.motorista_id')
        .leftJoin('usuarios as u', 'u.id', 'm.usuario_id');
    }
    aplicarFiltrosAbastecimento(baseResumo, filtro);

    const [totais] = await baseResumo.select<{
      total_registros: number;
      gasto_total: string;
      volume_total_litros: string;
      gasto_adm: string;
      gasto_svo: string;
    }[]>(
      conexao.raw('COUNT(*)::int AS total_registros'),
      conexao.raw('ROUND(COALESCE(SUM(a.valor_total), 0)::numeric, 2)::text AS gasto_total'),
      conexao.raw('ROUND(COALESCE(SUM(a.litros), 0)::numeric, 2)::text AS volume_total_litros'),
      conexao.raw(
        "ROUND(COALESCE(SUM(CASE WHEN v.tipo_frota = 'ADMINISTRATIVA' THEN a.valor_total ELSE 0 END), 0)::numeric, 2)::text AS gasto_adm"
      ),
      conexao.raw(
        "ROUND(COALESCE(SUM(CASE WHEN v.tipo_frota = 'SVO' THEN a.valor_total ELSE 0 END), 0)::numeric, 2)::text AS gasto_svo"
      )
    );

    const total = Number(totais?.total_registros ?? 0);
    const gastoTotal = Number(totais?.gasto_total ?? 0);
    const volumeTotal = Number(totais?.volume_total_litros ?? 0);
    const gastoAdm = Number(totais?.gasto_adm ?? 0);
    const gastoSvo = Number(totais?.gasto_svo ?? 0);
    const custoMedioLitro = volumeTotal > 0 ? Number((gastoTotal / volumeTotal).toFixed(3)) : null;

    let mediaConsumoKml: number | null = null;
    let veiculosComConsumo = 0;
    let eficienciaPorVeiculo: EficienciaVeiculoResumo[] = [];

    if (total >= 2) {
      const eficienciaRows = await conexao
        .with('pares', (qb) => {
          const q = qb
            .from('abastecimentos as a')
            .join('veiculos as v', 'v.id', 'a.veiculo_id');
          if (usaBusca) {
            q.leftJoin('motoristas as m', 'm.id', 'a.motorista_id')
              .leftJoin('usuarios as u', 'u.id', 'm.usuario_id');
          }
          aplicarFiltrosAbastecimento(q, filtro);
          q.select(
            'a.veiculo_id',
            'v.placa',
            'a.litros',
            conexao.raw(
              'a.quilometragem - LAG(a.quilometragem) OVER (PARTITION BY a.veiculo_id ORDER BY a.quilometragem ASC, a.id ASC) AS delta_km'
            )
          );
        })
        .with('por_veiculo', (qb) => {
          qb.from('pares')
            .where('delta_km', '>', 0)
            .andWhere('litros', '>', 0)
            .groupBy('veiculo_id')
            .havingRaw('SUM(litros) > 0 AND SUM(delta_km) > 0')
            .select(
              'veiculo_id',
              conexao.raw('MAX(placa) AS placa'),
              conexao.raw('ROUND((SUM(delta_km)::numeric / SUM(litros)::numeric), 1) AS consumo_kml')
            );
        })
        .from('por_veiculo')
        .select<{
          veiculo_id: number;
          placa: string;
          consumo_kml: string;
          veiculos_com_consumo: number;
          media_consumo_kml: string | null;
        }[]>(
          'veiculo_id',
          'placa',
          conexao.raw('consumo_kml::text AS consumo_kml'),
          conexao.raw('COUNT(*) OVER ()::int AS veiculos_com_consumo'),
          conexao.raw('ROUND(AVG(consumo_kml) OVER (), 1)::text AS media_consumo_kml')
        )
        .orderBy('veiculo_id', 'asc')
        .limit(6);

      if (eficienciaRows.length > 0) {
        veiculosComConsumo = Number(eficienciaRows[0].veiculos_com_consumo ?? 0);
        mediaConsumoKml =
          eficienciaRows[0].media_consumo_kml !== null
            ? Number(eficienciaRows[0].media_consumo_kml)
            : null;
        eficienciaPorVeiculo = eficienciaRows.map((row) => ({
          veiculo_id: Number(row.veiculo_id),
          placa: row.placa,
          consumo_kml: Number(row.consumo_kml),
        }));
      }
    }

    const resumo: ResumoAbastecimentos = {
      total_registros: total,
      gasto_total: gastoTotal,
      volume_total_litros: volumeTotal,
      custo_medio_litro: custoMedioLitro,
      media_consumo_kml: mediaConsumoKml,
      veiculos_com_consumo: veiculosComConsumo,
      eficiencia_por_veiculo: eficienciaPorVeiculo,
      distribuicao_por_frota: {
        administrativa: {
          gasto: gastoAdm,
          percentual: gastoTotal > 0 ? Math.round((gastoAdm / gastoTotal) * 100) : 0,
        },
        svo: {
          gasto: gastoSvo,
          percentual: gastoTotal > 0 ? Math.round((gastoSvo / gastoTotal) * 100) : 0,
        },
      },
    };

    const offset = (pagina - 1) * limite;
    if (total === 0 || offset >= total) {
      return paginar([], total, pagina, limite, resumo);
    }

    const queryPagina = conexao('abastecimentos as a')
      .join('veiculos as v', 'v.id', 'a.veiculo_id')
      .leftJoin('motoristas as m', 'm.id', 'a.motorista_id')
      .leftJoin('usuarios as u', 'u.id', 'm.usuario_id');
    aplicarFiltrosAbastecimento(queryPagina, filtro);

    const linhas = await queryPagina
      .select(
        'a.*',
        'v.placa as veiculo_placa',
        'v.modelo as veiculo_modelo',
        'v.tipo_frota as veiculo_tipo_frota',
        'u.nome as motorista_nome'
      )
      .orderBy('a.data_abastecimento', 'desc')
      .orderBy('a.id', 'desc')
      .limit(limite)
      .offset(offset);

    return paginar(linhas.map(calcularPrecoPorLitro), total, pagina, limite, resumo);
  },

  async cadastrar(
    dados: NovoAbastecimento,
    trx?: Knex.Transaction
  ): Promise<AbastecimentoComPreco> {
    const conexao = trx || db;

    const [abastecimento] = await conexao('abastecimentos')
      .insert(dados)
      .returning('*');

    return calcularPrecoPorLitro(abastecimento);
  },

  async listarPorVeiculo(
    veiculoId: number,
    limite = LIMITE_MAXIMO_ABASTECIMENTOS,
    conexao: Knex = db,
  ): Promise<AbastecimentoComPreco[]> {
    const abastecimentos: Abastecimento[] = await conexao('abastecimentos')
      .where({ veiculo_id: veiculoId })
      .orderBy('data_abastecimento', 'desc')
      .orderBy('id', 'desc')
      .limit(normalizarLimite(limite));

    return abastecimentos.map(calcularPrecoPorLitro);
  },
};
  