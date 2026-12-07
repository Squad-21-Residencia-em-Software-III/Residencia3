
import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  abastecimentoModel,
  type AbastecimentoComPreco,
} from '../models/abastecimentoModel';
import type { CriarAbastecimentoInput } from '../validators/abastecimentoSchemas';
import type {
  HistoricoAbastecimentoQuery,
  Paginado,
  ResumoAbastecimentos,
} from '../validators/historicoPaginadoSchema';
import { PERFIS, type Perfil } from '../constants/perfis';
import type { Usuario } from '../models/usuarioModel';
import { veiculoModel } from '../models/veiculoModel';

const VEICULO_NAO_VINCULADO = 'Este veículo não está vinculado a uma viagem sua em andamento ou agendada';

// O motorista só atua sobre os veículos das próprias viagens/ordens ativas (DVP: "veículos a ele vinculados")
async function garantirVeiculoVinculado(
  usuarioId: number,
  veiculoId: number,
  conexao: Knex = db
): Promise<void> {
  const vinculados = await veiculoModel.idsVinculadosAoUsuarioMotorista(usuarioId, conexao);
  if (!vinculados.includes(Number(veiculoId))) {
    throw new AppError(VEICULO_NAO_VINCULADO, 403);
  }
}

export type IdentificadorAutor = Usuario | { id: number; perfil?: Perfil } | number;

async function resolverAutor(
  autor: IdentificadorAutor,
  conexao: Knex = db
): Promise<{ id: number; perfil?: Perfil }> {
  if (typeof autor === 'number') {
    const usuario = await conexao('usuarios').where({ id: autor }).first();
    return { id: autor, perfil: usuario?.perfil };
  }
  return { id: autor.id, perfil: autor.perfil };
}

async function garantirLeituraDoVeiculo(
  veiculoId: number,
  autor?: IdentificadorAutor,
  conexao: Knex = db
): Promise<{ id: number; tipo_frota: string }> {
  const veiculo = await conexao('veiculos')
    .where({ id: veiculoId })
    .first('id', 'tipo_frota');

  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }

  if (autor !== undefined) {
    const { id: autorId, perfil: autorPerfil } = await resolverAutor(autor, conexao);

    if (autorPerfil === PERFIS.GESTOR_FROTA && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
      throw new AppError('Acesso não autorizado a veículo SVO', 403);
    }

    const ehPerfilMotorista =
      autorPerfil === PERFIS.MOTORISTA_FROTA ||
      autorPerfil === PERFIS.MOTORISTA_SVO;

    if (ehPerfilMotorista) {
      const motoristaDoUsuario = await conexao('motoristas')
        .where({ usuario_id: autorId })
        .first();

      if (!motoristaDoUsuario) {
        throw new AppError('Usuário não possui vínculo ativo como motorista', 403);
      }

      if (motoristaDoUsuario.tipo_motorista === 'FROTA' && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
        throw new AppError('Acesso não autorizado aos registros deste veículo', 403);
      }
      if (motoristaDoUsuario.tipo_motorista === 'SVO' && veiculo.tipo_frota !== 'SVO') {
        throw new AppError('Acesso não autorizado aos registros deste veículo', 403);
      }

      await garantirVeiculoVinculado(autorId, veiculo.id, conexao);
    }
  }

  return veiculo;
}

export const abastecimentoService = {
  async criar(
    dados: CriarAbastecimentoInput,
    autor: IdentificadorAutor
  ): Promise<AbastecimentoComPreco> {
    return db.transaction(async (trx) => {
      const { id: autorId, perfil: autorPerfil } = await resolverAutor(autor, trx);

      // SCRUM-406: serializa os lançamentos do mesmo veículo e usa o estado bloqueado como fonte
      // única de verdade para status, tipo_frota, competência, vínculos e quilometragem.
      const veiculoTravado = await trx('veiculos')
        .where({ id: dados.veiculo_id })
        .forUpdate()
        .first('id', 'status', 'tipo_frota');

      if (!veiculoTravado) {
        throw new AppError('Veículo não encontrado', 404);
      }

      if (veiculoTravado.status === 'INATIVO') {
        throw new AppError('Não é permitido abastecer veículo inativo', 400);
      }

      if (autorPerfil === PERFIS.GESTOR_FROTA && veiculoTravado.tipo_frota !== 'ADMINISTRATIVA') {
        throw new AppError('Acesso não autorizado a veículo SVO', 403);
      }

      const ehPerfilMotorista =
        autorPerfil === PERFIS.MOTORISTA_FROTA ||
        autorPerfil === PERFIS.MOTORISTA_SVO;

      let motoristaIdFinal: number;

      if (ehPerfilMotorista) {
        // Quando for motorista, recupera o motorista do token e ignora o motorista_id do body
        const motoristaDoUsuario = await trx('motoristas')
          .where({ usuario_id: autorId })
          .first();

        if (!motoristaDoUsuario) {
          throw new AppError('Usuário não possui vínculo ativo como motorista', 403);
        }

        if (motoristaDoUsuario.status === 'INATIVO') {
          throw new AppError('Motorista inativo não tem permissão para registrar abastecimento', 403);
        }

        // Valida vínculo de frota usando o tipo_frota atual do veículo bloqueado
        if (motoristaDoUsuario.tipo_motorista === 'FROTA' && veiculoTravado.tipo_frota !== 'ADMINISTRATIVA') {
          throw new AppError(
            'Motorista da frota administrativa não tem permissão para abastecer veículo SVO',
            403
          );
        }
        if (motoristaDoUsuario.tipo_motorista === 'SVO' && veiculoTravado.tipo_frota !== 'SVO') {
          throw new AppError(
            'Motorista SVO não tem permissão para abastecer veículo da frota administrativa',
            403
          );
        }

        await garantirVeiculoVinculado(autorId, veiculoTravado.id, trx);

        motoristaIdFinal = motoristaDoUsuario.id;
      } else {
        // Administrador ou Gestor de Frota
        const motorista = await trx('motoristas')
          .where({ id: dados.motorista_id })
          .first();

        if (!motorista) {
          throw new AppError('Motorista não encontrado', 404);
        }

        if (motorista.status === 'INATIVO') {
          throw new AppError('Motorista informado está inativo', 400);
        }

        if (motorista.tipo_motorista === 'FROTA' && veiculoTravado.tipo_frota !== 'ADMINISTRATIVA') {
          throw new AppError(
            'Motorista da frota administrativa não pode ser vinculado a veículo SVO',
            400
          );
        }
        if (motorista.tipo_motorista === 'SVO' && veiculoTravado.tipo_frota !== 'SVO') {
          throw new AppError(
            'Motorista SVO não pode ser vinculado a veículo da frota administrativa',
            400
          );
        }

        motoristaIdFinal = motorista.id;
      }

      if (!dados.posto_combustivel?.trim()) {
        throw new AppError('Informe o nome do posto utilizado', 400);
      }

      const dadosAbastecimento: CriarAbastecimentoInput = {
        ...dados,
        motorista_id: motoristaIdFinal,
      };

      const ultimoAbastecimento = await trx('abastecimentos')
        .where({ veiculo_id: dados.veiculo_id })
        .orderBy('quilometragem', 'desc')
        .first();

      if (
        ultimoAbastecimento &&
        dados.quilometragem < Number(ultimoAbastecimento.quilometragem)
      ) {
        throw new AppError(
          'A quilometragem não pode ser menor que a do último abastecimento do veículo',
          400
        );
      }

      // Cadastra o abastecimento
      const abastecimento = await abastecimentoModel.cadastrar(
        dadosAbastecimento,
        trx
      );

      // Registra a ação na auditoria
      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `CRIOU_ABASTECIMENTO id=${abastecimento.id} veiculo=${dados.veiculo_id}`,
          modulo: MODULOS_AUDITORIA.VEICULOS ?? 'VEICULOS',
        },
        trx
      );

      return abastecimento;
    });
  },

  async listarPorVeiculo(
    veiculoId: number,
    autor?: IdentificadorAutor
  ): Promise<AbastecimentoComPreco[]> {
    await garantirLeituraDoVeiculo(veiculoId, autor);
    return abastecimentoModel.listarPorVeiculo(veiculoId);
  },

  // SCRUM-404: histórico consolidado, filtrado, agregado e paginado no escopo do autor.
  // Usa transação READ ONLY REPEATABLE READ para garantir consistência entre validação, resumo e página.
  async listar(
    query: HistoricoAbastecimentoQuery,
    autor: { id: number; perfil: Perfil }
  ): Promise<Paginado<AbastecimentoComPreco, ResumoAbastecimentos>> {
    const motorista = autor.perfil === PERFIS.MOTORISTA_FROTA || autor.perfil === PERFIS.MOTORISTA_SVO;
    if (motorista && !query.veiculo_id) {
      throw new AppError('Informe o veículo para consultar o histórico', 400);
    }

    return db.transaction(
      async (trx) => {
        if (query.veiculo_id) {
          await garantirLeituraDoVeiculo(query.veiculo_id, autor, trx);
        }

        const tiposFrota =
          autor.perfil === PERFIS.ADMINISTRADOR
            ? null
            : autor.perfil === PERFIS.MOTORISTA_SVO
              ? ['SVO']
              : ['ADMINISTRATIVA'];

        return abastecimentoModel.listarPaginado(
          {
            pagina: query.pagina,
            limite: query.limite,
            ...(query.veiculo_id ? { veiculoId: query.veiculo_id } : {}),
            ...(query.data_inicio ? { dataInicio: query.data_inicio } : {}),
            ...(query.data_fim ? { dataFim: query.data_fim } : {}),
            ...(query.busca ? { busca: query.busca } : {}),
            tiposFrota,
          },
          trx
        );
      },
      { isolationLevel: 'repeatable read', readOnly: true }
    );
  },
};
