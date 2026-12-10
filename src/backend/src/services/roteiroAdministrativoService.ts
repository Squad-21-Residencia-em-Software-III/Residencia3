import type { Knex } from 'knex';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarAutorizacao, carregarAutorizacaoTravada, permiteCapacidade, possuiConcessao } from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  roteiroAdministrativoModel,
  type ParadaRoteiroAdministrativo,
  type PlanejamentoAdministrativo,
  type VersaoRoteiroAdministrativo,
} from '../models/roteiroAdministrativoModel';
import type { Usuario } from '../models/usuarioModel';
import { periodoDaSolicitacao } from './disponibilidadeService';
import { criarMapasService } from './mapasService';
import {
  calcularRoteiroAdministrativo,
  normalizarCoordenadasRoteiro,
  revisaoRoteiroAdministrativoSchema,
  validarRevisaoRoteiroAdministrativo,
  type ResultadoCalculoRoteiroAdministrativo,
  type RevisaoRoteiroAdministrativo,
  type RoteiroAdministrativo,
} from './roteiroAdministrativo';

type AutorRoteiroAdm = Pick<Usuario, 'id'>;
type CalcularMapa = ReturnType<typeof criarMapasService>['rota'];

const mapas = criarMapasService({
  ...env.mapas,
  http: (...args) => fetch(...args),
});

interface SolicitacaoRoteiroRow {
  id: number;
  solicitante_id: number;
  unidade_id: number | null;
  status: string;
  origem: string;
  origem_lat: number | null;
  origem_lng: number | null;
  destino: string;
  destino_lat: number | null;
  destino_lng: number | null;
  distancia_estimada_metros: number | null;
  metodo_calculo_distancia: 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL' | null;
  geometria_roteiro: string | null;
  duracao_estimada_segundos: number | null;
  retornar_origem: boolean;
  versao_roteiro: number | null;
  data_saida_desejada: Date | string;
  data_chegada_desejada: Date | string | null;
}

interface ViagemRoteiroRow {
  id: number;
  solicitacao_id: number;
  motorista_id: number;
  status: string;
  inicio_previsto: Date | string | null;
  fim_previsto: Date | string | null;
  versao_roteiro_aprovada: number | null;
  versao_roteiro_inicio: number | null;
}

function exigirMultiplasParadasAtivo(): void {
  if (!env.recursosOperacionais.flags.multiplasParadas) {
    throw new AppError(
      'O planejamento de múltiplas paradas está desativado neste ambiente.',
      404,
      'RECURSO_DESATIVADO',
    );
  }
}

export async function garantirGestorRoteiroAdministrativo(
  trx: Knex.Transaction,
  autor: AutorRoteiroAdm,
  unidadeId: number | null,
  codigo = 'solicitacoes_adm.editar_roteiro',
): Promise<void> {
  const ator = await carregarAutorizacaoTravada(autor.id, trx).catch((erro) => {
    if (erro instanceof AppError && (erro.statusCode === 401 || erro.statusCode === 409)) throw erro;
    return null;
  });
  if (!ator || !possuiConcessao(ator, codigo)) {
    throw new AppError('Você não tem permissão para gerenciar o roteiro administrativo.', 403);
  }
  const vinculo = unidadeId !== null && await trx('gestores_unidades')
    .where({ unidade_id: unidadeId, usuario_id: autor.id })
    .forShare()
    .first('unidade_id');
  if (!permiteCapacidade(ator, codigo, { operacao: 'ADM', unidadeAssociada: Boolean(vinculo) })) {
    throw new AppError('Você não tem autorização para gerenciar o roteiro desta unidade.', 403);
  }
}

export async function estimarRoteiroAdministrativo(
  roteiro: RoteiroAdministrativo,
  calcular: CalcularMapa = mapas.rota,
): Promise<ResultadoCalculoRoteiroAdministrativo> {
  return calcularRoteiroAdministrativo(roteiro, calcular, {
    sinal: new AbortController().signal,
    prazoMs: env.mapas.orcamentoMs,
  });
}

function camposEstimativa(resultado: ResultadoCalculoRoteiroAdministrativo): Pick<
  PlanejamentoAdministrativo,
  'distancia_estimada_metros' | 'metodo_calculo_distancia' | 'geometria_roteiro' | 'duracao_estimada_segundos'
> {
  if (resultado.metodo === 'INDISPONIVEL') {
    return {
      distancia_estimada_metros: null,
      metodo_calculo_distancia: 'INDISPONIVEL',
      geometria_roteiro: null,
      duracao_estimada_segundos: null,
    };
  }
  return {
    distancia_estimada_metros: resultado.distanciaMetros,
    metodo_calculo_distancia: resultado.metodo,
    geometria_roteiro: resultado.geometria ?? null,
    duracao_estimada_segundos: resultado.metodo === 'OSRM' ? resultado.duracaoSegundos ?? null : null,
  };
}

export function montarPlanejamentoAdministrativo(
  roteiro: RoteiroAdministrativo,
  justificativa: string,
  autorId: number,
  estimativa: ResultadoCalculoRoteiroAdministrativo,
  viagemFrotaId: number | null,
): PlanejamentoAdministrativo {
  const origemCoords = normalizarCoordenadasRoteiro(roteiro.origem.coordenadas);
  const destinoCoords = normalizarCoordenadasRoteiro(roteiro.destino.coordenadas);
  return {
    justificativa,
    autor_id: autorId,
    retornar_origem: roteiro.retornarOrigem,
    origem: roteiro.origem.endereco,
    origem_lat: origemCoords?.latitude ?? null,
    origem_lng: origemCoords?.longitude ?? null,
    destino: roteiro.destino.endereco,
    destino_lat: destinoCoords?.latitude ?? null,
    destino_lng: destinoCoords?.longitude ?? null,
    ...camposEstimativa(estimativa),
    viagem_frota_id: viagemFrotaId,
    paradas: roteiro.paradas.map((parada, indice) => {
      const coords = normalizarCoordenadasRoteiro(parada.coordenadas);
      return {
        ...(parada.id !== undefined ? { id: parada.id } : {}),
        ordem: indice + 1,
        endereco: parada.endereco,
        latitude: coords?.latitude ?? null,
        longitude: coords?.longitude ?? null,
      };
    }),
  };
}

function paraIsoOuNulo(valor?: Date | string | null): string | null {
  if (valor === undefined || valor === null) return null;
  const data = typeof valor === 'string' ? new Date(valor) : valor;
  return Number.isFinite(data.getTime()) ? data.toISOString() : null;
}

function periodoVigenteParaRoteiro(
  solicitacao: Pick<SolicitacaoRoteiroRow, 'data_saida_desejada' | 'data_chegada_desejada'>,
  viagemAtiva?: Pick<ViagemRoteiroRow, 'inicio_previsto' | 'fim_previsto'>,
): {
  inicioPrevisto: Date | string;
  fimPrevisto: Date | string | null;
  finsPrevistosAceitos: (Date | string)[];
} {
  const inicioPrevisto = viagemAtiva?.inicio_previsto ?? solicitacao.data_saida_desejada;
  const fimExplicito = viagemAtiva?.fim_previsto ?? solicitacao.data_chegada_desejada;
  if (fimExplicito !== undefined && fimExplicito !== null) {
    return {
      inicioPrevisto,
      fimPrevisto: fimExplicito,
      finsPrevistosAceitos: [fimExplicito],
    };
  }
  const periodo = periodoDaSolicitacao({
    data_saida_desejada: inicioPrevisto,
    data_chegada_desejada: null,
  });
  const fimFallbackUmaHora = new Date(periodo.inicio.getTime() + 60 * 60 * 1000);
  return {
    inicioPrevisto,
    fimPrevisto: null,
    finsPrevistosAceitos: [periodo.fim, fimFallbackUmaHora],
  };
}

export async function preValidarGestorSolicitacaoRoteiro(
  solicitacaoId: number,
  autor: AutorRoteiroAdm,
): Promise<void> {
  await db.transaction(async (trx) => {
    const solicitacao = await trx<SolicitacaoRoteiroRow>('solicitacoes_viagem')
      .where({ id: solicitacaoId })
      .whereNull('excluida_em')
      .first('id', 'unidade_id', 'status');
    if (!solicitacao) {
      throw new AppError('Solicitação de viagem não encontrada', 404);
    }
    await garantirGestorRoteiroAdministrativo(trx, autor, solicitacao.unidade_id);
    if (['RECUSADA', 'CANCELADA', 'EXPIRADA'].includes(solicitacao.status)) {
      throw new AppError('Não é possível revisar o roteiro de uma solicitação encerrada.', 409);
    }
    const viagem = await trx<ViagemRoteiroRow>('viagens_frota')
      .where({ solicitacao_id: solicitacaoId })
      .whereNot('status', 'CANCELADA')
      .orderBy('id', 'desc')
      .first('id', 'status');
    if (viagem && ['CONCLUIDA', 'CANCELADA'].includes(viagem.status)) {
      throw new AppError('Não é possível revisar o roteiro de uma viagem encerrada.', 409);
    }
  });
}

export async function persistirRevisaoRoteiroAdministrativoNaTransacao(
  trx: Knex.Transaction,
  solicitacao: SolicitacaoRoteiroRow,
  revisaoEntrada: RevisaoRoteiroAdministrativo,
  autor: AutorRoteiroAdm,
  estimativa: ResultadoCalculoRoteiroAdministrativo,
  viagemAtiva: ViagemRoteiroRow | undefined,
): Promise<{ versao: VersaoRoteiroAdministrativo; paradas: ParadaRoteiroAdministrativo[] }> {
  await garantirGestorRoteiroAdministrativo(trx, autor, solicitacao.unidade_id);

  if (['RECUSADA', 'CANCELADA', 'EXPIRADA'].includes(solicitacao.status)) {
    throw new AppError('Não é possível revisar o roteiro de uma solicitação encerrada.', 409);
  }
  if (viagemAtiva && ['CONCLUIDA', 'CANCELADA'].includes(viagemAtiva.status)) {
    throw new AppError('Não é possível revisar o roteiro de uma viagem encerrada.', 409);
  }

  const paradasVigentes = await roteiroAdministrativoModel.listarParadasPorSolicitacao(solicitacao.id, trx);
  const emExecucao = viagemAtiva?.status === 'EM_ANDAMENTO';
  const periodoVigente = periodoVigenteParaRoteiro(solicitacao, viagemAtiva);
  const revisao = validarRevisaoRoteiroAdministrativo(revisaoEntrada, {
    versao: solicitacao.versao_roteiro ?? 0,
    paradas: paradasVigentes.map((p) => ({
      id: p.id,
      endereco: p.endereco,
      coordenadas: p.latitude !== null && p.longitude !== null
        ? { latitude: p.latitude, longitude: p.longitude }
        : null,
      estado: p.estado,
    })),
    origem: {
      endereco: solicitacao.origem,
      coordenadas: solicitacao.origem_lat !== null && solicitacao.origem_lng !== null
        ? { latitude: solicitacao.origem_lat, longitude: solicitacao.origem_lng }
        : null,
    },
    inicioPrevisto: periodoVigente.inicioPrevisto,
    fimPrevisto: periodoVigente.fimPrevisto,
    finsPrevistosAceitos: periodoVigente.finsPrevistosAceitos,
    emExecucao,
  });

  const planejamento = montarPlanejamentoAdministrativo(
    revisao.roteiro,
    revisao.justificativa,
    autor.id,
    estimativa,
    emExecucao && viagemAtiva ? viagemAtiva.id : null,
  );

  const versao = await roteiroAdministrativoModel.salvarVersao(
    solicitacao.id,
    revisao.versaoRoteiro,
    planejamento,
    trx,
  );

  await trx('solicitacoes_viagem')
    .where({ id: solicitacao.id })
    .update({
      origem: planejamento.origem,
      origem_lat: planejamento.origem_lat,
      origem_lng: planejamento.origem_lng,
      destino: planejamento.destino,
      destino_lat: planejamento.destino_lat,
      destino_lng: planejamento.destino_lng,
      distancia_estimada_metros: planejamento.distancia_estimada_metros,
      metodo_calculo_distancia: planejamento.metodo_calculo_distancia,
      geometria_roteiro: planejamento.geometria_roteiro,
      duracao_estimada_segundos: planejamento.duracao_estimada_segundos,
      retornar_origem: planejamento.retornar_origem,
    });

  await auditoriaModel.registrar(
    {
      usuario_id: autor.id,
      modulo: MODULOS_AUDITORIA.SOLICITACOES_VIAGEM,
      acao: `REVISOU_ROTEIRO_ADMINISTRATIVO solicitacao=${solicitacao.id} versao=${versao.versao}${
        planejamento.viagem_frota_id ? ` viagem=${planejamento.viagem_frota_id}` : ''
      }`,
    },
    trx,
  );

  const paradas = await roteiroAdministrativoModel.listarParadasPorSolicitacao(solicitacao.id, trx);
  return { versao, paradas };
}

function formatarRoteiroDto(
  solicitacao: SolicitacaoRoteiroRow,
  paradas: ParadaRoteiroAdministrativo[],
  viagem?: ViagemRoteiroRow,
  origens?: ReadonlyMap<number, 'MANUAL' | 'AUTOMATICA' | null>,
) {
  return {
    solicitacaoId: solicitacao.id,
    versaoRoteiro: solicitacao.versao_roteiro ?? 0,
    versaoRoteiroAprovada: viagem?.versao_roteiro_aprovada ?? null,
    versaoRoteiroInicio: viagem?.versao_roteiro_inicio ?? null,
    viagemId: viagem?.id ?? null,
    viagemStatus: viagem?.status ?? null,
    inicioPrevisto: paraIsoOuNulo(viagem?.inicio_previsto ?? solicitacao.data_saida_desejada),
    fimPrevisto: paraIsoOuNulo(viagem?.fim_previsto ?? solicitacao.data_chegada_desejada),
    retornarOrigem: Boolean(solicitacao.retornar_origem),
    origem: {
      endereco: solicitacao.origem,
      coordenadas: solicitacao.origem_lat !== null && solicitacao.origem_lng !== null
        ? { latitude: solicitacao.origem_lat, longitude: solicitacao.origem_lng }
        : null,
    },
    destino: {
      endereco: solicitacao.destino,
      coordenadas: solicitacao.destino_lat !== null && solicitacao.destino_lng !== null
        ? { latitude: solicitacao.destino_lat, longitude: solicitacao.destino_lng }
        : null,
    },
    distanciaEstimadaMetros: solicitacao.distancia_estimada_metros ?? null,
    metodoCalculoDistancia: solicitacao.metodo_calculo_distancia ?? null,
    geometriaRoteiro: solicitacao.geometria_roteiro ?? null,
    duracaoEstimadaSegundos: solicitacao.duracao_estimada_segundos ?? null,
    paradas: paradas.map((p) => ({
      id: p.id,
      ordem: p.ordem,
      endereco: p.endereco,
      coordenadas: p.latitude !== null && p.longitude !== null
        ? { latitude: p.latitude, longitude: p.longitude }
        : null,
      estado: p.estado,
      decididoEm: p.decidido_em,
      decididoPor: p.decidido_por,
      justificativaDecisao: p.justificativa_decisao,
      origemDecisao: origens?.get(p.id) ?? null,
    })),
  };
}

export const roteiroAdministrativoService = {
  async consultar(solicitacaoId: number, autor: AutorRoteiroAdm) {
    exigirMultiplasParadasAtivo();
    return db.transaction(async (trx) => {
      const ator = await carregarAutorizacaoTravada(autor.id, trx).catch((erro) => {
        if (erro instanceof AppError && (erro.statusCode === 401 || erro.statusCode === 409)) throw erro;
        return null;
      });
      if (!ator) {
        throw new AppError('Usuário sem acesso autorizado.', 403);
      }

      const solicitacao = await trx<SolicitacaoRoteiroRow>('solicitacoes_viagem')
        .where({ id: solicitacaoId })
        .whereNull('excluida_em')
        .first();
      if (!solicitacao) {
        throw new AppError('Solicitação de viagem não encontrada', 404);
      }

      const viagem = await trx<ViagemRoteiroRow>('viagens_frota')
        .where({ solicitacao_id: solicitacaoId })
        .whereNot('status', 'CANCELADA')
        .orderBy('id', 'desc')
        .first();

      // A concessão da classe define o alcance; titularidade e vínculo são fatos do registro persistido.
      const unidadeAssociada = solicitacao.unidade_id !== null && Boolean(
        await trx('gestores_unidades')
          .where({ unidade_id: solicitacao.unidade_id, usuario_id: autor.id })
          .first('unidade_id'),
      );
      const vinculado = viagem ? Boolean(
        await trx('motoristas')
          .where({ id: viagem.motorista_id, usuario_id: autor.id })
          .first('id'),
      ) : false;
      const titularId = solicitacao.solicitante_id;
      const autorizado = permiteCapacidade(ator, 'solicitacoes_adm.consultar_roteiro', {
        operacao: 'ADM', titularId, unidadeAssociada, vinculado,
      }) || permiteCapacidade(ator, 'solicitacoes_adm.consultar_proprias', { operacao: 'ADM', titularId });
      if (!autorizado) {
        throw new AppError('Você não tem permissão para consultar este roteiro administrativo.', 403);
      }

      const paradas = await roteiroAdministrativoModel.listarParadasPorSolicitacao(solicitacaoId, trx);
      const decididas = paradas.filter(p => p.estado !== 'PENDENTE').map(p => p.id);
      const decisoes = viagem && decididas.length > 0 ? await trx('pedidos_confirmacao_parada_adm')
        .where({ viagem_frota_id: viagem.id }).whereNotNull('respondido_em').whereNull('invalidado_em')
        .whereIn('parada_id', decididas)
        .select<{ parada_id: number; origem_decisao: 'MANUAL' | 'AUTOMATICA' | null }[]>('parada_id', 'origem_decisao') : [];
      return formatarRoteiroDto(solicitacao, paradas, viagem, new Map(decisoes.map(d => [d.parada_id, d.origem_decisao])));
    });
  },

  async listarVersoes(solicitacaoId: number, autor: AutorRoteiroAdm): Promise<VersaoRoteiroAdministrativo[]> {
    exigirMultiplasParadasAtivo();
    return db.transaction(async (trx) => {
      const solicitacao = await trx<SolicitacaoRoteiroRow>('solicitacoes_viagem')
        .where({ id: solicitacaoId })
        .whereNull('excluida_em')
        .first('id', 'unidade_id');
      if (!solicitacao) {
        throw new AppError('Solicitação de viagem não encontrada', 404);
      }
      await garantirGestorRoteiroAdministrativo(trx, autor, solicitacao.unidade_id, 'solicitacoes_adm.consultar_versoes');
      return roteiroAdministrativoModel.listarVersoesPorSolicitacao(solicitacaoId, trx);
    });
  },

  async revisar(
    solicitacaoId: number,
    entrada: unknown,
    autor: AutorRoteiroAdm,
    calcular: CalcularMapa = mapas.rota,
  ) {
    exigirMultiplasParadasAtivo();
    if (!possuiConcessao(await carregarAutorizacao(autor.id, db), 'solicitacoes_adm.editar_roteiro')) {
      throw new AppError('Você não tem permissão para revisar o roteiro administrativo.', 403);
    }
    const revisao = revisaoRoteiroAdministrativoSchema.parse(entrada);
    // Autoriza conta, perfil, unidade e situação do registro antes de chamar o provedor externo de mapas.
    await preValidarGestorSolicitacaoRoteiro(solicitacaoId, autor);
    // Calcula a estimativa fora da transação para nunca segurar locks enquanto chama o provedor OSRM.
    const estimativa = await estimarRoteiroAdministrativo(revisao.roteiro, calcular);

    return db.transaction(async (trx) => {
      // Ordem canônica de travamento alinhada aos triggers da SCRUM-280: solicitacoes_viagem -> viagens_frota.
      const solicitacao = await trx<SolicitacaoRoteiroRow>('solicitacoes_viagem')
        .where({ id: solicitacaoId })
        .whereNull('excluida_em')
        .forUpdate()
        .first();
      if (!solicitacao) {
        throw new AppError('Solicitação de viagem não encontrada', 404);
      }

      const viagem = await trx<ViagemRoteiroRow>('viagens_frota')
        .where({ solicitacao_id: solicitacaoId })
        .whereNot('status', 'CANCELADA')
        .orderBy('id', 'desc')
        .forUpdate()
        .first();

      const { versao, paradas } = await persistirRevisaoRoteiroAdministrativoNaTransacao(
        trx,
        solicitacao,
        revisao,
        autor,
        estimativa,
        viagem,
      );

      const atualizada = await trx<SolicitacaoRoteiroRow>('solicitacoes_viagem')
        .where({ id: solicitacaoId })
        .first();
      return {
        ...formatarRoteiroDto(atualizada!, paradas, viagem),
        versaoPublicada: versao,
      };
    });
  },
};
