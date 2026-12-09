import type { Knex } from 'knex';
import { db } from '../config/database';
import { INICIO_PLANEJADO_SQL, FIM_PLANEJADO_SQL } from './periodoViagemAdministrativa';

import type { StatusSolicitacaoViagem } from '../constants/solicitacoesViagem';

export type { StatusSolicitacaoViagem };

export interface NovaSolicitacaoViagem {
  solicitante_id: number;
  unidade_id: number;
  origem: string;
  origem_lat?: number | null;
  origem_lng?: number | null;
  destino: string;
  destino_lat?: number | null;
  destino_lng?: number | null;
  distancia_estimada_metros?: number | null;
  metodo_calculo_distancia?: 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL' | null;
  geometria_roteiro?: string | null;
  finalidade: string;
  material_sensivel?: boolean;
  data_saida_desejada: string;
  data_chegada_desejada?: string | null;
}

export interface SolicitacaoViagem extends Omit<NovaSolicitacaoViagem, 'unidade_id'> {
  id: number;
  // Nula nas solicitações criadas antes da escolha de unidade
  unidade_id: number | null;
  status: StatusSolicitacaoViagem;
  retornar_origem?: boolean;
  versao_roteiro?: number | null;
  motivo_recusa?: string | null;
  inicio_planejado?: Date | null;
  fim_planejado?: Date | null;
  criado_em?: Date | string | null;
  excluida_em?: Date | string | null;
  excluida_por?: number | null;
  motivo_exclusao?: string | null;
}

export interface ResultadoExclusaoSolicitacaoViagem {
  id: number;
  excluida_em: Date | string;
  excluida_por: number;
}

export interface SolicitacaoViagemDetalhada extends SolicitacaoViagem {
  unidade_nome: string | null;
  solicitante_nome: string;
  possui_vinculo_operacional?: boolean;
}

// Solicitação vista pelo próprio solicitante, com o agendamento vigente (se houver)
export interface SolicitacaoViagemDoSolicitante extends SolicitacaoViagem {
  unidade_nome: string | null;
  viagem_id: number | null;
  viagem_status: string | null;
  veiculo_placa: string | null;
  veiculo_modelo: string | null;
  motorista_nome: string | null;
  possui_vinculo_operacional?: boolean;
}

export interface FiltrosSolicitacoesViagem {
  pagina: number;
  limite: number;
  status?: StatusSolicitacaoViagem;
  // undefined: todas as unidades, inclusive as solicitações sem unidade
  unidadeIds?: number[];
}

// DTO legado: a geografia sai pelos fluxos autorizados de roteiro.
const COLUNAS_SOLICITACAO = [
  'id', 'solicitante_id', 'unidade_id', 'origem', 'destino', 'finalidade',
  'data_saida_desejada', 'data_chegada_desejada', 'status', 'motivo_recusa', 'material_sensivel',
  'criado_em',
];
const COLUNAS_SOLICITACAO_SV = COLUNAS_SOLICITACAO.map((coluna) => 'sv.' + coluna);

const TOLERANCIA_SQL = "interval '30 minutes'";

export const solicitacaoViagemModel = {
  async buscarAprovadasVencidas(trx: Knex.Transaction, limite: number): Promise<{ id: number }[]> {
    return trx('solicitacoes_viagem as sv')
      .select('sv.id')
      .whereNull('sv.excluida_em')
      .where('sv.status', 'APROVADA')
      .where('sv.data_saida_desejada', '<=', trx.raw(`transaction_timestamp() - ${TOLERANCIA_SQL}`))
      .whereNotExists(
        trx('viagens_frota as vf')
          .select('vf.id')
          .whereRaw('?? = ??', ['vf.solicitacao_id', 'sv.id'])
          .whereNot('vf.status', 'CANCELADA'),
      )
      .orderBy(['sv.data_saida_desejada', 'sv.id'])
      .limit(limite)
      .forUpdate('sv')
      .skipLocked();
  },

  async marcarExpiradas(trx: Knex.Transaction, ids: number[]): Promise<{ id: number }[]> {
    return trx('solicitacoes_viagem').whereIn('id', ids).update({ status: 'EXPIRADA' }).returning('id');
  },

  // Consultar após obter o lock da solicitação, com o relógio atual do PostgreSQL.
  async prazoDeAgendamentoVencido(trx: Knex.Transaction, id: number): Promise<boolean> {
    return Boolean(await trx('solicitacoes_viagem')
      .where({ id })
      .where('data_saida_desejada', '<=', trx.raw(`clock_timestamp() - ${TOLERANCIA_SQL}`))
      .first('id'));
  },

  async listar(
    filtros: FiltrosSolicitacoesViagem
  ): Promise<{ dados: SolicitacaoViagemDetalhada[]; total: number }> {
    const consulta = db('solicitacoes_viagem as sv')
      .whereNull('sv.excluida_em')
      .modify((q) => {
        if (filtros.status) q.where('sv.status', filtros.status);
        if (filtros.unidadeIds) q.whereIn('sv.unidade_id', filtros.unidadeIds);
      });

    const [dados, contagem] = await Promise.all([
      consulta
        .clone()
        .leftJoin('unidades as un', 'un.id', 'sv.unidade_id')
        .join('usuarios as u', 'u.id', 'sv.solicitante_id')
        .select(...COLUNAS_SOLICITACAO_SV, 'un.nome as unidade_nome', 'u.nome as solicitante_nome')
        .select(db.raw(`(SELECT ${INICIO_PLANEJADO_SQL} FROM viagens_frota vf
          WHERE vf.solicitacao_id = sv.id AND vf.status <> 'CANCELADA' ORDER BY vf.id DESC LIMIT 1) AS inicio_planejado`))
        .select(db.raw(`(SELECT ${FIM_PLANEJADO_SQL} FROM viagens_frota vf
          WHERE vf.solicitacao_id = sv.id AND vf.status <> 'CANCELADA' ORDER BY vf.id DESC LIMIT 1) AS fim_planejado`))
        .select(db.raw('EXISTS (SELECT 1 FROM viagens_frota vf_ex WHERE vf_ex.solicitacao_id = sv.id) AS possui_vinculo_operacional'))
        .orderBy([{ column: 'sv.data_saida_desejada' }, { column: 'sv.id' }])
        .limit(filtros.limite)
        .offset((filtros.pagina - 1) * filtros.limite),
      consulta.clone().count<{ total: string }[]>({ total: '*' }),
    ]);

    return { dados, total: Number(contagem[0]?.total ?? 0) };
  },

  // Solicitações de um solicitante, das mais recentes para as mais antigas
  async listarDoSolicitante(
    solicitanteId: number,
    filtros: Omit<FiltrosSolicitacoesViagem, 'unidadeIds'>
  ): Promise<{ dados: SolicitacaoViagemDoSolicitante[]; total: number }> {
    const consulta = db('solicitacoes_viagem as sv')
      .where('sv.solicitante_id', solicitanteId)
      .whereNull('sv.excluida_em')
      .modify((q) => {
        if (filtros.status) q.where('sv.status', filtros.status);
      });

    const [dados, contagem] = await Promise.all([
      consulta
        .clone()
        .leftJoin('unidades as un', 'un.id', 'sv.unidade_id')
        // Viagem mais recente não cancelada: mostra o veículo e o motorista do agendamento
        .joinRaw(
          `LEFT JOIN LATERAL (
            SELECT vf.id, vf.status, v.placa, v.modelo, um.nome AS motorista_nome,
              ${INICIO_PLANEJADO_SQL} AS inicio_planejado, ${FIM_PLANEJADO_SQL} AS fim_planejado
            FROM viagens_frota vf
            LEFT JOIN veiculos v ON v.id = vf.veiculo_id
            LEFT JOIN motoristas m ON m.id = vf.motorista_id
            LEFT JOIN usuarios um ON um.id = m.usuario_id
            WHERE vf.solicitacao_id = sv.id AND vf.status <> 'CANCELADA'
            ORDER BY vf.id DESC
            LIMIT 1
          ) AS viagem ON TRUE`
        )
        .select(
          ...COLUNAS_SOLICITACAO_SV,
          'un.nome as unidade_nome',
          'viagem.id as viagem_id',
          'viagem.status as viagem_status',
          'viagem.inicio_planejado',
          'viagem.fim_planejado',
          'viagem.placa as veiculo_placa',
          'viagem.modelo as veiculo_modelo',
          'viagem.motorista_nome as motorista_nome',
          db.raw('EXISTS (SELECT 1 FROM viagens_frota vf_ex WHERE vf_ex.solicitacao_id = sv.id) AS possui_vinculo_operacional')
        )
        .orderBy([
          { column: 'sv.data_saida_desejada', order: 'desc' },
          { column: 'sv.id', order: 'desc' },
        ])
        .limit(filtros.limite)
        .offset((filtros.pagina - 1) * filtros.limite),
      consulta.clone().count<{ total: string }[]>({ total: '*' }),
    ]);

    return { dados, total: Number(contagem[0]?.total ?? 0) };
  },

  async cadastrar(
    dados: NovaSolicitacaoViagem,
    trx?: Knex.Transaction
  ): Promise<SolicitacaoViagem> {
    const conexao = trx || db;

    const [solicitacao] = await conexao('solicitacoes_viagem')
      .insert(dados)
      .returning(COLUNAS_SOLICITACAO);

    return solicitacao;
  },

  // Busca e bloqueia a linha para evitar análises simultâneas
  async buscarParaAtualizar(
    id: number,
    trx: Knex.Transaction
  ): Promise<SolicitacaoViagem | undefined> {
    return trx('solicitacoes_viagem')
      .where({ id })
      .forUpdate()
      .first();
  },

  async atualizarStatus(
    id: number,
    status: StatusSolicitacaoViagem,
    trx?: Knex.Transaction,
    motivoRecusa?: string | null
  ): Promise<SolicitacaoViagem> {
    const conexao = trx || db;
    const dadosAtualizacao: { status: StatusSolicitacaoViagem; motivo_recusa?: string | null } = {
      status,
    };

    if (motivoRecusa !== undefined) {
      dadosAtualizacao.motivo_recusa = motivoRecusa;
    }

    const [solicitacao] = await conexao('solicitacoes_viagem')
      .where({ id })
      .update(dadosAtualizacao)
      .returning(COLUNAS_SOLICITACAO);

    return solicitacao;
  },

  async possuiViagemVinculada(id: number, trx: Knex.Transaction): Promise<boolean> {
    const viagem = await trx('viagens_frota')
      .where({ solicitacao_id: id })
      .first('id');
    return Boolean(viagem);
  },

  async marcarExcluida(
    id: number,
    autorId: number,
    motivo: string,
    trx: Knex.Transaction,
  ): Promise<ResultadoExclusaoSolicitacaoViagem | undefined> {
    const [atualizada] = await trx('solicitacoes_viagem')
      .where({ id })
      .whereNull('excluida_em')
      .update({
        excluida_em: trx.fn.now(),
        excluida_por: autorId,
        motivo_exclusao: motivo,
      })
      .returning(['id', 'excluida_em', 'excluida_por']);
    return atualizada;
  },
};
