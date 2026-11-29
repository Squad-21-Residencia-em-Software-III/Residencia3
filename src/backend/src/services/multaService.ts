import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { multaModel, type Multa } from '../models/multaModel';
import type { CriarMultaInput, AtualizarMultaInput } from '../validators/multaSchemas';
import { PERFIS, type Perfil } from '../constants/perfis';

function ehErroUnicidadeMulta(erro: unknown): boolean {
  if (!erro || typeof erro !== 'object') return false;
  const { code, constraint } = erro as { code?: unknown; constraint?: unknown };
  return code === '23505' && (constraint === undefined || constraint === 'uq_multas_orgao_id_infracao');
}

async function validarVeiculoNoEscopo(
  trx: Knex.Transaction,
  veiculoId: number,
  perfil?: Perfil
): Promise<void> {
  const veiculo = await trx('veiculos')
    .where({ id: veiculoId })
    .forShare()
    .first<{ id: number; tipo_frota: string }>('id', 'tipo_frota');

  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
  if (perfil === PERFIS.GESTOR_FROTA && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
    throw new AppError(
      'Gestor de Frota só pode gerenciar multas de veículos da frota administrativa',
      403,
      'ESCOPO_FROTA_NAO_AUTORIZADO'
    );
  }
}

async function validarMotoristaNoEscopo(
  trx: Knex.Transaction,
  motoristaId: number,
  perfil?: Perfil
): Promise<void> {
  const motorista = await trx('motoristas')
    .where({ id: motoristaId })
    .forShare()
    .first<{ id: number; tipo_motorista?: string }>('id', 'tipo_motorista');

  if (!motorista) {
    throw new AppError('Motorista não encontrado', 404);
  }
  if (perfil === PERFIS.GESTOR_FROTA && motorista.tipo_motorista && motorista.tipo_motorista !== 'FROTA') {
    throw new AppError(
      'Gestor de Frota só pode vincular motoristas da frota administrativa',
      403,
      'ESCOPO_MOTORISTA_NAO_AUTORIZADO'
    );
  }
}

function temIdentificacaoForte(orgao?: string | null, idInfracao?: string | null): boolean {
  return Boolean(orgao?.trim() && idInfracao?.trim());
}

export const multaService = {
  async criar(dados: CriarMultaInput, autorId: number, perfil?: Perfil): Promise<Multa> {
    return db.transaction(async (trx) => {
      await validarVeiculoNoEscopo(trx, dados.veiculo_id, perfil);

      if (dados.motorista_id !== undefined && dados.motorista_id !== null) {
        await validarMotoristaNoEscopo(trx, dados.motorista_id, perfil);
      }

      const avisoDuplicidade = !temIdentificacaoForte(dados.orgao_autuador, dados.id_infracao)
        ? await multaModel.buscarPossivelDuplicidadeFraca(
            { veiculo_id: dados.veiculo_id, data_infracao: dados.data_infracao, valor: dados.valor },
            trx
          )
        : false;

      let multa: Multa;
      try {
        multa = await multaModel.cadastrar(dados, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador e número de auto de infração.',
            409,
            'MULTA_DUPLICADA'
          );
        }
        throw erro;
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${multa.id} cadastrada${avisoDuplicidade ? ' (aviso_duplicidade)' : ''}`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return avisoDuplicidade ? { ...multa, aviso_duplicidade: true } : multa;
    });
  },

  async atualizar(
    id: number,
    dados: AtualizarMultaInput,
    autorId: number,
    perfil?: Perfil
  ): Promise<Multa> {
    return db.transaction(async (trx) => {
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      // Valida escopo do registro anterior e do resultante na mesma transacao
      await validarVeiculoNoEscopo(trx, multaExistente.veiculo_id, perfil);
      if (dados.veiculo_id !== undefined && dados.veiculo_id !== multaExistente.veiculo_id) {
        await validarVeiculoNoEscopo(trx, dados.veiculo_id, perfil);
      }

      if (dados.motorista_id !== undefined && dados.motorista_id !== null) {
        await validarMotoristaNoEscopo(trx, dados.motorista_id, perfil);
      }

      const dataInfracaoResultante = dados.data_infracao ?? String(multaExistente.data_infracao);
      const dataVencimentoResultante =
        dados.data_vencimento !== undefined ? dados.data_vencimento : multaExistente.data_vencimento;
      if (
        dataVencimentoResultante &&
        String(dataVencimentoResultante).slice(0, 10) < dataInfracaoResultante.slice(0, 10)
      ) {
        throw new AppError('A data de vencimento não pode ser anterior à data da infração', 400);
      }

      let atualizada: Multa | undefined;
      try {
        atualizada = await multaModel.atualizar(id, dados, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador e número de auto de infração.',
            409,
            'MULTA_DUPLICADA'
          );
        }
        throw erro;
      }

      if (!atualizada) {
        throw new AppError('Erro ao atualizar multa', 500);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${id} atualizada`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return atualizada;
    });
  },

  async excluir(id: number, autorId: number, perfil?: Perfil): Promise<void> {
    await db.transaction(async (trx) => {
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      await validarVeiculoNoEscopo(trx, multaExistente.veiculo_id, perfil);
      await multaModel.excluir(id, trx);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${id} excluída`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );
    });
  },

  async listar(perfil?: Perfil): Promise<Multa[]> {
    return perfil === PERFIS.GESTOR_FROTA ? multaModel.listar(undefined, true) : multaModel.listar();
  },
};
