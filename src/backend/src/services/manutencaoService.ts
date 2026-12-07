import type { Knex } from 'knex';
import { db } from '../config/database';
import { PERFIS, type Perfil } from '../constants/perfis';
import type {
  HistoricoManutencaoQuery,
  Paginado,
  ResumoManutencoes,
} from '../validators/historicoPaginadoSchema';
import { ORDENS_SVO_EM_CURSO } from '../constants/statusOrdemSvo';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { veiculoModel } from '../models/veiculoModel';
import {
  manutencaoModel,
  type Manutencao,
  type ManutencaoDetalhada,
  type StatusManutencao,
} from '../models/manutencaoModel';
import type {
  CriarManutencaoInput,
  AtualizarManutencaoInput,
} from '../validators/manutencaoSchemas';

async function garantirVeiculoExiste(veiculoId: number, conexao: Knex = db) {
  const veiculo = await conexao('veiculos').where({ id: veiculoId }).first();
  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
  return veiculo;
}

async function buscarManutencaoParaAlterar(trx: Knex.Transaction, id: number) {
  const referencia = await manutencaoModel.buscarPorId(id, trx);
  if (!referencia) throw new AppError('Manutenção não encontrada', 404);

  // O veículo é o primeiro lock de manutenção e o ponto de sincronização com as saídas ADM e SVO.
  await veiculoModel.buscarParaAtualizar(referencia.veiculo_id, trx);
  const atual = await manutencaoModel.buscarParaAtualizar(id, trx);
  if (!atual) throw new AppError('Manutenção não encontrada', 404);
  return atual;
}

async function validarInicioManutencao(
  trx: Knex.Transaction,
  veiculoId: number,
  statusResultante?: StatusManutencao
): Promise<void> {
  if (statusResultante !== 'EM_ANDAMENTO') return;

  const viagemAdmAtiva = await trx('viagens_frota')
    .where({ veiculo_id: veiculoId, status: 'EM_ANDAMENTO' })
    .first('id');

  const coletaSvoAtiva = await trx('ordens_svo')
    .where({ veiculo_id: veiculoId })
    .whereIn('status', ORDENS_SVO_EM_CURSO)
    .first('id');

  const deslocamentoSvoAtivo = await trx('deslocamentos_svo')
    .where({ veiculo_id: veiculoId, status: 'EM_CURSO' })
    .first('id');

  if (viagemAdmAtiva || coletaSvoAtiva || deslocamentoSvoAtivo) {
    throw new AppError(
      'O veículo não pode entrar em manutenção enquanto possui viagem ou coleta em andamento',
      409
    );
  }
}

export async function recalcularStatusVeiculo(
  trx: Knex.Transaction,
  veiculoId: number,
  manutencaoIdIgnorada?: number
): Promise<void> {
  const veiculo = await trx('veiculos').where({ id: veiculoId }).first();
  if (!veiculo) {
    return;
  }

  if (veiculo.status === 'INATIVO') {
    return;
  }

  const temManutencaoAtiva = await manutencaoModel.temManutencaoAtiva(
    veiculoId,
    manutencaoIdIgnorada,
    trx
  );

  if (temManutencaoAtiva) {
    if (veiculo.status !== 'MANUTENCAO') {
      await trx('veiculos').where({ id: veiculoId }).update({ status: 'MANUTENCAO' });
    }
    return;
  }

  const viagemEmAndamento = await trx('viagens_frota')
    .where({ veiculo_id: veiculoId, status: 'EM_ANDAMENTO' })
    .first();

  const ordemEmAndamento = await trx('ordens_svo')
    .where({ veiculo_id: veiculoId })
    .whereIn('status', ORDENS_SVO_EM_CURSO)
    .first();

  const deslocamentoEmAndamento = await trx('deslocamentos_svo')
    .where({ veiculo_id: veiculoId, status: 'EM_CURSO' })
    .first('id');

  if (viagemEmAndamento || ordemEmAndamento || deslocamentoEmAndamento) {
    if (veiculo.status !== 'EM_USO') {
      await trx('veiculos').where({ id: veiculoId }).update({ status: 'EM_USO' });
    }
    return;
  }

  const viagemAgendada = await trx('viagens_frota')
    .where({ veiculo_id: veiculoId, status: 'AGENDADA' })
    .first();

  const ordemAlocada = await trx('ordens_svo')
    .where({ veiculo_id: veiculoId, status: 'ALOCADA' })
    .first();

  const deslocamentoPlanejado = await trx('deslocamentos_svo')
    .where({ veiculo_id: veiculoId, status: 'PLANEJADO' })
    .first('id');

  if (viagemAgendada || ordemAlocada || deslocamentoPlanejado) {
    if (veiculo.status !== 'RESERVADO') {
      await trx('veiculos').where({ id: veiculoId }).update({ status: 'RESERVADO' });
    }
    return;
  }

  if (veiculo.status !== 'DISPONIVEL') {
    await trx('veiculos').where({ id: veiculoId }).update({ status: 'DISPONIVEL' });
  }
}

export const manutencaoService = {
  async criar(dados: CriarManutencaoInput, autorId: number): Promise<Manutencao> {
    await garantirVeiculoExiste(dados.veiculo_id);

    if (dados.fornecedor_id !== undefined && dados.fornecedor_id !== null) {
      const fornecedor = await db('fornecedores')
        .where({ id: dados.fornecedor_id })
        .first();

      if (!fornecedor) {
        throw new AppError('Fornecedor/Oficina não encontrado', 404);
      }
    }

    return db.transaction(async (trx) => {
      if (!(await veiculoModel.buscarParaAtualizar(dados.veiculo_id, trx))) {
        throw new AppError('Veículo não encontrado', 404);
      }
      await validarInicioManutencao(trx, dados.veiculo_id, dados.status);

      const manutencao = await manutencaoModel.cadastrar(
        {
          veiculo_id: dados.veiculo_id,
          fornecedor_id: dados.fornecedor_id ?? null,
          tipo_manutencao: dados.tipo_manutencao,
          data_manutencao: dados.data_manutencao,
          descricao: dados.descricao,
          custo: dados.custo,
          status: dados.status,
        },
        trx
      );

      await recalcularStatusVeiculo(trx, dados.veiculo_id);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `CRIOU_MANUTENCAO id=${manutencao.id} veiculo=${dados.veiculo_id} tipo=${dados.tipo_manutencao}`,
          modulo: MODULOS_AUDITORIA.MANUTENCOES,
        },
        trx
      );

      return manutencao;
    });
  },

  async atualizar(
    id: number,
    dados: AtualizarManutencaoInput,
    autorId: number
  ): Promise<Manutencao> {
    return db.transaction(async (trx) => {
      const atual = await buscarManutencaoParaAlterar(trx, id);
      if (dados.fornecedor_id !== undefined && dados.fornecedor_id !== null) {
        const fornecedor = await trx('fornecedores').where({ id: dados.fornecedor_id }).first('id');
        if (!fornecedor) throw new AppError('Fornecedor/Oficina não encontrado', 404);
      }
      const statusResultante = dados.status ?? atual.status;
      await validarInicioManutencao(trx, atual.veiculo_id, statusResultante);

      const atualizada = await manutencaoModel.atualizar(id, dados, trx);
      if (!atualizada) {
        throw new AppError('Erro ao atualizar manutenção', 500);
      }

      await recalcularStatusVeiculo(trx, atual.veiculo_id);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ATUALIZOU_MANUTENCAO id=${id} veiculo=${atual.veiculo_id}`,
          modulo: MODULOS_AUDITORIA.MANUTENCOES,
        },
        trx
      );

      return atualizada;
    });
  },

  async atualizarStatus(
    id: number,
    novoStatus: StatusManutencao,
    autorId: number
  ): Promise<Manutencao> {
    return db.transaction(async (trx) => {
      const atual = await buscarManutencaoParaAlterar(trx, id);
      await validarInicioManutencao(trx, atual.veiculo_id, novoStatus);

      const atualizada = await manutencaoModel.atualizarStatus(id, novoStatus, trx);

      if (!atualizada) {
        throw new AppError('Erro ao atualizar status da manutenção', 500);
      }

      await recalcularStatusVeiculo(trx, atual.veiculo_id);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ATUALIZOU_STATUS_MANUTENCAO id=${id} veiculo=${atual.veiculo_id} de=${atual.status} para=${novoStatus}`,
          modulo: MODULOS_AUDITORIA.MANUTENCOES,
        },
        trx
      );

      return atualizada;
    });
  },

  async excluir(id: number, autorId: number): Promise<void> {
    await db.transaction(async (trx) => {
      const manutencao = await buscarManutencaoParaAlterar(trx, id);
      await manutencaoModel.excluir(id, trx);
      await recalcularStatusVeiculo(trx, manutencao.veiculo_id);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `EXCLUIU_MANUTENCAO id=${id} veiculo=${manutencao.veiculo_id}`,
          modulo: MODULOS_AUDITORIA.MANUTENCOES,
        },
        trx
      );
    });
  },

  async listarPorVeiculo(veiculoId: number): Promise<ManutencaoDetalhada[]> {
    await garantirVeiculoExiste(veiculoId);
    return manutencaoModel.listarPorVeiculo(veiculoId);
  },

  // SCRUM-404: histórico consolidado, filtrado, agregado e paginado; Gestor de Frota só na frota administrativa.
  // Transação READ ONLY REPEATABLE READ evita divergência entre validação de frota, resumo e página.
  async listar(
    // A rota aplica os padrões de ordenação; chamadas internas podem omiti-los
    query: Omit<HistoricoManutencaoQuery, 'ordenar' | 'direcao'> &
      Partial<Pick<HistoricoManutencaoQuery, 'ordenar' | 'direcao'>>,
    autor: { perfil: Perfil }
  ): Promise<Paginado<ManutencaoDetalhada, ResumoManutencoes>> {
    return db.transaction(
      async (trx) => {
        if (query.veiculo_id) {
          const veiculo = await garantirVeiculoExiste(query.veiculo_id, trx);
          if (autor.perfil !== PERFIS.ADMINISTRADOR && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
            throw new AppError('Acesso não autorizado a veículo SVO', 403);
          }
        }

        return manutencaoModel.listarPaginado(
          {
            pagina: query.pagina,
            limite: query.limite,
            ...(query.veiculo_id ? { veiculoId: query.veiculo_id } : {}),
            ...(query.tipo_manutencao ? { tipoManutencao: query.tipo_manutencao } : {}),
            ...(query.status ? { status: query.status } : {}),
            ...(query.data_inicio ? { dataInicio: query.data_inicio } : {}),
            ...(query.data_fim ? { dataFim: query.data_fim } : {}),
            ...(query.busca ? { busca: query.busca } : {}),
            tiposFrota: autor.perfil === PERFIS.ADMINISTRADOR ? null : ['ADMINISTRATIVA'],
            ordenacao: { coluna: query.ordenar ?? 'data', direcao: query.direcao ?? 'desc' },
          },
          trx
        );
      },
      { isolationLevel: 'repeatable read', readOnly: true }
    );
  },
};
