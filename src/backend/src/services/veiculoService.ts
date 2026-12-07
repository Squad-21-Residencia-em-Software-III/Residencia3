import type { Knex } from 'knex';
import { db } from '../config/database';
import { type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  veiculoModel,
  type Veiculo,
  type VeiculoSvoDisponivel,
  type OcupacaoVeiculoSvo,
  type VeiculoConsultaBasica,
} from '../models/veiculoModel';
import {
  autorizarNaFrota,
  carregarAutorizacao,
  carregarAutorizacaoDaSessao,
  frotasGerenciaisAutorizadas,
  permiteCapacidade,
  vinculacaoUnidadeSvo,
} from './autorizacaoService';
import { criarVeiculoSchema, type AtualizarVeiculoInput } from '../validators/veiculoSchemas';
import {
  ORDENS_SVO_COM_RESERVA,
  ordemSvoEmCurso,
} from '../constants/statusOrdemSvo';
import { travarAgendaSvo } from './agendaSvoService';

export const DESLOCAMENTOS_SVO_ATIVOS = ['PLANEJADO', 'EM_CURSO'] as const;
export const VIAGENS_ADM_ATIVAS = ['AGENDADA', 'EM_ANDAMENTO'] as const;

interface CompromissoTemporal {
  inicio: Date | string | null;
  fim: Date | string | null;
  emCurso: boolean;
  peso: number;
}

function calcularPicoSimultaneo(itens: CompromissoTemporal[]): number {
  let baseEmCurso = 0;
  const eventos: { instante: number; delta: number }[] = [];

  for (const item of itens) {
    const inicioMs = item.inicio ? new Date(item.inicio).getTime() : NaN;
    const fimMs = item.fim ? new Date(item.fim).getTime() : NaN;
    const intervaloValido =
      Number.isFinite(inicioMs) && Number.isFinite(fimMs) && fimMs > inicioMs;

    if (item.emCurso || !intervaloValido) {
      baseEmCurso += item.peso;
    } else {
      eventos.push({ instante: inicioMs, delta: item.peso });
      eventos.push({ instante: fimMs, delta: -item.peso });
    }
  }

  // Saídas (-delta) antes de entradas (+delta) no mesmo instante para intervalos semiabertos [inicio, fim)
  eventos.sort((a, b) => a.instante - b.instante || a.delta - b.delta);

  let acumulado = 0;
  let picoEventos = 0;
  for (const ev of eventos) {
    acumulado += ev.delta;
    if (acumulado > picoEventos) {
      picoEventos = acumulado;
    }
  }

  return baseEmCurso + picoEventos;
}

interface OrdemSvoCompromisso {
  id: number;
  status: string;
  inicio_previsto: Date | null;
  fim_previsto: Date | null;
  capacidade_utilizada: number;
  emCurso: boolean;
}

interface CompromissosSvoVeiculo {
  ordens: OrdemSvoCompromisso[];
  deslocamentosAtivos: { id: number; status: string }[];
}

export async function buscarCompromissosSvoVeiculo(
  trx: Knex.Transaction,
  veiculoId: number
): Promise<CompromissosSvoVeiculo> {
  const deslocamentosAtivos: { id: number; status: string }[] = await trx('deslocamentos_svo')
    .where({ veiculo_id: veiculoId })
    .whereIn('status', [...DESLOCAMENTOS_SVO_ATIVOS])
    .select('id', 'status');

  const vinculosAtivos: { ordem_svo_id: number; deslocamento_svo_id: number }[] =
    deslocamentosAtivos.length > 0
      ? await trx('deslocamentos_svo_ordens')
          .whereIn(
            'deslocamento_svo_id',
            deslocamentosAtivos.map((d) => Number(d.id))
          )
          .select('ordem_svo_id', 'deslocamento_svo_id')
      : [];

  const statusDeslocamentoPorId = new Map(
    deslocamentosAtivos.map((d) => [Number(d.id), d.status])
  );
  const ordemIdsEmCursoPorDeslocamento = new Set<number>();
  const ordemIdsDeDeslocamentosAtivos = new Set<number>();

  for (const v of vinculosAtivos) {
    const ordemId = Number(v.ordem_svo_id);
    ordemIdsDeDeslocamentosAtivos.add(ordemId);
    if (statusDeslocamentoPorId.get(Number(v.deslocamento_svo_id)) === 'EM_CURSO') {
      ordemIdsEmCursoPorDeslocamento.add(ordemId);
    }
  }

  const ordensPorVeiculo: {
    id: number;
    status: string;
    inicio_previsto: Date | null;
    fim_previsto: Date | null;
    capacidade_utilizada: number;
  }[] = await trx('ordens_svo')
    .where({ veiculo_id: veiculoId })
    .whereIn('status', [...ORDENS_SVO_COM_RESERVA])
    .select('id', 'status', 'inicio_previsto', 'fim_previsto', 'capacidade_utilizada');

  const idsJaCarregados = new Set(
    ordensPorVeiculo.map((o) => Number(o.id)).filter((id) => Number.isFinite(id))
  );
  const idsFaltantes = [...ordemIdsDeDeslocamentosAtivos].filter(
    (id) => !idsJaCarregados.has(id)
  );

  const ordensPorDeslocamento: typeof ordensPorVeiculo =
    idsFaltantes.length > 0
      ? await trx('ordens_svo')
          .whereIn('id', idsFaltantes)
          .select('id', 'status', 'inicio_previsto', 'fim_previsto', 'capacidade_utilizada')
      : [];

  const ordensUnicas = new Map<number, OrdemSvoCompromisso>();
  const todas = [...ordensPorVeiculo, ...ordensPorDeslocamento];
  for (let idx = 0; idx < todas.length; idx += 1) {
    const ordem = todas[idx];
    const chave = ordem.id != null && Number.isFinite(Number(ordem.id)) ? Number(ordem.id) : -(idx + 1);
    if (ordensUnicas.has(chave)) continue;
    ordensUnicas.set(chave, {
      id: chave,
      status: ordem.status,
      inicio_previsto: ordem.inicio_previsto,
      fim_previsto: ordem.fim_previsto,
      capacidade_utilizada: Number(ordem.capacidade_utilizada) || 0,
      emCurso: ordemSvoEmCurso(ordem.status) || ordemIdsEmCursoPorDeslocamento.has(chave),
    });
  }

  return {
    ordens: [...ordensUnicas.values()],
    deslocamentosAtivos,
  };
}

function ocupacaoSvo(ordens: OrdemSvoCompromisso[]): number {
  return calcularPicoSimultaneo(
    ordens.map((ordem) => ({
      inicio: ordem.inicio_previsto,
      fim: ordem.fim_previsto,
      emCurso: ordem.emCurso,
      peso: ordem.capacidade_utilizada,
    }))
  );
}

/**
 * Calcula o maior número de integrantes ÚNICOS designados na cabine do veículo em um mesmo instante.
 * - Ordens compartilhadas ou sobrepostas com o mesmo usuario_id não duplicam sua contagem.
 * - Compromissos consecutivos (não sobrepostos) não somam integrantes entre si.
 */
async function picoIntegrantesUnicosCabineSvo(
  trx: Knex.Transaction,
  ordens: OrdemSvoCompromisso[]
): Promise<number> {
  if (!ordens.length) return 0;

  const ordemPorId = new Map(ordens.map((o) => [o.id, o]));
  const linhas: { usuario_id: number; ordem_id: number }[] = await trx('ordens_svo_integrantes')
    .whereIn(
      'ordem_id',
      ordens.map((o) => o.id)
    )
    .whereNull('revogado_em')
    .select('usuario_id', 'ordem_id');

  if (!linhas.length) return 0;

  const usuariosEmCurso = new Set<number>();
  const intervalosPorUsuario = new Map<number, { inicioMs: number; fimMs: number }[]>();

  for (const linha of linhas) {
    const ordem = ordemPorId.get(Number(linha.ordem_id));
    if (!ordem) continue;

    const uid = Number(linha.usuario_id);
    const inicioMs = ordem.inicio_previsto ? new Date(ordem.inicio_previsto).getTime() : NaN;
    const fimMs = ordem.fim_previsto ? new Date(ordem.fim_previsto).getTime() : NaN;
    const intervaloValido =
      Number.isFinite(inicioMs) && Number.isFinite(fimMs) && fimMs > inicioMs;

    if (ordem.emCurso || !intervaloValido) {
      usuariosEmCurso.add(uid);
    } else {
      const lista = intervalosPorUsuario.get(uid) ?? [];
      lista.push({ inicioMs, fimMs });
      intervalosPorUsuario.set(uid, lista);
    }
  }

  // Mescla intervalos do mesmo usuário para que ordens compartilhadas/sobrepostas formem um único intervalo
  type EventoUsuario = { instante: number; tipo: 'SAIDA' | 'ENTRADA'; uid: number };
  const eventos: EventoUsuario[] = [];

  for (const [uid, intervalos] of intervalosPorUsuario.entries()) {
    if (usuariosEmCurso.has(uid)) continue;

    intervalos.sort((a, b) => a.inicioMs - b.inicioMs || a.fimMs - b.fimMs);
    const mesclados: { inicioMs: number; fimMs: number }[] = [];
    for (const atual of intervalos) {
      const ultimo = mesclados[mesclados.length - 1];
      if (!ultimo || atual.inicioMs > ultimo.fimMs) {
        mesclados.push({ ...atual });
      } else if (atual.fimMs > ultimo.fimMs) {
        ultimo.fimMs = atual.fimMs;
      }
    }

    for (const iv of mesclados) {
      eventos.push({ instante: iv.inicioMs, tipo: 'ENTRADA', uid });
      eventos.push({ instante: iv.fimMs, tipo: 'SAIDA', uid });
    }
  }

  // Em um mesmo instante, processa SAIDA antes de ENTRADA para intervalos semiabertos [inicio, fim)
  eventos.sort((a, b) => {
    if (a.instante !== b.instante) return a.instante - b.instante;
    if (a.tipo !== b.tipo) return a.tipo === 'SAIDA' ? -1 : 1;
    return a.uid - b.uid;
  });

  const ativosNoInstante = new Set<number>();
  let picoAgendado = 0;

  for (const ev of eventos) {
    if (ev.tipo === 'SAIDA') {
      ativosNoInstante.delete(ev.uid);
    } else {
      ativosNoInstante.add(ev.uid);
      if (ativosNoInstante.size > picoAgendado) {
        picoAgendado = ativosNoInstante.size;
      }
    }
  }

  return usuariosEmCurso.size + picoAgendado;
}

async function validarCompromissosEdicaoVeiculo(
  trx: Knex.Transaction,
  veiculo: Veiculo,
  tipoFrotaFinal: 'ADMINISTRATIVA' | 'SVO',
  capacidadeFinal: number,
  cabineFinal: number | null | undefined
): Promise<void> {
  const mudaFrota = tipoFrotaFinal !== veiculo.tipo_frota;
  const mudaCapacidade = capacidadeFinal !== veiculo.capacidade_maxima;
  const mudaCabine = (cabineFinal ?? null) !== (veiculo.lotacao_cabine ?? null);

  if (!mudaFrota && !mudaCapacidade && !mudaCabine) {
    return;
  }

  const viagensAdmCompromissos = await trx('viagens_frota')
    .where({ veiculo_id: veiculo.id })
    .whereIn('status', [...VIAGENS_ADM_ATIVAS])
    .select('id', 'status', 'inicio_previsto', 'fim_previsto');

  const compromissosSvo = await buscarCompromissosSvoVeiculo(trx, veiculo.id);

  // 1. Conversão de frota em qualquer direção
  if (mudaFrota) {
    if (veiculo.tipo_frota === 'ADMINISTRATIVA' && tipoFrotaFinal === 'SVO') {
      if (viagensAdmCompromissos.length > 0) {
        throw new AppError(
          'Não é possível converter veículo administrativo para SVO enquanto houver viagens administrativas agendadas ou em andamento',
          409
        );
      }
    }

    if (veiculo.tipo_frota === 'SVO' && tipoFrotaFinal === 'ADMINISTRATIVA') {
      if (
        compromissosSvo.ordens.length > 0 ||
        compromissosSvo.deslocamentosAtivos.length > 0
      ) {
        throw new AppError(
          'Não é possível converter veículo SVO para frota administrativa enquanto houver ordens, deslocamentos ou designações ativas',
          409
        );
      }
    }
  }

  // 2. Validação de capacidade máxima (passageiros na frota administrativa / corpos na frota SVO)
  if (mudaCapacidade) {
    if (tipoFrotaFinal === 'SVO' || veiculo.tipo_frota === 'SVO') {
      const ocupacao = ocupacaoSvo(compromissosSvo.ordens);
      if (capacidadeFinal < ocupacao) {
        throw new AppError(
          `A capacidade máxima (${capacidadeFinal}) não pode ser menor que a ocupação simultânea atual do veículo (${ocupacao})`,
          409
        );
      }
    }

    // Sem contagem confiável de passageiros nas viagens administrativas, bloqueia redução de capacidade
    // enquanto houver viagem administrativa ativa/agendada para não aceitar capacidade menor que a demanda.
    if (tipoFrotaFinal === 'ADMINISTRATIVA' && viagensAdmCompromissos.length > 0) {
      if (capacidadeFinal < veiculo.capacidade_maxima) {
        throw new AppError(
          `Não é possível reduzir a capacidade máxima de ${veiculo.capacidade_maxima} para ${capacidadeFinal} enquanto houver viagens administrativas agendadas ou em andamento sem comprovação da quantidade de passageiros`,
          409
        );
      }
    }
  }

  // 3. Validação de lotação da cabine (motorista + integrantes únicos designados)
  if (mudaCabine || (mudaFrota && tipoFrotaFinal === 'SVO')) {
    const picoIntegrantes = await picoIntegrantesUnicosCabineSvo(trx, compromissosSvo.ordens);
    const vagasNecessarias = picoIntegrantes > 0 ? picoIntegrantes + 1 : 0;

    if (
      picoIntegrantes > 0 &&
      (!Number.isInteger(cabineFinal) || cabineFinal == null || cabineFinal < vagasNecessarias)
    ) {
      throw new AppError(
        `A lotação da cabine (${cabineFinal ?? 'não informada'}) não comporta o motorista e os ${picoIntegrantes} integrante(s) designado(s) (mínimo de ${vagasNecessarias} lugares na cabine)`,
        409
      );
    }
  }
}

export const veiculoService = {
  async listar(autor: { id: number; perfil?: Perfil }): Promise<Array<Veiculo | VeiculoConsultaBasica>> {
    const ator = await carregarAutorizacao(autor.id, db);
    const frotas = await frotasGerenciaisAutorizadas(db, ator, 'veiculos.consultar');
    const temAdm = frotas.includes('ADMINISTRATIVA');
    const temSvo = frotas.includes('SVO');
    const dispAdm = permiteCapacidade(ator, 'veiculos.consultar_disponibilidade_adm', { operacao: 'ADM' });
    if (temAdm && temSvo) return veiculoModel.listarVeiculos();
    if (temAdm) return veiculoModel.listarFrotaAdministrativa();
    if (temSvo) {
      if (dispAdm) return veiculoModel.listarParaGestorSvo();
      return (await veiculoModel.listarVeiculos()).filter((v) => v.tipo_frota === 'SVO');
    }
    if (dispAdm) {
      return (await veiculoModel.listarParaGestorSvo()).filter((v) => v.tipo_frota === 'ADMINISTRATIVA');
    }
    const vincAdm = permiteCapacidade(ator, 'veiculos.consultar', { operacao: 'ADM', vinculado: true });
    const vincSvo = permiteCapacidade(ator, 'veiculos.consultar', { operacao: 'SVO', vinculado: true });
    if (vincAdm || vincSvo) {
      const vinculados = await veiculoModel.listarVeiculos(await veiculoModel.idsVinculadosAoUsuarioMotorista(autor.id));
      return vinculados.filter((v) => (v.tipo_frota === 'SVO' ? vincSvo : vincAdm));
    }
    throw new AppError('Você não tem permissão para consultar veículos', 403);
  },

  async listarSvoDisponiveis(conexao: Knex): Promise<VeiculoSvoDisponivel[]> {
    return veiculoModel.listarSvoDisponiveis(conexao);
  },

  async listarOcupacaoSvo(conexao: Knex): Promise<OcupacaoVeiculoSvo[]> {
    return veiculoModel.listarOcupacaoSvo(conexao);
  },

  async criar(entrada: unknown, token: string): Promise<Veiculo> {
    return db.transaction(async (trx) => {
      const ator = await carregarAutorizacaoDaSessao(token, trx);
      const codigo = 'veiculos.criar';
      const adm = permiteCapacidade(ator, codigo, { operacao: 'ADM' });
      const alcanceSvo = ator.concessoes.some((c) => c.codigo === codigo && c.operacao === 'SVO' && c.alcance === 'UNIDADES');
      const unidadeAssociada = alcanceSvo && await vinculacaoUnidadeSvo(ator, trx, true);
      const svo = permiteCapacidade(ator, codigo, { operacao: 'SVO', unidadeAssociada });
      if (!adm && !svo) {
        throw new AppError(alcanceSvo && !unidadeAssociada ? 'Você não está associado à unidade SVO' :
          'Você não tem permissão para cadastrar veículo nessa frota', 403);
      }
      const dados = criarVeiculoSchema.parse(entrada);
      if (dados.tipo_frota === 'SVO' ? !svo : !adm) {
        throw new AppError('Você não tem permissão para cadastrar veículo nessa frota', 403);
      }
      if (await veiculoModel.buscarPorPlaca(dados.placa, trx)) {
        throw new AppError('Já existe um veículo cadastrado com essa placa', 409);
      }
      const veiculo = await veiculoModel.cadastrarVeiculo(dados, trx);

      await auditoriaModel.registrar(
        {
          usuario_id: ator.id,
          acao: `CRIOU_VEICULO id=${veiculo.id} placa=${veiculo.placa}`,
          modulo: MODULOS_AUDITORIA.VEICULOS ?? 'VEICULOS',
        },
        trx
      );

      return veiculo;
    });
  },

  async atualizar(
    id: number,
    dados: AtualizarVeiculoInput,
    autorId: number,
    _perfilAutor?: Perfil
  ): Promise<Veiculo> {
    return db.transaction(async (trx) => {
      const possivelMudancaEstrutural =
        dados.tipo_frota !== undefined ||
        dados.capacidade_maxima !== undefined ||
        dados.lotacao_cabine !== undefined;
      if (possivelMudancaEstrutural) {
        await travarAgendaSvo(trx);
      }

      const veiculo = await veiculoModel.buscarParaAtualizar(id, trx);
      if (!veiculo) {
        throw new AppError('Veículo não encontrado', 404);
      }

      const tipoFrotaFinal = dados.tipo_frota ?? veiculo.tipo_frota;
      const capacidadeFinal = dados.capacidade_maxima ?? veiculo.capacidade_maxima;
      const cabineFinal =
        dados.lotacao_cabine !== undefined ? dados.lotacao_cabine : veiculo.lotacao_cabine;

      // Exige competência na frota atual e, se houver reclassificação, também na frota de destino.
      await autorizarNaFrota(trx, autorId, 'veiculos.editar', veiculo.tipo_frota, 'Você não tem permissão para alterar veículo nessa frota');
      if (tipoFrotaFinal !== veiculo.tipo_frota) {
        await autorizarNaFrota(trx, autorId, 'veiculos.editar', tipoFrotaFinal, 'Você não tem permissão para alterar veículo nessa frota');
      }

      if (veiculo.tipo_frota !== 'SVO' && tipoFrotaFinal === 'SVO') {
        if (!Number.isInteger(cabineFinal) || cabineFinal == null || cabineFinal < 1) {
          throw new AppError(
            'Informe a lotação da cabine ao converter o veículo para SVO',
            400
          );
        }
      }

      if (tipoFrotaFinal === 'SVO' && capacidadeFinal > 4) {
        throw new AppError(
          'Veículos da frota SVO podem ter capacidade máxima de até 4',
          400
        );
      }

      if (dados.placa && dados.placa !== veiculo.placa) {
        const comPlaca = await veiculoModel.buscarPorPlaca(dados.placa, trx);
        if (comPlaca) {
          throw new AppError('Já existe um veículo cadastrado com essa placa', 409);
        }
      }

      await validarCompromissosEdicaoVeiculo(
        trx,
        veiculo,
        tipoFrotaFinal,
        capacidadeFinal,
        cabineFinal
      );

      const atualizado = await veiculoModel.atualizarVeiculo(id, dados, trx);
      if (!atualizado) {
        throw new AppError('Erro ao atualizar veículo', 500);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ATUALIZOU_VEICULO id=${id} placa=${atualizado.placa}`,
          modulo: MODULOS_AUDITORIA.VEICULOS ?? 'VEICULOS',
        },
        trx
      );

      return atualizado;
    });
  },
};