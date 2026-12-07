import type { Knex } from 'knex';

import {
  auditoriaModel,
  type Auditoria,
} from '../models/auditoriaModel';

export interface ListaAuditoriasPaginada {
  dados: Auditoria[];
  paginacao: {
    pagina: number;
    limite: number;
    total: number;
    totalPaginas: number;
  };
}

export const auditoriaService = {
  async listar(
    pagina: number,
    limite: number,
    conexao: Knex.Transaction
  ): Promise<ListaAuditoriasPaginada> {
    const { dados, total } = await auditoriaModel.listar(pagina, limite, conexao);

    return {
      dados,
      paginacao: {
        pagina,
        limite,
        total,
        totalPaginas: Math.ceil(total / limite),
      },
    };
  },
};
