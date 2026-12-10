import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';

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
  origem: string;
  origem_lat: number | null;
  origem_lng: number | null;
  destino: string;
  destino_lat: number | null;
  destino_lng: number | null;
  distancia_estimada_metros: number | null;
  duracao_estimada_segundos: number | null;
  metodo_calculo_distancia: 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL' | null;
  geometria_roteiro: string | null;
  viagem_frota_id: number | null;
  snapshot_paradas: ParadaRoteiroAdministrativo[];
  criado_em: Date | string;
}

export type PlanejamentoAdministrativo = Omit<VersaoRoteiroAdministrativo,
  'id' | 'solicitacao_id' | 'versao' | 'criado_em' | 'snapshot_paradas'
> & {
  paradas: Array<Pick<ParadaRoteiroAdministrativo, 'ordem' | 'endereco' | 'latitude' | 'longitude'> & { id?: number }>;
};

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
  'origem',
  'origem_lat',
  'origem_lng',
  'destino',
  'destino_lat',
  'destino_lng',
  'distancia_estimada_metros',
  'duracao_estimada_segundos',
  'metodo_calculo_distancia',
  'geometria_roteiro',
  'viagem_frota_id',
  'snapshot_paradas',
  'criado_em',
] as const;

export const roteiroAdministrativoModel = {
  // O chamador autoriza o usuário e fornece o cálculo da mesma sequência de pontos.
  async salvarVersao(
    solicitacaoId: number,
    versaoEsperada: number,
    { paradas, ...versao }: PlanejamentoAdministrativo,
    conexao: Knex = db,
  ): Promise<VersaoRoteiroAdministrativo> {
    return conexao.transaction(async (trx) => {
      const solicitacao = await trx('solicitacoes_viagem')
        .where({ id: solicitacaoId })
        .forUpdate()
        .first<{ versao_roteiro: number | null }>('versao_roteiro');
      if (!solicitacao) throw new AppError('Solicitação de viagem não encontrada', 404);

      const atual = solicitacao.versao_roteiro ?? 0;
      if (versaoEsperada !== atual) throw new AppError('Versão do roteiro administrativo em conflito', 409);

      if (paradas.length > 8 || new Set(paradas.map(({ ordem }) => ordem)).size !== paradas.length) {
        throw new AppError('Informe até oito paradas com posições distintas', 400);
      }

      await trx.raw('SET CONSTRAINTS uq_solicitacoes_viagem_paradas_ordem, trg_conferir_paradas_roteiro_adm DEFERRED');
      const paradasDb = trx('solicitacoes_viagem_paradas').where({ solicitacao_id: solicitacaoId });
      const vigentes = await paradasDb.clone().whereNotNull('ordem').forUpdate().select<ParadaRoteiroAdministrativo[]>();
      const vigentesPorId = new Map(vigentes.map((parada) => [parada.id, parada]));
      const ids = paradas.flatMap(({ id }) => id === undefined ? [] : [id]);
      if (new Set(ids).size !== ids.length || ids.some((id) => !vigentesPorId.has(id))) {
        throw new AppError('Identificador de parada inválido para este roteiro', 400);
      }

      for (const vigente of vigentes) {
        if (ids.includes(vigente.id)) continue;
        if (vigente.estado !== 'PENDENTE') throw new AppError('Preserve as paradas já decididas', 409);
        await paradasDb.clone().where({ id: vigente.id }).update({ ordem: null });
      }
      for (const { id, ordem, endereco, latitude, longitude } of paradas) {
        const dados = { ordem, endereco, latitude, longitude };
        if (id === undefined) {
          await trx('solicitacoes_viagem_paradas').insert({ ...dados, solicitacao_id: solicitacaoId });
          continue;
        }
        const vigente = vigentesPorId.get(id)!;
        const alterada = vigente.ordem !== ordem || vigente.endereco !== endereco
          || vigente.latitude !== latitude || vigente.longitude !== longitude;
        if (!alterada) continue;
        if (vigente.estado !== 'PENDENTE') throw new AppError('Preserve as paradas já decididas', 409);
        await paradasDb.clone().where({ id }).update(dados);
      }

      const [publicada] = await trx('solicitacoes_viagem_roteiro_versoes')
        .insert({ ...versao, solicitacao_id: solicitacaoId, versao: atual + 1 })
        .returning<VersaoRoteiroAdministrativo[]>([...COLUNAS_VERSAO]);
      return publicada!;
    });
  },

  async listarParadasPorSolicitacao(
    solicitacaoId: number,
    conexao: Knex = db
  ): Promise<ParadaRoteiroAdministrativo[]> {
    return conexao<ParadaRoteiroAdministrativo>('solicitacoes_viagem_paradas')
      .select(...COLUNAS_PARADA)
      .where({ solicitacao_id: solicitacaoId })
      .whereNotNull('ordem')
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
