import type { Knex } from 'knex';
import { db } from '../config/database';

export type TipoFrota = 'ADMINISTRATIVA' | 'SVO';
export type StatusVeiculo = 'DISPONIVEL' | 'EM_USO' | 'MANUTENCAO' | 'RESERVADO' | 'INATIVO';

export interface VeiculoSvoDisponivel {
  id: number;
  placa: string;
  modelo: string;
  capacidade_maxima: number;
  lotacao_cabine: number | null;
  status: StatusVeiculo | string;
  capacidade_utilizada: number;
  vagas_disponiveis: number;
}

export type OcupacaoVeiculoSvo = VeiculoSvoDisponivel;

export interface NovoVeiculo {
  placa: string;
  modelo: string;
  tipo_frota: TipoFrota;
  capacidade_maxima: number;
  lotacao_cabine?: number | null;
  km_atual: number;
}

export interface Veiculo extends NovoVeiculo {
  id: number;
  status: StatusVeiculo | string;
}

export type VeiculoConsultaBasica = Pick<Veiculo, 'id' | 'placa' | 'modelo' | 'tipo_frota' | 'status' | 'capacidade_maxima'>;

const COLUNAS_VEICULO = ['id', 'placa', 'modelo', 'tipo_frota', 'capacidade_maxima', 'lotacao_cabine', 'km_atual', 'status'];

// Status em que a viagem (frota) ou a ordem (SVO) mantém o veículo vinculado ao motorista
const VIAGENS_ATIVAS = ['AGENDADA', 'EM_ANDAMENTO'];
const ORDENS_SVO_ATIVAS = ['ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL'];

export const veiculoModel = {
  async listarParaGestorSvo(): Promise<Array<Veiculo | VeiculoConsultaBasica>> {
    const [svo, administrativos]: [Veiculo[], VeiculoConsultaBasica[]] = await Promise.all([
      db('veiculos').select(COLUNAS_VEICULO).where('tipo_frota', 'SVO'),
      db('veiculos').select('id', 'placa', 'modelo', 'tipo_frota', 'status', 'capacidade_maxima').where('tipo_frota', 'ADMINISTRATIVA'),
    ]);
    return [...svo, ...administrativos].sort((a, b) => a.id - b.id);
  },

  async listarFrotaAdministrativa(): Promise<Veiculo[]> {
    return db('veiculos').select(COLUNAS_VEICULO).where('tipo_frota', 'ADMINISTRATIVA').orderBy('id', 'asc');
  },
  async listarVeiculos(ids?: number[]): Promise<Veiculo[]> {
    return db('veiculos')
      .select(COLUNAS_VEICULO)
      .modify((q) => {
        if (ids) q.whereIn('id', ids);
      })
      .orderBy('id', 'asc');
  },

  // Veículos "vinculados" ao motorista (DVP): os das viagens e ordens dele agendadas ou em andamento
  async idsVinculadosAoUsuarioMotorista(usuarioId: number, conexao: Knex = db): Promise<number[]> {
    const linhas: { veiculo_id: number }[] = await conexao('viagens_frota as v')
      .join('motoristas as m', 'm.id', 'v.motorista_id')
      .where('m.usuario_id', usuarioId)
      .whereIn('v.status', VIAGENS_ATIVAS)
      .select('v.veiculo_id')
      .union((q) => {
        q.from('ordens_svo as o')
          .join('motoristas as m', 'm.id', 'o.motorista_id')
          .where('m.usuario_id', usuarioId)
          .whereIn('o.status', ORDENS_SVO_ATIVAS)
          .select('o.veiculo_id');
      });
    return linhas.map((linha) => Number(linha.veiculo_id));
  },

  async buscarPorId(id: number, trx?: Knex.Transaction): Promise<Veiculo | undefined> {
    const conexao = trx || db;
    return conexao('veiculos').where({ id }).first();
  },

  // Busca e bloqueia a linha até o fim da transação (mesma trava usada na alocação SVO)
  async buscarParaAtualizar(id: number, trx: Knex.Transaction): Promise<Veiculo | undefined> {
    return trx('veiculos').where({ id }).forUpdate().first();
  },

  async buscarPorPlaca(placa: string, trx?: Knex.Transaction): Promise<Veiculo | undefined> {
    const conexao = trx || db;
    return conexao('veiculos').where({ placa }).first();
  },

  async cadastrarVeiculo(dados: NovoVeiculo, trx?: Knex.Transaction): Promise<Veiculo> {
    const conexao = trx || db;
    const [veiculo] = await conexao('veiculos')
      .insert(dados)
      .returning(COLUNAS_VEICULO);

    return veiculo;
  },

  async atualizarVeiculo(
    id: number,
    dados: Partial<NovoVeiculo & { status: StatusVeiculo }>,
    trx?: Knex.Transaction
  ): Promise<Veiculo | undefined> {
    const conexao = trx || db;
    const [veiculo] = await conexao('veiculos')
      .where({ id })
      .update(dados)
      .returning(COLUNAS_VEICULO);

    return veiculo;
  },

  async atualizarStatus(id: number, status: StatusVeiculo, trx?: Knex.Transaction): Promise<void> {
    const conexao = trx || db;
    await conexao('veiculos').where({ id }).update({ status });
  },

  async listarSvoDisponiveis(conexao: Knex = db): Promise<VeiculoSvoDisponivel[]> {
    const resultado = await conexao.raw<{ rows: VeiculoSvoDisponivel[] }>(`
      SELECT
        v.id,
        v.placa,
        v.modelo,
        v.capacidade_maxima,
        v.lotacao_cabine,
        v.status,
        COALESCE(SUM(o.capacidade_utilizada), 0)::integer AS capacidade_utilizada,
        (
          v.capacidade_maxima -
          COALESCE(SUM(o.capacidade_utilizada), 0)
        )::integer AS vagas_disponiveis
      FROM veiculos v
      LEFT JOIN ordens_svo o
        ON o.veiculo_id = v.id
        AND o.status IN ('ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL')
        AND (o.status IN ('EM_DESLOCAMENTO', 'NO_LOCAL') OR o.inicio_previsto IS NULL OR o.fim_previsto IS NULL
          OR (o.inicio_previsto <= CURRENT_TIMESTAMP AND o.fim_previsto > CURRENT_TIMESTAMP))
      WHERE v.tipo_frota = 'SVO'
        -- RESERVADO: já tem ordem alocada, mas ainda pode ter vagas
        AND v.status IN ('DISPONIVEL', 'RESERVADO')
        AND v.capacidade_maxima > 0
      GROUP BY
        v.id,
        v.placa,
        v.modelo,
        v.capacidade_maxima,
        v.lotacao_cabine,
        v.status
      HAVING v.capacidade_maxima >
        COALESCE(SUM(o.capacidade_utilizada), 0)
      ORDER BY v.id
    `);

    return resultado.rows;
  },

  async listarOcupacaoSvo(conexao: Knex = db): Promise<OcupacaoVeiculoSvo[]> {
    const resultado = await conexao.raw<{ rows: OcupacaoVeiculoSvo[] }>(`
      SELECT
        v.id,
        v.placa,
        v.modelo,
        v.capacidade_maxima,
        v.lotacao_cabine,
        v.status,
        COALESCE(SUM(o.capacidade_utilizada), 0)::integer AS capacidade_utilizada,
        (
          v.capacidade_maxima -
          COALESCE(SUM(o.capacidade_utilizada), 0)
        )::integer AS vagas_disponiveis
      FROM veiculos v
      LEFT JOIN ordens_svo o
        ON o.veiculo_id = v.id
        AND o.status IN ('ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL')
        AND (o.status IN ('EM_DESLOCAMENTO', 'NO_LOCAL') OR o.inicio_previsto IS NULL OR o.fim_previsto IS NULL
          OR (o.inicio_previsto <= CURRENT_TIMESTAMP AND o.fim_previsto > CURRENT_TIMESTAMP))
      WHERE v.tipo_frota = 'SVO'
      GROUP BY
        v.id,
        v.placa,
        v.modelo,
        v.capacidade_maxima,
        v.lotacao_cabine,
        v.status
      ORDER BY v.id
    `);

    return resultado.rows;
  },
};
