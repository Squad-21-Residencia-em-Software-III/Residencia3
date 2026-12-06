
import type { Knex } from 'knex';
import { db } from '../config/database';
import { hojeCivil } from '../constants/cnh';
import { dataCivilDoBanco, mensagemCnhVencidaNoPeriodo, MOTIVO_CNH_VENCIDA_NO_PERIODO } from '../constants/situacaoCnh';
import { AppError } from '../errors/AppError';
import { INICIO_PLANEJADO_SQL, FIM_PLANEJADO_SQL } from '../models/periodoViagemAdministrativa';

// Status de viagem que ocupam o veículo e o motorista
const STATUS_VIAGEM_ATIVA = ['AGENDADA', 'EM_ANDAMENTO'];

// Status que deixam o recurso indisponível em qualquer período
// INATIVO (SCRUM-407): fora de circulação; não aparece como disponível nem é alocável
export const STATUS_VEICULO_BLOQUEADO = ['MANUTENCAO', 'INATIVO'];
export const STATUS_MOTORISTA_BLOQUEADO = ['INATIVO', 'AFASTADO'];

// Fuso de referência para "fim do dia", independente do fuso do servidor ou da sessão do banco
const FUSO_OPERACAO = 'America/Sao_Paulo';

// Data (ano, mês, dia) de um instante no horário de Brasília
function dataEmBrasilia(instante: Date) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO_OPERACAO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instante);
  const valor = (tipo: string) => partes.find((parte) => parte.type === tipo)?.value ?? '';

  return { ano: valor('year'), mes: valor('month'), dia: valor('day') };
}

// Diferença (ms) entre o horário de Brasília e o UTC num instante
function deslocamentoDeBrasilia(instante: Date) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO_OPERACAO,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instante);
  const valor = (tipo: string) => Number(partes.find((parte) => parte.type === tipo)?.value);
  const comoUtc = Date.UTC(valor('year'), valor('month') - 1, valor('day'), valor('hour'), valor('minute'), valor('second'));

  return comoUtc - Math.floor(instante.getTime() / 1000) * 1000;
}

// Meia-noite (horário de Brasília) do dia seguinte ao instante
function fimDoDiaEmBrasilia(instante: Date) {
  const { ano, mes, dia } = dataEmBrasilia(instante);
  const meiaNoiteUtc = Date.UTC(Number(ano), Number(mes) - 1, Number(dia) + 1);

  return new Date(meiaNoiteUtc - deslocamentoDeBrasilia(new Date(meiaNoiteUtc)));
}

interface SolicitacaoComPeriodo {
  data_saida_desejada: Date | string;
  data_chegada_desejada?: Date | string | null;
}

// Calcula o período ocupado por uma solicitação
export function periodoDaSolicitacao(solicitacao: SolicitacaoComPeriodo) {
  const inicio = new Date(solicitacao.data_saida_desejada);

  if (Number.isNaN(inicio.getTime())) {
    throw new AppError('Período da solicitação inválido', 400);
  }

  // Mesma regra de FIM_PLANEJADO_SQL: sem chegada, vai até o fim do dia da saída em Brasília
  const fim = solicitacao.data_chegada_desejada
    ? new Date(solicitacao.data_chegada_desejada)
    : fimDoDiaEmBrasilia(inicio);

  if (
    Number.isNaN(fim.getTime()) ||
    fim.getTime() <= inicio.getTime()
  ) {
    throw new AppError(
      'Período da solicitação inválido',
      400
    );
  }

  return { inicio, fim };
}

// Último dia da viagem (AAAA-MM-DD) no horário de Brasília, usado na validade da CNH
export function ultimoDiaDaSolicitacao(solicitacao: SolicitacaoComPeriodo): string {
  const fim = new Date(solicitacao.data_chegada_desejada ?? solicitacao.data_saida_desejada);
  if (!Number.isFinite(fim.getTime())) throw new AppError('Período da solicitação inválido', 400);
  return hojeCivil(fim);
}

// Viagens agendadas ou em andamento que se sobrepõem ao período
export function viagensConflitantes(
  conexao: Knex | Knex.Transaction,
  inicio: Date,
  fim: Date
) {
  return conexao('viagens_frota as vf')
    .join(
      'solicitacoes_viagem as sv',
      'sv.id',
      'vf.solicitacao_id'
    )
    .whereIn('vf.status', STATUS_VIAGEM_ATIVA)
    .whereRaw(`${INICIO_PLANEJADO_SQL} < ?`, [fim])
    .whereRaw(`${FIM_PLANEJADO_SQL} > ?`, [inicio]);
}

export const disponibilidadeService = {
  async consultar(solicitacaoId: number) {
    // 1. Validar o ID da solicitação
    if (!Number.isInteger(solicitacaoId) || solicitacaoId <= 0) {
      throw new AppError('ID da solicitação inválido', 400);
    }

    // 2. Buscar a solicitação
    const solicitacao = await db('solicitacoes_viagem')
      .where({ id: solicitacaoId })
      .whereNull('excluida_em')
      .first();

    if (!solicitacao) {
      throw new AppError(
        'Solicitação de viagem não encontrada',
        404
      );
    }

    // 3. Calcular e validar o período solicitado
    const { inicio, fim } = periodoDaSolicitacao(solicitacao);
    const dataFimBrasil = ultimoDiaDaSolicitacao(solicitacao);

    // 4. Consultar veículos disponíveis no período
    const veiculosDisponiveis = await db('veiculos as v')
      .select(
        'v.id',
        'v.placa',
        'v.modelo',
        'v.capacidade_maxima',
        'v.status'
      )
      .where('v.tipo_frota', 'ADMINISTRATIVA')
      .whereNotIn('v.status', STATUS_VEICULO_BLOQUEADO)
      .whereNotExists(
        viagensConflitantes(db, inicio, fim)
          .select(db.raw('1'))
          .whereRaw('vf.veiculo_id = v.id')
      )
      .orderBy('v.id', 'asc');

    // A classificação dos motoristas usa o mesmo snapshot, inclusive durante edições da CNH.
    const motoristas: {
      id: number;
      usuario_id: number;
      categoria_cnh: string;
      validade_cnh: Date | string | null;
      status: string;
      nome: string | null;
      cnh_cobre_periodo: boolean | null;
    }[] = await db('motoristas as m')
      .leftJoin('usuarios as u', 'u.id', 'm.usuario_id')
      .select(
        'm.id',
        'm.usuario_id',
        'm.categoria_cnh',
        'm.validade_cnh',
        'm.status',
        'u.nome',
        db.raw('COALESCE(isfinite(m.validade_cnh) AND m.validade_cnh >= ?::date, false) as cnh_cobre_periodo', [dataFimBrasil])
      )
      .where('m.tipo_motorista', 'FROTA')
      .whereNotIn('m.status', STATUS_MOTORISTA_BLOQUEADO)
      .whereNotExists(
        viagensConflitantes(db, inicio, fim)
          .select(db.raw('1'))
          .whereRaw('vf.motorista_id = m.id')
      )
      .orderBy('m.id', 'asc');

    // 7. Retornar os recursos disponíveis
    return {
      solicitacao_id: solicitacao.id,
      periodo: {
        inicio,
        fim,
      },
      ultimo_dia: dataFimBrasil,
      veiculos_disponiveis: veiculosDisponiveis,
      motoristas_disponiveis: motoristas.filter((m) => m.cnh_cobre_periodo).map(
        ({ id, usuario_id, categoria_cnh, validade_cnh, status }) => ({ id, usuario_id, categoria_cnh, validade_cnh, status })
      ),
      motoristas_impedidos: motoristas.filter((m) => m.cnh_cobre_periodo !== true).map((m) => ({
        id: m.id,
        nome: m.nome,
        motivo: MOTIVO_CNH_VENCIDA_NO_PERIODO,
        mensagem: mensagemCnhVencidaNoPeriodo(dataCivilDoBanco(m.validade_cnh), dataFimBrasil),
      })),
    };
  },
};
