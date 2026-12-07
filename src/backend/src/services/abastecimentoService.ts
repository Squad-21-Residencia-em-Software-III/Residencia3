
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

function normalizarValorEditavel(campo: keyof CamposEditaveisAbastecimento, valor: unknown): unknown {
  if (valor == null) return valor;
  if (campo === 'data_abastecimento') {
    if (valor instanceof Date) {
      if (Number.isNaN(valor.getTime())) throw new TypeError('Data de abastecimento inválida');
      // O parser de DATE do pg cria meia-noite local; os getters preservam o dia civil sem UTC.
      return [
        String(valor.getFullYear()).padStart(4, '0'),
        String(valor.getMonth() + 1).padStart(2, '0'),
        String(valor.getDate()).padStart(2, '0'),
      ].join('-');
    }
    if (typeof valor === 'string') return valor.slice(0, 10);
    throw new TypeError('Data de abastecimento inválida');
  }
  if (campo === 'litros' || campo === 'valor_total') return Number(valor).toFixed(2);
  if (campo === 'quilometragem' || campo === 'motorista_id') return Number(valor);
  if (campo === 'posto_combustivel') return String(valor).trim();
  return valor;
}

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

function resolverAutorId(autor: IdentificadorAutor): number {
  return typeof autor === 'number' ? autor : autor.id;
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
      const autorId = resolverAutorId(autor);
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
        autorId,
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
    // A rota aplica os padrões de ordenação; chamadas internas podem omiti-los
    query: Omit<HistoricoAbastecimentoQuery, 'ordenar' | 'direcao'> &
      Partial<Pick<HistoricoAbastecimentoQuery, 'ordenar' | 'direcao'>>,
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

    return {
      ...pagina,
      dados: await anexarPermissoesDeAlteracao(pagina.dados, ator, trx),
    };
  },

  async atualizar(
    id: number,
    dados: AtualizarAbastecimentoInput,
    autor: IdentificadorAutor
  ): Promise<AbastecimentoComPreco> {
    return db.transaction(async (trx) => {
      const { registro, veiculo, ehMotorista, autorId } = await travarParaAlterar(
        id,
        autor,
        'abastecimentos.editar',
        trx
      );

      const campos: CamposEditaveisAbastecimento = {};

      const mudou = (campo: keyof CamposEditaveisAbastecimento, novo: unknown) =>
        normalizarValorEditavel(campo, registro[campo]) !== normalizarValorEditavel(campo, novo);
      if (dados.data_abastecimento !== undefined && mudou('data_abastecimento', dados.data_abastecimento)) campos.data_abastecimento = dados.data_abastecimento;
      if (dados.quilometragem !== undefined && mudou('quilometragem', dados.quilometragem)) campos.quilometragem = dados.quilometragem;
      if (dados.litros !== undefined && mudou('litros', dados.litros)) campos.litros = dados.litros;
      if (dados.valor_total !== undefined && mudou('valor_total', dados.valor_total)) campos.valor_total = dados.valor_total;
      if (dados.posto_combustivel !== undefined && mudou('posto_combustivel', dados.posto_combustivel)) campos.posto_combustivel = dados.posto_combustivel;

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
      if (campos.quilometragem !== undefined) {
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

      if (Object.keys(campos).length === 0) {
        const registroAtual = {
          ...registro,
          preco_por_litro: Number(registro.litros) > 0
            ? Number((Number(registro.valor_total) / Number(registro.litros)).toFixed(3))
            : 0,
        };
        delete registroAtual.registrado_por_id;
        return registroAtual;
      }

      const alteracoes = Object.fromEntries(Object.keys(campos).sort().map((campo) => [campo, {
        antes: normalizarValorEditavel(campo as keyof CamposEditaveisAbastecimento, registro[campo as keyof CamposEditaveisAbastecimento]),
        depois: normalizarValorEditavel(campo as keyof CamposEditaveisAbastecimento, campos[campo as keyof CamposEditaveisAbastecimento]),
      }]));
      const atualizado = await abastecimentoModel.atualizar(registro.id, campos, trx);

      const alterados = Object.keys(campos).sort().join(',');
      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `EDITOU_ABASTECIMENTO id=${registro.id} veiculo=${veiculo.id} campos=${alterados}`,
          modulo: MODULOS_AUDITORIA.VEICULOS ?? 'VEICULOS',
          detalhes: { abastecimento_id: registro.id, alteracoes },
        },
        trx
      );

      return atualizado;
    });
  },

  async excluir(
    id: number,
    motivo: string,
    autor: IdentificadorAutor
  ): Promise<{ id: number; excluido: true; excluido_em: Date | string; excluido_por: number }> {
    const motivoLimpo = typeof motivo === 'string' ? motivo.trim() : '';
    if (motivoLimpo.length < 5 || motivoLimpo.length > 200) {
      throw new AppError('O motivo da exclusão deve ter entre 5 e 200 caracteres', 400);
    }

    return db.transaction(async (trx) => {
      const { registro, veiculo, autorId } = await travarParaAlterar(
        id,
        autor,
        'abastecimentos.excluir',
        trx
      );

      const excluido = await abastecimentoModel.marcarExcluido(registro.id, autorId, motivoLimpo, trx);
      if (!excluido || !excluido.excluido_em || excluido.excluido_por == null) {
        throw new AppError('Abastecimento não encontrado', 404);
      }

      const resumoMotivo = motivoLimpo.length > 140 ? `${motivoLimpo.slice(0, 137)}...` : motivoLimpo;
      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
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
const ACOES_ALTERACAO = ['abastecimentos.editar', 'abastecimentos.excluir'] as const;

async function anexarPermissoesDeAlteracao(
  registros: AbastecimentoComPreco[],
  ator: AutorizacaoAtual,
  trx: Knex.Transaction
): Promise<Array<AbastecimentoComPreco & { pode_editar: boolean; pode_excluir: boolean; pode_alterar: boolean }>> {
  if (registros.length === 0) return [];

  const concessoesAlteracao = ator.concessoes.filter((c) =>
    ACOES_ALTERACAO.includes(c.codigo as (typeof ACOES_ALTERACAO)[number])
  );
  if (concessoesAlteracao.length === 0) {
    return registros.map((registro) => {
      const dadosPublicos = { ...registro };
      delete dadosPublicos.registrado_por_id;
      return { ...dadosPublicos, pode_editar: false, pode_excluir: false, pode_alterar: false };
    });
  }

  const precisaUnidadeSvo = concessoesAlteracao.some(
    (c) => c.operacao === 'SVO' && c.alcance === 'UNIDADES'
  );
  const unidadeSvoAssociada = precisaUnidadeSvo ? await vinculacaoUnidadeSvo(ator, trx) : false;

  const precisaVinculado = concessoesAlteracao.some((c) => c.alcance === 'VINCULADO');
  const motoristaDoAutor = precisaVinculado
    ? await trx('motoristas').where({ usuario_id: ator.id }).first('id', 'status', 'tipo_motorista')
    : null;
  const veiculosVinculados =
    precisaVinculado && motoristaDoAutor && motoristaDoAutor.status !== 'INATIVO'
      ? await veiculoModel.idsVinculadosAoUsuarioMotorista(ator.id, trx)
      : [];

  const podeAcao = (
    codigo: (typeof ACOES_ALTERACAO)[number],
    registro: AbastecimentoComPreco
  ): boolean => {
    const operacao = operacaoDaFrota(registro.veiculo_tipo_frota ?? '');
    if (!operacao) return false;
    const concessao = concessaoDaOperacao(ator, codigo, operacao);
    if (!concessao) return false;
    if (concessao.alcance === 'VINCULADO') {
      const tipoEsperado = operacao === 'SVO' ? 'SVO' : 'FROTA';
      return (
        Boolean(
          motoristaDoAutor &&
            motoristaDoAutor.status !== 'INATIVO' &&
            motoristaDoAutor.tipo_motorista === tipoEsperado &&
            Number(registro.registrado_por_id) === ator.id &&
            veiculosVinculados.includes(Number(registro.veiculo_id))
        ) && permiteCapacidade(ator, codigo, { operacao, vinculado: true })
      );
    }
    return permiteCapacidade(ator, codigo, {
      operacao,
      unidadeAssociada: operacao === 'SVO' ? unidadeSvoAssociada : undefined,
    });
  };

  return registros.map((registro) => {
    const dadosPublicos = { ...registro };
    delete dadosPublicos.registrado_por_id;
    const pode_editar = podeAcao('abastecimentos.editar', registro);
    const pode_excluir = podeAcao('abastecimentos.excluir', registro);
    return {
      ...dadosPublicos,
      pode_editar,
      pode_excluir,
      pode_alterar: pode_editar || pode_excluir,
    };
  });
}

/**
 * Revalida autorização sob trava transacional, bloqueia veículo e abastecimento na ordem canônica
 * e aplica as invariantes de gestão (OPERACAO/UNIDADES) ou motorista vinculado/autor (VINCULADO).
 * Registro inexistente ou já excluído responde 404.
 */
async function travarParaAlterar(
  id: number,
  autor: IdentificadorAutor,
  capacidade: 'abastecimentos.editar' | 'abastecimentos.excluir',
  trx: Knex.Transaction
): Promise<{
  registro: Abastecimento;
  veiculo: { id: number; tipo_frota: string };
  ehMotorista: boolean;
  autorId: number;
}> {
  const autorId = resolverAutorId(autor);
  const ator = await carregarAutorizacaoTravada(autorId, trx);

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

  const operacao = operacaoDaFrota(veiculo.tipo_frota);
  if (!operacao) {
    throw new AppError('Você não tem permissão para alterar abastecimentos', 403);
  }

  const concessao = concessaoDaOperacao(ator, capacidade, operacao);
  const unidadeAssociada =
    operacao === 'SVO' && concessao?.alcance === 'UNIDADES'
      ? await vinculacaoUnidadeSvo(ator, trx, true)
      : undefined;

  const podeComoGestor = permiteCapacidade(ator, capacidade, { operacao, unidadeAssociada });
  const podeComoMotorista =
    !podeComoGestor &&
    concessao?.alcance === 'VINCULADO' &&
    permiteCapacidade(ator, capacidade, { operacao, vinculado: true });

  if (!podeComoGestor && !podeComoMotorista) {
    if (operacao === 'SVO' && concessao?.alcance === 'UNIDADES' && !unidadeAssociada) {
      throw new AppError('Você não está associado à unidade SVO', 403);
    }
    throw new AppError(
      veiculo.tipo_frota === 'SVO'
        ? 'Acesso não autorizado a veículo SVO'
        : 'Você não tem permissão para alterar abastecimentos',
      403
    );
  }

  if (podeComoMotorista) {
    const motoristaDoUsuario = await trx('motoristas')
      .where({ usuario_id: autorId })
      .first('id', 'status', 'tipo_motorista');
    const frotaCompativel =
      motoristaDoUsuario?.tipo_motorista === 'SVO'
        ? veiculo.tipo_frota === 'SVO'
        : motoristaDoUsuario?.tipo_motorista === 'FROTA'
          ? veiculo.tipo_frota === 'ADMINISTRATIVA'
          : false;
    if (
      !motoristaDoUsuario ||
      motoristaDoUsuario.status === 'INATIVO' ||
      !frotaCompativel ||
      Number(registro.registrado_por_id) !== autorId
    ) {
      throw new AppError(
        'Você só pode alterar abastecimentos registrados por você com vínculo operacional ativo',
        403
      );
    }
    // Mesmas regras da leitura: veículo ainda vinculado ao motorista em viagem/ordem ativa
    await garantirVeiculoVinculado(autorId, veiculo.id, trx);
  }

  return { registro, veiculo, ehMotorista: podeComoMotorista, autorId };
}
