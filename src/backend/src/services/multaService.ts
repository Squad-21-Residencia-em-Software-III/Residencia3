import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { multaModel, type Multa } from '../models/multaModel';
import { criarMultaSchema, atualizarMultaSchema, normalizarIdentificacaoMulta, type CriarMultaInput, type AtualizarMultaInput } from '../validators/multaSchemas';
import { dataCivilInfracao } from '../utils/dataMulta';
import { PERFIS, type Perfil } from '../constants/perfis';

function ehErroUnicidadeMulta(erro: unknown): boolean {
  if (!erro || typeof erro !== 'object') return false;
  const { code, constraint } = erro as { code?: unknown; constraint?: unknown };
  return (
    code === '23505' &&
    (constraint === 'uq_multas_orgao_id_infracao_placa' || constraint === 'uq_multas_orgao_id_infracao')
  );
}

async function validarVeiculoNoEscopo(
  trx: Knex.Transaction,
  veiculoId: number,
  perfil: Perfil
): Promise<{ tipo_frota: string; placa: string }> {
  const veiculo = await trx('veiculos')
    .where({ id: veiculoId })
    .forShare()
    .first<{ id: number; tipo_frota: string; placa: string }>('id', 'tipo_frota', 'placa');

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
  return { tipo_frota: veiculo.tipo_frota, placa: veiculo.placa };
}

async function validarMotoristaNoEscopo(
  trx: Knex.Transaction,
  motoristaId: number,
  perfil: Perfil
): Promise<string> {
  const motorista = await trx('motoristas')
    .where({ id: motoristaId })
    .forShare()
    .first<{ id: number; tipo_motorista: string }>('id', 'tipo_motorista');

  if (!motorista) {
    throw new AppError('Motorista não encontrado', 404);
  }
  if (perfil === PERFIS.GESTOR_FROTA && motorista.tipo_motorista !== 'FROTA') {
    throw new AppError(
      'Gestor de Frota só pode vincular motoristas da frota administrativa',
      403,
      'ESCOPO_MOTORISTA_NAO_AUTORIZADO'
    );
  }
  return motorista.tipo_motorista;
}

async function validarAutor(trx: Knex.Transaction, id: number, perfilDaRequisicao?: Perfil): Promise<Perfil> {
  const autor = await trx('usuarios').where({ id }).forShare().first<{ ativo: boolean; perfil: Perfil }>('ativo', 'perfil');
  if (
    !autor?.ativo ||
    (perfilDaRequisicao !== undefined && autor.perfil !== perfilDaRequisicao) ||
    (autor.perfil !== PERFIS.ADMINISTRADOR && autor.perfil !== PERFIS.GESTOR_FROTA)
  ) {
    throw new AppError('Sem permissão para gerenciar multas', 403);
  }
  return autor.perfil;
}

function validarCompatibilidade(tipoFrota: string, tipoMotorista?: string): void {
  if (tipoMotorista !== undefined && tipoMotorista !== (tipoFrota === 'ADMINISTRATIVA' ? 'FROTA' : 'SVO')) {
    throw new AppError('Motorista incompatível com a frota do veículo', 400, 'VINCULO_MOTORISTA_INCOMPATIVEL');
  }
}

function temIdentificacaoForte(
  orgao?: string | null,
  idInfracao?: string | null,
  placa?: string | null
): boolean {
  return Boolean(
    normalizarIdentificacaoMulta(orgao ?? '') &&
    normalizarIdentificacaoMulta(idInfracao ?? '') &&
    normalizarIdentificacaoMulta(placa ?? '')
  );
}

export const multaService = {
  async criar(dados: CriarMultaInput, autorId: number, perfil?: Perfil): Promise<Multa> {
    dados = criarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const veiculo = await validarVeiculoNoEscopo(trx, dados.veiculo_id, competencia);
      const placaVeiculo = normalizarIdentificacaoMulta(veiculo.placa) || null;

      if (dados.motorista_id !== undefined && dados.motorista_id !== null) {
        validarCompatibilidade(veiculo.tipo_frota, await validarMotoristaNoEscopo(trx, dados.motorista_id, competencia));
      }

      const avisoDuplicidade = !temIdentificacaoForte(dados.orgao_autuador, dados.id_infracao, placaVeiculo)
        ? await multaModel.buscarPossivelDuplicidadeFraca(
            { veiculo_id: dados.veiculo_id, dataCivil: dataCivilInfracao(dados.data_infracao), valor: dados.valor, apenasAdministrativa: competencia === PERFIS.GESTOR_FROTA },
            trx
          )
        : false;

      let multa: Multa;
      try {
        multa = await multaModel.cadastrar({ ...dados, placa_veiculo: placaVeiculo }, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador, número de auto de infração e placa do veículo.',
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
    dados = atualizarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      const veiculoId = dados.veiculo_id ?? multaExistente.veiculo_id;
      const motoristaId = dados.motorista_id === undefined ? multaExistente.motorista_id : dados.motorista_id;
      const veiculos = new Map<number, { tipo_frota: string; placa: string }>();
      for (const vid of [...new Set([multaExistente.veiculo_id, veiculoId])].sort((a, b) => a - b)) {
        veiculos.set(vid, await validarVeiculoNoEscopo(trx, vid, competencia));
      }
      const veiculoResultante = veiculos.get(veiculoId)!;
      const motoristas = new Map<number, string>();
      const idsMotoristas = [multaExistente.motorista_id, motoristaId].filter((mid): mid is number => mid != null);
      for (const mid of [...new Set(idsMotoristas)].sort((a, b) => a - b)) {
        motoristas.set(mid, await validarMotoristaNoEscopo(trx, mid, competencia));
      }
      validarCompatibilidade(veiculoResultante.tipo_frota, motoristaId == null ? undefined : motoristas.get(motoristaId));

      const dataCivil = dataCivilInfracao(dados.data_infracao ?? multaExistente.data_infracao);
      const vencimento = dados.data_vencimento === undefined ? multaExistente.data_vencimento : dados.data_vencimento;
      if (!dataCivil || (vencimento && vencimento < dataCivil)) {
        throw new AppError('A data de vencimento não pode ser anterior à data da infração', 400);
      }

      const trocouVeiculo = dados.veiculo_id !== undefined && dados.veiculo_id !== multaExistente.veiculo_id;
      const placaResultante = trocouVeiculo || !multaExistente.placa_veiculo
        ? (normalizarIdentificacaoMulta(veiculoResultante.placa) || null)
        : multaExistente.placa_veiculo;
      const dadosAtualizacao = trocouVeiculo || !multaExistente.placa_veiculo
        ? { ...dados, placa_veiculo: placaResultante }
        : dados;

      const orgao = dados.orgao_autuador === undefined ? multaExistente.orgao_autuador : dados.orgao_autuador;
      const auto = dados.id_infracao === undefined ? multaExistente.id_infracao : dados.id_infracao;
      const relevantes = [dados.veiculo_id, dados.data_infracao, dados.valor, dados.orgao_autuador, dados.id_infracao];
      const avisoDuplicidade = relevantes.some((valor) => valor !== undefined) && !temIdentificacaoForte(orgao, auto, placaResultante)
        && await multaModel.buscarPossivelDuplicidadeFraca(
          { veiculo_id: veiculoId, dataCivil, valor: dados.valor ?? multaExistente.valor, excluirId: id, apenasAdministrativa: competencia === PERFIS.GESTOR_FROTA },
          trx
        );

      let atualizada: Multa | undefined;
      try {
        atualizada = await multaModel.atualizar(id, dadosAtualizacao, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador, número de auto de infração e placa do veículo.',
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
          acao: `Multa ${id} atualizada${avisoDuplicidade ? ' (aviso_duplicidade)' : ''}`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return avisoDuplicidade ? { ...atualizada, aviso_duplicidade: true } : atualizada;
    });
  },

  async excluir(id: number, autorId: number, perfil?: Perfil): Promise<void> {
    await db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      await validarVeiculoNoEscopo(trx, multaExistente.veiculo_id, competencia);
      if (multaExistente.motorista_id != null) {
        await validarMotoristaNoEscopo(trx, multaExistente.motorista_id, competencia);
      }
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

  async listar(perfil: Perfil): Promise<Multa[]> {
    if (perfil !== PERFIS.ADMINISTRADOR && perfil !== PERFIS.GESTOR_FROTA) {
      throw new AppError('Sem permissão para consultar multas', 403);
    }
    return perfil === PERFIS.GESTOR_FROTA ? multaModel.listar(undefined, true) : multaModel.listar();
  },
};
