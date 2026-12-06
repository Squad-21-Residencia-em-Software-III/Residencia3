
import type { Knex } from 'knex';
import { db } from '../config/database';
import type { FiltroHistorico, Paginado } from '../validators/historicoPaginadoSchema';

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
}

function calcularPrecoPorLitro(
  abastecimento: Abastecimento
): AbastecimentoComPreco {
  const litros = Number(abastecimento.litros);
  const valorTotal = Number(abastecimento.valor_total);

  return {
    ...abastecimento,
    preco_por_litro: Number(
      (valorTotal / litros).toFixed(3)
    ),
  };
}


function paginar<T>(dados: T[], total: number, pagina: number, limite: number): Paginado<T> {
  return { dados, paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) } };
}

export const abastecimentoModel = {
  // SCRUM-404: todas as frotas do escopo numa consulta só, sem o teto de 200 por veículo
  async listarPaginado({ pagina, limite, veiculoId, tiposFrota }: FiltroHistorico): Promise<Paginado<AbastecimentoComPreco>> {
    const base = db('abastecimentos as a').join('veiculos as v', 'v.id', 'a.veiculo_id');
    if (veiculoId) base.where('a.veiculo_id', veiculoId);
    if (tiposFrota) base.whereIn('v.tipo_frota', tiposFrota);
    const [{ total }] = await base.clone().count<{ total: string }[]>({ total: '*' });
    const linhas: Abastecimento[] = await base.clone().select('a.*')
      .orderBy('a.data_abastecimento', 'desc').orderBy('a.id', 'desc')
      .limit(limite).offset((pagina - 1) * limite);
    return paginar(linhas.map(calcularPrecoPorLitro), Number(total), pagina, limite);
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
    limite = LIMITE_MAXIMO_ABASTECIMENTOS
  ): Promise<AbastecimentoComPreco[]> {
    const abastecimentos: Abastecimento[] = await db('abastecimentos')
      .where({ veiculo_id: veiculoId })
      .orderBy('data_abastecimento', 'desc')
      .orderBy('id', 'desc')
      .limit(normalizarLimite(limite));

    return abastecimentos.map(calcularPrecoPorLitro);
  },
};
  