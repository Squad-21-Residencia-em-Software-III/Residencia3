import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import { db } from '../config/database';
import { env } from '../config/env';
import {
  carregarAutorizacaoTravada,
  concessaoDaOperacao,
} from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import type { ParadaRoteiroAdministrativo } from '../models/roteiroAdministrativoModel';
import {
  decisaoManualParadaSchema,
  validarDecisaoManualParada,
  type DecisaoManualParadaInput,
} from './decisaoManualParada';
import {
  gestorCompetenteGps,
  revalidarSessaoOperacionalGps,
  type AutorMarcoGps,
  type SessaoOperacionalValidada,
} from './marcoGpsOperacional';
import {
  avaliarPermanenciaParada,
  distanciaMetros,
  type AmostraPermanencia,
} from './permanenciaParada';
import { registrarCheckpointParadaAdministrativa } from './viagemService';
import { coordenadasSchema } from '../validators/mapasSchemas';

const PEDIDOS = 'pedidos_confirmacao_parada_adm';
const LIMITE_AMOSTRAS_PERMANENCIA = 1_000;
const JANELA_MINIMA_LEITURA_MS = 5 * 60_000;

interface ViagemAdmRow {
  id: number;
  solicitacao_id: number;
  motorista_id: number;
  status: string;
  versao_roteiro_inicio: number | null;
}

interface PedidoConfirmacaoRow {
  id: number;
  viagem_frota_id: number;
  solicitacao_id: number;
  parada_id: number;
  versao_roteiro: number;
  motorista_id: number;
  solicitado_por: number;
  apresentado_por: number | null;
  sessao_apresentacao: string | null;
  sessao_apresentacao_versao: number | null;
  sessao_apresentacao_expira_em: Date | null;
  apresentado_em: Date | null;
  registrado_em: Date;
  respondido_em: Date | null;
  origem_decisao: 'MANUAL' | 'AUTOMATICA' | null;
  chave_idempotencia: string | null;
  hash_decisao: Buffer | null;
  invalidado_em: Date | null;
  motivo_invalidacao: string | null;
}

/**
 * O corpo de avaliar-permanencia não aceita nenhum limiar operacional do cliente (C03).
 * Todos os parâmetros vêm exclusivamente da configuração validada no servidor.
 */
export const avaliarPermanenciaParadaBodySchema = z.strictObject({});
export const solicitarConfirmacaoParadaBodySchema = z.strictObject({ versaoRoteiro: z.number().int().positive().max(2_147_483_647).optional() });

function normalizarEvidenciaParaHash(evidencia: Extract<DecisaoManualParadaInput, { decisao: 'REALIZADA' }>['evidencia']) {
  if (evidencia.origem === 'GPS') {
    return {
      origem: 'GPS',
      gps: {
        latitude: evidencia.gps.latitude,
        longitude: evidencia.gps.longitude,
        precisaoMetros: evidencia.gps.precisaoMetros,
        capturadoEm: new Date(evidencia.gps.capturadoEm).toISOString(),
      },
    };
  }
  return evidencia;
}

function hashDecisaoParada(decisao: DecisaoManualParadaInput): Buffer {
  const canonico = decisao.decisao === 'REALIZADA'
    ? [decisao.paradaId, decisao.versaoRoteiro, decisao.decisao, normalizarEvidenciaParaHash(decisao.evidencia)]
    : [decisao.paradaId, decisao.versaoRoteiro, decisao.decisao, decisao.motivo];
  return createHash('sha256').update(JSON.stringify(canonico)).digest();
}

function chaveIdempotenciaAutomatica(
  viagemId: number,
  paradaId: number,
  versaoRoteiro: number,
  pedidoId: number,
): string {
  const bytes = createHash('sha256')
    .update(`scrum-285:auto:${viagemId}:${paradaId}:${versaoRoteiro}:${pedidoId}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function carregarContextoParada(trx: Knex.Transaction, viagemId: number, paradaId: number) {
  // Ordem canônica alinhada à SCRUM-280/281/288: solicitacoes_viagem -> viagens_frota -> solicitacoes_viagem_paradas.
  const viagemBasica = await trx('viagens_frota')
    .where({ id: viagemId })
    .first<{ solicitacao_id: number }>('solicitacao_id');
  if (!viagemBasica) throw new AppError('Viagem administrativa não encontrada.', 404);

  const solicitacao = await trx('solicitacoes_viagem')
    .where({ id: viagemBasica.solicitacao_id })
    .forUpdate()
    .first<{ id: number; versao_roteiro: number | null }>('id', 'versao_roteiro');
  if (!solicitacao) throw new AppError('Solicitação da viagem não encontrada.', 404);

  const viagem = await trx<ViagemAdmRow>('viagens_frota')
    .where({ id: viagemId })
    .forUpdate()
    .first();
  if (!viagem) throw new AppError('Viagem administrativa não encontrada.', 404);

  const paradas = await trx<ParadaRoteiroAdministrativo>('solicitacoes_viagem_paradas')
    .where({ solicitacao_id: solicitacao.id })
    .whereNotNull('ordem')
    .orderBy('ordem', 'asc')
    .forUpdate();

  const parada = paradas.find((item) => item.id === paradaId);
  if (!parada) throw new AppError('Parada não encontrada no roteiro vigente.', 404);

  const proximaPendente = paradas.find((item) => item.estado === 'PENDENTE') ?? null;
  const motorista = await trx('motoristas')
    .where({ id: viagem.motorista_id })
    .forShare()
    .first<{ id: number; usuario_id: number | null }>('id', 'usuario_id');

  return {
    solicitacao,
    viagem,
    parada,
    proximaPendente,
    motoristaUsuarioId: motorista?.usuario_id ?? null,
  };
}

async function validarSessaoApresentacaoSobLock(
  trx: Knex.Transaction,
  pedido: PedidoConfirmacaoRow,
  ctx: Awaited<ReturnType<typeof carregarContextoParada>>,
  agoraMs: number,
  sessaoMotoristaChamador?: SessaoOperacionalValidada,
): Promise<
  | { valida: true; sessao: SessaoOperacionalValidada }
  | { valida: false; motivo: 'PEDIDO_DESATUALIZADO' | 'PEDIDO_NAO_APRESENTADO' | 'SESSAO_APRESENTACAO_INVALIDA' }
> {
  if (
    pedido.versao_roteiro !== ctx.solicitacao.versao_roteiro ||
    pedido.motorista_id !== ctx.viagem.motorista_id
  ) {
    return { valida: false, motivo: 'PEDIDO_DESATUALIZADO' };
  }

  if (
    !pedido.apresentado_em ||
    !pedido.apresentado_por ||
    !pedido.sessao_apresentacao ||
    !pedido.sessao_apresentacao_versao ||
    !pedido.sessao_apresentacao_expira_em
  ) {
    return { valida: false, motivo: 'PEDIDO_NAO_APRESENTADO' };
  }

  if (!ctx.motoristaUsuarioId || Number(pedido.apresentado_por) !== Number(ctx.motoristaUsuarioId)) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  // Revalida conta ativa, classe ativa e versão da sessão do motorista sob lock (captura desativação e revogação).
  const contaMotorista = await trx('usuarios')
    .where({ id: ctx.motoristaUsuarioId })
    .forShare()
    .first<{ id: number; ativo: boolean; versao_sessao: number; removido_em: Date | null }>(
      'id',
      'ativo',
      'versao_sessao',
      'removido_em',
    );
  const motoristaValido = contaMotorista?.ativo && !contaMotorista.removido_em && Boolean(
    await trx('motoristas')
      .where({ id: ctx.viagem.motorista_id, usuario_id: ctx.motoristaUsuarioId, tipo_motorista: 'FROTA' })
      .forShare().first('id'),
  );
  if (
    !contaMotorista ||
    !motoristaValido ||
    Number(contaMotorista.versao_sessao) !== Number(pedido.sessao_apresentacao_versao)
  ) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  // Revalida validade absoluta da sessão de apresentação contra clock_timestamp() do servidor.
  const sessaoExpiraEmMs = new Date(pedido.sessao_apresentacao_expira_em).getTime();
  if (!Number.isFinite(sessaoExpiraEmMs) || sessaoExpiraEmMs <= agoraMs) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  // Quando o próprio motorista dispara a avaliação, a sessão ativa precisa ser exatamente a da apresentação.
  if (
    sessaoMotoristaChamador &&
    (sessaoMotoristaChamador.id !== pedido.sessao_apresentacao ||
      sessaoMotoristaChamador.versao !== Number(pedido.sessao_apresentacao_versao) ||
      sessaoMotoristaChamador.expiraEm <= agoraMs)
  ) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  // Detecta troca de sessão posterior à apresentação sem exigir token do motorista no disparo pelo gestor:
  // novo LOGIN autenticado, novo recibo GPS em outra sessão ou nova apresentação em outra sessão invalidam o SID antigo.
  const loginPosterior = await trx('auditorias')
    .where({ usuario_id: ctx.motoristaUsuarioId, modulo: MODULOS_AUDITORIA.AUTENTICACAO, acao: 'LOGIN' })
    .andWhere('data_hora', '>', pedido.apresentado_em)
    .first('id');
  if (loginPosterior) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  const reciboOutraSessao = await trx('recibos_marcos_gps')
    .where({ autor_id: ctx.motoristaUsuarioId })
    .andWhere('confirmado_em', '>=', pedido.apresentado_em)
    .andWhere('sessao', '<>', pedido.sessao_apresentacao)
    .first('chave');
  if (reciboOutraSessao) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  const pedidoOutraSessao = await trx(PEDIDOS)
    .where({ apresentado_por: ctx.motoristaUsuarioId })
    .andWhere('apresentado_em', '>', pedido.apresentado_em)
    .andWhere('sessao_apresentacao', '<>', pedido.sessao_apresentacao)
    .first('id');
  if (pedidoOutraSessao) {
    return { valida: false, motivo: 'SESSAO_APRESENTACAO_INVALIDA' };
  }

  return {
    valida: true,
    sessao: {
      id: pedido.sessao_apresentacao,
      versao: Number(pedido.sessao_apresentacao_versao),
      expiraEm: sessaoExpiraEmMs,
    },
  };
}

async function proximidadeComprovada(trx: Knex.Transaction, ctx: Awaited<ReturnType<typeof carregarContextoParada>>, agoraMs: number) {
  const parametros = env.confirmacaoAutomaticaParadas;
  if (!env.recursosOperacionais.flags.confirmacaoAutomatica || !parametros ||
      ctx.viagem.status !== 'EM_ANDAMENTO' || !ctx.solicitacao.versao_roteiro ||
      ctx.parada.estado !== 'PENDENTE' || ctx.proximaPendente?.id !== ctx.parada.id || !ctx.motoristaUsuarioId ||
      ctx.parada.latitude === null || ctx.parada.longitude === null) return false;
  const destino = { latitude: ctx.parada.latitude, longitude: ctx.parada.longitude };
  if (!coordenadasSchema.safeParse(destino).success) return false;
  const versao = await trx('solicitacoes_viagem_roteiro_versoes')
    .where({ solicitacao_id: ctx.solicitacao.id, versao: ctx.solicitacao.versao_roteiro }).first('criado_em');
  if (!versao?.criado_em) return false;
  // A última amostra, inclusive uma lacuna ou amostra de outro autor, invalida uma aproximação anterior.
  const ponto = await trx('pontos_percurso_gps as p')
    .leftJoin('lotes_percurso_gps as l', function () { this.on('l.id', '=', 'p.lote_id').andOn('l.viagem_frota_id', '=', 'p.viagem_frota_id'); })
    .where({ 'p.operacao': 'ADMINISTRATIVA', 'p.viagem_frota_id': ctx.viagem.id })
    .orderBy('p.capturado_em', 'desc').orderBy('p.id', 'desc')
    .first('p.tipo', 'p.latitude', 'p.longitude', 'p.precisao_metros', 'p.capturado_em', 'p.recebido_em', 'p.geracao', 'p.sequencia', 'l.motorista_id');
  if (!ponto || ponto.tipo !== 'PONTO' || Number(ponto.motorista_id) !== ctx.motoristaUsuarioId ||
      !ponto.geracao || !Number.isSafeInteger(Number(ponto.sequencia)) || Number(ponto.sequencia) <= 0 ||
      ponto.latitude === null || ponto.longitude === null || ponto.precisao_metros === null) return false;
  const coordenadas = { latitude: Number(ponto.latitude), longitude: Number(ponto.longitude) };
  const precisao = Number(ponto.precisao_metros);
  const capturado = new Date(ponto.capturado_em).getTime();
  const recebido = new Date(ponto.recebido_em).getTime();
  return coordenadasSchema.safeParse(coordenadas).success && Number.isFinite(precisao) && precisao >= 0 &&
    precisao <= parametros.precisaoMaximaMetros && Number.isFinite(capturado) && Number.isFinite(recebido) &&
    capturado >= new Date(versao.criado_em).getTime() - parametros.toleranciaRelogioMs &&
    capturado <= recebido + parametros.toleranciaRelogioMs && recebido <= agoraMs &&
    capturado <= agoraMs + parametros.toleranciaRelogioMs && agoraMs - capturado <= parametros.frescorMaximoMs &&
    distanciaMetros(coordenadas, destino) + precisao <= 100;
}

export const paradaAdministrativaService = {
  async consultarProximidade(viagemId: number, paradaId: number, autor: AutorMarcoGps) {
    if (!env.recursosOperacionais.flags.confirmacaoAutomatica || !env.confirmacaoAutomaticaParadas) {
      throw new AppError('Confirmação automática indisponível.', 404, 'RECURSO_DESATIVADO');
    }
    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      const sessao = await revalidarSessaoOperacionalGps(trx, autor);
      const ator = await carregarAutorizacaoTravada(autor.id, trx);
      const ehMotoristaProximidade = ctx.motoristaUsuarioId === autor.id
        && Boolean(concessaoDaOperacao(ator, 'paradas_adm.consultar_proximidade', 'ADM'))
        && Boolean(await trx('motoristas').where({ id: ctx.viagem.motorista_id, usuario_id: autor.id, tipo_motorista: 'FROTA' }).forShare().first('id'));
      if (!ehMotoristaProximidade) throw new AppError('Motorista sem vínculo com a viagem.', 403);
      if (!sessao) throw new AppError('Sessão operacional necessária.', 401);
      const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
      const agoraMs = new Date(agora).getTime();
      if (sessao.expiraEm <= agoraMs) throw new AppError('Sessão operacional expirada.', 401);
      const aberto = await trx<PedidoConfirmacaoRow>(PEDIDOS).where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .whereNull('respondido_em').whereNull('invalidado_em').forUpdate().first();
      const apresentado = Boolean(aberto && aberto.apresentado_em && (await validarSessaoApresentacaoSobLock(trx, aberto, ctx, agoraMs, sessao)).valida);
      const vigente = ctx.viagem.status === 'EM_ANDAMENTO' && ctx.parada.estado === 'PENDENTE' && ctx.proximaPendente?.id === paradaId;
      return { paradaId, versaoRoteiro: ctx.solicitacao.versao_roteiro, vigente, apresentado: vigente && apresentado,
        proximidade: vigente && await proximidadeComprovada(trx, ctx, agoraMs) };
    });
  },

  async solicitarConfirmacao(viagemId: number, paradaId: number, autor: AutorMarcoGps, versaoRoteiro?: number) {
    if (!env.recursosOperacionais.flags.multiplasParadas) {
      throw new AppError('O controle de paradas está desativado neste ambiente.', 404, 'RECURSO_DESATIVADO');
    }
    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      const sessao = await revalidarSessaoOperacionalGps(trx, autor);

      const atorSolicitacao = await carregarAutorizacaoTravada(autor.id, trx);
      const concessaoSolicitacao = concessaoDaOperacao(atorSolicitacao, 'paradas_adm.solicitar_confirmacao', 'ADM');
      const ehMotorista = Boolean(concessaoSolicitacao) && ctx.motoristaUsuarioId === autor.id
        && Boolean(await trx('motoristas').where({ id: ctx.viagem.motorista_id, usuario_id: autor.id, tipo_motorista: 'FROTA' }).forShare().first('id'));
      const ehGestor =
        Boolean(concessaoSolicitacao) && concessaoSolicitacao!.alcance !== 'VINCULADO' &&
        (await gestorCompetenteGps(trx, autor.id, { operacao: 'ADMINISTRATIVA', viagemId, etapa: 'SAIDA' }));
      if (!ehMotorista && !ehGestor) {
        throw new AppError('Usuário sem permissão para solicitar confirmação desta parada.', 403);
      }
      if (!sessao) {
        throw new AppError('Sessão operacional necessária para solicitar confirmação da parada.', 401);
      }
      const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
      const agoraMs = new Date(agora).getTime();
      if (sessao.expiraEm <= agoraMs) {
        throw new AppError('Sessão operacional expirada.', 401);
      }
      if (ctx.viagem.status !== 'EM_ANDAMENTO' || !ctx.solicitacao.versao_roteiro) {
        throw new AppError('A viagem precisa estar em andamento com roteiro publicado.', 409);
      }
      if (ctx.parada.estado !== 'PENDENTE' || ctx.proximaPendente?.id !== paradaId) {
        throw new AppError('Apenas a próxima parada pendente pode receber pedido de confirmação.', 409, 'PARADA_ESTADO_DESATUALIZADO');
      }
      if (ehMotorista && versaoRoteiro !== ctx.solicitacao.versao_roteiro) {
        throw new AppError('A versão do roteiro mudou. Consulte novamente.', 409, 'PARADA_ESTADO_DESATUALIZADO');
      }

      const dadosApresentacaoMotorista = {
        apresentado_em: trx.raw('clock_timestamp()'),
        apresentado_por: autor.id,
        sessao_apresentacao: sessao.id,
        sessao_apresentacao_versao: sessao.versao,
        sessao_apresentacao_expira_em: new Date(sessao.expiraEm),
      };

      const versaoAtual = ctx.solicitacao.versao_roteiro;
      const aberto = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .whereNull('respondido_em')
        .whereNull('invalidado_em')
        .forUpdate()
        .first();

      const apresentacaoAtualValida = Boolean(aberto && aberto.apresentado_em &&
        (await validarSessaoApresentacaoSobLock(trx, aberto, ctx, agoraMs, sessao)).valida);
      if (ehMotorista && !apresentacaoAtualValida && !(await proximidadeComprovada(trx, ctx, agoraMs))) {
        throw new AppError('Aproximação ainda não comprovada por GPS válido.', 409, 'PARADA_PROXIMIDADE_NAO_COMPROVADA');
      }

      if (aberto) {
        if (aberto.versao_roteiro === versaoAtual && aberto.motorista_id === ctx.viagem.motorista_id) {
          // Se o pedido foi aberto por gestor sem apresentação verificável, a chamada da sessão ativa
          // do motorista designado registra o marco imutável de apresentação que inicia o relógio C03.
          if (ehMotorista && aberto.apresentado_em === null) {
            const [apresentado] = await trx<PedidoConfirmacaoRow>(PEDIDOS)
              .where({ id: aberto.id })
              .update(dadosApresentacaoMotorista)
              .returning('*');
            await auditoriaModel.registrar(
              {
                usuario_id: autor.id,
                modulo: MODULOS_AUDITORIA.VIAGENS,
                acao: `APRESENTOU_CONFIRMACAO_PARADA viagem=${viagemId} parada=${paradaId} pedido=${aberto.id} versao=${versaoAtual}`,
              },
              trx,
            );
            return apresentado!;
          }

          if (aberto.apresentado_em === null) {
            return aberto;
          }

          // Mantém idempotência somente se a sessão de apresentação original continua íntegra e sem troca.
          const estadoSessao = await validarSessaoApresentacaoSobLock(
            trx,
            aberto,
            ctx,
            agoraMs,
            ehMotorista ? sessao : undefined,
          );
          if (estadoSessao.valida) {
            return aberto;
          }

          const motivoInvalidacao = ehMotorista ? 'SESSAO_APRESENTACAO_SUPERADA' : 'SESSAO_APRESENTACAO_INVALIDA';
          await trx(PEDIDOS)
            .where({ id: aberto.id })
            .update({
              invalidado_em: trx.raw('clock_timestamp()'),
              motivo_invalidacao: motivoInvalidacao,
            });
          await auditoriaModel.registrar(
            {
              usuario_id: autor.id,
              modulo: MODULOS_AUDITORIA.VIAGENS,
              acao: `INVALIDOU_CONFIRMACAO_PARADA viagem=${viagemId} parada=${paradaId} pedido=${aberto.id} motivo=${motivoInvalidacao}`,
            },
            trx,
          );
        } else {
          // Roteiro foi revisado (ex.: v1 -> v2) ou atribuição mudou: invalida explicitamente o pedido
          // anterior preservando o histórico imutável e sem reutilizar seu relógio ou recibo.
          const motivoInvalidacao =
            aberto.versao_roteiro !== versaoAtual ? 'VERSAO_ROTEIRO_SUPERADA' : 'MOTORISTA_ALTERADO';
          await trx(PEDIDOS)
            .where({ id: aberto.id })
            .update({
              invalidado_em: trx.raw('clock_timestamp()'),
              motivo_invalidacao: motivoInvalidacao,
            });
          await auditoriaModel.registrar(
            {
              usuario_id: autor.id,
              modulo: MODULOS_AUDITORIA.VIAGENS,
              acao: `INVALIDOU_CONFIRMACAO_PARADA viagem=${viagemId} parada=${paradaId} pedido=${aberto.id} versao_anterior=${aberto.versao_roteiro} versao_nova=${versaoAtual} motivo=${motivoInvalidacao}`,
            },
            trx,
          );
        }
      }

      const [criado] = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .insert({
          viagem_frota_id: viagemId,
          solicitacao_id: ctx.solicitacao.id,
          parada_id: paradaId,
          versao_roteiro: versaoAtual,
          motorista_id: ctx.viagem.motorista_id,
          solicitado_por: autor.id,
          // Somente a sessão autenticada do motorista designado comprova apresentação do aviso na interface (C03/SCRUM-286).
          ...(ehMotorista ? dadosApresentacaoMotorista : {}),
        })
        .returning('*');

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `SOLICITOU_CONFIRMACAO_PARADA viagem=${viagemId} parada=${paradaId} versao=${versaoAtual} apresentado=${ehMotorista}`,
        },
        trx,
      );

      return criado!;
    });
  },

  async decidirManual(viagemId: number, paradaId: number, entrada: unknown, autor: AutorMarcoGps) {
    if (!env.recursosOperacionais.flags.multiplasParadas) {
      throw new AppError('O controle de paradas está desativado neste ambiente.', 404, 'RECURSO_DESATIVADO');
    }
    const entradaComParada = typeof entrada === 'object' && entrada !== null
      ? { ...(entrada as object), paradaId }
      : entrada;
    const decisaoParseada = decisaoManualParadaSchema.parse(entradaComParada);
    const hashAtual = hashDecisaoParada(decisaoParseada);

    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      const sessao = await revalidarSessaoOperacionalGps(trx, autor);
      const atorDecisao = await carregarAutorizacaoTravada(autor.id, trx);
      const ehMotoristaDecisao = Boolean(concessaoDaOperacao(atorDecisao, 'paradas_adm.decidir_confirmacao', 'ADM'))
        && ctx.motoristaUsuarioId === autor.id
        && Boolean(await trx('motoristas').where({ id: ctx.viagem.motorista_id, usuario_id: autor.id, tipo_motorista: 'FROTA' }).forShare().first('id'));
      if (!ehMotoristaDecisao) {
        throw new AppError('Apenas o motorista administrativo designado pode decidir a parada.', 403, 'PARADA_MOTORISTA_INDEVIDO');
      }
      if (!sessao) {
        throw new AppError('Sessão operacional necessária para decidir a parada.', 401);
      }
      const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
      if (sessao.expiraEm <= new Date(agora).getTime()) {
        throw new AppError('Sessão operacional expirada.', 401);
      }
      if (ctx.motoristaUsuarioId !== autor.id) {
        throw new AppError('Motorista sem vínculo com a viagem.', 403, 'PARADA_MOTORISTA_INDEVIDO');
      }

      // Verifica retry idempotente pela chave na viagem, validando parada, versão, decisão, motivo e evidência integral.
      const pedidoPorChave = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, chave_idempotencia: decisaoParseada.chaveIdempotencia })
        .forUpdate()
        .first();
      if (pedidoPorChave) {
        const hashIgual =
          pedidoPorChave.hash_decisao !== null &&
          Buffer.from(pedidoPorChave.hash_decisao).equals(hashAtual);
        if (
          !pedidoPorChave.respondido_em ||
          pedidoPorChave.parada_id !== paradaId ||
          pedidoPorChave.versao_roteiro !== decisaoParseada.versaoRoteiro ||
          decisaoParseada.decisao !== ctx.parada.estado ||
          !hashIgual
        ) {
          throw new AppError(
            'Chave de idempotência já usada com decisão, versão ou evidência divergente.',
            409,
            'PARADA_REENVIO_CONFLITO',
          );
        }
        const checkpoint = await trx('checkpoints_gps')
          .where({ viagem_frota_id: viagemId, etapa: 'PARADA', parada_id: paradaId })
          .first('id', 'recebido_em');
        return {
          paradaId,
          estado: ctx.parada.estado,
          origemDecisao: pedidoPorChave.origem_decisao,
          decididoEm: ctx.parada.decidido_em,
          checkpointId: checkpoint?.id ?? null,
          ...(ctx.parada.estado === 'NAO_REALIZADA' ? { sinalOperacionalGestor: true } : {}),
        };
      }

      const decisao = validarDecisaoManualParada(entradaComParada, {
        viagemAtiva: ctx.viagem.status === 'EM_ANDAMENTO',
        motoristaId: ctx.viagem.motorista_id,
        atorId: ctx.motoristaUsuarioId === autor.id ? ctx.viagem.motorista_id : -1,
        proximaParadaId: ctx.proximaPendente?.id ?? null,
        versaoRoteiro: ctx.solicitacao.versao_roteiro ?? 0,
      });

      let checkpointId: number | null = null;
      if (decisao.decisao === 'REALIZADA') {
        await trx('solicitacoes_viagem_paradas')
          .where({ id: paradaId, solicitacao_id: ctx.solicitacao.id })
          .update({
            estado: 'REALIZADA',
            decidido_em: trx.raw('clock_timestamp()'),
            decidido_por: autor.id,
          });
        // Validação e persistência obrigatórias pelo fluxo SCRUM-288 na mesma transação.
        const recibo = await registrarCheckpointParadaAdministrativa(trx, viagemId, paradaId, autor, {
          chave: decisao.chaveIdempotencia,
          versao: decisao.versaoRoteiro,
          evidencia: decisao.evidencia,
        });
        checkpointId = recibo.checkpointId;
      } else {
        await trx('solicitacoes_viagem_paradas')
          .where({ id: paradaId, solicitacao_id: ctx.solicitacao.id })
          .update({
            estado: 'NAO_REALIZADA',
            decidido_em: trx.raw('clock_timestamp()'),
            decidido_por: autor.id,
            justificativa_decisao: decisao.motivo,
          });
      }

      const dadosApresentacaoAtual = {
        apresentado_em: trx.raw('clock_timestamp()'),
        apresentado_por: autor.id,
        sessao_apresentacao: sessao.id,
        sessao_apresentacao_versao: sessao.versao,
        sessao_apresentacao_expira_em: new Date(sessao.expiraEm),
      };

      // Revalida o vínculo de versão e sessão do pedido aberto antes de marcá-lo respondido:
      // pedido de versão/sessão anterior é explicitamente invalidado e a decisão é gravada na versão/sessão vigentes.
      const pedidoAberto = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .whereNull('respondido_em')
        .whereNull('invalidado_em')
        .forUpdate()
        .first();

      const pedidoAbertoCompativel =
        pedidoAberto &&
        pedidoAberto.versao_roteiro === decisao.versaoRoteiro &&
        pedidoAberto.motorista_id === ctx.viagem.motorista_id &&
        (pedidoAberto.apresentado_em === null ||
          (Number(pedidoAberto.apresentado_por) === autor.id &&
            pedidoAberto.sessao_apresentacao === sessao.id &&
            Number(pedidoAberto.sessao_apresentacao_versao) === sessao.versao));

      if (pedidoAbertoCompativel) {
        await trx(PEDIDOS)
          .where({ id: pedidoAberto.id })
          .update({
            ...(pedidoAberto.apresentado_em === null ? dadosApresentacaoAtual : {}),
            respondido_em: trx.raw('clock_timestamp()'),
            origem_decisao: 'MANUAL',
            chave_idempotencia: decisao.chaveIdempotencia,
            hash_decisao: hashAtual,
          });
      } else {
        if (pedidoAberto) {
          const motivoInvalidacao =
            pedidoAberto.versao_roteiro !== decisao.versaoRoteiro
              ? 'VERSAO_ROTEIRO_SUPERADA'
              : pedidoAberto.motorista_id !== ctx.viagem.motorista_id
                ? 'MOTORISTA_ALTERADO'
                : 'SESSAO_APRESENTACAO_SUPERADA';
          await trx(PEDIDOS)
            .where({ id: pedidoAberto.id })
            .update({
              invalidado_em: trx.raw('clock_timestamp()'),
              motivo_invalidacao: motivoInvalidacao,
            });
        }
        await trx(PEDIDOS).insert({
          viagem_frota_id: viagemId,
          solicitacao_id: ctx.solicitacao.id,
          parada_id: paradaId,
          versao_roteiro: decisao.versaoRoteiro,
          motorista_id: ctx.viagem.motorista_id,
          solicitado_por: autor.id,
          ...dadosApresentacaoAtual,
          respondido_em: trx.raw('clock_timestamp()'),
          origem_decisao: 'MANUAL',
          chave_idempotencia: decisao.chaveIdempotencia,
          hash_decisao: hashAtual,
        });
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `DECIDIU_PARADA_ADM viagem=${viagemId} parada=${paradaId} versao=${decisao.versaoRoteiro} decisao=${decisao.decisao} origem=MANUAL${
            decisao.decisao === 'NAO_REALIZADA' ? ' alerta_gestor=true' : ''
          }`,
        },
        trx,
      );

      const atualizada = await trx<ParadaRoteiroAdministrativo>('solicitacoes_viagem_paradas')
        .where({ id: paradaId })
        .first('estado', 'decidido_em');

      return {
        paradaId,
        estado: atualizada!.estado,
        origemDecisao: 'MANUAL' as const,
        decididoEm: atualizada!.decidido_em,
        checkpointId,
        ...(decisao.decisao === 'NAO_REALIZADA' ? { sinalOperacionalGestor: true } : {}),
      };
    });
  },

  async avaliarEConfirmarPermanencia(
    viagemId: number,
    paradaId: number,
    autor: AutorMarcoGps,
  ) {
    // Regra C03: desativada por padrão; exige flag + pré-requisitos + parâmetros homologados no servidor.
    if (!env.recursosOperacionais.flags.confirmacaoAutomatica) {
      throw new AppError(
        'A confirmação automática por permanência está desativada neste ambiente.',
        404,
        'RECURSO_DESATIVADO',
      );
    }
    const parametros = env.confirmacaoAutomaticaParadas;
    if (!parametros) {
      throw new AppError(
        'Os parâmetros homologados de confirmação automática não estão configurados no servidor.',
        503,
        'CONFIRMACAO_AUTOMATICA_NAO_CONFIGURADA',
      );
    }

    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      const sessao = await revalidarSessaoOperacionalGps(trx, autor);

      const atorPermanencia = await carregarAutorizacaoTravada(autor.id, trx);
      const concessaoPermanencia = concessaoDaOperacao(atorPermanencia, 'paradas_adm.avaliar_permanencia', 'ADM');
      const ehMotorista = Boolean(concessaoPermanencia) && ctx.motoristaUsuarioId === autor.id
        && Boolean(await trx('motoristas').where({ id: ctx.viagem.motorista_id, usuario_id: autor.id, tipo_motorista: 'FROTA' }).forShare().first('id'));
      const ehGestor =
        Boolean(concessaoPermanencia) && concessaoPermanencia!.alcance !== 'VINCULADO' &&
        (await gestorCompetenteGps(trx, autor.id, { operacao: 'ADMINISTRATIVA', viagemId, etapa: 'SAIDA' }));
      if (!ehMotorista && !ehGestor) {
        throw new AppError('Usuário sem permissão para avaliar permanência desta parada.', 403);
      }
      if (!sessao) {
        throw new AppError('Sessão operacional necessária para avaliar permanência.', 401);
      }

      const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
      const agoraMs = new Date(agora).getTime();
      if (sessao.expiraEm <= agoraMs) {
        throw new AppError('Sessão operacional expirada.', 401);
      }

      if (ctx.viagem.status !== 'EM_ANDAMENTO' || !ctx.solicitacao.versao_roteiro || !ctx.motoristaUsuarioId) {
        return { confirmada: false as const, motivo: 'VIAGEM_INATIVA' as const };
      }
      if (ctx.parada.estado !== 'PENDENTE' || ctx.proximaPendente?.id !== paradaId) {
        return { confirmada: false as const, motivo: 'PARADA_JA_DECIDIDA_OU_FORA_DA_ORDEM' as const };
      }
      if (ctx.parada.latitude === null || ctx.parada.longitude === null) {
        return { confirmada: false as const, motivo: 'PARADA_SEM_COORDENADAS' as const };
      }

      const versaoAtual = ctx.solicitacao.versao_roteiro;
      const pedido = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .whereNull('respondido_em')
        .whereNull('invalidado_em')
        .forUpdate()
        .first();
      if (!pedido) {
        return { confirmada: false as const, motivo: 'PEDIDO_AUSENTE_OU_RESPONDIDO' as const };
      }

      // Revalida sob lock a versão, validade temporal, titularidade e ausência de troca da sessão de apresentação
      // antes de aceitar qualquer confirmação automática (tanto no disparo do motorista quanto no do gestor).
      const validacaoSessao = await validarSessaoApresentacaoSobLock(
        trx,
        pedido,
        ctx,
        agoraMs,
        ehMotorista ? sessao : undefined,
      );
      if (!validacaoSessao.valida) {
        return { confirmada: false as const, motivo: validacaoSessao.motivo };
      }

      const versaoRow = await trx('solicitacoes_viagem_roteiro_versoes')
        .where({ solicitacao_id: ctx.solicitacao.id, versao: versaoAtual })
        .first<{ criado_em: Date }>('criado_em');
      if (!versaoRow?.criado_em) {
        return { confirmada: false as const, motivo: 'PEDIDO_DESATUALIZADO' as const };
      }

      const apresentadoEmMs = new Date(pedido.apresentado_em!).getTime();
      const versaoCriadaEmMs = new Date(versaoRow.criado_em).getTime();
      const inicioVigenciaMs = Math.max(apresentadoEmMs, versaoCriadaEmMs);
      const janelaLookbackMs = Math.max(
        JANELA_MINIMA_LEITURA_MS,
        60_000 + parametros.frescorMaximoMs + parametros.intervaloMaximoMs + parametros.toleranciaRelogioMs,
      );
      const inicioLeitura = new Date(Math.max(inicioVigenciaMs - parametros.toleranciaRelogioMs, agoraMs - janelaLookbackMs));

      // Lê amostras na janela relevante sob limite estrito, cruzando com lotes_percurso_gps para
      // obter a autoria persistida real (l.motorista_id) e preservando todas as LACUNAs da janela.
      const linhasDesc = await trx('pontos_percurso_gps as p')
        .leftJoin('lotes_percurso_gps as l', function joinLote() {
          this.on('l.id', '=', 'p.lote_id').andOn('l.viagem_frota_id', '=', 'p.viagem_frota_id');
        })
        .where('p.operacao', 'ADMINISTRATIVA')
        .andWhere('p.viagem_frota_id', viagemId)
        .andWhere('p.capturado_em', '>=', inicioLeitura)
        .orderBy('p.capturado_em', 'desc')
        .orderBy('p.id', 'desc')
        .limit(LIMITE_AMOSTRAS_PERMANENCIA + 1)
        .select<Array<{
          id: number;
          lote_id: number | null;
          lote_motorista_id: number | null;
          geracao: string | null;
          sequencia: number | null;
          tipo: 'PONTO' | 'LACUNA';
          latitude: number | null;
          longitude: number | null;
          precisao_metros: number | null;
          capturado_em: Date;
          recebido_em: Date;
        }>>(
          'p.id',
          'p.lote_id',
          'l.motorista_id as lote_motorista_id',
          'p.geracao',
          'p.sequencia',
          'p.tipo',
          'p.latitude',
          'p.longitude',
          'p.precisao_metros',
          'p.capturado_em',
          'p.recebido_em',
        );

      if (linhasDesc.length > LIMITE_AMOSTRAS_PERMANENCIA) {
        return { confirmada: false as const, motivo: 'VOLUME_AMOSTRAS_EXCEDIDO' as const };
      }

      const linhas = linhasDesc.reverse();
      const amostras: AmostraPermanencia[] = linhas.map((l) => {
        const capturadoEm = new Date(l.capturado_em).getTime();
        const recebidoEm = new Date(l.recebido_em).getTime();
        const sequenciaNum = l.sequencia !== null ? Number(l.sequencia) : null;
        const geracaoValida = typeof l.geracao === 'string' && l.geracao.trim().length > 0 ? l.geracao.trim() : null;
        const identidadePersistidaValida =
          l.lote_id !== null &&
          l.lote_motorista_id !== null &&
          geracaoValida !== null &&
          sequenciaNum !== null &&
          Number.isSafeInteger(sequenciaNum) &&
          sequenciaNum > 0;
        const dentroDaVersaoVigente = capturadoEm >= versaoCriadaEmMs - parametros.toleranciaRelogioMs;

        if (l.tipo === 'LACUNA') {
          // Lacunas nunca são descartadas por autoria/versão para impedir falso positivo após suspensão/perda de sinal.
          return {
            id: Number(l.id),
            geracao: geracaoValida,
            sequencia: sequenciaNum,
            viagemId,
            motoristaId: ctx.motoristaUsuarioId!,
            paradaId,
            versaoRoteiro: versaoAtual,
            tipo: 'LACUNA',
            coordenadas: null,
            precisaoMetros: null,
            capturadoEm,
            recebidoEm,
          };
        }

        return {
          id: Number(l.id),
          geracao: geracaoValida,
          sequencia: sequenciaNum,
          viagemId,
          // Usa estritamente a autoria persistida do lote (lotes_percurso_gps.motorista_id), nunca presunção de contexto.
          motoristaId: identidadePersistidaValida ? Number(l.lote_motorista_id) : -1,
          paradaId,
          versaoRoteiro: dentroDaVersaoVigente ? versaoAtual : versaoAtual - 1,
          tipo: 'GPS_REAL',
          coordenadas: l.latitude !== null && l.longitude !== null
            ? { latitude: l.latitude, longitude: l.longitude }
            : null,
          precisaoMetros: l.precisao_metros,
          capturadoEm,
          recebidoEm,
        };
      });

      const confirmacao = avaliarPermanenciaParada({
        habilitada: env.recursosOperacionais.flags.confirmacaoAutomatica,
        operacao: 'ADMINISTRATIVA',
        parada: {
          viagemId,
          motoristaId: ctx.motoristaUsuarioId,
          paradaId,
          versaoRoteiro: versaoAtual,
          coordenadas: { latitude: ctx.parada.latitude, longitude: ctx.parada.longitude },
          pendente: true,
        },
        pedido: {
          viagemId,
          motoristaId: ctx.motoristaUsuarioId,
          paradaId: pedido.parada_id,
          versaoRoteiro: pedido.versao_roteiro,
          // Relógio C03 conta exclusivamente a partir da apresentação verificável na sessão do motorista.
          registradoEm: apresentadoEmMs,
          respondido: false,
        },
        agora: agoraMs,
        amostras,
        parametros,
      });

      if (!confirmacao || !confirmacao.coordenadas || confirmacao.precisaoMetros === null) {
        return { confirmada: false as const, motivo: 'CRITERIOS_NAO_ATENDIDOS' as const };
      }

      // Garante parada decidida e roteia o checkpoint obrigatoriamente pelo fluxo SCRUM-288
      // (validarParadaDoMarco, GPS_CAPTURA_REUTILIZADA, cronologia vs checkpoint anterior e gps_marco_disponivel_em, recibo).
      await trx('solicitacoes_viagem_paradas')
        .where({ id: paradaId, solicitacao_id: ctx.solicitacao.id })
        .update({
          estado: 'REALIZADA',
          decidido_em: trx.raw('clock_timestamp()'),
          decidido_por: autor.id,
          justificativa_decisao: 'CONFIRMACAO_AUTOMATICA_PERMANENCIA',
        });

      const capturadoIso = new Date(confirmacao.capturadoEm).toISOString();
      const chaveAutomatica = chaveIdempotenciaAutomatica(viagemId, paradaId, versaoAtual, pedido.id);
      const evidenciaGps = {
        origem: 'GPS' as const,
        gps: {
          latitude: confirmacao.coordenadas.latitude,
          longitude: confirmacao.coordenadas.longitude,
          precisaoMetros: confirmacao.precisaoMetros,
          capturadoEm: capturadoIso,
        },
      };
      const autorEvidenciaGps: AutorMarcoGps = ehMotorista
        ? autor
        : { id: ctx.motoristaUsuarioId };
      const recibo = await registrarCheckpointParadaAdministrativa(
        trx,
        viagemId,
        paradaId,
        autorEvidenciaGps,
        {
          chave: chaveAutomatica,
          versao: versaoAtual,
          ocorridoEm: capturadoIso,
          evidencia: evidenciaGps,
        },
        ehMotorista ? undefined : { sessaoValidada: validacaoSessao.sessao, auditorId: autor.id },
      );

      const hashAuto = hashDecisaoParada({
        paradaId,
        versaoRoteiro: versaoAtual,
        chaveIdempotencia: chaveAutomatica,
        decisao: 'REALIZADA',
        evidencia: evidenciaGps,
      });

      await trx(PEDIDOS)
        .where({ id: pedido.id })
        .update({
          respondido_em: trx.raw('clock_timestamp()'),
          origem_decisao: 'AUTOMATICA',
          chave_idempotencia: chaveAutomatica,
          hash_decisao: hashAuto,
        });

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `CONFIRMOU_PARADA_ADM_AUTOMATICA viagem=${viagemId} parada=${paradaId} versao=${versaoAtual} checkpoint=${recibo.checkpointId} disparado_por=${autor.id} autor_evidencia_gps=${ctx.motoristaUsuarioId}`,
        },
        trx,
      );

      return {
        confirmada: true as const,
        paradaId,
        estado: 'REALIZADA' as const,
        origemDecisao: 'AUTOMATICA' as const,
        checkpointId: recibo.checkpointId,
      };
    });
  },
};
