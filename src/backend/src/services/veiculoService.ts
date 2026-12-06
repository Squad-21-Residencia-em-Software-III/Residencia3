import type { Knex } from 'knex';
import { db } from '../config/database';
import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  veiculoModel,
  type Veiculo,
  type VeiculoSvoDisponivel,
  type OcupacaoVeiculoSvo,
  type VeiculoConsultaBasica,
} from '../models/veiculoModel';
import type { CriarVeiculoInput, AtualizarVeiculoInput } from '../validators/veiculoSchemas';
import { travarAgendaSvo } from './agendaSvoService';

const ORDENS_SVO_ATIVAS = ['ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL'];
const VIAGENS_ADM_ATIVAS = ['AGENDADA', 'EM_ANDAMENTO'];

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

function isKnexReal(query: any): boolean {
  return Boolean(query && query.client && typeof query.client.queryBuilder === 'function');
}

async function ocupacaoSvo(trx: Knex.Transaction, veiculoId: number): Promise<number> {
  const query: any = trx('ordens_svo');
  if (isKnexReal(query)) {
    query
      .leftJoin('deslocamentos_svo_ordens as v', 'v.ordem_svo_id', 'ordens_svo.id')
      .leftJoin('deslocamentos_svo as dsvo', function (this: any) {
        this.on('dsvo.id', '=', 'v.deslocamento_svo_id').andOnVal('dsvo.status', '=', 'EM_CURSO');
      })
      .where('ordens_svo.veiculo_id', veiculoId)
      .andWhere(function (this: any) {
        this.whereIn('ordens_svo.status', ORDENS_SVO_ATIVAS).orWhereNotNull('dsvo.id');
      })
      .select(
        'ordens_svo.status',
        'ordens_svo.inicio_previsto',
        'ordens_svo.fim_previsto',
        'ordens_svo.capacidade_utilizada',
        trx.raw("(dsvo.id IS NOT NULL AND dsvo.status = 'EM_CURSO') as deslocamento_em_curso")
      );
  } else {
    query
      .where({ veiculo_id: veiculoId })
      .whereIn('status', ORDENS_SVO_ATIVAS)
      .select('status', 'inicio_previsto', 'fim_previsto', 'capacidade_utilizada');
  }

  const ordens: {
    status: string;
    inicio_previsto: Date | null;
    fim_previsto: Date | null;
    capacidade_utilizada: number;
    deslocamento_em_curso?: boolean | string | number | null;
  }[] = await query;

  return calcularPicoSimultaneo(
    ordens.map((ordem) => {
      const deslocamentoAtivo =
        ordem.deslocamento_em_curso === true ||
        ordem.deslocamento_em_curso === 't' ||
        ordem.deslocamento_em_curso === 1;
      return {
        inicio: ordem.inicio_previsto,
        fim: ordem.fim_previsto,
        emCurso:
          deslocamentoAtivo ||
          ordem.status === 'EM_DESLOCAMENTO' ||
          ordem.status === 'NO_LOCAL',
        peso: Number(ordem.capacidade_utilizada) || 0,
      };
    })
  );
}

interface LinhaDesignacaoCabine {
  usuario_id: number;
  status: string;
  inicio_previsto: Date | null;
  fim_previsto: Date | null;
  deslocamento_em_curso?: boolean | string | number | null;
}

/**
 * Calcula o maior número de integrantes ÚNICOS designados na cabine do veículo em um mesmo instante.
 * - Ordens compartilhadas ou sobrepostas com o mesmo usuario_id não duplicam sua contagem.
 * - Compromissos consecutivos (não sobrepostos) não somam integrantes entre si.
 */
async function picoIntegrantesUnicosCabineSvo(
  trx: Knex.Transaction,
  veiculoId: number
): Promise<number> {
  const query: any = trx('ordens_svo_integrantes as d').join('ordens_svo as o', 'o.id', 'd.ordem_id');
  if (isKnexReal(query)) {
    query
      .leftJoin('deslocamentos_svo_ordens as v', 'v.ordem_svo_id', 'o.id')
      .leftJoin('deslocamentos_svo as dsvo', function (this: any) {
        this.on('dsvo.id', '=', 'v.deslocamento_svo_id').andOnVal('dsvo.status', '=', 'EM_CURSO');
      })
      .where('o.veiculo_id', veiculoId)
      .whereNull('d.revogado_em')
      .andWhere(function (this: any) {
        this.whereIn('o.status', ORDENS_SVO_ATIVAS).orWhereNotNull('dsvo.id');
      })
      .select(
        'd.usuario_id',
        'o.status',
        'o.inicio_previsto',
        'o.fim_previsto',
        trx.raw("(dsvo.id IS NOT NULL AND dsvo.status = 'EM_CURSO') as deslocamento_em_curso")
      );
  } else {
    query
      .where('o.veiculo_id', veiculoId)
      .whereIn('o.status', ORDENS_SVO_ATIVAS)
      .whereNull('d.revogado_em')
      .select('d.usuario_id', 'o.status', 'o.inicio_previsto', 'o.fim_previsto');
  }

  const linhas: LinhaDesignacaoCabine[] = await query;

  if (!linhas.length) return 0;

  const usuariosEmCurso = new Set<number>();
  const intervalosPorUsuario = new Map<number, { inicioMs: number; fimMs: number }[]>();

  for (const linha of linhas) {
    const uid = Number(linha.usuario_id);
    const emCurso =
      linha.deslocamento_em_curso === true ||
      linha.deslocamento_em_curso === 't' ||
      linha.deslocamento_em_curso === 1 ||
      linha.status === 'EM_DESLOCAMENTO' ||
      linha.status === 'NO_LOCAL';

    const inicioMs = linha.inicio_previsto ? new Date(linha.inicio_previsto).getTime() : NaN;
    const fimMs = linha.fim_previsto ? new Date(linha.fim_previsto).getTime() : NaN;
    const intervaloValido =
      Number.isFinite(inicioMs) && Number.isFinite(fimMs) && fimMs > inicioMs;

    if (emCurso || !intervaloValido) {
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
    .whereIn('status', VIAGENS_ADM_ATIVAS)
    .select('id', 'status', 'inicio_previsto', 'fim_previsto');

  const ordensQuery: any = trx('ordens_svo');
  if (isKnexReal(ordensQuery)) {
    ordensQuery
      .leftJoin('deslocamentos_svo_ordens as v', 'v.ordem_svo_id', 'ordens_svo.id')
      .leftJoin('deslocamentos_svo as dsvo', function (this: any) {
        this.on('dsvo.id', '=', 'v.deslocamento_svo_id').andOnVal('dsvo.status', '=', 'EM_CURSO');
      })
      .where('ordens_svo.veiculo_id', veiculo.id)
      .andWhere(function (this: any) {
        this.whereIn('ordens_svo.status', ORDENS_SVO_ATIVAS).orWhereNotNull('dsvo.id');
      })
      .select(
        'ordens_svo.id',
        'ordens_svo.status',
        'ordens_svo.inicio_previsto',
        'ordens_svo.fim_previsto',
        'ordens_svo.capacidade_utilizada'
      );
  } else {
    ordensQuery
      .where({ veiculo_id: veiculo.id })
      .whereIn('status', ORDENS_SVO_ATIVAS)
      .select('id', 'status', 'inicio_previsto', 'fim_previsto', 'capacidade_utilizada');
  }
  const ordensSvoAtivas = await ordensQuery;

  const deslocamentoSvoEmCurso = await trx('deslocamentos_svo')
    .where({ veiculo_id: veiculo.id, status: 'EM_CURSO' })
    .first('id');

  const designacoesQuery: any = trx('ordens_svo_integrantes as d').join(
    'ordens_svo as o',
    'o.id',
    'd.ordem_id'
  );
  if (isKnexReal(designacoesQuery)) {
    designacoesQuery
      .leftJoin('deslocamentos_svo_ordens as v', 'v.ordem_svo_id', 'o.id')
      .leftJoin('deslocamentos_svo as dsvo', function (this: any) {
        this.on('dsvo.id', '=', 'v.deslocamento_svo_id').andOnVal('dsvo.status', '=', 'EM_CURSO');
      })
      .where('o.veiculo_id', veiculo.id)
      .whereNull('d.revogado_em')
      .andWhere(function (this: any) {
        this.whereIn('o.status', ORDENS_SVO_ATIVAS).orWhereNotNull('dsvo.id');
      })
      .select('d.id');
  } else {
    designacoesQuery
      .where('o.veiculo_id', veiculo.id)
      .whereIn('o.status', ORDENS_SVO_ATIVAS)
      .whereNull('d.revogado_em')
      .select('d.id');
  }
  const designacoesAtivas = await designacoesQuery.first();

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
        ordensSvoAtivas.length > 0 ||
        Boolean(deslocamentoSvoEmCurso) ||
        Boolean(designacoesAtivas)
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
      const ocupacao = await ocupacaoSvo(trx, veiculo.id);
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
    const picoIntegrantes = await picoIntegrantesUnicosCabineSvo(trx, veiculo.id);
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
  async listar(autor: { id: number; perfil: Perfil }): Promise<Array<Veiculo | VeiculoConsultaBasica>> {
    if (autor.perfil === PERFIS.MOTORISTA_FROTA || autor.perfil === PERFIS.MOTORISTA_SVO) {
      return veiculoModel.listarVeiculos(await veiculoModel.idsVinculadosAoUsuarioMotorista(autor.id));
    }
    if (autor.perfil === PERFIS.GESTOR_SVO) return veiculoModel.listarParaGestorSvo();
    if (autor.perfil === PERFIS.GESTOR_FROTA) return veiculoModel.listarFrotaAdministrativa();
    return veiculoModel.listarVeiculos();
  },

  async listarSvoDisponiveis(): Promise<VeiculoSvoDisponivel[]> {
    return veiculoModel.listarSvoDisponiveis();
  },

  async listarOcupacaoSvo(): Promise<OcupacaoVeiculoSvo[]> {
    return veiculoModel.listarOcupacaoSvo();
  },

  async criar(dados: CriarVeiculoInput, autorId: number, perfilAutor: Perfil): Promise<Veiculo> {
    if (
      perfilAutor !== PERFIS.ADMINISTRADOR &&
      !(
        (perfilAutor === PERFIS.GESTOR_SVO && dados.tipo_frota === 'SVO') ||
        (perfilAutor === PERFIS.GESTOR_FROTA && dados.tipo_frota === 'ADMINISTRATIVA')
      )
    ) {
      throw new AppError('Você não tem permissão para cadastrar veículo nessa frota', 403);
    }
    const veiculoExistente = await veiculoModel.buscarPorPlaca(dados.placa);
    if (veiculoExistente) {
      throw new AppError('Já existe um veículo cadastrado com essa placa', 409);
    }

    return db.transaction(async (trx) => {
      const veiculo = await veiculoModel.cadastrarVeiculo(dados, trx);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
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
    perfilAutor: Perfil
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

      if (
        perfilAutor !== PERFIS.ADMINISTRADOR &&
        !(
          (perfilAutor === PERFIS.GESTOR_SVO &&
            veiculo.tipo_frota === 'SVO' &&
            tipoFrotaFinal === 'SVO') ||
          (perfilAutor === PERFIS.GESTOR_FROTA &&
            veiculo.tipo_frota === 'ADMINISTRATIVA' &&
            tipoFrotaFinal === 'ADMINISTRATIVA')
        )
      ) {
        throw new AppError('Você não tem permissão para alterar veículo nessa frota', 403);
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