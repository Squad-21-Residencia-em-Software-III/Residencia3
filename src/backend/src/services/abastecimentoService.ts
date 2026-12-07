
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
import { type Perfil } from '../constants/perfis';
import type { Usuario } from '../models/usuarioModel';
import { veiculoModel } from '../models/veiculoModel';
import {
  carregarAutorizacaoTravada,
  concessaoDaOperacao,
  operacaoDaFrota,
  permiteCapacidade,
  vinculacaoUnidadeSvo,
  type AutorizacaoAtual,
} from './autorizacaoService';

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

const CONSULTAR = 'abastecimentos.consultar';
const FROTAS = { ADM: 'ADMINISTRATIVA', SVO: 'SVO' } as const;

async function frotaDoVeiculoAutorizado(veiculoId: number, ator: AutorizacaoAtual, trx: Knex.Transaction) {
  const veiculo = await trx('veiculos').where({ id: veiculoId }).first('tipo_frota');
  if (!veiculo) throw new AppError('Veículo não encontrado', 404);

  const operacao = veiculo.tipo_frota === 'SVO' ? 'SVO' :
    veiculo.tipo_frota === 'ADMINISTRATIVA' ? 'ADM' : undefined;
  if (!operacao) throw new AppError('Acesso não autorizado aos registros deste veículo', 403);

  const alcance = ator.concessoes.find((c) => c.codigo === CONSULTAR && c.operacao === operacao)?.alcance;
  if (alcance === 'VINCULADO') {
    const motorista = await trx('motoristas').where({ usuario_id: ator.id }).first('tipo_motorista');
    if (!motorista) throw new AppError('Usuário não possui vínculo ativo como motorista', 403);

    const tipoMotorista = operacao === 'SVO' ? 'SVO' : 'FROTA';
    if (motorista.tipo_motorista !== tipoMotorista) {
      throw new AppError('Acesso não autorizado aos registros deste veículo', 403);
    }
    await garantirVeiculoVinculado(ator.id, veiculoId, trx);
  }

  const unidadeAssociada = operacao === 'SVO' && alcance === 'UNIDADES' && await vinculacaoUnidadeSvo(ator, trx);
  if (!permiteCapacidade(ator, CONSULTAR, { operacao, vinculado: alcance === 'VINCULADO', unidadeAssociada })) {
    throw new AppError('Acesso não autorizado aos registros deste veículo', 403);
  }
  return FROTAS[operacao];
}

export const abastecimentoService = {
  async criar(
    dados: CriarAbastecimentoInput,
    autor: IdentificadorAutor
  ): Promise<AbastecimentoComPreco> {
    return db.transaction(async (trx) => {
      const { id: autorId } = await resolverAutor(autor, trx);
      const ator = await carregarAutorizacaoTravada(autorId, trx);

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

      const operacao = operacaoDaFrota(veiculoTravado.tipo_frota);
      if (!operacao) {
        throw new AppError('Acesso não autorizado aos registros deste veículo', 403);
      }

      const concessao = concessaoDaOperacao(ator, 'abastecimentos.criar', operacao);
      const unidadeAssociada = operacao === 'SVO' && concessao?.alcance === 'UNIDADES'
        ? await vinculacaoUnidadeSvo(ator, trx, true)
        : undefined;
      const podeComoGestor = permiteCapacidade(ator, 'abastecimentos.criar', { operacao, unidadeAssociada });
      const podeComoMotorista = !podeComoGestor
        && concessao?.alcance === 'VINCULADO'
        && permiteCapacidade(ator, 'abastecimentos.criar', { operacao, vinculado: true });

      if (!podeComoGestor && !podeComoMotorista) {
        if (operacao === 'SVO' && concessao?.alcance === 'UNIDADES' && !unidadeAssociada) {
          throw new AppError('Você não está associado à unidade SVO', 403);
        }
        throw new AppError(
          veiculoTravado.tipo_frota === 'SVO'
            ? 'Acesso não autorizado a veículo SVO'
            : 'Você não tem permissão para registrar abastecimento neste veículo',
          403,
        );
      }

      let motoristaIdFinal: number;

      if (podeComoMotorista) {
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
    ator: AutorizacaoAtual,
    trx: Knex.Transaction,
  ): Promise<AbastecimentoComPreco[]> {
    await frotaDoVeiculoAutorizado(veiculoId, ator, trx);
    return abastecimentoModel.listarPorVeiculo(veiculoId, undefined, trx);
  },

  async listar(
    query: HistoricoAbastecimentoQuery,
    ator: AutorizacaoAtual,
    trx: Knex.Transaction,
  ): Promise<Paginado<AbastecimentoComPreco, ResumoAbastecimentos>> {
    let tiposFrota: string[];
    if (query.veiculo_id) {
      tiposFrota = [await frotaDoVeiculoAutorizado(query.veiculo_id, ator, trx)];
    } else {
      const unidadeAssociada = ator.concessoes.some((c) =>
        c.codigo === CONSULTAR && c.operacao === 'SVO' && c.alcance === 'UNIDADES'
      ) && await vinculacaoUnidadeSvo(ator, trx);
      tiposFrota = (['ADM', 'SVO'] as const)
        .filter((operacao) => permiteCapacidade(ator, CONSULTAR, {
          operacao, unidadeAssociada: operacao === 'SVO' && unidadeAssociada,
        }))
        .map((operacao) => FROTAS[operacao]);
      if (tiposFrota.length === 0) {
        if (ator.concessoes.some((c) => c.codigo === CONSULTAR && c.alcance === 'VINCULADO')) {
          throw new AppError('Informe o veículo para consultar o histórico', 400);
        }
        throw new AppError('Você não tem permissão para acessar este recurso', 403);
      }
    }
    return abastecimentoModel.listarPaginado({
      pagina: query.pagina,
      limite: query.limite,
      ...(query.veiculo_id ? { veiculoId: query.veiculo_id } : {}),
      ...(query.data_inicio ? { dataInicio: query.data_inicio } : {}),
      ...(query.data_fim ? { dataFim: query.data_fim } : {}),
      ...(query.busca ? { busca: query.busca } : {}),
      tiposFrota,
    }, trx);
  },
};
