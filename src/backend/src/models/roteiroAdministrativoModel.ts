import type { Knex } from 'knex';
import { db } from '../config/database';

export type EstadoParadaAdministrativa = 'PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA';

export interface ParadaRoteiroAdministrativo {
  id: number;
  solicitacao_id: number;
  ordem: number;
  endereco: string;
  latitude: number | null;
  longitude: number | null;
  estado: EstadoParadaAdministrativa;
  decidido_em: Date | string | null;
  decidido_por: number | null;
  justificativa_decisao: string | null;
  criado_em: Date | string;
  atualizado_em: Date | string;
}

export interface VersaoRoteiroAdministrativo {
  id: number;
  solicitacao_id: number;
  versao: number;
  justificativa: string;
  autor_id: number;
  retornar_origem: boolean;
  snapshot_paradas: unknown[];
  criado_em: Date | string;
}

const COLUNAS_PARADA = [
  'id',
  'solicitacao_id',
  'ordem',
  'endereco',
  'latitude',
  'longitude',
  'estado',
  'decidido_em',
  'decidido_por',
  'justificativa_decisao',
  'criado_em',
  'atualizado_em',
] as const;

const COLUNAS_VERSAO = [
  'id',
  'solicitacao_id',
  'versao',
  'justificativa',
  'autor_id',
  'retornar_origem',
  'snapshot_paradas',
  'criado_em',
] as const;

export const roteiroAdministrativoModel = {
  async listarParadasPorSolicitacao(
    solicitacaoId: number,
    conexao: Knex = db
  ): Promise<ParadaRoteiroAdministrativo[]> {
    return conexao<ParadaRoteiroAdministrativo>('solicitacoes_viagem_paradas')
      .select(...COLUNAS_PARADA)
      .where({ solicitacao_id: solicitacaoId })
      .orderBy('ordem', 'asc');
  },

  async listarVersoesPorSolicitacao(
    solicitacaoId: number,
    conexao: Knex = db
  ): Promise<VersaoRoteiroAdministrativo[]> {
    return conexao<VersaoRoteiroAdministrativo>('solicitacoes_viagem_roteiro_versoes')
      .select(...COLUNAS_VERSAO)
      .where({ solicitacao_id: solicitacaoId })
      .orderBy('versao', 'desc');
  },
};
