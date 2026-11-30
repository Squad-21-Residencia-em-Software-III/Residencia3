import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Knex } from 'knex';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import { ORDENS_SVO_COM_RESERVA, ordemSvoEmCurso } from '../constants/statusOrdemSvo';

const VINTE_MINUTOS_MS = 20 * 60_000;

export interface Periodo { inicio: Date; fim: Date }

/** Intervalos semiabertos: zero minutos é uma folga curta, não uma sobreposição. */
export function classificarIntervalo(a: Periodo, b: Periodo): { sobrepoe: boolean; folgaMs: number } {
  if (a.inicio < b.fim && b.inicio < a.fim) return { sobrepoe: true, folgaMs: 0 };
  return { sobrepoe: false, folgaMs: Math.max(a.inicio.getTime() - b.fim.getTime(), b.inicio.getTime() - a.fim.getTime()) };
}

export interface ReservaSvo {
  id: number;
  status: (typeof ORDENS_SVO_COM_RESERVA)[number];
  veiculo_id: number | null;
  motorista_id: number | null;
  equipe_id: number | null;
  inicio_previsto: Date | string | null;
  fim_previsto: Date | string | null;
}

export interface DadosAgendaSvo {
  ordemId: number;
  autorId: number;
  veiculoId: number;
  motoristaId: number;
  equipeId?: number | null;
  integrantesIds?: number[];
  inicio: Date;
  fim: Date;
  confirmar?: boolean;
  deslocamentoId?: number;
  ordensCompartilhadas?: readonly number[];
  token?: string;
}

type Recurso = 'VEICULO' | 'MOTORISTA' | 'EQUIPE' | 'INTEGRANTE';
interface Conflito {
  ordem_id: number;
  recurso: Recurso;
  descricao: string;
  inicio: string;
  fim: string;
  intervalo_minutos: number;
}

/** O mesmo lock é usado por todas as alterações de agenda e transições operacionais SVO. */
export async function travarAgendaSvo(trx: Knex.Transaction): Promise<void> {
  await trx.raw('SELECT pg_advisory_xact_lock(?, ?)', [166, 182]);
}

function assinatura(dados: DadosAgendaSvo, conflitos: Conflito[]): string {
  return createHash('sha256').update(JSON.stringify({
    ordem: dados.ordemId, autor: dados.autorId, veiculo: dados.veiculoId,
    motorista: dados.motoristaId, equipe: dados.equipeId ?? null,
    integrantes: [...(dados.integrantesIds ?? [])].sort((a, b) => a - b),
    inicio: dados.inicio.toISOString(), fim: dados.fim.toISOString(), conflitos,
    deslocamento: dados.deslocamentoId,
  })).digest('hex');
}

interface DeslocamentoAtivoSvo {
  id: number;
  veiculo_id: number;
  motorista_id: number;
  data_hora_saida: Date | string | null;
  inicio_previsto: Date | string | null;
  fim_previsto: Date | string | null;
  ordem_referencia_id: number | null;
}

/** Executar dentro da transação, após bloquear as linhas de veículo, motorista e equipe. */
export async function validarAgendaSvo(trx: Knex.Transaction, dados: DadosAgendaSvo): Promise<Conflito[]> {
  if (!Number.isFinite(dados.inicio.getTime()) || !Number.isFinite(dados.fim.getTime()) ||
      dados.fim <= dados.inicio || dados.inicio.getTime() <= Date.now()) {
    throw new AppError('Informe um período futuro válido para a coleta', 400);
  }

  const deslocamentosAtivos: DeslocamentoAtivoSvo[] = await trx('deslocamentos_svo as d')
    .join('deslocamentos_svo_roteiros as r', 'r.deslocamento_id', 'd.id')
    .leftJoin('deslocamentos_svo_ordens as v', 'v.deslocamento_svo_id', 'd.id')
    .leftJoin('ordens_svo as o', 'o.id', 'v.ordem_svo_id')
    .where('d.status', 'EM_CURSO')
    .andWhere((q) => q.where('d.veiculo_id', dados.veiculoId).orWhere('d.motorista_id', dados.motoristaId))
    .modify((q) => { if (dados.deslocamentoId !== undefined) q.whereNot('d.id', dados.deslocamentoId); })
    .groupBy('d.id', 'd.veiculo_id', 'd.motorista_id', 'd.data_hora_saida')
    .orderBy('d.id')
    .select(
      'd.id',
      'd.veiculo_id',
      'd.motorista_id',
      'd.data_hora_saida',
      trx.raw("COALESCE(MIN(o.inicio_previsto) FILTER (WHERE o.status <> 'CANCELADA'), MIN(o.inicio_previsto)) AS inicio_previsto"),
      trx.raw("COALESCE(MAX(o.fim_previsto) FILTER (WHERE o.status <> 'CANCELADA'), MAX(o.fim_previsto)) AS fim_previsto"),
      trx.raw("COALESCE(MIN(o.id) FILTER (WHERE o.status <> 'CANCELADA'), MIN(o.id)) AS ordem_referencia_id"),
    );

  const conflitosDeslocamento: Conflito[] = [];
  for (const ativo of deslocamentosAtivos) {
    const fimAtivo = ativo.fim_previsto ? new Date(ativo.fim_previsto) : null;
    if (!fimAtivo || !Number.isFinite(fimAtivo.getTime()) || fimAtivo.getTime() <= Date.now()) {
      throw new AppError('Um recurso permanece ocupado por um deslocamento físico SVO em andamento e atrasado', 409, 'CONFLITO_AGENDA');
    }
    const candidatosInicio = [ativo.data_hora_saida, ativo.inicio_previsto]
      .filter((v): v is Date | string => v !== null && v !== undefined)
      .map((v) => new Date(v))
      .filter((d) => Number.isFinite(d.getTime()));
    const inicioAtivo = candidatosInicio.length
      ? new Date(Math.min(...candidatosInicio.map((d) => d.getTime())))
      : new Date(Math.min(Date.now(), fimAtivo.getTime() - 1));
    const periodoAtivo = {
      inicio: inicioAtivo < fimAtivo ? inicioAtivo : new Date(fimAtivo.getTime() - 1),
      fim: fimAtivo,
    };
    const resultado = classificarIntervalo({ inicio: dados.inicio, fim: dados.fim }, periodoAtivo);
    if (resultado.sobrepoe) {
      throw new AppError('Um recurso está em deslocamento físico SVO no período solicitado', 409, 'CONFLITO_AGENDA');
    }
    if (resultado.folgaMs < VINTE_MINUTOS_MS) {
      const recursosAtivos: [Recurso, number | null][] = [
        ['VEICULO', ativo.veiculo_id === dados.veiculoId ? dados.veiculoId : null],
        ['MOTORISTA', ativo.motorista_id === dados.motoristaId ? dados.motoristaId : null],
      ];
      for (const [recurso, id] of recursosAtivos) {
        if (id !== null) {
          conflitosDeslocamento.push({
            ordem_id: ativo.ordem_referencia_id ?? ativo.id,
            recurso,
            descricao: `#${id}`,
            inicio: periodoAtivo.inicio.toISOString(),
            fim: periodoAtivo.fim.toISOString(),
            intervalo_minutos: resultado.folgaMs / 60_000,
          });
        }
      }
    }
  }

  const designacoes: { ordem_id: number; usuario_id: number }[] = dados.integrantesIds?.length
    ? await trx('ordens_svo_integrantes').whereIn('usuario_id', dados.integrantesIds)
      .whereNull('revogado_em').whereNot({ ordem_id: dados.ordemId }).select('ordem_id', 'usuario_id')
      .orderBy('ordem_id').orderBy('usuario_id')
    : [];
  const reservas: ReservaSvo[] = await trx('ordens_svo')
    .whereIn('status', ORDENS_SVO_COM_RESERVA)
    .whereNot({ id: dados.ordemId })
    .andWhere((q) => {
      q.where('veiculo_id', dados.veiculoId).orWhere('motorista_id', dados.motoristaId);
      if (dados.equipeId) q.orWhere('equipe_id', dados.equipeId);
      if (designacoes.length) q.orWhereIn('id', designacoes.map((d) => d.ordem_id));
    })
    .select('id', 'status', 'veiculo_id', 'motorista_id', 'equipe_id', 'inicio_previsto', 'fim_previsto')
    .orderBy('id');

  const conflitos: Conflito[] = [];
  for (const reserva of reservas) {
    if (dados.ordensCompartilhadas?.includes(reserva.id)) continue;
    const recursos: [Recurso, number | null][] = [
      ['VEICULO', reserva.veiculo_id === dados.veiculoId ? dados.veiculoId : null],
      ['MOTORISTA', reserva.motorista_id === dados.motoristaId ? dados.motoristaId : null],
      ['EQUIPE', dados.equipeId && reserva.equipe_id === dados.equipeId ? dados.equipeId : null],
    ];
    for (const d of designacoes.filter((d) => d.ordem_id === reserva.id)) {
      recursos.push(['INTEGRANTE', d.usuario_id]);
    }
    if (!reserva.inicio_previsto || !reserva.fim_previsto) {
      throw new AppError('Há uma reserva ativa sem período previsto para um dos recursos', 409, 'CONFLITO_AGENDA');
    }
    const existente = { inicio: new Date(reserva.inicio_previsto), fim: new Date(reserva.fim_previsto) };
    if (!Number.isFinite(existente.inicio.getTime()) || !Number.isFinite(existente.fim.getTime()) || existente.fim <= existente.inicio) {
      throw new AppError('Há uma reserva ativa com período inválido', 409, 'CONFLITO_AGENDA');
    }
    if (ordemSvoEmCurso(reserva.status) && existente.fim.getTime() <= Date.now()) {
      const apenasIntegrantes = recursos.every(([tipo, id]) => id === null || tipo === 'INTEGRANTE');
      const mensagem = apenasIntegrantes
        ? 'Um integrante permanece ocupado por uma coleta em andamento e atrasada'
        : 'Um recurso permanece ocupado por uma coleta em andamento e atrasada';
      throw new AppError(mensagem, 409, 'CONFLITO_AGENDA');
    }
    const resultado = classificarIntervalo({ inicio: dados.inicio, fim: dados.fim }, existente);
    if (resultado.sobrepoe) {
      throw new AppError('Um recurso já está reservado no período solicitado', 409, 'CONFLITO_AGENDA');
    }
    if (resultado.folgaMs < VINTE_MINUTOS_MS) {
      for (const [recurso, id] of recursos) if (id !== null) conflitos.push({
        ordem_id: reserva.id, recurso, descricao: `#${id}`,
        inicio: existente.inicio.toISOString(), fim: existente.fim.toISOString(),
        intervalo_minutos: resultado.folgaMs / 60_000,
      });
    }
  }

  for (const conflito of conflitosDeslocamento) {
    const jaRegistrado = conflitos.some((c) => c.recurso === conflito.recurso && c.descricao === conflito.descricao);
    if (!jaRegistrado) conflitos.push(conflito);
  }

  if (conflitos.length) {
    const sinal = assinatura(dados, conflitos);
    let confirmado = false;
    if (dados.confirmar && dados.token) {
      try {
        const token = jwt.verify(dados.token, env.jwtSecret, { algorithms: ['HS256'] });
        confirmado = typeof token !== 'string' && token.sinal === sinal && token.sub === String(dados.autorId);
      } catch {
        confirmado = false;
      }
    }
    if (!confirmado) {
      const token = jwt.sign({ sinal, sub: String(dados.autorId) }, env.jwtSecret, { algorithm: 'HS256', expiresIn: '5m' });
      throw new AppError('Confirme o intervalo inferior a 20 minutos', 409, 'CONFIRMACAO_INTERVALO_REDUZIDO', { conflitos, token_confirmacao: token });
    }
  }
  return conflitos;
}
