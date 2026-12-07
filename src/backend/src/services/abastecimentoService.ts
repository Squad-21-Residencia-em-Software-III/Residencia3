
import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  abastecimentoModel,
  type Abastecimento,
  type AbastecimentoComPreco,
  type CamposEditaveisAbastecimento,
} from '../models/abastecimentoModel';
import type {
  AtualizarAbastecimentoInput,
  CriarAbastecimentoInput,
} from '../validators/abastecimentoSchemas';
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
        .whereNull('excluido_em')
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
    // A rota aplica os padrões de ordenação; chamadas internas podem omiti-los
    query: Omit<HistoricoAbastecimentoQuery, 'ordenar' | 'direcao'> &
      Partial<Pick<HistoricoAbastecimentoQuery, 'ordenar' | 'direcao'>>,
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

        const pagina = await abastecimentoModel.listarPaginado(
          {
            pagina: query.pagina,
            limite: query.limite,
            ...(query.veiculo_id ? { veiculoId: query.veiculo_id } : {}),
            ...(query.data_inicio ? { dataInicio: query.data_inicio } : {}),
            ...(query.data_fim ? { dataFim: query.data_fim } : {}),
            ...(query.busca ? { busca: query.busca } : {}),
            tiposFrota,
            ordenacao: { coluna: query.ordenar ?? 'data', direcao: query.direcao ?? 'desc' },
          },
          trx
        );

        // Diz à tela quais linhas o autor pode editar/excluir (a regra é revalidada na alteração)
        const motoristaDoAutor = motorista
          ? await trx('motoristas').where({ usuario_id: autor.id }).first('id')
          : null;
        return {
          ...pagina,
          dados: pagina.dados.map((registro) => ({
            ...registro,
            pode_alterar: motorista
              ? motoristaDoAutor != null && Number(registro.motorista_id) === Number(motoristaDoAutor.id)
              : autor.perfil === PERFIS.ADMINISTRADOR || autor.perfil === PERFIS.GESTOR_FROTA,
          })),
        };
      },
      { isolationLevel: 'repeatable read', readOnly: true }
    );
  },

  async atualizar(
    id: number,
    dados: AtualizarAbastecimentoInput,
    autor: { id: number; perfil: Perfil }
  ): Promise<AbastecimentoComPreco> {
    return db.transaction(async (trx) => {
      const { registro, veiculo, ehMotorista } = await travarParaAlterar(id, autor, trx);

      const campos: CamposEditaveisAbastecimento = {};
      if (dados.data_abastecimento !== undefined) campos.data_abastecimento = dados.data_abastecimento;
      if (dados.quilometragem !== undefined) campos.quilometragem = dados.quilometragem;
      if (dados.litros !== undefined) campos.litros = dados.litros;
      if (dados.valor_total !== undefined) campos.valor_total = dados.valor_total;
      if (dados.posto_combustivel !== undefined) campos.posto_combustivel = dados.posto_combustivel;

      if (dados.motorista_id !== undefined && Number(dados.motorista_id) !== Number(registro.motorista_id)) {
        if (ehMotorista) {
          throw new AppError('O motorista não pode trocar o condutor do abastecimento', 403);
        }
        const motorista = await trx('motoristas').where({ id: dados.motorista_id }).first();
        if (!motorista) {
          throw new AppError('Motorista não encontrado', 404);
        }
        if (motorista.status === 'INATIVO') {
          throw new AppError('Motorista informado está inativo', 400);
        }
        if (motorista.tipo_motorista === 'FROTA' && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
          throw new AppError('Motorista da frota administrativa não pode ser vinculado a veículo SVO', 400);
        }
        if (motorista.tipo_motorista === 'SVO' && veiculo.tipo_frota !== 'SVO') {
          throw new AppError('Motorista SVO não pode ser vinculado a veículo da frota administrativa', 400);
        }
        campos.motorista_id = motorista.id;
      }

      // A km continua crescendo na ordem de lançamento do veículo, como o cadastro já exige
      if (campos.quilometragem !== undefined && campos.quilometragem !== Number(registro.quilometragem)) {
        const faixa = await abastecimentoModel.faixaQuilometragem(veiculo.id, registro.id, trx);
        if (faixa.minima !== null && campos.quilometragem < faixa.minima) {
          throw new AppError(
            `A quilometragem não pode ser menor que a do abastecimento anterior do veículo (${faixa.minima} km)`,
            400
          );
        }
        if (faixa.maxima !== null && campos.quilometragem > faixa.maxima) {
          throw new AppError(
            `A quilometragem não pode ser maior que a do abastecimento seguinte do veículo (${faixa.maxima} km)`,
            400
          );
        }
      }

      const atualizado = await abastecimentoModel.atualizar(registro.id, campos, trx);

      const alterados = Object.keys(campos).sort().join(',') || 'nenhum';
      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: `EDITOU_ABASTECIMENTO id=${registro.id} veiculo=${veiculo.id} campos=${alterados}`,
          modulo: MODULOS_AUDITORIA.VEICULOS ?? 'VEICULOS',
        },
        trx
      );

      return atualizado;
    });
  },

  async excluir(
    id: number,
    motivo: string,
    autor: { id: number; perfil: Perfil }
  ): Promise<{ id: number; excluido: true; excluido_em: Date | string; excluido_por: number }> {
    const motivoLimpo = typeof motivo === 'string' ? motivo.trim() : '';
    if (motivoLimpo.length < 5 || motivoLimpo.length > 200) {
      throw new AppError('O motivo da exclusão deve ter entre 5 e 200 caracteres', 400);
    }

    return db.transaction(async (trx) => {
      const { registro, veiculo } = await travarParaAlterar(id, autor, trx);

      const excluido = await abastecimentoModel.marcarExcluido(registro.id, autor.id, motivoLimpo, trx);
      if (!excluido || !excluido.excluido_em || excluido.excluido_por == null) {
        throw new AppError('Abastecimento não encontrado', 404);
      }

      const resumoMotivo = motivoLimpo.length > 140 ? `${motivoLimpo.slice(0, 137)}...` : motivoLimpo;
      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: `EXCLUIU_LOGICAMENTE_ABASTECIMENTO id=${registro.id} veiculo=${veiculo.id} motivo="${resumoMotivo}"`,
          modulo: MODULOS_AUDITORIA.VEICULOS ?? 'VEICULOS',
        },
        trx
      );

      return {
        id: excluido.id,
        excluido: true,
        excluido_em: excluido.excluido_em,
        excluido_por: excluido.excluido_por,
      };
    });
  },
};

const ABASTECIMENTO_NAO_ENCONTRADO = 'Abastecimento não encontrado';

/**
 * Trava veículo e abastecimento (nessa ordem, a mesma do cadastro) e confere se o autor pode alterá-lo:
 * - Administrador: qualquer registro;
 * - Gestor de Frota: registros da frota administrativa;
 * - Motorista: só o que ele registrou, e enquanto o veículo estiver vinculado a ele.
 * Registro inexistente ou já excluído responde 404.
 */
async function travarParaAlterar(
  id: number,
  autor: { id: number; perfil: Perfil },
  trx: Knex.Transaction
): Promise<{
  registro: Abastecimento;
  veiculo: { id: number; tipo_frota: string };
  ehMotorista: boolean;
}> {
  const previa = await trx('abastecimentos').where({ id }).first('veiculo_id', 'excluido_em');
  if (!previa || previa.excluido_em) {
    throw new AppError(ABASTECIMENTO_NAO_ENCONTRADO, 404);
  }

  const veiculo = await trx('veiculos')
    .where({ id: previa.veiculo_id })
    .forUpdate()
    .first('id', 'tipo_frota');
  const registro = await abastecimentoModel.buscarParaAtualizar(id, trx);
  if (!veiculo || !registro || registro.excluido_em || Number(registro.veiculo_id) !== Number(veiculo.id)) {
    throw new AppError(ABASTECIMENTO_NAO_ENCONTRADO, 404);
  }

  const ehMotorista = autor.perfil === PERFIS.MOTORISTA_FROTA || autor.perfil === PERFIS.MOTORISTA_SVO;

  if (autor.perfil === PERFIS.ADMINISTRADOR) {
    return { registro, veiculo, ehMotorista };
  }

  if (autor.perfil === PERFIS.GESTOR_FROTA) {
    if (veiculo.tipo_frota !== 'ADMINISTRATIVA') {
      throw new AppError('Acesso não autorizado a veículo SVO', 403);
    }
    return { registro, veiculo, ehMotorista };
  }

  if (ehMotorista) {
    const motoristaDoUsuario = await trx('motoristas').where({ usuario_id: autor.id }).first('id');
    if (!motoristaDoUsuario || Number(motoristaDoUsuario.id) !== Number(registro.motorista_id)) {
      throw new AppError('Você só pode alterar os abastecimentos registrados por você', 403);
    }
    // Mesmas regras da leitura: frota compatível e veículo ainda vinculado ao motorista
    await garantirLeituraDoVeiculo(veiculo.id, autor, trx);
    return { registro, veiculo, ehMotorista };
  }

  throw new AppError('Você não tem permissão para alterar abastecimentos', 403);
}
