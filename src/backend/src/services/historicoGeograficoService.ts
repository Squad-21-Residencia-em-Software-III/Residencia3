import type { Knex } from 'knex';
import type { z } from 'zod';
import { parametrosCapturaPeriodica } from '../config/capturaPeriodicaGps';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import {
  carregarAutorizacaoTravada,
  concessaoDaOperacao,
  vinculacaoUnidadeSvo,
  type AutorizacaoAtual,
} from './autorizacaoService';
import type { AmostraPercursoGps, MotivoLacunaGps } from '../validators/capturaPeriodicaGpsSchemas';
import {
  codificarCursorHistorico,
  decodificarCursorHistorico,
  type AutorHistorico,
  type ConsultaHistorico,
  type CursorHistoricoPayload,
  type detalheHistoricoSchema,
  type EstadoEvidenciasHistorico,
  type evidenciaGeograficaSchema,
  type ExecucaoEtapaHistorico,
  type pontoSnapshotHistoricoSchema,
  type ReferenciaHistorico,
  type revisaoHistoricoSchema,
} from '../validators/historicoGeograficoSchemas';
import type { TipoOperacao } from '../validators/viagemSchemas';
import { classificarSegmentosPercurso } from './capturaPeriodicaGpsService';
import { criarRoteadorHistoricoGps } from './historicoGpsRoteamento';
import { consultarHistoricoGeografico, CONTEXTO_ROTEAMENTO_HISTORICO } from './consultaHistoricoGeografico';
import { consultarEstadoHistoricoGps } from './estadoHistoricoGps';
import {
  exportarEvidenciasGeograficas,
  type ResultadoLeituraExportacao,
} from './exportacaoHistoricoGeografico';

const roteadorHistoricoGps = criarRoteadorHistoricoGps(env.historicoGpsRoteamento);

type RevisaoInput = z.input<typeof revisaoHistoricoSchema>;
type PontoSnapshotInput = z.input<typeof pontoSnapshotHistoricoSchema>;
type EvidenciaInput = z.input<typeof evidenciaGeograficaSchema>;

interface LinhaEvidenciaSql {
  identidade: string;
  tipo: 'CHECKPOINT' | 'PONTO_PERIODICO' | 'LACUNA';
  marco: 'SAIDA' | 'PARADA' | 'CHEGADA' | 'ENTREGA' | 'FINAL' | null;
  origem: 'GPS' | 'DISPENSA' | 'REGISTRO_ADMINISTRATIVO' | 'EMERGENCIA' | null;
  versao_roteiro: number | null;
  parada_id: number | null;
  ordem_svo_id: number | null;
  baixa_precisao: boolean;
  ocorrido_em: Date | string | null;
  capturado_em: Date | string | null;
  recebido_em: Date | string | null;
  lacuna_inicio_em: Date | string | null;
  lacuna_fim_em: Date | string | null;
  lacuna_motivo: MotivoLacunaGps | null;
  latitude: number | null;
  longitude: number | null;
  precisao_metros: number | null;
  cursor_ts: string;
  fonte_ordem: 0 | 1;
  origem_id: string | number;
}

interface ContextoOperacaoResolvido {
  operacao: TipoOperacao;
  registroId: number;
  operacaoFisicaId: number | null;
  solicitacaoAdmId: number | null;
  viagemAdm?: {
    id: number;
    solicitacao_id: number | null;
    versao_roteiro_aprovada: number | null;
    versao_roteiro_inicio: number | null;
  };
  solicitacaoAdm?: {
    origem: string;
    origem_lat: number | null;
    origem_lng: number | null;
    destino: string;
    destino_lat: number | null;
    destino_lng: number | null;
    distancia_estimada_metros: number | null;
    metodo_calculo_distancia: string | null;
    geometria_roteiro: string | null;
    retornar_origem: boolean;
  };
  deslocamentoSvo?: {
    id: number;
    versao_roteiro_saida: number | null;
  };
}

function paraIso(valor: Date | string | null | undefined): string | null {
  if (valor === null || valor === undefined) return null;
  const data = valor instanceof Date ? valor : new Date(valor);
  return Number.isFinite(data.getTime()) ? data.toISOString() : null;
}

function paraCoordenadas(
  lat: unknown,
  lng: unknown,
): { latitude: number; longitude: number } | null {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return null;
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

function metodoSeguro(valor: unknown): 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL' {
  if (valor === 'OSRM' || valor === 'HAVERSINE_APROXIMADO' || valor === 'INDISPONIVEL') {
    return valor;
  }
  return 'INDISPONIVEL';
}

function continuidadeConfigurada(): number | undefined {
  try {
    return parametrosCapturaPeriodica().continuidadeSegundos;
  } catch {
    // Sem configuração válida/aprovada, a continuidade fica indeterminada e não há ligação observada.
    return undefined;
  }
}

async function revalidarUsuarioAtivo(trx: Knex.Transaction, autor: AutorHistorico): Promise<AutorizacaoAtual> {
  try {
    return await carregarAutorizacaoTravada(autor.id, trx);
  } catch (erro) {
    if (erro instanceof AppError && (erro.statusCode === 401 || erro.statusCode === 409)) throw erro;
    throw new AppError(
      'Usuário inativo ou perfil alterado durante a operação.',
      403,
      'HISTORICO_ACESSO_REVOGADO',
    );
  }
}

async function resolverContextoAdministrativo(
  trx: Knex.Transaction,
  autor: AutorHistorico,
  viagemId: number,
  ator: AutorizacaoAtual,
  codigo: 'historico_gps.consultar' | 'historico_gps.exportar',
): Promise<ContextoOperacaoResolvido | undefined> {
  const viagem = await trx('viagens_frota')
    .where({ id: viagemId })
    .forShare()
    .first<{
      id: number;
      solicitacao_id: number | null;
      motorista_id: number;
      status: string;
      versao_roteiro_aprovada: number | null;
      versao_roteiro_inicio: number | null;
      encerramento_fisico_valido: boolean;
    }>(
      'id',
      'solicitacao_id',
      'motorista_id',
      'status',
      'versao_roteiro_aprovada',
      'versao_roteiro_inicio',
      trx.raw(
        `COALESCE(
          (status = 'CONCLUIDA' OR (status = 'CANCELADA' AND km_final >= km_inicial))
          AND isfinite(data_hora_efetiva_saida)
          AND isfinite(data_hora_efetiva_chegada)
          AND data_hora_efetiva_chegada >= data_hora_efetiva_saida,
          false
        ) AS encerramento_fisico_valido`,
      ),
    );
  if (!viagem) return undefined;

  const solicitacao =
    viagem.solicitacao_id !== null
      ? await trx('solicitacoes_viagem')
          .where({ id: viagem.solicitacao_id })
          .forShare()
          .first<{
            id: number;
            unidade_id: number | null;
            origem: string;
            origem_lat: number | null;
            origem_lng: number | null;
            destino: string;
            destino_lat: number | null;
            destino_lng: number | null;
            distancia_estimada_metros: number | null;
            metodo_calculo_distancia: string | null;
            geometria_roteiro: string | null;
            retornar_origem: boolean;
          }>(
            'id',
            'unidade_id',
            'origem',
            'origem_lat',
            'origem_lng',
            'destino',
            'destino_lat',
            'destino_lng',
            'distancia_estimada_metros',
            'metodo_calculo_distancia',
            'geometria_roteiro',
            'retornar_origem',
          )
      : undefined;

  // Autorização por escopo/vínculo antes do estado de encerramento para não vazar metadados.
  const concessaoAdm = concessaoDaOperacao(ator, codigo, 'ADM');
  if (!concessaoAdm) {
    throw new AppError('Perfil sem permissão para esta operação.', 403, 'HISTORICO_ACESSO_NEGADO');
  }
  if (concessaoAdm.alcance === 'UNIDADES') {
    const unidadeId = solicitacao?.unidade_id ?? null;
    const vinculoUnidade =
      unidadeId !== null
        ? await trx('gestores_unidades')
            .where({ usuario_id: autor.id, unidade_id: unidadeId })
            .forShare()
            .first('unidade_id')
        : undefined;
    if (!vinculoUnidade) {
      throw new AppError(
        'Você não tem competência sobre a unidade desta viagem.',
        403,
        'HISTORICO_ACESSO_NEGADO',
      );
    }
  } else if (concessaoAdm.alcance === 'VINCULADO') {
    const vinculoMotorista = await trx('motoristas')
      .where({ id: viagem.motorista_id, usuario_id: autor.id })
      .forShare()
      .first('id');
    if (!vinculoMotorista) {
      throw new AppError(
        'Esta viagem não está vinculada ao motorista autenticado.',
        403,
        'HISTORICO_ACESSO_NEGADO',
      );
    }
  } else if (concessaoAdm.alcance !== 'OPERACAO') {
    throw new AppError('Perfil sem permissão para esta operação.', 403, 'HISTORICO_ACESSO_NEGADO');
  }

  if (!viagem.encerramento_fisico_valido) {
    throw new AppError(
      'O histórico geográfico só fica disponível após o encerramento físico efetivo da viagem.',
      409,
      'HISTORICO_OPERACAO_NAO_ENCERRADA',
    );
  }

  return {
    operacao: 'ADMINISTRATIVA',
    registroId: viagem.id,
    operacaoFisicaId: viagem.id,
    solicitacaoAdmId: viagem.solicitacao_id,
    viagemAdm: {
      id: viagem.id,
      solicitacao_id: viagem.solicitacao_id,
      versao_roteiro_aprovada: viagem.versao_roteiro_aprovada,
      versao_roteiro_inicio: viagem.versao_roteiro_inicio,
    },
    solicitacaoAdm: solicitacao,
  };
}

async function resolverContextoSvo(
  trx: Knex.Transaction,
  autor: AutorHistorico,
  ordemId: number,
  ator: AutorizacaoAtual,
  codigo: 'historico_gps.consultar' | 'historico_gps.exportar',
): Promise<ContextoOperacaoResolvido | undefined> {
  const ordem = await trx('ordens_svo')
    .where({ id: ordemId })
    .forShare()
    .first<{
      id: number;
      motorista_id: number | null;
      status: string;
      encerramento_legado_valido: boolean;
    }>(
      'id',
      'motorista_id',
      'status',
      trx.raw(
        `COALESCE(
          (status = 'CONCLUIDA' OR (status = 'CANCELADA' AND km_final >= km_inicial))
          AND isfinite(data_hora_saida)
          AND isfinite(data_hora_conclusao)
          AND data_hora_conclusao >= data_hora_saida,
          false
        ) AS encerramento_legado_valido`,
      ),
    );
  if (!ordem) return undefined;

  const vinculoDeslocamento = await trx('deslocamentos_svo_ordens')
    .where({ ordem_svo_id: ordem.id })
    .forShare()
    .first<{ deslocamento_svo_id: number }>('deslocamento_svo_id');

  const deslocamento = vinculoDeslocamento
    ? await trx('deslocamentos_svo')
        .where({ id: vinculoDeslocamento.deslocamento_svo_id })
        .forShare()
        .first<{
          id: number;
          motorista_id: number;
          status: string;
          versao_roteiro_saida: number | null;
          encerramento_fisico_valido: boolean;
        }>(
          'id',
          'motorista_id',
          'status',
          'versao_roteiro_saida',
          trx.raw(
            `COALESCE(
              status = 'CONCLUIDO'
              AND finalizado_por IS NOT NULL
              AND km_final >= km_inicial
              AND isfinite(data_hora_saida)
              AND isfinite(data_hora_conclusao)
              AND data_hora_conclusao >= data_hora_saida,
              false
            ) AS encerramento_fisico_valido`,
          ),
        )
    : undefined;

  // Autorização por competência SVO / vínculo do motorista antes de verificar encerramento.
  const concessaoSvo = concessaoDaOperacao(ator, codigo, 'SVO');
  if (!concessaoSvo) {
    throw new AppError('Perfil sem permissão para esta operação.', 403, 'HISTORICO_ACESSO_NEGADO');
  }
  if (concessaoSvo.alcance === 'UNIDADES') {
    const associado = await vinculacaoUnidadeSvo(ator, trx, true);
    if (!associado) {
      throw new AppError(
        'Você não está associado à unidade SVO.',
        403,
        'HISTORICO_ACESSO_NEGADO',
      );
    }
  } else if (concessaoSvo.alcance === 'VINCULADO') {
    const motorista = await trx('motoristas')
      .where({ usuario_id: autor.id })
      .forShare()
      .first<{ id: number }>('id');
    const motoristaDaOrdem = motorista !== undefined && ordem.motorista_id === motorista.id;
    const motoristaDoDeslocamento =
      !deslocamento || (motorista !== undefined && deslocamento.motorista_id === motorista.id);
    if (!motoristaDaOrdem || !motoristaDoDeslocamento) {
      throw new AppError(
        'Esta operação SVO não está vinculada ao motorista autenticado.',
        403,
        'HISTORICO_ACESSO_NEGADO',
      );
    }
  } else if (concessaoSvo.alcance !== 'OPERACAO') {
    throw new AppError('Perfil sem permissão para esta operação.', 403, 'HISTORICO_ACESSO_NEGADO');
  }

  if (deslocamento) {
    const ordensVinculadas = await trx('deslocamentos_svo_ordens as v')
      .join('ordens_svo as o', 'o.id', 'v.ordem_svo_id')
      .where('v.deslocamento_svo_id', deslocamento.id)
      .forShare('o')
      .select<{ id: number; status: string }[]>('o.id', 'o.status');
    const todasOrdensEncerradas =
      ordensVinculadas.length > 0 &&
      ordensVinculadas.every((item) => item.status === 'CONCLUIDA' || item.status === 'CANCELADA');
    if (!deslocamento.encerramento_fisico_valido || !todasOrdensEncerradas) {
      throw new AppError(
        'O histórico geográfico SVO só fica disponível após o encerramento físico do deslocamento.',
        409,
        'HISTORICO_OPERACAO_NAO_ENCERRADA',
      );
    }
  } else {
    if (!ordem.encerramento_legado_valido) {
      throw new AppError(
        'O histórico geográfico SVO só fica disponível após o encerramento físico da operação.',
        409,
        'HISTORICO_OPERACAO_NAO_ENCERRADA',
      );
    }
  }

  return {
    operacao: 'SVO',
    registroId: ordem.id,
    operacaoFisicaId: deslocamento?.id ?? null,
    solicitacaoAdmId: null,
    deslocamentoSvo: deslocamento
      ? { id: deslocamento.id, versao_roteiro_saida: deslocamento.versao_roteiro_saida }
      : undefined,
  };
}

async function resolverContextoAutorizado(
  trx: Knex.Transaction,
  autor: AutorHistorico,
  referencia: ReferenciaHistorico,
  codigo: 'historico_gps.consultar' | 'historico_gps.exportar',
): Promise<ContextoOperacaoResolvido | undefined> {
  const ator = await revalidarUsuarioAtivo(trx, autor);
  return referencia.operacao === 'ADMINISTRATIVA'
    ? resolverContextoAdministrativo(trx, autor, referencia.id, ator, codigo)
    : resolverContextoSvo(trx, autor, referencia.id, ator, codigo);
}

function paraMs(valor: Date | string | null | undefined): number | null {
  if (valor === null || valor === undefined) return null;
  const data = valor instanceof Date ? valor : new Date(valor);
  const ms = data.getTime();
  return Number.isFinite(ms) ? ms : null;
}

function normalizarEnderecoComparacao(endereco: string | null | undefined): string {
  return (endereco ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function mesmaCoordenada(
  a: { latitude: number; longitude: number } | null,
  b: { latitude: number; longitude: number } | null,
): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a.latitude - b.latitude) < 1e-6 && Math.abs(a.longitude - b.longitude) < 1e-6;
}

function mesmoLocalHistorico(
  aEndereco: string,
  aCoord: { latitude: number; longitude: number } | null,
  bEndereco: string,
  bCoord: { latitude: number; longitude: number } | null,
): boolean {
  return (
    normalizarEnderecoComparacao(aEndereco) === normalizarEnderecoComparacao(bEndereco) &&
    mesmaCoordenada(aCoord, bCoord)
  );
}

interface OcorrenciaSnapshotEtapa {
  versao: number;
  criadoEmMs: number | null;
  endereco: string;
  coordenadas: { latitude: number; longitude: number } | null;
  decididaNoSnapshot: boolean;
  localDescartado: boolean;
}

interface AtribuicaoHistoricaEtapa {
  versaoEfetiva: number | null;
  vinculo: 'CHECKPOINT' | 'SNAPSHOT' | 'INDETERMINADO' | 'NAO_APLICAVEL';
}

/**
 * Resolve em qual versão publicada uma etapa/parada foi efetivamente decidida sem projetar
 * execuções futuras sobre revisões anteriores que planejavam outro endereço/local, e sem
 * inventar versão de execução quando registros legados ou descartados não provam o vínculo.
 */
function resolverAtribuicaoHistoricaEtapa(params: {
  decidida: boolean;
  decididoEmMs: number | null;
  checkpointVersao: number | null;
  enderecoAtual: string;
  coordenadasAtuais: { latitude: number; longitude: number } | null;
  localDescartadoGeral: boolean;
  ocorrencias: readonly OcorrenciaSnapshotEtapa[];
}): AtribuicaoHistoricaEtapa {
  const {
    decidida,
    decididoEmMs,
    checkpointVersao,
    enderecoAtual,
    coordenadasAtuais,
    localDescartadoGeral,
    ocorrencias,
  } = params;

  if (!decidida) {
    return { versaoEfetiva: null, vinculo: 'NAO_APLICAVEL' };
  }
  if (ocorrencias.length === 0) {
    return { versaoEfetiva: null, vinculo: 'INDETERMINADO' };
  }

  const localBate = (s: OcorrenciaSnapshotEtapa) =>
    !s.localDescartado &&
    !localDescartadoGeral &&
    mesmoLocalHistorico(s.endereco, s.coordenadas, enderecoAtual, coordenadasAtuais);

  // 1. Vínculo comprobatório primário: checkpoint operacional persistido com versão de roteiro.
  if (checkpointVersao !== null) {
    const snapCp = ocorrencias.find((s) => s.versao === checkpointVersao);
    if (snapCp && (localDescartadoGeral || snapCp.localDescartado || localBate(snapCp))) {
      return { versaoEfetiva: checkpointVersao, vinculo: 'CHECKPOINT' };
    }
  }

  // 2. Se alguma revisão posterior já congelou o estado decidido no próprio snapshot,
  //    a decisão ocorreu antes da publicação dessa revisão (na versão imediatamente anterior
  //    se o local foi preservado, ou já naquela versão caso contrário).
  const idxPrimeiroDecidido = ocorrencias.findIndex((s) => s.decididaNoSnapshot);
  if (idxPrimeiroDecidido >= 0) {
    const dec = ocorrencias[idxPrimeiroDecidido]!;
    if (idxPrimeiroDecidido > 0) {
      const prev = ocorrencias[idxPrimeiroDecidido - 1]!;
      if (
        !localDescartadoGeral &&
        !prev.localDescartado &&
        !dec.localDescartado &&
        mesmoLocalHistorico(prev.endereco, prev.coordenadas, dec.endereco, dec.coordenadas) &&
        localBate(prev)
      ) {
        return { versaoEfetiva: prev.versao, vinculo: 'SNAPSHOT' };
      }
    }
    return { versaoEfetiva: dec.versao, vinculo: 'SNAPSHOT' };
  }

  // 3. Nenhuma versão congelou a decisão no snapshot e não há checkpoint disponível
  //    (ex.: NAO_REALIZADA, legado sem GPS ou checkpoints descartados pela retenção).
  if (localDescartadoGeral || ocorrencias.some((s) => s.localDescartado)) {
    // Após descarte de localização sem checkpoint, apenas uma versão única é inequívoca.
    if (ocorrencias.length === 1) {
      return { versaoEfetiva: ocorrencias[0]!.versao, vinculo: 'SNAPSHOT' };
    }
    return { versaoEfetiva: null, vinculo: 'INDETERMINADO' };
  }

  const compativeis = ocorrencias.filter(localBate);
  if (compativeis.length === 0) {
    return { versaoEfetiva: null, vinculo: 'INDETERMINADO' };
  }
  if (compativeis.length === 1) {
    return { versaoEfetiva: compativeis[0]!.versao, vinculo: 'SNAPSHOT' };
  }

  // Múltiplas revisões compartilham o mesmo local: só atribui se o timestamp de decisão
  // posicionar inequivocamente a versão vigente naquele instante.
  if (decididoEmMs !== null) {
    const publicadasAntes = ocorrencias.filter(
      (s) => s.criadoEmMs !== null && s.criadoEmMs <= decididoEmMs,
    );
    if (publicadasAntes.length > 0) {
      const ativa = publicadasAntes[publicadasAntes.length - 1]!;
      const anterior = publicadasAntes.length > 1 ? publicadasAntes[publicadasAntes.length - 2]! : null;
      const ordemInequivoca =
        anterior === null ||
        (ativa.criadoEmMs !== null && anterior.criadoEmMs !== null && ativa.criadoEmMs > anterior.criadoEmMs);
      if (ordemInequivoca && localBate(ativa)) {
        return { versaoEfetiva: ativa.versao, vinculo: 'SNAPSHOT' };
      }
    }
  }

  return { versaoEfetiva: null, vinculo: 'INDETERMINADO' };
}

async function carregarRoteiroAdministrativo(
  trx: Knex.Transaction,
  ctx: ContextoOperacaoResolvido,
  checkpointsDescartados: boolean,
): Promise<{
  roteiroOriginal: RevisaoInput | null;
  alteracoes: RevisaoInput[];
  versaoUtilizada: number | null;
  execucaoEtapas?: ExecucaoEtapaHistorico[];
}> {
  if (!ctx.solicitacaoAdmId || !ctx.viagemAdm) {
    return { roteiroOriginal: null, alteracoes: [], versaoUtilizada: null };
  }

  const [versoes, paradasAtuais, usoRecente, checkpointsParadas] = await Promise.all([
    trx('solicitacoes_viagem_roteiro_versoes')
      .where({ solicitacao_id: ctx.solicitacaoAdmId })
      .orderBy('versao', 'asc')
      .select<{
        versao: number;
        criado_em: Date | string;
        retornar_origem: boolean;
        origem: string;
        origem_lat: number | null;
        origem_lng: number | null;
        destino: string;
        destino_lat: number | null;
        destino_lng: number | null;
        distancia_estimada_metros: number | null;
        metodo_calculo_distancia: string | null;
        geometria_roteiro: string | null;
        snapshot_paradas: unknown;
      }[]>(
        'versao',
        'criado_em',
        'retornar_origem',
        'origem',
        'origem_lat',
        'origem_lng',
        'destino',
        'destino_lat',
        'destino_lng',
        'distancia_estimada_metros',
        'metodo_calculo_distancia',
        'geometria_roteiro',
        'snapshot_paradas',
      ),
    trx('solicitacoes_viagem_paradas')
      .where({ solicitacao_id: ctx.solicitacaoAdmId })
      .orderByRaw('ordem ASC NULLS LAST, id ASC')
      .select<{
        id: number;
        endereco: string;
        latitude: number | null;
        longitude: number | null;
        estado: 'PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA';
        decidido_em: Date | null;
      }[]>(
        'id',
        'endereco',
        'latitude',
        'longitude',
        'estado',
        'decidido_em',
      ),
    trx('viagens_frota_roteiro_usos')
      .where({ viagem_frota_id: ctx.viagemAdm.id })
      .orderBy('versao', 'desc')
      .first<{ versao: number }>('versao'),
    trx('checkpoints_gps')
      .where({
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: ctx.viagemAdm.id,
        etapa: 'PARADA',
      })
      .whereNotNull('parada_id')
      .where((qb) => {
        if (checkpointsDescartados) {
          qb.where('preservacao_legal', true);
        }
      })
      .select<{ parada_id: number; versao_roteiro: number | null }[]>('parada_id', 'versao_roteiro'),
  ]);

  const paradasPorId = new Map(paradasAtuais.map((p) => [p.id, p]));
  const checkpointPorParada = new Map<number, number | null>(
    checkpointsParadas.map((cp) => [cp.parada_id, cp.versao_roteiro]),
  );

  if (versoes.length === 0) {
    const execucaoLegado: ExecucaoEtapaHistorico[] = paradasAtuais.map((p) => ({
      tipo: 'PARADA',
      paradaId: p.id,
      estadoOperacional: p.estado,
      realizadaEm: p.estado === 'REALIZADA' ? paraIso(p.decidido_em) : null,
      versaoExecucao: null,
      vinculoExecucao: p.estado === 'PENDENTE' ? 'NAO_APLICAVEL' : 'INDETERMINADO',
    }));

    const sol = ctx.solicitacaoAdm;
    if (!sol || (!sol.metodo_calculo_distancia && sol.origem_lat === null && sol.destino_lat === null)) {
      return {
        roteiroOriginal: null,
        alteracoes: [],
        versaoUtilizada: null,
        ...(execucaoLegado.length > 0 ? { execucaoEtapas: execucaoLegado } : {}),
      };
    }
    const metodo = metodoSeguro(sol.metodo_calculo_distancia);
    const pontos: PontoSnapshotInput[] = [];
    if (sol.origem?.trim()) {
      pontos.push({
        tipo: 'ORIGEM',
        ordem: null,
        endereco: sol.origem.trim(),
        coordenadas: paraCoordenadas(sol.origem_lat, sol.origem_lng),
      });
    }
    if (sol.destino?.trim()) {
      pontos.push({
        tipo: 'DESTINO',
        ordem: null,
        endereco: sol.destino.trim(),
        coordenadas: paraCoordenadas(sol.destino_lat, sol.destino_lng),
      });
    }
    return {
      roteiroOriginal: {
        versao: 0,
        origemDados: 'PLANEJAMENTO',
        metodo,
        distanciaMetros: sol.distancia_estimada_metros,
        geometriaPlanejada: metodo === 'OSRM' ? sol.geometria_roteiro : null,
        retornarOrigem: sol.retornar_origem,
        pontos,
      },
      alteracoes: [],
      versaoUtilizada: 0,
      ...(execucaoLegado.length > 0 ? { execucaoEtapas: execucaoLegado } : {}),
    };
  }

  // Coleta as ocorrências de cada parada em todas as revisões para atribuir execução apenas à versão comprovada.
  const ocorrenciasPorParada = new Map<number, OcorrenciaSnapshotEtapa[]>();
  for (const row of versoes) {
    const criadoEmMs = paraMs(row.criado_em);
    const brutoParadas = Array.isArray(row.snapshot_paradas) ? row.snapshot_paradas : [];
    for (const item of brutoParadas) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const paradaId = Number(p.id);
      const endereco = typeof p.endereco === 'string' ? p.endereco.trim() : '';
      if (!Number.isInteger(paradaId) || paradaId <= 0 || !endereco) continue;
      const estadoSnap =
        p.estado === 'PENDENTE' || p.estado === 'REALIZADA' || p.estado === 'NAO_REALIZADA'
          ? p.estado
          : null;
      const lista = ocorrenciasPorParada.get(paradaId) ?? [];
      lista.push({
        versao: row.versao,
        criadoEmMs,
        endereco,
        coordenadas: paraCoordenadas(p.latitude, p.longitude),
        decididaNoSnapshot: estadoSnap === 'REALIZADA' || estadoSnap === 'NAO_REALIZADA',
        localDescartado: false,
      });
      ocorrenciasPorParada.set(paradaId, lista);
    }
  }

  const atribuicaoPorParada = new Map<number, AtribuicaoHistoricaEtapa>();
  for (const atual of paradasAtuais) {
    atribuicaoPorParada.set(
      atual.id,
      resolverAtribuicaoHistoricaEtapa({
        decidida: atual.estado === 'REALIZADA' || atual.estado === 'NAO_REALIZADA',
        decididoEmMs: paraMs(atual.decidido_em),
        checkpointVersao: atual.estado === 'REALIZADA' ? (checkpointPorParada.get(atual.id) ?? null) : null,
        enderecoAtual: atual.endereco,
        coordenadasAtuais: paraCoordenadas(atual.latitude, atual.longitude),
        localDescartadoGeral: false,
        ocorrencias: ocorrenciasPorParada.get(atual.id) ?? [],
      }),
    );
  }

  const revisoes: RevisaoInput[] = versoes.map((row) => {
    const metodo = metodoSeguro(row.metodo_calculo_distancia);
    const brutoParadas = Array.isArray(row.snapshot_paradas) ? row.snapshot_paradas : [];
    const pontos: PontoSnapshotInput[] = [
      {
        tipo: 'ORIGEM',
        ordem: null,
        endereco: row.origem,
        coordenadas: paraCoordenadas(row.origem_lat, row.origem_lng),
      },
    ];

    for (const item of brutoParadas) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const paradaId = Number(p.id);
      const ordem = Number(p.ordem);
      const endereco = typeof p.endereco === 'string' ? p.endereco.trim() : '';
      if (!Number.isInteger(paradaId) || paradaId <= 0 || !endereco) continue;

      const coordenadasSnap = paraCoordenadas(p.latitude, p.longitude);
      const estadoSnap =
        p.estado === 'PENDENTE' || p.estado === 'REALIZADA' || p.estado === 'NAO_REALIZADA'
          ? p.estado
          : null;
      const atual = paradasPorId.get(paradaId);
      const atrib = atribuicaoPorParada.get(paradaId);

      let estado: 'PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA' | null;
      let realizadaEm: string | null;

      if (estadoSnap === 'REALIZADA' || estadoSnap === 'NAO_REALIZADA') {
        // Snapshot já congelou a decisão imutável desta parada na publicação desta versão.
        estado = estadoSnap;
        realizadaEm =
          estadoSnap === 'REALIZADA'
            ? paraIso((p.decidido_em as string | Date | null | undefined) ?? atual?.decidido_em)
            : null;
      } else if (
        atual &&
        (atual.estado === 'REALIZADA' || atual.estado === 'NAO_REALIZADA') &&
        atrib?.versaoEfetiva === row.versao &&
        mesmoLocalHistorico(
          endereco,
          coordenadasSnap,
          atual.endereco,
          paraCoordenadas(atual.latitude, atual.longitude),
        )
      ) {
        // Decisão comprovadamente vinculada a esta versão e ao mesmo endereço/coordenadas do snapshot.
        estado = atual.estado;
        realizadaEm = atual.estado === 'REALIZADA' ? paraIso(atual.decidido_em) : null;
      } else {
        // Revisão anterior a alteração de endereço/execução ou sem vínculo comprobatório: conserva o plano original.
        estado = estadoSnap ?? 'PENDENTE';
        realizadaEm = null;
      }

      pontos.push({
        tipo: 'PARADA',
        ordem: Number.isInteger(ordem) && ordem > 0 ? ordem : null,
        paradaId,
        endereco,
        coordenadas: coordenadasSnap,
        estado,
        realizadaEm,
      });
    }

    pontos.push({
      tipo: 'DESTINO',
      ordem: null,
      endereco: row.destino,
      coordenadas: paraCoordenadas(row.destino_lat, row.destino_lng),
    });

    return {
      versao: row.versao,
      origemDados: 'PLANEJAMENTO',
      metodo,
      distanciaMetros: row.distancia_estimada_metros,
      geometriaPlanejada: metodo === 'OSRM' ? row.geometria_roteiro : null,
      retornarOrigem: row.retornar_origem,
      pontos,
    };
  });

  const execucaoEtapas: ExecucaoEtapaHistorico[] = paradasAtuais.map((p) => {
    const atrib = atribuicaoPorParada.get(p.id);
    return {
      tipo: 'PARADA',
      paradaId: p.id,
      estadoOperacional: p.estado,
      realizadaEm: p.estado === 'REALIZADA' ? paraIso(p.decidido_em) : null,
      versaoExecucao: atrib?.versaoEfetiva ?? null,
      vinculoExecucao: atrib?.vinculo ?? (p.estado === 'PENDENTE' ? 'NAO_APLICAVEL' : 'INDETERMINADO'),
    };
  });

  const versaoUtilizada =
    usoRecente?.versao ??
    ctx.viagemAdm.versao_roteiro_inicio ??
    ctx.viagemAdm.versao_roteiro_aprovada ??
    revisoes[revisoes.length - 1]!.versao;

  return {
    roteiroOriginal: revisoes[0] ?? null,
    alteracoes: revisoes.slice(1),
    versaoUtilizada,
    ...(execucaoEtapas.length > 0 ? { execucaoEtapas } : {}),
  };
}

function extrairPontoSvoSnapshot(
  tipo: 'ORIGEM' | 'DESTINO',
  bruto: unknown,
  descartado: boolean,
): PontoSnapshotInput | null {
  if (!bruto || typeof bruto !== 'object') return null;
  const obj = bruto as Record<string, unknown>;
  const endereco = typeof obj.endereco === 'string' ? obj.endereco.trim() : '';
  if (!endereco) return null;
  const coord =
    !descartado && obj.coordenadas && typeof obj.coordenadas === 'object'
      ? paraCoordenadas(
          (obj.coordenadas as Record<string, unknown>).latitude,
          (obj.coordenadas as Record<string, unknown>).longitude,
        )
      : null;
  return {
    tipo,
    ordem: null,
    endereco,
    coordenadas: coord,
    ...(descartado ? { estadoLocal: 'DESCARTADO_RETENCAO' as const } : {}),
  };
}

async function carregarRoteiroSvo(
  trx: Knex.Transaction,
  ctx: ContextoOperacaoResolvido,
  checkpointsDescartados: boolean,
): Promise<{
  roteiroOriginal: RevisaoInput | null;
  alteracoes: RevisaoInput[];
  versaoUtilizada: number | null;
  execucaoEtapas?: ExecucaoEtapaHistorico[];
}> {
  if (!ctx.deslocamentoSvo) {
    return { roteiroOriginal: null, alteracoes: [], versaoUtilizada: null };
  }

  const [versoes, vigente, etapasAtuais, checkpointsEtapas] = await Promise.all([
    trx('deslocamentos_svo_roteiro_versoes')
      .where({ deslocamento_id: ctx.deslocamentoSvo.id })
      .orderBy('versao', 'asc')
      .select<{ versao: number; criado_em: Date | string; snapshot: unknown }[]>(
        'versao',
        'criado_em',
        'snapshot',
      ),
    trx('deslocamentos_svo_roteiros')
      .where({ deslocamento_id: ctx.deslocamentoSvo.id })
      .first<{ versao: number; local_descartado_em: Date | null }>('versao', 'local_descartado_em'),
    trx('deslocamentos_svo_roteiro_etapas')
      .where({ deslocamento_id: ctx.deslocamentoSvo.id })
      .orderBy('sequencia', 'asc')
      .select<{
        ordem_id: number;
        tipo: 'COLETA' | 'ENTREGA';
        endereco: string;
        latitude: number | null;
        longitude: number | null;
        realizada_em: Date | null;
      }[]>(
        'ordem_id',
        'tipo',
        'endereco',
        'latitude',
        'longitude',
        'realizada_em',
      ),
    trx('checkpoints_gps')
      .where({
        operacao: 'SVO',
        deslocamento_svo_id: ctx.deslocamentoSvo.id,
      })
      .whereIn('etapa', ['CHEGADA', 'ENTREGA'])
      .whereNotNull('ordem_svo_id')
      .where((qb) => {
        if (checkpointsDescartados) {
          qb.where('preservacao_legal', true);
        }
      })
      .select<{ ordem_svo_id: number; etapa: 'CHEGADA' | 'ENTREGA'; versao_roteiro_svo: number | null }[]>(
        'ordem_svo_id',
        'etapa',
        'versao_roteiro_svo',
      ),
  ]);

  if (versoes.length === 0) {
    const execucaoSemVersoes: ExecucaoEtapaHistorico[] = etapasAtuais.map((etapa) => ({
      tipo: etapa.tipo,
      ordemSvoId: etapa.ordem_id,
      estadoOperacional: etapa.realizada_em ? 'REALIZADA' : 'PENDENTE',
      realizadaEm: paraIso(etapa.realizada_em),
      versaoExecucao: null,
      vinculoExecucao: etapa.realizada_em ? 'INDETERMINADO' : 'NAO_APLICAVEL',
      ...(vigente?.local_descartado_em != null ? { estadoLocal: 'DESCARTADO_RETENCAO' as const } : {}),
    }));
    return {
      roteiroOriginal: null,
      alteracoes: [],
      versaoUtilizada: null,
      ...(execucaoSemVersoes.length > 0 ? { execucaoEtapas: execucaoSemVersoes } : {}),
    };
  }

  const etapasPorChave = new Map(
    etapasAtuais.map((etapa) => [`${etapa.ordem_id}:${etapa.tipo}`, etapa]),
  );
  // Mantém coleta (checkpoint CHEGADA) e entrega (checkpoint ENTREGA) estritamente separadas por ordem_id + tipo.
  const checkpointPorEtapa = new Map<string, number | null>(
    checkpointsEtapas.map((cp) => [
      `${cp.ordem_svo_id}:${cp.etapa === 'ENTREGA' ? 'ENTREGA' : 'COLETA'}`,
      cp.versao_roteiro_svo,
    ]),
  );

  const localDescartadoNoVigente = vigente?.local_descartado_em != null;
  const ocorrenciasPorEtapa = new Map<string, OcorrenciaSnapshotEtapa[]>();
  for (const row of versoes) {
    const criadoEmMs = paraMs(row.criado_em);
    const snap = (row.snapshot && typeof row.snapshot === 'object'
      ? row.snapshot
      : {}) as Record<string, unknown>;
    const descartadoGeral = snap.estadoLocal === 'DESCARTADO_RETENCAO' || localDescartadoNoVigente;
    const roteiro =
      snap.roteiro && typeof snap.roteiro === 'object'
        ? (snap.roteiro as Record<string, unknown>)
        : {};
    const etapas = Array.isArray(roteiro.etapas) ? roteiro.etapas : [];
    for (const item of etapas) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const endereco = typeof e.endereco === 'string' ? e.endereco.trim() : '';
      const ordemSvoId = Number(e.ordemId);
      if (!endereco || !Number.isInteger(ordemSvoId) || ordemSvoId <= 0) continue;
      const tipoEtapa = e.tipo === 'ENTREGA' ? 'ENTREGA' : 'COLETA';
      const etapaDescartada = descartadoGeral || e.estadoLocal === 'DESCARTADO_RETENCAO';
      const coord =
        !etapaDescartada && e.coordenadas && typeof e.coordenadas === 'object'
          ? paraCoordenadas(
              (e.coordenadas as Record<string, unknown>).latitude,
              (e.coordenadas as Record<string, unknown>).longitude,
            )
          : null;
      const chave = `${ordemSvoId}:${tipoEtapa}`;
      const lista = ocorrenciasPorEtapa.get(chave) ?? [];
      lista.push({
        versao: row.versao,
        criadoEmMs,
        endereco,
        coordenadas: coord,
        decididaNoSnapshot: paraIso(e.realizadaEm as string | Date | null | undefined) !== null,
        localDescartado: etapaDescartada,
      });
      ocorrenciasPorEtapa.set(chave, lista);
    }
  }

  const atribuicaoPorEtapa = new Map<string, AtribuicaoHistoricaEtapa>();
  for (const etapa of etapasAtuais) {
    const chave = `${etapa.ordem_id}:${etapa.tipo}`;
    atribuicaoPorEtapa.set(
      chave,
      resolverAtribuicaoHistoricaEtapa({
        decidida: etapa.realizada_em !== null,
        decididoEmMs: paraMs(etapa.realizada_em),
        checkpointVersao: checkpointPorEtapa.get(chave) ?? null,
        enderecoAtual: etapa.endereco,
        coordenadasAtuais: paraCoordenadas(etapa.latitude, etapa.longitude),
        localDescartadoGeral: localDescartadoNoVigente,
        ocorrencias: ocorrenciasPorEtapa.get(chave) ?? [],
      }),
    );
  }

  const revisoes: RevisaoInput[] = versoes.map((row) => {
    const snap = (row.snapshot && typeof row.snapshot === 'object'
      ? row.snapshot
      : {}) as Record<string, unknown>;
    const descartadoGeral =
      snap.estadoLocal === 'DESCARTADO_RETENCAO' || localDescartadoNoVigente;
    const metodo = descartadoGeral ? 'INDISPONIVEL' : metodoSeguro(snap.metodo);
    const distanciaBruta =
      !descartadoGeral && typeof snap.distanciaMetros === 'number' && Number.isInteger(snap.distanciaMetros)
        ? snap.distanciaMetros
        : null;
    const geometria =
      !descartadoGeral && metodo === 'OSRM' && typeof snap.geometria === 'string'
        ? snap.geometria
        : null;
    const roteiro =
      snap.roteiro && typeof snap.roteiro === 'object'
        ? (snap.roteiro as Record<string, unknown>)
        : {};
    const pontos: PontoSnapshotInput[] = [];

    const origem = extrairPontoSvoSnapshot('ORIGEM', roteiro.origem, descartadoGeral);
    if (origem) pontos.push(origem);

    const etapas = Array.isArray(roteiro.etapas) ? roteiro.etapas : [];
    for (const [indice, item] of etapas.entries()) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const endereco = typeof e.endereco === 'string' ? e.endereco.trim() : '';
      if (!endereco) continue;
      const etapaDescartada = descartadoGeral || e.estadoLocal === 'DESCARTADO_RETENCAO';
      const tipoEtapa = e.tipo === 'ENTREGA' ? 'ENTREGA' : 'COLETA';
      const seq = Number(e.sequencia ?? indice + 1);
      const ordemSvoId = Number(e.ordemId);
      const coord =
        !etapaDescartada && e.coordenadas && typeof e.coordenadas === 'object'
          ? paraCoordenadas(
              (e.coordenadas as Record<string, unknown>).latitude,
              (e.coordenadas as Record<string, unknown>).longitude,
            )
          : null;
      const chave = Number.isInteger(ordemSvoId) && ordemSvoId > 0 ? `${ordemSvoId}:${tipoEtapa}` : null;
      const etapaAtual = chave ? etapasPorChave.get(chave) : undefined;
      const atrib = chave ? atribuicaoPorEtapa.get(chave) : undefined;
      const realizadaNoSnap = paraIso(e.realizadaEm as string | Date | null | undefined);

      let realizadaEm: string | null;
      if (realizadaNoSnap !== null) {
        // Snapshot já congelou a etapa como realizada antes da publicação desta versão.
        realizadaEm = realizadaNoSnap;
      } else if (
        etapaAtual?.realizada_em &&
        atrib?.versaoEfetiva === row.versao &&
        (etapaDescartada ||
          mesmoLocalHistorico(
            endereco,
            coord,
            etapaAtual.endereco,
            paraCoordenadas(etapaAtual.latitude, etapaAtual.longitude),
          ))
      ) {
        // Realização comprovadamente vinculada a esta revisão (e ao mesmo local quando disponível).
        realizadaEm = paraIso(etapaAtual.realizada_em);
      } else {
        // Revisão anterior a alteração de local/execução ou sem vínculo comprobatório: não afirma realização no local antigo.
        realizadaEm = null;
      }

      pontos.push({
        tipo: tipoEtapa,
        ordem: Number.isInteger(seq) && seq > 0 ? seq : indice + 1,
        ordemSvoId: Number.isInteger(ordemSvoId) && ordemSvoId > 0 ? ordemSvoId : null,
        endereco,
        coordenadas: coord,
        realizadaEm,
        ...(etapaDescartada ? { estadoLocal: 'DESCARTADO_RETENCAO' as const } : {}),
      });
    }

    const destino = extrairPontoSvoSnapshot('DESTINO', roteiro.destinoFinal, descartadoGeral);
    if (destino) pontos.push(destino);

    return {
      versao: row.versao,
      origemDados: 'PLANEJAMENTO',
      metodo,
      distanciaMetros: distanciaBruta,
      geometriaPlanejada: geometria,
      ...(typeof roteiro.retornarOrigem === 'boolean' ? { retornarOrigem: roteiro.retornarOrigem } : {}),
      pontos,
    };
  });

  const execucaoEtapas: ExecucaoEtapaHistorico[] = etapasAtuais.map((etapa) => {
    const chave = `${etapa.ordem_id}:${etapa.tipo}`;
    const atrib = atribuicaoPorEtapa.get(chave);
    return {
      tipo: etapa.tipo,
      ordemSvoId: etapa.ordem_id,
      estadoOperacional: etapa.realizada_em ? 'REALIZADA' : 'PENDENTE',
      realizadaEm: paraIso(etapa.realizada_em),
      versaoExecucao: atrib?.versaoEfetiva ?? null,
      vinculoExecucao: atrib?.vinculo ?? (etapa.realizada_em ? 'INDETERMINADO' : 'NAO_APLICAVEL'),
      ...(localDescartadoNoVigente ? { estadoLocal: 'DESCARTADO_RETENCAO' as const } : {}),
    };
  });

  const versaoUtilizada =
    vigente?.versao ??
    ctx.deslocamentoSvo.versao_roteiro_saida ??
    revisoes[revisoes.length - 1]!.versao;

  return {
    roteiroOriginal: revisoes[0] ?? null,
    alteracoes: revisoes.slice(1),
    versaoUtilizada,
    ...(execucaoEtapas.length > 0 ? { execucaoEtapas } : {}),
  };
}

function mapearLinhaEvidencia(row: LinhaEvidenciaSql): EvidenciaInput {
  return {
    id: row.identidade,
    tipo: row.tipo,
    marco: row.marco,
    origem: row.origem,
    versaoRoteiro: row.versao_roteiro,
    paradaId: row.parada_id,
    ordemSvoId: row.ordem_svo_id,
    baixaPrecisao: Boolean(row.baixa_precisao),
    ocorridoEm: paraIso(row.ocorrido_em),
    capturadoEm: paraIso(row.capturado_em),
    recebidoEm: paraIso(row.recebido_em),
    lacunaInicioEm: paraIso(row.lacuna_inicio_em),
    lacunaFimEm: paraIso(row.lacuna_fim_em),
    lacunaMotivo: row.lacuna_motivo,
    coordenadas: paraCoordenadas(row.latitude, row.longitude),
    precisaoMetros:
      row.precisao_metros === null || row.precisao_metros === undefined
        ? null
        : Number(row.precisao_metros),
  };
}

async function avaliarRetencaoEBuscarEvidencias(
  trx: Knex.Transaction,
  ctx: ContextoOperacaoResolvido,
  limiteBusca: number,
  cursor?: CursorHistoricoPayload,
  buscarContextoAnterior = false,
): Promise<{
  estadoEvidencias: EstadoEvidenciasHistorico;
  estadoRetencao: {
    checkpoints: 'DISPONIVEL' | 'NAO_REGISTRADO' | 'DESCARTADO_RETENCAO';
    pontosIntermediarios: 'DISPONIVEL' | 'NAO_REGISTRADO' | 'DESCARTADO_RETENCAO';
    permiteEstimativaDeLacuna: boolean;
    descartadoEm: string | null;
  };
  linhas: LinhaEvidenciaSql[];
  contextoAnterior: EvidenciaInput | null;
}> {
  if (ctx.operacaoFisicaId === null) {
    return {
      estadoEvidencias: 'SEM_DADOS',
      estadoRetencao: {
        checkpoints: 'NAO_REGISTRADO',
        pontosIntermediarios: 'NAO_REGISTRADO',
        permiteEstimativaDeLacuna: true,
        descartadoEm: null,
      },
      linhas: [],
      contextoAnterior: null,
    };
  }

  const estadoGps = await consultarEstadoHistoricoGps(trx, ctx.operacao, ctx.operacaoFisicaId);
  const colunaEscopo = ctx.operacao === 'ADMINISTRATIVA' ? 'viagem_frota_id' : 'deslocamento_svo_id';
  const checkpointsDescartados = estadoGps.checkpoints.estado === 'DESCARTADO_RETENCAO';
  const pontosDescartados = estadoGps.pontos.estado === 'DESCARTADO_RETENCAO';

  let checkpointsAcessiveis = estadoGps.checkpoints.disponiveis;
  if (checkpointsDescartados && checkpointsAcessiveis > 0) {
    const { rows: [contagem] } = await trx.raw<{ rows: [{ total: string }] }>(
      'SELECT count(*) AS total FROM public.checkpoints_gps WHERE operacao = ? AND ?? = ? AND preservacao_legal = true',
      [ctx.operacao, colunaEscopo, ctx.operacaoFisicaId],
    );
    checkpointsAcessiveis = Number(contagem?.total ?? 0);
  }

  const incluirTodosCheckpoints = !checkpointsDescartados;
  // Pontos intermediários seguem estritamente sua própria política (gps_intermediarios), mantendo coerência
  // com estadoRetencao.pontosIntermediarios; permiteEstimativaDeLacuna permanece false após qualquer descarte.
  const incluirPontos = !pontosDescartados;
  const incluirLacunas = incluirPontos || checkpointsAcessiveis > 0;
  const totalAcessivel =
    checkpointsAcessiveis +
    (incluirPontos ? estadoGps.pontos.disponiveis : 0) +
    (incluirLacunas ? estadoGps.lacunasRegistradas : 0);

  const descartes = [estadoGps.checkpoints.descartadoEm, estadoGps.pontos.descartadoEm]
    .filter((d): d is Date => d instanceof Date)
    .sort((a, b) => a.getTime() - b.getTime());

  const estadoRetencao = {
    checkpoints: estadoGps.checkpoints.estado,
    pontosIntermediarios: estadoGps.pontos.estado,
    permiteEstimativaDeLacuna: estadoGps.permiteEstimativaDeLacuna,
    descartadoEm: descartes[0] ? descartes[0].toISOString() : null,
  };

  if (totalAcessivel === 0) {
    return {
      estadoEvidencias: checkpointsDescartados || pontosDescartados ? 'DESCARTADO' : 'SEM_DADOS',
      estadoRetencao,
      linhas: [],
      contextoAnterior: null,
    };
  }

  const { rows } = await trx.raw<{ rows: LinhaEvidenciaSql[] }>(
    `
    WITH evidencias_unificadas AS (
      SELECT
        ('checkpoint:' || c.id::text) AS identidade,
        'CHECKPOINT'::text AS tipo,
        c.etapa::text AS marco,
        c.origem::text AS origem,
        COALESCE(c.versao_roteiro, c.versao_roteiro_svo) AS versao_roteiro,
        c.parada_id,
        c.ordem_svo_id,
        c.baixa_precisao,
        c.ocorrido_em,
        c.capturado_em,
        c.recebido_em,
        NULL::timestamptz AS lacuna_inicio_em,
        NULL::timestamptz AS lacuna_fim_em,
        NULL::text AS lacuna_motivo,
        CASE WHEN c.origem = 'GPS' THEN c.latitude ELSE NULL::double precision END AS latitude,
        CASE WHEN c.origem = 'GPS' THEN c.longitude ELSE NULL::double precision END AS longitude,
        CASE WHEN c.origem = 'GPS' THEN c.precisao_metros ELSE NULL::double precision END AS precisao_metros,
        COALESCE(c.capturado_em, c.ocorrido_em, c.recebido_em) AS ordem_ts,
        0::integer AS fonte_ordem,
        c.id::bigint AS origem_id
      FROM public.checkpoints_gps c
      WHERE c.operacao = ?
        AND c.?? = ?
        AND (?::boolean OR c.preservacao_legal = true)

      UNION ALL

      SELECT
        ('percurso:' || p.id::text) AS identidade,
        CASE WHEN p.tipo = 'PONTO' THEN 'PONTO_PERIODICO' ELSE 'LACUNA' END AS tipo,
        NULL::text AS marco,
        NULL::text AS origem,
        NULL::integer AS versao_roteiro,
        NULL::integer AS parada_id,
        NULL::integer AS ordem_svo_id,
        false AS baixa_precisao,
        NULL::timestamptz AS ocorrido_em,
        p.capturado_em,
        p.recebido_em,
        p.lacuna_inicio_em,
        p.lacuna_fim_em,
        p.lacuna_motivo::text AS lacuna_motivo,
        CASE WHEN p.tipo = 'PONTO' THEN p.latitude ELSE NULL::double precision END AS latitude,
        CASE WHEN p.tipo = 'PONTO' THEN p.longitude ELSE NULL::double precision END AS longitude,
        CASE WHEN p.tipo = 'PONTO' THEN p.precisao_metros ELSE NULL::double precision END AS precisao_metros,
        COALESCE(p.lacuna_inicio_em, p.capturado_em) AS ordem_ts,
        1::integer AS fonte_ordem,
        p.id::bigint AS origem_id
      FROM public.pontos_percurso_gps p
      WHERE p.operacao = ?
        AND p.?? = ?
        AND ((p.tipo = 'PONTO' AND ?::boolean) OR (p.tipo = 'LACUNA' AND ?::boolean))
    )
    SELECT
      identidade, tipo, marco, origem, versao_roteiro, parada_id, ordem_svo_id,
      baixa_precisao, ocorrido_em, capturado_em, recebido_em,
      lacuna_inicio_em, lacuna_fim_em, lacuna_motivo,
      latitude, longitude, precisao_metros,
      to_char(ordem_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
      fonte_ordem, origem_id
    FROM evidencias_unificadas
    WHERE (?::timestamptz IS NULL OR (ordem_ts, fonte_ordem, origem_id) > (?::timestamptz, ?::integer, ?::bigint))
    ORDER BY ordem_ts ASC, fonte_ordem ASC, origem_id ASC
    LIMIT ?
    `,
    [
      ctx.operacao,
      colunaEscopo,
      ctx.operacaoFisicaId,
      incluirTodosCheckpoints,
      ctx.operacao,
      colunaEscopo,
      ctx.operacaoFisicaId,
      incluirPontos,
      incluirLacunas,
      cursor?.t ?? null,
      cursor?.t ?? null,
      cursor?.k ?? 0,
      cursor?.i ?? 0,
      limiteBusca,
    ],
  );

  // Recupera a última evidência anterior com identidade, origem, horário, precisão e lacunas.
  // A consulta usa o mesmo escopo e os mesmos filtros de retenção da página corrente.
  let contextoAnterior: EvidenciaInput | null = null;
  if (buscarContextoAnterior && cursor && rows.length > 0 && (incluirPontos || incluirTodosCheckpoints || incluirLacunas)) {
    const { rows: [anterior] } = await trx.raw<{
      rows: LinhaEvidenciaSql[];
    }>(
      `
      WITH evidencias_unificadas AS (
        SELECT
          ('checkpoint:' || c.id::text) AS identidade,
          'CHECKPOINT'::text AS tipo,
          c.etapa::text AS marco,
          c.origem::text AS origem,
          COALESCE(c.versao_roteiro, c.versao_roteiro_svo) AS versao_roteiro,
          c.parada_id,
          c.ordem_svo_id,
          c.baixa_precisao,
          c.ocorrido_em,
          c.capturado_em,
          c.recebido_em,
          NULL::timestamptz AS lacuna_inicio_em,
          NULL::timestamptz AS lacuna_fim_em,
          NULL::text AS lacuna_motivo,
          CASE WHEN c.origem = 'GPS' THEN c.latitude ELSE NULL::double precision END AS latitude,
          CASE WHEN c.origem = 'GPS' THEN c.longitude ELSE NULL::double precision END AS longitude,
          CASE WHEN c.origem = 'GPS' THEN c.precisao_metros ELSE NULL::double precision END AS precisao_metros,
          COALESCE(c.capturado_em, c.ocorrido_em, c.recebido_em) AS ordem_ts,
          0::integer AS fonte_ordem,
          c.id::bigint AS origem_id
        FROM public.checkpoints_gps c
        WHERE c.operacao = ?
          AND c.?? = ?
          AND (?::boolean OR c.preservacao_legal = true)

        UNION ALL

        SELECT
          ('percurso:' || p.id::text) AS identidade,
          CASE WHEN p.tipo = 'PONTO' THEN 'PONTO_PERIODICO' ELSE 'LACUNA' END AS tipo,
          NULL::text AS marco,
          NULL::text AS origem,
          NULL::integer AS versao_roteiro,
          NULL::integer AS parada_id,
          NULL::integer AS ordem_svo_id,
          false AS baixa_precisao,
          NULL::timestamptz AS ocorrido_em,
          p.capturado_em,
          p.recebido_em,
          p.lacuna_inicio_em,
          p.lacuna_fim_em,
          p.lacuna_motivo::text AS lacuna_motivo,
          CASE WHEN p.tipo = 'PONTO' THEN p.latitude ELSE NULL::double precision END AS latitude,
          CASE WHEN p.tipo = 'PONTO' THEN p.longitude ELSE NULL::double precision END AS longitude,
          CASE WHEN p.tipo = 'PONTO' THEN p.precisao_metros ELSE NULL::double precision END AS precisao_metros,
          COALESCE(p.lacuna_inicio_em, p.capturado_em) AS ordem_ts,
          1::integer AS fonte_ordem,
          p.id::bigint
            AS origem_id
        FROM public.pontos_percurso_gps p
        WHERE p.operacao = ?
          AND p.?? = ?
          AND ((p.tipo = 'PONTO' AND ?::boolean) OR (p.tipo = 'LACUNA' AND ?::boolean))
      )
      SELECT
        identidade, tipo, marco, origem, versao_roteiro, parada_id, ordem_svo_id,
        baixa_precisao, ocorrido_em, capturado_em, recebido_em,
        lacuna_inicio_em, lacuna_fim_em, lacuna_motivo,
        latitude, longitude, precisao_metros,
        to_char(ordem_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts,
        fonte_ordem, origem_id
      FROM evidencias_unificadas
      WHERE (ordem_ts, fonte_ordem, origem_id)
          <= (?::timestamptz, ?::integer, ?::bigint)
      ORDER BY ordem_ts DESC, fonte_ordem DESC, origem_id DESC
      LIMIT 1
      `,
      [
        ctx.operacao,
        colunaEscopo,
        ctx.operacaoFisicaId,
        incluirTodosCheckpoints,
        ctx.operacao,
        colunaEscopo,
        ctx.operacaoFisicaId,
        incluirPontos,
        incluirLacunas,
        cursor.t,
        cursor.k,
        cursor.i,
      ],
    );

    if (anterior) contextoAnterior = mapearLinhaEvidencia(anterior);
  }

  return {
    estadoEvidencias: 'DISPONIVEL',
    estadoRetencao,
    linhas: rows,
    contextoAnterior,
  };
}

export function classificarSegmentosDaPagina(
  evidencias: EvidenciaInput[],
  contextoAnterior: EvidenciaInput | null = null,
) {
  const amostras: AmostraPercursoGps[] = [];
  const horarioAnterior = contextoAnterior?.capturadoEm ?? contextoAnterior?.ocorridoEm ?? contextoAnterior?.recebidoEm;
  if (contextoAnterior?.tipo === 'CHECKPOINT' && contextoAnterior.origem === 'GPS' && contextoAnterior.coordenadas && horarioAnterior) {
    amostras.push({
      tipo: 'PONTO',
      sequencia: 0,
      coordenadas: contextoAnterior.coordenadas,
      precisaoMetros: contextoAnterior.precisaoMetros ?? 0,
      capturadoEm: horarioAnterior,
    });
  } else if (contextoAnterior?.tipo === 'PONTO_PERIODICO' && contextoAnterior.coordenadas && horarioAnterior) {
    amostras.push({
      tipo: 'PONTO',
      sequencia: 0,
      coordenadas: contextoAnterior.coordenadas,
      precisaoMetros: contextoAnterior.precisaoMetros ?? 0,
      capturadoEm: horarioAnterior,
    });
  } else if (contextoAnterior?.tipo === 'LACUNA' && contextoAnterior.lacunaInicioEm && contextoAnterior.lacunaFimEm && contextoAnterior.lacunaMotivo) {
    amostras.push({
      tipo: 'LACUNA',
      sequencia: 0,
      motivo: contextoAnterior.lacunaMotivo,
      inicioEm: contextoAnterior.lacunaInicioEm,
      fimEm: contextoAnterior.lacunaFimEm,
    });
  }
  let sequencia = 0;
  for (const item of evidencias) {
    const capturadoEm = item.capturadoEm ?? item.ocorridoEm ?? item.recebidoEm;
    if (
      item.tipo === 'CHECKPOINT' &&
      item.origem === 'GPS' &&
      item.coordenadas &&
      capturadoEm
    ) {
      sequencia += 1;
      amostras.push({
        tipo: 'PONTO',
        sequencia,
        coordenadas: item.coordenadas,
        precisaoMetros: item.precisaoMetros ?? 0,
        capturadoEm,
      });
    } else if (item.tipo === 'PONTO_PERIODICO' && item.coordenadas && capturadoEm) {
      sequencia += 1;
      amostras.push({
        tipo: 'PONTO',
        sequencia,
        coordenadas: item.coordenadas,
        precisaoMetros: item.precisaoMetros ?? 0,
        capturadoEm,
      });
    } else if (
      item.tipo === 'LACUNA' &&
      item.lacunaInicioEm &&
      item.lacunaFimEm &&
      item.lacunaMotivo
    ) {
      sequencia += 1;
      amostras.push({
        tipo: 'LACUNA',
        sequencia,
        motivo: item.lacunaMotivo,
        inicioEm: item.lacunaInicioEm,
        fimEm: item.lacunaFimEm,
      });
    }
  }
  if (sequencia === 0) {
    return [];
  }
  return classificarSegmentosPercurso(amostras, {
    intervaloMaximoSegundos: continuidadeConfigurada(),
  });
}

export async function lerDetalheHistoricoAutorizadoSql(
  trx: Knex.Transaction,
  autor: AutorHistorico,
  consulta: ConsultaHistorico,
): Promise<(z.input<typeof detalheHistoricoSchema> & {
  [CONTEXTO_ROTEAMENTO_HISTORICO]: EvidenciaInput | null;
}) | undefined> {
  const cursorDecodificado = consulta.cursor
    ? decodificarCursorHistorico(consulta.cursor, consulta.operacao, consulta.id)
    : undefined;

  const ctx = await resolverContextoAutorizado(trx, autor, {
    operacao: consulta.operacao,
    id: consulta.id,
  }, 'historico_gps.consultar');
  if (!ctx) return undefined;

  const { estadoEvidencias, estadoRetencao, linhas, contextoAnterior } =
    await avaliarRetencaoEBuscarEvidencias(
      trx,
      ctx,
      consulta.limite + 1,
      cursorDecodificado,
      true,
    );

  const checkpointsDescartados = estadoRetencao.checkpoints === 'DESCARTADO_RETENCAO';
  const roteiro =
    ctx.operacao === 'ADMINISTRATIVA'
      ? await carregarRoteiroAdministrativo(trx, ctx, checkpointsDescartados)
      : await carregarRoteiroSvo(trx, ctx, checkpointsDescartados);

  if (estadoEvidencias !== 'DISPONIVEL') {
    return {
      ...(ctx.operacao === 'SVO' ? { deslocamentoId: ctx.operacaoFisicaId } : {}),
      ...roteiro,
      estadoEvidencias,
      estadoRetencao,
      evidencias: [],
      segmentos: [],
      proximoCursor: null,
      [CONTEXTO_ROTEAMENTO_HISTORICO]: null,
    };
  }

  const temProxima = linhas.length > consulta.limite;
  const pagina = temProxima ? linhas.slice(0, consulta.limite) : linhas;
  const evidencias = pagina.map(mapearLinhaEvidencia);
  const ultimo = pagina[pagina.length - 1];
  const proximoCursor =
    temProxima && ultimo
      ? codificarCursorHistorico({
          o: consulta.operacao,
          r: consulta.id,
          t: ultimo.cursor_ts,
          k: ultimo.fonte_ordem,
          i: Number(ultimo.origem_id),
        })
      : null;

  return {
    ...(ctx.operacao === 'SVO' ? { deslocamentoId: ctx.operacaoFisicaId } : {}),
    ...roteiro,
    estadoEvidencias,
    estadoRetencao,
    evidencias,
    segmentos: classificarSegmentosDaPagina(
      evidencias,
      contextoAnterior,
    ),
    proximoCursor,
    [CONTEXTO_ROTEAMENTO_HISTORICO]: contextoAnterior,
  };
}

export async function lerEvidenciasExportaveisSql(
  trx: Knex.Transaction,
  autor: AutorHistorico,
  referencia: ReferenciaHistorico,
  limite: number,
): Promise<ResultadoLeituraExportacao | undefined> {
  const ctx = await resolverContextoAutorizado(trx, autor, referencia, 'historico_gps.exportar');
  if (!ctx) return undefined;

  const { estadoEvidencias, linhas } = await avaliarRetencaoEBuscarEvidencias(trx, ctx, limite);
  if (estadoEvidencias !== 'DISPONIVEL') {
    return { estadoEvidencias, evidencias: [] };
  }
  return {
    estadoEvidencias,
    evidencias: linhas.map(mapearLinhaEvidencia),
  };
}

export const historicoGeograficoService = {
  async consultar(entrada: unknown, autor: AutorHistorico, signal?: AbortSignal) {
    const resultado = await consultarHistoricoGeografico(entrada, autor, lerDetalheHistoricoAutorizadoSql);
    if (resultado.estadoEvidencias !== 'DISPONIVEL') return resultado;
    const contextoAnterior = resultado[CONTEXTO_ROTEAMENTO_HISTORICO];
    const continuidadeSegundos = continuidadeConfigurada();
    const evidenciasRoteadas = contextoAnterior
      ? [contextoAnterior, ...resultado.evidencias]
      : resultado.evidencias;
    const reconstrucaoRodoviaria = await roteadorHistoricoGps.reconstruir(evidenciasRoteadas, {
      permiteEstimativaDeLacuna: resultado.estadoRetencao?.permiteEstimativaDeLacuna === true,
      intervaloMaximoMs: continuidadeSegundos === undefined ? undefined : continuidadeSegundos * 1000,
      signal,
    });
    return { ...resultado, reconstrucaoRodoviaria };
  },

  exportar(entrada: unknown, autor: AutorHistorico) {
    return exportarEvidenciasGeograficas(entrada, autor, lerEvidenciasExportaveisSql);
  },
};
