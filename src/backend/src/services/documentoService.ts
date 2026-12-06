import { hojeCivil } from '../constants/cnh';
import type { Knex } from 'knex';
import {
  documentoModel,
  type PaginaVencimentos,
  type StatusVencimento,
  type TipoFrota,
} from '../models/documentoModel';

export type { StatusVencimento };
export type DocumentoComAlerta = PaginaVencimentos['itens'][number];

export interface FiltrosVencimentos {
  situacao?: StatusVencimento | 'ALERTAS';
  pagina?: number;
  limite?: number;
}

export const documentoService = {
  async listarVencimentos(
    frotas: TipoFrota[],
    filtros: FiltrosVencimentos,
    conexao?: Knex,
    agora: Date = new Date()
  ): Promise<PaginaVencimentos> {
    // Dia civil em Brasília, o mesmo da lista de motoristas e das operações
    return documentoModel.listarVencimentos({
      hoje: hojeCivil(agora),
      ...filtros,
      frotas,
    }, conexao);
  },
};
