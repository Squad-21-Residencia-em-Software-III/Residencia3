import type { Knex } from 'knex';
import type { z } from 'zod';
import { db } from '../config/database';
import { env } from '../config/env';
import {
  autorizarOperacaoSvo,
  carregarAutorizacaoTravada,
  concessaoDaOperacao,
  vinculacaoUnidadeSvo,
} from './autorizacaoService';
import { ORDENS_SVO_COM_RESERVA } from '../constants/statusOrdemSvo';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import type { Usuario } from '../models/usuarioModel';
import { travarAgendaSvo } from './agendaSvoService';
import { exigirContaMotoristaElegivel } from './transicaoPerfilUsuario';
import { validarLotacaoCabineSvo } from './designacoesSvoService';
import { odometroMinimoSvo, ordemReferenciaFinalizacaoSvo, STATUS_DA_FASE } from './evidenciaOdometroTransicao';
import { criarMapasService } from './mapasService';
import { AppError } from '../errors/AppError';
import {
  atualizacaoRoteiroSvoSchema,
  roteiroAgendamentoSvoSchema,
  pedidoCorrecaoSvoSchema,
  decisaoCorrecaoSvoSchema,
  roteiroSvoSchema,
  type AtualizacaoRoteiroSvoInput,
  type EtapaSvoInput,
  type RoteiroSvoInput,
} from '../validators/roteiroSvoSchemas';

export interface EtapaSvoVigente extends EtapaSvoInput {
  id: number;
  realizadaEm: Date | string | null;
}

export function validarRoteiroSvo(entrada: unknown): RoteiroSvoInput {
  return roteiroSvoSchema.parse(entrada);
}

export function validarAtualizacaoRoteiroSvo(
  entrada: unknown,
  vigente: { versao: number; etapas: readonly EtapaSvoVigente[] }
): AtualizacaoRoteiroSvoInput {
  const atualizacao = atualizacaoRoteiroSvoSchema.parse(entrada);

  if (atualizacao.versao !== vigente.versao) {
    throw new AppError(
      'A versão do roteiro SVO foi alterada por outro operador.',
      409,
      'ROTEIRO_SVO_DESATUALIZADO'
    );
  }

  for (const [indice, etapa] of vigente.etapas.entries()) {
    if (!etapa.realizadaEm) continue;
    const proposta = atualizacao.roteiro.etapas[indice];
    if (
      proposta?.id !== etapa.id ||
      proposta.ordemId !== etapa.ordemId ||
      proposta.tipo !== etapa.tipo ||
      proposta.endereco !== etapa.endereco ||
      (proposta.coordenadas?.latitude ?? null) !== (etapa.coordenadas?.latitude ?? null) ||
      (proposta.coordenadas?.longitude ?? null) !== (etapa.coordenadas?.longitude ?? null)
    ) {
      throw new AppError(
        'Etapa SVO já realizada deve permanecer na posição e local registrados.',
        409,
        'ETAPA_SVO_REALIZADA'
      );
    }
  }

  return atualizacao;
}

/**
 * Integrante SVO visualiza estritamente os locais das ordens em que esta designado (SCRUM-283 / SCRUM-284).
 */
export function filtrarRoteiroParaIntegrante(
  roteiro: RoteiroSvoInput,
  ordensDesignadasIds: ReadonlySet<number>
): { etapas: EtapaSvoInput[] } {
  return {
    etapas: roteiro.etapas.filter((etapa) => ordensDesignadasIds.has(etapa.ordemId)),
  };
}

const ROTEIROS = 'deslocamentos_svo_roteiros';
const ETAPAS = 'deslocamentos_svo_roteiro_etapas';
const VERSOES = 'deslocamentos_svo_roteiro_versoes';
const CORRECOES = 'deslocamentos_svo_solicitacoes_correcao';
const VINCULOS = 'deslocamentos_svo_ordens';
const mapas = criarMapasService(env.mapas);

type AutorRoteiro = { id: number; perfil?: Usuario['perfil'] };
interface DeslocamentoRoteiro {
  id: number;
  veiculo_id: number;
  motorista_id: number;
  status: 'PLANEJADO' | 'EM_CURSO' | 'CONCLUIDO' | 'CANCELADO';
  versao_roteiro_saida: number | null;
  km_inicial: number | null;
}
interface EtapaPersistida {
  id: number;
  deslocamento_id: number;
  ordem_id: number;
  tipo: EtapaSvoInput['tipo'];
  sequencia: number;
  endereco: string;
  latitude: number | null;
  longitude: number | null;
  realizada_em: Date | null;
  realizada_por: number | null;
}

const chaveEtapa = (tipo: string, ordemId: number) => tipo.toLowerCase() + '-' + ordemId;
const ponto = (endereco: string, latitude: number | null, longitude: number | null) => ({
  endereco, coordenadas: latitude === null || longitude === null ? null : { latitude, longitude },
});
const dto = (etapa: EtapaPersistida) => ({
  id: etapa.id,
  ordemId: etapa.ordem_id,
  tipo: etapa.tipo,
  chave: chaveEtapa(etapa.tipo, etapa.ordem_id),
  ...ponto(etapa.endereco, etapa.latitude, etapa.longitude),
  realizadaEm: etapa.realizada_em,
});

async function exigirGestor(conn: Knex, autor: AutorRoteiro, codigo: string) {
  await autorizarOperacaoSvo(conn, autor.id, codigo, 'Somente a gestão autorizada pode editar o roteiro SVO');
}

async function ehMotoristaDoDeslocamento(trx: Knex, deslocamento: DeslocamentoRoteiro, usuarioId: number): Promise<boolean> {
  return Boolean(await trx('motoristas')
    .where({ id: deslocamento.motorista_id, usuario_id: usuarioId, tipo_motorista: 'SVO' }).first('id'));
}

async function exigirMotorista(trx: Knex, deslocamento: DeslocamentoRoteiro, autor: AutorRoteiro, codigo: string) {
  const ator = await carregarAutorizacaoTravada(autor.id, trx as Knex.Transaction);
  if (!concessaoDaOperacao(ator, codigo, 'SVO') || !await ehMotoristaDoDeslocamento(trx, deslocamento, autor.id)) {
    throw new AppError('Roteiro não vinculado ao motorista autenticado', 403);
  }
}

async function carregarDeslocamento(trx: Knex.Transaction, id: number, escrita = false): Promise<DeslocamentoRoteiro> {
  const consulta = trx<DeslocamentoRoteiro>('deslocamentos_svo').where({ id });
  const deslocamento = await (escrita ? consulta.forUpdate() : consulta.forShare()).first(
    'id', 'veiculo_id', 'motorista_id', 'status', 'versao_roteiro_saida', 'km_inicial',
  );
  if (!deslocamento) throw new AppError('Deslocamento SVO não encontrado', 404);
  return deslocamento;
}

async function auditar(trx: Knex.Transaction, autorId: number, acao: string) {
  await auditoriaModel.registrar({ usuario_id: autorId, modulo: MODULOS_AUDITORIA.VIAGENS, acao }, trx);
}

export interface EstimativaRoteiroSvo {
  metodo_calculo_distancia: string;
  distancia_estimada_metros: number | null;
  geometria_roteiro: string | null;
  duracao_estimada_segundos: number | null;
}

export async function estimarRoteiroSvo(roteiro: RoteiroSvoInput): Promise<EstimativaRoteiroSvo> {
  const pontos = [roteiro.origem, ...roteiro.etapas, roteiro.destinoFinal].map((p) => p.coordenadas ?? null);
  const indisponivel: EstimativaRoteiroSvo = {
    metodo_calculo_distancia: 'INDISPONIVEL',
    distancia_estimada_metros: null,
    geometria_roteiro: null,
    duracao_estimada_segundos: null,
  };
  if (pontos.some((coordenadas) => !coordenadas)) return indisponivel;
  try {
    const rota = await mapas.rota({ operacao: 'SVO', pontos, retornarOrigem: roteiro.retornarOrigem ?? false }, {
      sinal: new AbortController().signal, prazoMs: Math.min(env.mapas.orcamentoMs, 3500),
    });
    return {
      metodo_calculo_distancia: rota.metodo,
      distancia_estimada_metros: rota.distanciaMetros,
      geometria_roteiro: rota.geometria,
      duracao_estimada_segundos: rota.metodo === 'OSRM' ? rota.duracaoSegundos ?? null : null,
    };
  } catch (erro) {
    if (erro instanceof AppError && [422, 503, 504].includes(erro.statusCode)) return indisponivel;
    throw erro;
  }
}

async function carregarOrdens(trx: Knex.Transaction, deslocamento: DeslocamentoRoteiro) {
  return trx('ordens_svo as o')
    .join(VINCULOS + ' as v', 'v.ordem_svo_id', 'o.id')
    .where('v.deslocamento_svo_id', deslocamento.id)
    .orderBy('o.id').forUpdate('o')
    .select('o.id', 'o.status', 'o.veiculo_id', 'o.motorista_id', 'o.inicio_previsto', 'o.fim_previsto', 'o.capacidade_utilizada');
}

async function validarRecursos(trx: Knex.Transaction, deslocamento: DeslocamentoRoteiro, roteiro: RoteiroSvoInput) {
  const ordens = await carregarOrdens(trx, deslocamento);
  const porId = new Map(ordens.map((o) => [o.id, o]));
  if (roteiro.etapas.length !== ordens.length * 2 || roteiro.etapas.some((etapa) => !porId.has(etapa.ordemId))) {
    throw new AppError('O roteiro deve incluir exatamente as ordens vinculadas ao deslocamento', 409);
  }
  if (ordens.some((o) => o.veiculo_id !== deslocamento.veiculo_id || o.motorista_id !== deslocamento.motorista_id
    || !o.inicio_previsto || !o.fim_previsto || new Date(o.fim_previsto) <= new Date(o.inicio_previsto))) {
    throw new AppError('Ordens do roteiro precisam dos mesmos recursos e de reservas válidas', 409);
  }
  const veiculo = await trx('veiculos').where({ id: deslocamento.veiculo_id })
    .forUpdate().first('capacidade_maxima', 'lotacao_cabine', 'tipo_frota', 'status');
  const motorista = await trx('motoristas').where({ id: deslocamento.motorista_id })
    .forUpdate().first('tipo_motorista', 'status', 'usuario_id');
  if (veiculo?.tipo_frota !== 'SVO' || ['MANUTENCAO', 'INATIVO'].includes(veiculo.status)
    || motorista?.tipo_motorista !== 'SVO' || ['AFASTADO', 'INATIVO'].includes(motorista.status)) {
    throw new AppError('Recursos indisponíveis para o roteiro SVO', 409);
  }
  await exigirContaMotoristaElegivel(trx, motorista);

  let ocupacao = 0;
  for (const etapa of roteiro.etapas) {
    const ordem = porId.get(etapa.ordemId)!;
    if (ordem.status === 'CANCELADA') continue;
    ocupacao += Number(ordem.capacidade_utilizada) * (etapa.tipo === 'COLETA' ? 1 : -1);
    if (ocupacao > veiculo.capacidade_maxima) throw new AppError('Capacidade insuficiente na sequência proposta', 409);
  }
  const idsComReserva = ordens.filter((o) => ORDENS_SVO_COM_RESERVA.includes(o.status)).map((o) => o.id);
  const integrantes = await trx('ordens_svo_integrantes').whereIn('ordem_id', idsComReserva)
    .whereNull('revogado_em').distinct('usuario_id');
  if (integrantes.length) validarLotacaoCabineSvo(veiculo.lotacao_cabine, integrantes.length);
}

async function publicar(
  trx: Knex.Transaction, deslocamento: DeslocamentoRoteiro,
  entrada: AtualizacaoRoteiroSvoInput, autorId: number,
  estimativaCalculada?: EstimativaRoteiroSvo,
) {
  if (!['PLANEJADO', 'EM_CURSO'].includes(deslocamento.status)) {
    throw new AppError('O deslocamento já foi encerrado', 409);
  }

  const anterior = await trx(ROTEIROS).where({ deslocamento_id: deslocamento.id }).forUpdate().first();
  const existentes = await trx<EtapaPersistida>(ETAPAS)
    .where({ deslocamento_id: deslocamento.id }).orderBy('sequencia').forUpdate();
  const atual = anterior?.versao ?? 0;
  const { roteiro, justificativa } = validarAtualizacaoRoteiroSvo(entrada, { versao: atual, etapas: existentes.map(dto) });
  if (deslocamento.status === 'EM_CURSO' && !anterior) {
    throw new AppError('Planeje o roteiro antes da saída física', 409);
  }
  if (deslocamento.status === 'EM_CURSO' && anterior
    && (origemAlterada(anterior, roteiro.origem))) {
    throw new AppError('Preserve a origem da saída física já registrada', 409);
  }
  await validarRecursos(trx, deslocamento, roteiro);

  const versao = atual + 1;
  const dados = {
    versao, atualizado_por: autorId, atualizado_em: trx.fn.now(),
    origem_endereco: roteiro.origem.endereco,
    origem_lat: roteiro.origem.coordenadas?.latitude ?? null,
    origem_lng: roteiro.origem.coordenadas?.longitude ?? null,
    destino_final_endereco: roteiro.destinoFinal.endereco,
    destino_final_lat: roteiro.destinoFinal.coordenadas?.latitude ?? null,
    destino_final_lng: roteiro.destinoFinal.coordenadas?.longitude ?? null,
    retornar_origem: roteiro.retornarOrigem ?? false,
    ...(estimativaCalculada ?? await estimarRoteiroSvo(roteiro)),
  };
  const filtro = { deslocamento_id: deslocamento.id };
  if (anterior) await trx(ROTEIROS).where(filtro).update(dados);
  else await trx(ROTEIROS).insert({ ...filtro, ...dados });

  await trx.raw('SET CONSTRAINTS uq_deslocamentos_svo_etapas_seq DEFERRED');
  const atuais = new Map(existentes.map((p) => [chaveEtapa(p.tipo, p.ordem_id), p]));
  for (const [indice, etapa] of roteiro.etapas.entries()) {
    const existente = atuais.get(chaveEtapa(etapa.tipo, etapa.ordemId));
    if (etapa.id !== undefined && etapa.id !== existente?.id) {
      throw new AppError('Identificador de etapa incompatível com a ordem e o deslocamento', 400);
    }
    if (existente?.realizada_em) continue;
    const local = {
      sequencia: indice + 1, endereco: etapa.endereco,
      latitude: etapa.coordenadas?.latitude ?? null, longitude: etapa.coordenadas?.longitude ?? null,
    };
    if (existente) await trx(ETAPAS).where({ id: existente.id }).update(local);
    else await trx(ETAPAS).insert({ ...filtro, ...local, ordem_id: etapa.ordemId, tipo: etapa.tipo });
  }
  const etapas = await trx<EtapaPersistida>(ETAPAS).where(filtro).orderBy('sequencia').select();
  const resposta = {
    deslocamentoId: deslocamento.id, origemDados: 'PLANEJAMENTO' as const,
    versao, versaoOriginal: 1, versaoSaida: deslocamento.versao_roteiro_saida,
    roteiro: {
      origem: roteiro.origem, etapas: etapas.map(dto), destinoFinal: roteiro.destinoFinal,
      retornarOrigem: dados.retornar_origem,
    },
    distanciaMetros: dados.distancia_estimada_metros,
    metodo: dados.metodo_calculo_distancia,
    geometria: dados.geometria_roteiro,
    duracaoEstimadaSegundos: dados.duracao_estimada_segundos,
  };
  await trx(VERSOES).insert({
    ...filtro, versao, autor_id: autorId, justificativa,
    snapshot: {
      ...resposta, statusFisico: deslocamento.status,
      roteiro: { ...resposta.roteiro, etapas: etapas.map((p) => ({
        ...dto(p), sequencia: p.sequencia, realizadaPor: p.realizada_por,
      })) },
    },
  });
  await auditar(trx, autorId, 'PUBLICOU_ROTEIRO_SVO deslocamento=' + deslocamento.id + ' versao=' + versao);
  return resposta;
}

function origemAlterada(anterior: { origem_endereco: string; origem_lat: number | null; origem_lng: number | null }, origem: RoteiroSvoInput['origem']) {
  return anterior.origem_endereco !== origem.endereco
    || anterior.origem_lat !== (origem.coordenadas?.latitude ?? null)
    || anterior.origem_lng !== (origem.coordenadas?.longitude ?? null);
}

export async function contextoAgendaRoteiroSvo(
  trx: Knex.Transaction, id: number, veiculoId: number, motoristaId: number,
  periodo?: { inicio: Date; fim: Date }, ordemAtualId?: number,
): Promise<number[]> {
  const deslocamento = await carregarDeslocamento(trx, id, true);
  if (deslocamento.veiculo_id !== veiculoId || deslocamento.motorista_id !== motoristaId
    || !['PLANEJADO', 'EM_CURSO'].includes(deslocamento.status)) {
    throw new AppError('O deslocamento selecionado não usa os recursos informados ou foi encerrado', 409);
  }
  if (deslocamento.status === 'EM_CURSO' && periodo) {
    const resumo = await trx(VINCULOS + ' as v')
      .join('ordens_svo as o', 'o.id', 'v.ordem_svo_id')
      .where('v.deslocamento_svo_id', id)
      .modify((q) => { if (ordemAtualId !== undefined) q.whereNot('o.id', ordemAtualId); })
      .first(trx.raw(
        "COALESCE(MAX(o.fim_previsto) FILTER (WHERE o.status <> 'CANCELADA'), MAX(o.fim_previsto)) AS fim_previsto"
      ));
    const fimEmCurso = resumo?.fim_previsto ? new Date(resumo.fim_previsto) : null;
    if (!fimEmCurso || !Number.isFinite(fimEmCurso.getTime()) || fimEmCurso.getTime() <= Date.now()) {
      throw new AppError('Não é possível vincular novas ordens a um deslocamento em curso cujo período previsto já expirou', 409);
    }
    if (periodo.inicio.getTime() >= fimEmCurso.getTime() || periodo.fim.getTime() > fimEmCurso.getTime()) {
      throw new AppError('A ordem precisa caber no período em execução do deslocamento SVO', 409);
    }
  }
  return trx(VINCULOS).where({ deslocamento_svo_id: id }).pluck('ordem_svo_id');
}

export async function salvarRoteiroNoAgendamentoSvo(
  trx: Knex.Transaction, ordemId: number, veiculoId: number, motoristaId: number,
  { deslocamentoId, ...entrada }: z.infer<typeof roteiroAgendamentoSvoSchema>,
  autorId: number,
  estimativaCalculada?: EstimativaRoteiroSvo,
) {
  if (deslocamentoId === undefined) {
    if (entrada.versao !== 0) throw new AppError('A primeira versão esperada é 0', 409);
    const [novo] = await trx('deslocamentos_svo').insert({
      status: 'PLANEJADO', veiculo_id: veiculoId, motorista_id: motoristaId,
      km_inicial: null, data_hora_saida: null, iniciado_por: null,
    }).returning('id');
    deslocamentoId = novo.id as number;
  }
  const deslocamento = await carregarDeslocamento(trx, deslocamentoId, true);
  const vinculo = await trx(VINCULOS).where({ ordem_svo_id: ordemId }).first('deslocamento_svo_id');
  if (vinculo && vinculo.deslocamento_svo_id !== deslocamentoId) {
    throw new AppError('Ordem já pertence a outro deslocamento', 409);
  }
  if (!vinculo) await trx(VINCULOS).insert({
    deslocamento_svo_id: deslocamentoId, ordem_svo_id: ordemId, vinculado_por: autorId,
  });
  return publicar(trx, deslocamento, entrada, autorId, estimativaCalculada);
}

export async function registrarEtapaRoteiroSvo(
  trx: Knex.Transaction, deslocamentoId: number, ordemId: number,
  tipo: EtapaSvoInput['tipo'], autorId: number,
): Promise<void> {
  const proxima = await trx<EtapaPersistida>(ETAPAS + ' as e')
    .join('ordens_svo as o', 'o.id', 'e.ordem_id')
    .where('e.deslocamento_id', deslocamentoId)
    .whereNull('e.realizada_em').whereNot('o.status', 'CANCELADA')
    .orderBy('e.sequencia').forUpdate('e').first('e.id', 'e.ordem_id', 'e.tipo');
  if (!proxima || proxima.ordem_id !== ordemId || proxima.tipo !== tipo) {
    throw new AppError('A etapa deve seguir a sequência autorizada do roteiro', 409);
  }
  await trx(ETAPAS).where({ id: proxima.id }).update({ realizada_em: trx.fn.now(), realizada_por: autorId });
}

export const roteiroSvoService = {
  async consultarSede(autor: AutorRoteiro) {
    await exigirGestor(db, autor, 'coletas_svo.consultar_sede');
    const sede = await db('unidades as u').where('u.nome', 'SVO').first(
      db.raw("to_jsonb(u)->>'endereco' as endereco"),
      db.raw("(to_jsonb(u)->>'latitude')::double precision as latitude"),
      db.raw("(to_jsonb(u)->>'longitude')::double precision as longitude"),
    );
    return sede?.endereco ? ponto(sede.endereco, sede.latitude, sede.longitude) : null;
  },

  async consultar(id: number, autor: AutorRoteiro, porOrdem = false) {
    return db.transaction(async (trx) => {
      const ordemConsultada = porOrdem ? id : undefined;
      if (porOrdem) {
        const vinculo = await trx(VINCULOS).where({ ordem_svo_id: id }).first('deslocamento_svo_id');
        if (!vinculo) throw new AppError('Roteiro SVO não encontrado', 404);
        id = vinculo.deslocamento_svo_id;
      }
      const deslocamento = await carregarDeslocamento(trx, id);
      const ator = await carregarAutorizacaoTravada(autor.id, trx);
      const concessao = concessaoDaOperacao(ator, 'coletas_svo.consultar_roteiro', 'SVO');
      if (!concessao) {
        throw new AppError('Você não tem permissão para consultar este roteiro SVO', 403);
      }
      const ehGestorRoteiro = concessao.alcance === 'OPERACAO'
        || (concessao.alcance === 'UNIDADES' && await vinculacaoUnidadeSvo(ator, trx, true));
      const ehMotoristaRoteiro = !ehGestorRoteiro && await ehMotoristaDoDeslocamento(trx, deslocamento, autor.id);

      if (!ehGestorRoteiro && !ehMotoristaRoteiro) {
        if (concessao.alcance === 'UNIDADES') {
          throw new AppError('Você não está associado à unidade SVO', 403);
        }
        // Integrante designado vê estritamente as etapas das ordens em que possui designação ativa.
        const designada = trx('ordens_svo_integrantes as i')
          .whereRaw('i.ordem_id = e.ordem_id').where('i.usuario_id', autor.id).whereNull('i.revogado_em');
        const etapas = await trx<EtapaPersistida>(ETAPAS + ' as e')
          .join('ordens_svo as o', 'o.id', 'e.ordem_id')
          .where('e.deslocamento_id', id)
          .whereIn('o.status', ORDENS_SVO_COM_RESERVA)
          .whereExists(designada)
          .modify((q) => { if (ordemConsultada !== undefined) q.where('e.ordem_id', ordemConsultada); })
          .orderBy('e.sequencia').select<EtapaPersistida[]>('e.*');
        if (etapas.length) {
          return { etapas: etapas.map(({ ordem_id, tipo, endereco, latitude, longitude }) => ({
            ordemId: ordem_id, tipo, ...ponto(endereco, latitude, longitude),
          })) };
        }
        const ehIntegranteSvo = ator.perfilLegado === 'INTEGRANTE_SVO'
          || Boolean(await trx('equipes_svo_integrantes').where({ usuario_id: autor.id }).first('id'))
          || Boolean(await trx('ordens_svo_integrantes').where({ usuario_id: autor.id }).first('id'));
        if (ehIntegranteSvo) {
          throw new AppError('Roteiro SVO não disponível para esta designação', 404);
        }
        throw new AppError('Roteiro não vinculado ao motorista autenticado', 403);
      }
      const rota = await trx(ROTEIROS).where({ deslocamento_id: id }).first();
      if (!rota) throw new AppError('Roteiro SVO não encontrado', 404);
      const etapas = await trx<EtapaPersistida>(ETAPAS).where({ deslocamento_id: id }).orderBy('sequencia').select();
      let encerramento: { ordemReferenciaId: number; kmInicial: number; kmMinimo: number } | null = null;
      if (ehMotoristaRoteiro && deslocamento.status === 'EM_CURSO' && deslocamento.km_inicial !== null) {
        const referencia = await ordemReferenciaFinalizacaoSvo(trx, id);
        if (!referencia.pendente && referencia.referenciaId !== undefined) {
          encerramento = {
            ordemReferenciaId: referencia.referenciaId,
            kmInicial: deslocamento.km_inicial,
            kmMinimo: await odometroMinimoSvo(trx, { id, km_inicial: deslocamento.km_inicial }),
          };
        }
      }
      return {
        encerramento,
        deslocamentoId: id, status: deslocamento.status, versao: rota.versao, versaoSaida: deslocamento.versao_roteiro_saida,
        roteiro: {
          origem: ponto(rota.origem_endereco, rota.origem_lat, rota.origem_lng),
          destinoFinal: ponto(rota.destino_final_endereco, rota.destino_final_lat, rota.destino_final_lng),
          retornarOrigem: rota.retornar_origem, etapas: etapas.map(dto),
        },
        distanciaMetros: rota.distancia_estimada_metros, metodo: rota.metodo_calculo_distancia, geometria: rota.geometria_roteiro,
        duracaoEstimadaSegundos: rota.duracao_estimada_segundos ?? null,
        origemDados: 'PLANEJAMENTO',
        estadoLocal: rota.local_descartado_em ? 'DESCARTADO_RETENCAO'
          : etapas.some((etapa) => etapa.endereco === 'Local descartado conforme retenção') ? 'DESCARTADO_PARCIAL' : 'DISPONIVEL',
      };
    });
  },

  async salvar(id: number, entrada: AtualizacaoRoteiroSvoInput, autor: AutorRoteiro) {
    await exigirGestor(db, autor, 'coletas_svo.publicar_roteiro');
    const validada = atualizacaoRoteiroSvoSchema.parse(entrada);
    const estimativaCalculada = await estimarRoteiroSvo(validada.roteiro);
    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);
      await exigirGestor(trx, autor, 'coletas_svo.publicar_roteiro');
      return publicar(trx, await carregarDeslocamento(trx, id, true), validada, autor.id, estimativaCalculada);
    });
  },

  async historico(id: number, autor: AutorRoteiro) {
    await exigirGestor(db, autor, 'coletas_svo.consultar_versoes');
    return db(VERSOES).where({ deslocamento_id: id }).orderBy('versao', 'desc')
      .select('versao', 'autor_id', 'justificativa', 'criado_em')
      .select(db.raw("snapshot || jsonb_build_object('origemDados', 'PLANEJAMENTO') AS snapshot"));
  },

  async listarCorrecoes(id: number, autor: AutorRoteiro) {
    return db.transaction(async (trx) => {
      const deslocamento = await carregarDeslocamento(trx, id);
      const consulta = trx(CORRECOES).where({ deslocamento_id: id });
      const ator = await carregarAutorizacaoTravada(autor.id, trx);
      const concessao = concessaoDaOperacao(ator, 'coletas_svo.consultar_correcoes', 'SVO');
      if (!concessao) throw new AppError('Você não tem permissão para consultar correções do roteiro SVO', 403);
      if (concessao.alcance === 'VINCULADO') {
        await exigirMotorista(trx, deslocamento, autor, 'coletas_svo.consultar_correcoes');
        consulta.where({ solicitante_id: autor.id });
      } else {
        await exigirGestor(trx, autor, 'coletas_svo.consultar_correcoes');
      }
      return consulta.orderBy('id', 'desc').select();
    });
  },

  async solicitarCorrecao(id: number, dados: z.infer<typeof pedidoCorrecaoSvoSchema>, autor: AutorRoteiro) {
    return db.transaction(async (trx) => {
      const deslocamento = await carregarDeslocamento(trx, id, true);
      await exigirMotorista(trx, deslocamento, autor, 'coletas_svo.solicitar_correcao');
      if (!['PLANEJADO', 'EM_CURSO'].includes(deslocamento.status)) throw new AppError('Deslocamento encerrado', 409);
      const atual = await trx(ROTEIROS).where({ deslocamento_id: id }).first('versao');
      if (atual?.versao !== dados.versao) throw new AppError('Versão do roteiro SVO desatualizada', 409);
      if (dados.evidenciaId && !await trx('evidencias_odometro')
        .where({ id: dados.evidenciaId, deslocamento_svo_id: id, motorista_usuario_id: autor.id })
        .where('tipo_operacao', 'SVO').whereIn('status', STATUS_DA_FASE).first('id')) {
        throw new AppError('Evidência não pertence ao deslocamento e motorista', 400);
      }
      const [pedido] = await trx(CORRECOES).insert({
        deslocamento_id: id, solicitante_id: autor.id, versao_solicitada: dados.versao,
        motivo: dados.motivo, evidencia_id: dados.evidenciaId ?? null,
      }).returning('*');
      await auditar(trx, autor.id, 'SOLICITOU_CORRECAO_SVO deslocamento=' + id + ' pedido=' + pedido.id);
      return pedido;
    });
  },

  async decidirCorrecao(id: number, pedidoId: number, dados: z.infer<typeof decisaoCorrecaoSvoSchema>, autor: AutorRoteiro) {
    await exigirGestor(db, autor, 'coletas_svo.decidir_correcao');
    const estimativaCalculada = dados.status === 'ATENDIDA'
      ? await estimarRoteiroSvo(dados.revisao.roteiro)
      : undefined;
    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);
      await exigirGestor(trx, autor, 'coletas_svo.decidir_correcao');
      const deslocamento = await carregarDeslocamento(trx, id, true);
      const consulta = trx(CORRECOES).where({ deslocamento_id: id, id: pedidoId });
      const pedido = await consulta.clone().forUpdate().first('status');
      if (!pedido) throw new AppError('Pedido de correção não encontrado', 404);
      if (pedido.status !== 'PENDENTE') throw new AppError('Pedido já decidido', 409);
      const publicada = dados.status === 'ATENDIDA'
        ? await publicar(trx, deslocamento, dados.revisao, autor.id, estimativaCalculada)
        : null;
      const [decidido] = await consulta.update({
        status: dados.status, decidido_por: autor.id, decidido_em: trx.fn.now(),
        versao_atendida: publicada?.versao ?? null,
        justificativa_decisao: dados.status === 'ATENDIDA' ? dados.revisao.justificativa : dados.justificativa,
      }).returning('*');
      await auditar(trx, autor.id, 'DECIDIU_CORRECAO_SVO deslocamento=' + id + ' pedido=' + pedidoId + ' status=' + dados.status);
      return decidido;
    });
  },
};
