import type { Knex } from 'knex';
import { z } from 'zod';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { checkpointGpsModel } from '../models/checkpointGpsModel';
import type { ParadaRoteiroAdministrativo } from '../models/roteiroAdministrativoModel';
import { validarDecisaoManualParada } from './decisaoManualParada';
import {
  gestorCompetenteGps,
  revalidarAutorGps,
  type AutorMarcoGps,
} from './marcoGpsOperacional';
import {
  avaliarPermanenciaParada,
  type AmostraPermanencia,
  type ParametrosPermanenciaParada,
} from './permanenciaParada';
import { registrarCheckpointParadaAdministrativa } from './viagemService';

const PEDIDOS = 'pedidos_confirmacao_parada_adm';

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
  registrado_em: Date;
  respondido_em: Date | null;
  origem_decisao: 'MANUAL' | 'AUTOMATICA' | null;
  chave_idempotencia: string | null;
}

export const avaliarPermanenciaParadaBodySchema = z.strictObject({
  intervaloMaximoMs: z.number().int().positive().max(59_999),
  precisaoMaximaMetros: z.number().positive().max(100),
  frescorMaximoMs: z.number().int().positive().max(300_000).optional(),
  toleranciaRelogioMs: z.number().int().nonnegative().max(30_000).optional(),
});

async function carregarContextoParada(trx: Knex.Transaction, viagemId: number, paradaId: number) {
  // Ordem canônica alinhada à SCRUM-280: solicitacoes_viagem -> viagens_frota -> solicitacoes_viagem_paradas.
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

export const paradaAdministrativaService = {
  async solicitarConfirmacao(viagemId: number, paradaId: number, autor: AutorMarcoGps) {
    if (!env.recursosOperacionais.flags.multiplasParadas) {
      throw new AppError('O controle de paradas está desativado neste ambiente.', 404, 'RECURSO_DESATIVADO');
    }
    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      await revalidarAutorGps(trx, autor);

      const ehMotorista = autor.perfil === PERFIS.MOTORISTA_FROTA && ctx.motoristaUsuarioId === autor.id;
      const ehGestor =
        (autor.perfil === PERFIS.ADMINISTRADOR || autor.perfil === PERFIS.GESTOR_FROTA) &&
        (await gestorCompetenteGps(trx, autor.id, { operacao: 'ADMINISTRATIVA', viagemId, etapa: 'SAIDA' }));
      if (!ehMotorista && !ehGestor) {
        throw new AppError('Usuário sem permissão para solicitar confirmação desta parada.', 403);
      }
      if (ctx.viagem.status !== 'EM_ANDAMENTO' || !ctx.solicitacao.versao_roteiro) {
        throw new AppError('A viagem precisa estar em andamento com roteiro publicado.', 409);
      }

      const existente = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .forUpdate()
        .first();
      if (existente) return existente;

      if (ctx.parada.estado !== 'PENDENTE' || ctx.proximaPendente?.id !== paradaId) {
        throw new AppError('Apenas a próxima parada pendente pode receber pedido de confirmação.', 409, 'PARADA_ESTADO_DESATUALIZADO');
      }

      const [criado] = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .insert({
          viagem_frota_id: viagemId,
          solicitacao_id: ctx.solicitacao.id,
          parada_id: paradaId,
          versao_roteiro: ctx.solicitacao.versao_roteiro,
          motorista_id: ctx.viagem.motorista_id,
          solicitado_por: autor.id,
        })
        .returning('*');

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `SOLICITOU_CONFIRMACAO_PARADA viagem=${viagemId} parada=${paradaId} versao=${ctx.solicitacao.versao_roteiro}`,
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
    if (autor.perfil !== PERFIS.MOTORISTA_FROTA) {
      throw new AppError('Apenas o motorista administrativo designado pode decidir a parada.', 403, 'PARADA_MOTORISTA_INDEVIDO');
    }

    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      const sessao = await revalidarAutorGps(trx, autor);
      if (!sessao && autor.tokenOperacional !== undefined) {
        throw new AppError('Sessão operacional inválida.', 401);
      }
      if (ctx.motoristaUsuarioId !== autor.id) {
        throw new AppError('Motorista sem vínculo com a viagem.', 403, 'PARADA_MOTORISTA_INDEVIDO');
      }

      // Verifica retry idempotente antes de rejeitar parada já decidida pela mesma chave.
      const chaveBruta = typeof entrada === 'object' && entrada !== null && 'chaveIdempotencia' in entrada
        ? String((entrada as { chaveIdempotencia?: unknown }).chaveIdempotencia ?? '').toLowerCase()
        : '';
      const pedidoExistente = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .forUpdate()
        .first();
      if (
        pedidoExistente?.respondido_em &&
        chaveBruta &&
        pedidoExistente.chave_idempotencia === chaveBruta
      ) {
        const entradaDecisao = (entrada as { decisao?: unknown; motivo?: unknown }).decisao;
        const entradaMotivo = typeof (entrada as { motivo?: unknown }).motivo === 'string'
          ? (entrada as { motivo: string }).motivo.trim()
          : null;
        if (
          entradaDecisao !== ctx.parada.estado ||
          (entradaDecisao === 'NAO_REALIZADA' && entradaMotivo !== ctx.parada.justificativa_decisao)
        ) {
          throw new AppError('Chave de idempotência já usada com decisão divergente.', 409, 'PARADA_REENVIO_CONFLITO');
        }
        const checkpoint = await trx('checkpoints_gps')
          .where({ viagem_frota_id: viagemId, etapa: 'PARADA', parada_id: paradaId })
          .first('id', 'recebido_em');
        return {
          paradaId,
          estado: ctx.parada.estado,
          origemDecisao: pedidoExistente.origem_decisao,
          decididoEm: ctx.parada.decidido_em,
          checkpointId: checkpoint?.id ?? null,
        };
      }

      const decisao = validarDecisaoManualParada(
        typeof entrada === 'object' && entrada !== null ? { ...(entrada as object), paradaId } : entrada,
        {
          viagemAtiva: ctx.viagem.status === 'EM_ANDAMENTO',
          motoristaId: ctx.viagem.motorista_id,
          atorId: ctx.motoristaUsuarioId === autor.id ? ctx.viagem.motorista_id : -1,
          proximaParadaId: ctx.proximaPendente?.id ?? null,
          versaoRoteiro: ctx.solicitacao.versao_roteiro ?? 0,
        },
      );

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

      if (pedidoExistente) {
        await trx(PEDIDOS)
          .where({ id: pedidoExistente.id })
          .update({
            respondido_em: trx.raw('clock_timestamp()'),
            origem_decisao: 'MANUAL',
            chave_idempotencia: decisao.chaveIdempotencia,
          });
      } else {
        await trx(PEDIDOS).insert({
          viagem_frota_id: viagemId,
          solicitacao_id: ctx.solicitacao.id,
          parada_id: paradaId,
          versao_roteiro: decisao.versaoRoteiro,
          motorista_id: ctx.viagem.motorista_id,
          solicitado_por: autor.id,
          respondido_em: trx.raw('clock_timestamp()'),
          origem_decisao: 'MANUAL',
          chave_idempotencia: decisao.chaveIdempotencia,
        });
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `DECIDIU_PARADA_ADM viagem=${viagemId} parada=${paradaId} decisao=${decisao.decisao} origem=MANUAL`,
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
      };
    });
  },

  async avaliarEConfirmarPermanencia(
    viagemId: number,
    paradaId: number,
    parametros: ParametrosPermanenciaParada,
    autor: AutorMarcoGps,
  ) {
    // Regra C03: desativada por padrão; exige flag + parâmetros homologados + múltiplas paradas + captura periódica.
    if (!env.recursosOperacionais.flags.confirmacaoAutomatica) {
      throw new AppError(
        'A confirmação automática por permanência está desativada neste ambiente.',
        404,
        'RECURSO_DESATIVADO',
      );
    }

    return db.transaction(async (trx) => {
      const ctx = await carregarContextoParada(trx, viagemId, paradaId);
      await revalidarAutorGps(trx, autor);

      const ehMotorista = autor.perfil === PERFIS.MOTORISTA_FROTA && ctx.motoristaUsuarioId === autor.id;
      const ehGestor =
        (autor.perfil === PERFIS.ADMINISTRADOR || autor.perfil === PERFIS.GESTOR_FROTA) &&
        (await gestorCompetenteGps(trx, autor.id, { operacao: 'ADMINISTRATIVA', viagemId, etapa: 'SAIDA' }));
      if (!ehMotorista && !ehGestor) {
        throw new AppError('Usuário sem permissão para avaliar permanência desta parada.', 403);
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

      const pedido = await trx<PedidoConfirmacaoRow>(PEDIDOS)
        .where({ viagem_frota_id: viagemId, parada_id: paradaId })
        .forUpdate()
        .first();
      if (!pedido || pedido.respondido_em !== null) {
        return { confirmada: false as const, motivo: 'PEDIDO_AUSENTE_OU_RESPONDIDO' as const };
      }
      if (pedido.versao_roteiro !== ctx.solicitacao.versao_roteiro || pedido.motorista_id !== ctx.viagem.motorista_id) {
        return { confirmada: false as const, motivo: 'PEDIDO_DESATUALIZADO' as const };
      }

      const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
      const linhas = await trx('pontos_percurso_gps')
        .where({ operacao: 'ADMINISTRATIVA', viagem_frota_id: viagemId })
        .orderBy('capturado_em', 'asc')
        .orderBy('id', 'asc')
        .select<Array<{
          id: number;
          geracao: string | null;
          sequencia: number | null;
          tipo: 'PONTO' | 'LACUNA';
          latitude: number | null;
          longitude: number | null;
          precisao_metros: number | null;
          capturado_em: Date;
          recebido_em: Date;
        }>>('id', 'geracao', 'sequencia', 'tipo', 'latitude', 'longitude', 'precisao_metros', 'capturado_em', 'recebido_em');

      const amostras: AmostraPermanencia[] = linhas.map((l) => ({
        id: Number(l.id),
        geracao: l.geracao,
        sequencia: l.sequencia,
        viagemId,
        motoristaId: ctx.viagem.motorista_id,
        paradaId,
        versaoRoteiro: ctx.solicitacao.versao_roteiro!,
        tipo: l.tipo === 'PONTO' ? 'GPS_REAL' : 'LACUNA',
        coordenadas: l.latitude !== null && l.longitude !== null
          ? { latitude: l.latitude, longitude: l.longitude }
          : null,
        precisaoMetros: l.precisao_metros,
        capturadoEm: new Date(l.capturado_em).getTime(),
        recebidoEm: new Date(l.recebido_em).getTime(),
      }));

      const confirmacao = avaliarPermanenciaParada({
        habilitada: env.recursosOperacionais.flags.confirmacaoAutomatica,
        operacao: 'ADMINISTRATIVA',
        parada: {
          viagemId,
          motoristaId: ctx.viagem.motorista_id,
          paradaId,
          versaoRoteiro: ctx.solicitacao.versao_roteiro,
          coordenadas: { latitude: ctx.parada.latitude, longitude: ctx.parada.longitude },
          pendente: true,
        },
        pedido: {
          viagemId,
          motoristaId: pedido.motorista_id,
          paradaId: pedido.parada_id,
          versaoRoteiro: pedido.versao_roteiro,
          registradoEm: new Date(pedido.registrado_em).getTime(),
          respondido: false,
        },
        agora: new Date(agora).getTime(),
        amostras,
        parametros,
      });

      if (!confirmacao || !confirmacao.coordenadas || confirmacao.precisaoMetros === null) {
        return { confirmada: false as const, motivo: 'CRITERIOS_NAO_ATENDIDOS' as const };
      }

      // Garante checkpoint único para a parada e grava estado + checkpoint + pedido + auditoria atomicamente.
      const jaTemCheckpoint = await trx('checkpoints_gps')
        .where({ viagem_frota_id: viagemId, etapa: 'PARADA', parada_id: paradaId })
        .first('id');
      if (jaTemCheckpoint) {
        return { confirmada: false as const, motivo: 'CHECKPOINT_JA_EXISTENTE' as const };
      }

      await trx('solicitacoes_viagem_paradas')
        .where({ id: paradaId, solicitacao_id: ctx.solicitacao.id })
        .update({
          estado: 'REALIZADA',
          decidido_em: trx.raw('clock_timestamp()'),
          decidido_por: ctx.motoristaUsuarioId,
          justificativa_decisao: 'CONFIRMACAO_AUTOMATICA_PERMANENCIA',
        });

      const checkpointId = await checkpointGpsModel.inserir(
        {
          operacao: 'ADMINISTRATIVA',
          viagem_frota_id: viagemId,
          deslocamento_svo_id: null,
          ordem_svo_id: null,
          parada_id: paradaId,
          versao_roteiro: ctx.solicitacao.versao_roteiro,
          versao_roteiro_svo: null,
          etapa: 'PARADA',
          origem: 'GPS',
          latitude: confirmacao.coordenadas.latitude,
          longitude: confirmacao.coordenadas.longitude,
          precisao_metros: confirmacao.precisaoMetros,
          motivo: null,
          autorizacao_excecao_id: null,
          revisao_pendente: false,
          autor_id: ctx.motoristaUsuarioId,
          capturado_em: new Date(confirmacao.capturadoEm),
          ocorrido_em: new Date(confirmacao.capturadoEm),
        },
        trx,
      );

      await trx(PEDIDOS)
        .where({ id: pedido.id })
        .update({
          respondido_em: trx.raw('clock_timestamp()'),
          origem_decisao: 'AUTOMATICA',
        });

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `CONFIRMOU_PARADA_ADM_AUTOMATICA viagem=${viagemId} parada=${paradaId} checkpoint=${checkpointId}`,
        },
        trx,
      );

      return {
        confirmada: true as const,
        paradaId,
        estado: 'REALIZADA' as const,
        origemDecisao: 'AUTOMATICA' as const,
        checkpointId,
      };
    });
  },
};
