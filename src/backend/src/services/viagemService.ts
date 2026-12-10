import type { Knex } from 'knex';
import { db } from '../config/database';
import { env } from '../config/env';
import { configNotificacoes } from '../config/notificacoes';
import { PERFIS, type Perfil } from '../constants/perfis';
import { ORDENS_SVO_EM_CURSO, ordemSvoEmCurso } from '../constants/statusOrdemSvo';
import {
  dataCivilDoBanco,
  mensagemCnhVencidaNoPeriodo,
  MOTIVO_CNH_VENCIDA_NO_PERIODO,
} from '../constants/situacaoCnh';
import { AppError } from '../errors/AppError';
import { acompanhamentoExternoSvoModel } from '../models/acompanhamentoExternoSvoModel';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { manutencaoModel } from '../models/manutencaoModel';
import { motoristaModel } from '../models/motoristaModel';
import { exigirContaMotoristaElegivel } from './transicaoPerfilUsuario';
import { solicitacaoViagemModel } from '../models/solicitacaoViagemModel';
import { veiculoModel } from '../models/veiculoModel';
import { viagemModel, type ViagemDetalhada } from '../models/viagemModel';
import { unidadeModel } from '../models/unidadeModel';
import type { CriarViagemInput, ReprogramarViagemAdministrativaInput, TipoOperacao } from '../validators/viagemSchemas';
import { travarAgendaSvo, validarAgendaSvo } from './agendaSvoService';
import { garantirMotoristaSvoResponsavel } from './autorizacaoOperacionalSvo';
import {
  autorizarNaFrota,
  autorizarOperacaoSvo,
  carregarAutorizacao,
  carregarAutorizacaoTravada,
  concessaoDaOperacao,
  exigirCapacidade,
  frotasGerenciaisAutorizadas,
  operacaoDaFrota,
  permiteCapacidade,
  vinculacaoUnidadeSvo,
} from './autorizacaoService';
import { concluirOperacao, deslocamentoDaOrdem, deslocamentoEmCursoDoVeiculo, exigeEncerramentoFisicoSvo, ordemReferenciaFinalizacaoSvo, registrarEvidenciaNaTransicao, validarProgressaoOdometroSvo } from './evidenciaOdometroTransicao';
import { executarComSessaoTerceiro } from './contextoSessao';
import {
  gestorCompetenteGps,
  gravarMarcoGps,
  prepararReenvioMarco,
  revalidarAutorGps,
  versaoAtualMarco,
  type AutorMarcoGps,
  type SessaoOperacionalValidada,
} from './marcoGpsOperacional';
import type { EntradaMarcoGps, Marco } from './checkpointGps';
import { validarParadaDoMarco } from './excecaoGpsService';
import { reavaliarFilaSvo } from './filaSvoService';
import { notificacaoSvoService } from './notificacaoSvoService';
import { publicarNotificacao } from './publicacaoNotificacoes';
import { buscarDestinatariosViagemAdministrativa } from './avisosViagem';
import {
  montarAvisoViagemAgendada,
  montarAvisosViagemCancelada,
  montarAvisosAndamentoViagem,
  montarAvisosViagemReprogramada,
} from './eventosViagemAdministrativa';
import { prepararEventoViagem } from './publicacaoEventosViagem';
import {
  estimarRoteiroAdministrativo,
  persistirRevisaoRoteiroAdministrativoNaTransacao,
  preValidarGestorSolicitacaoRoteiro,
} from './roteiroAdministrativoService';
import type { ResultadoCalculoRoteiroAdministrativo } from './roteiroAdministrativo';
import {
  contextoAgendaRoteiroSvo,
  estimarRoteiroSvo,
  registrarEtapaRoteiroSvo,
  salvarRoteiroNoAgendamentoSvo,
  type EstimativaRoteiroSvo,
} from './roteiroSvoService';
import { atualizarDesignacoesSvo } from './designacoesSvoService';
import {
  periodoDaSolicitacao,
  STATUS_MOTORISTA_BLOQUEADO,
  STATUS_VEICULO_BLOQUEADO,
  ultimoDiaDaSolicitacao,
  viagensConflitantes,
} from './disponibilidadeService';

interface Autor {
  id: number;
  perfil?: Perfil;
}

type CriarViagemFrotaInput = Extract<CriarViagemInput, { tipo_operacao: 'ADMINISTRATIVA' }>;
type AlocarOrdemSvoInput = Extract<CriarViagemInput, { tipo_operacao: 'SVO' }>;

// Tabela e status equivalentes de cada tipo de operação.
// solicitacao*: status que a solicitação recebe em cada etapa (null = não muda).
// A solicitação administrativa fica AGENDADA durante a viagem, CONCLUIDA ao final
// e volta a APROVADA (pode ser agendada de novo) quando a viagem é cancelada.
export const OPERACOES = {
  ADMINISTRATIVA: {
    tabela: 'viagens_frota',
    agendada: 'AGENDADA',
    emAndamento: 'EM_ANDAMENTO',
    colunaSaida: 'data_hora_efetiva_saida',
    colunaChegada: 'data_hora_efetiva_chegada',
    tabelaSolicitacao: 'solicitacoes_viagem',
    colunaDestino: 'destino',
    solicitacaoAtendida: 'AGENDADA',
    solicitacaoConcluida: 'CONCLUIDA',
    solicitacaoReaberta: 'APROVADA',
  },
  SVO: {
    tabela: 'ordens_svo',
    agendada: 'ALOCADA',
    emAndamento: 'EM_DESLOCAMENTO',
    colunaSaida: 'data_hora_saida',
    colunaChegada: 'data_hora_conclusao',
    tabelaSolicitacao: 'solicitacoes_svo',
    colunaDestino: 'local_ocorrencia',
    solicitacaoAtendida: 'EM_ANDAMENTO',
    solicitacaoConcluida: 'CONCLUIDA',
    solicitacaoReaberta: 'EM_TRIAGEM',
  },
} as const;

async function atualizarSolicitacao(
  trx: Knex.Transaction,
  tipo: TipoOperacao,
  solicitacaoId: number,
  status: string | null
) {
  if (status) {
    // Solicitação SVO que volta à triagem precisa ser confirmada de novo (BL27):
    // a confirmação anterior não vale mais
    const limparConfirmacao = tipo === 'SVO' && status === OPERACOES.SVO.solicitacaoReaberta;
    await trx(OPERACOES[tipo].tabelaSolicitacao)
      .where({ id: solicitacaoId })
      .update(limparConfirmacao ? { status, confirmado_por: null, confirmado_em: null } : { status });
  }
}

// Tipos de operação que cada perfil pode consultar e gerenciar
export const TIPOS_POR_PERFIL: Partial<Record<Perfil, TipoOperacao[]>> = {
  [PERFIS.ADMINISTRADOR]: ['ADMINISTRATIVA', 'SVO'],
  [PERFIS.GESTOR_FROTA]: ['ADMINISTRATIVA'],
  [PERFIS.GESTOR_SVO]: ['SVO'],
};

export function garantirAcesso(perfil: Perfil, tipo: TipoOperacao): void {
  if (!(TIPOS_POR_PERFIL[perfil] ?? []).includes(tipo)) {
    throw new AppError(
      'Você não tem permissão para gerenciar este tipo de viagem',
      403
    );
  }
}

export async function garantirAcessoAoRegistro(
  trx: Knex.Transaction,
  autor: Autor,
  tipo: TipoOperacao,
  viagem: { motorista_id: number },
  codigo = 'viagens.consultar',
): Promise<void> {
  const operacao = operacaoDaFrota(tipo);
  if (!operacao) throw new AppError('Você não tem permissão para esta viagem', 403);
  const ator = await carregarAutorizacaoTravada(autor.id, trx);
  const concessao = concessaoDaOperacao(ator, codigo, operacao);
  if (!concessao) {
    throw new AppError('Você não tem permissão para gerenciar este tipo de viagem', 403);
  }
  if (concessao.alcance === 'VINCULADO') {
    const motorista = await trx('motoristas')
      .where({
        id: viagem.motorista_id,
        usuario_id: autor.id,
      })
      .first('id');
    if (!motorista) {
      throw new AppError('Esta viagem não está vinculada ao motorista autenticado', 403);
    }
    return;
  }
  const unidadeAssociada = operacao === 'SVO' && concessao.alcance === 'UNIDADES'
    ? await vinculacaoUnidadeSvo(ator, trx, true)
    : undefined;
  if (operacao === 'SVO' && concessao.alcance === 'UNIDADES' && !unidadeAssociada) {
    throw new AppError('Você não está associado à unidade SVO', 403);
  }
  exigirCapacidade(
    ator,
    codigo,
    { operacao, unidadeAssociada },
    'Você não tem permissão para gerenciar este tipo de viagem',
  );
}

// Situação de um recurso considerando viagens administrativas e ordens SVO
async function situacaoDoRecurso(
  trx: Knex.Transaction,
  coluna: 'veiculo_id' | 'motorista_id',
  id: number
) {
  const { rows } = await trx.raw<{ rows: { em_andamento: boolean | null; agendada: boolean | null }[] }>(
    `
    SELECT
      bool_or(status IN ('EM_ANDAMENTO', ?, ?)) AS em_andamento,
      bool_or(status IN ('AGENDADA', 'ALOCADA')) AS agendada
    FROM (
      SELECT status FROM viagens_frota WHERE ${coluna} = ?
      UNION ALL
      SELECT status FROM ordens_svo WHERE ${coluna} = ?
      UNION ALL
      SELECT 'EM_ANDAMENTO' FROM deslocamentos_svo WHERE ${coluna} = ? AND status = 'EM_CURSO'
    ) AS viagens
    `,
    [...ORDENS_SVO_EM_CURSO, id, id, id]
  );

  return {
    emAndamento: Boolean(rows[0]?.em_andamento),
    agendada: Boolean(rows[0]?.agendada),
  };
}

// Recalcula o status do veículo e do motorista a partir das viagens ativas.
// MANUTENCAO, INATIVO e AFASTADO são definidos fora das viagens e não são alterados.
async function sincronizarStatus(trx: Knex.Transaction, veiculoId: number, motoristaId: number) {
  const veiculo = await trx('veiculos').where({ id: veiculoId }).forUpdate().first('status');
  if (veiculo && !STATUS_VEICULO_BLOQUEADO.includes(veiculo.status)) {
    const situacao = await situacaoDoRecurso(trx, 'veiculo_id', veiculoId);
    const status = situacao.emAndamento ? 'EM_USO' : situacao.agendada ? 'RESERVADO' : 'DISPONIVEL';
    await veiculoModel.atualizarStatus(veiculoId, status, trx);
  }

  const motorista = await trx('motoristas').where({ id: motoristaId }).first('status');
  if (motorista && !STATUS_MOTORISTA_BLOQUEADO.includes(motorista.status)) {
    const situacao = await situacaoDoRecurso(trx, 'motorista_id', motoristaId);
    const status = situacao.emAndamento ? 'EM_VIAGEM' : situacao.agendada ? 'DESIGNADO' : 'DISPONIVEL';
    await motoristaModel.atualizarStatus(motoristaId, status, trx);
  }
}

// Busca e bloqueia as linhas para evitar alterações simultâneas
async function bloquearVeiculo(trx: Knex.Transaction, id: number) {
  const veiculo = await trx('veiculos').where({ id }).forUpdate().first();
  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
  if (STATUS_VEICULO_BLOQUEADO.includes(veiculo.status)) {
    throw new AppError(veiculo.status === 'INATIVO' ? 'O veículo está inativo' : 'O veículo está em manutenção', 400);
  }
  return veiculo;
}

async function bloquearMotorista(trx: Knex.Transaction, id: number) {
  const motorista = await trx('motoristas').where({ id }).forUpdate().first();
  if (!motorista) {
    throw new AppError('Motorista não encontrado', 404);
  }
  const conta = motorista.usuario_id == null ? undefined
    : await trx('usuarios as conta_motorista').where({ id: motorista.usuario_id }).forShare().first('ativo', 'removido_em');
  if ((conta && (!conta.ativo || conta.removido_em)) || STATUS_MOTORISTA_BLOQUEADO.includes(motorista.status)) {
    throw new AppError('O motorista não está disponível', 400);
  }
  return motorista;
}

/**
 * Contrato de validade (SCRUM-309): a CNH vale até o fim do dia da validade, inclusive, e precisa
 * cobrir o último dia civil (Brasília) do período previsto. Roda depois do FOR UPDATE do motorista,
 * então uma edição concorrente da CNH (SCRUM-308) espera ou é esperada.
 */
async function garantirCnhValida(trx: Knex.Transaction, motoristaId: number, ultimoDia: string) {
  // Mesma comparação de antes (validade >= último dia), feita no banco sobre a coluna date.
  const cnhValida = await trx('motoristas')
    .where({ id: motoristaId })
    .where('validade_cnh', '>=', ultimoDia)
    .whereRaw('isfinite(validade_cnh)')
    .first('id');
  if (!cnhValida) {
    const motorista: { validade_cnh?: Date | string | null } | undefined = await trx('motoristas')
      .where({ id: motoristaId })
      .first('validade_cnh');
    const validade = dataCivilDoBanco(motorista?.validade_cnh);
    throw new AppError(mensagemCnhVencidaNoPeriodo(validade, ultimoDia), 400, MOTIVO_CNH_VENCIDA_NO_PERIODO, {
      validade_cnh: validade,
      ultimo_dia: ultimoDia,
    });
  }
}

function erroSolicitacaoExpirada(): AppError {
  return new AppError(
    'A solicitação expirou 30 minutos após a saída pretendida e não pode mais ser agendada.',
    409,
    'SOLICITACAO_EXPIRADA',
  );
}

async function criarViagemFrota(
  trx: Knex.Transaction,
  dados: CriarViagemFrotaInput,
  autor: Autor,
  estimativaRoteiroAdm?: ResultadoCalculoRoteiroAdministrativo,
) {
  // 1. Valida a solicitação
  const solicitacao = await trx('solicitacoes_viagem').where({ id: dados.solicitacao_id }).forUpdate().first();
  if (!solicitacao || solicitacao.excluida_em) {
    throw new AppError('Solicitação de viagem não encontrada', 404);
  }
  if (solicitacao.status === 'EXPIRADA') throw erroSolicitacaoExpirada();
  if (solicitacao.status !== 'APROVADA') {
    throw new AppError('Apenas solicitações aprovadas podem ser agendadas', 400);
  }
  const viagemAtiva = await trx('viagens_frota')
    .where({ solicitacao_id: dados.solicitacao_id })
    .whereIn('status', ['AGENDADA', 'EM_ANDAMENTO'])
    .first('id');
  if (viagemAtiva) {
    throw new AppError('A solicitação já possui uma viagem ativa', 409);
  }
  if (await solicitacaoViagemModel.prazoDeAgendamentoVencido(trx, solicitacao.id)) {
    throw erroSolicitacaoExpirada();
  }
  let versaoRoteiroAprovada: number | null = solicitacao.versao_roteiro ?? null;
  if (dados.roteiro_administrativo) {
    if (!env.recursosOperacionais.flags.multiplasParadas) {
      throw new AppError(
        'O planejamento de múltiplas paradas está desativado neste ambiente.',
        404,
        'RECURSO_DESATIVADO',
      );
    }
    const { versao } = await persistirRevisaoRoteiroAdministrativoNaTransacao(
      trx,
      solicitacao,
      dados.roteiro_administrativo,
      autor,
      estimativaRoteiroAdm ?? { metodo: 'INDISPONIVEL', motivo: 'SEM_COORDENADAS' },
      undefined,
    );
    versaoRoteiroAprovada = versao.versao;
  }
  const { inicio, fim } = periodoDaSolicitacao(solicitacao);

  // 2. Valida veiculo
  const veiculo = await bloquearVeiculo(trx, dados.veiculo_id);
  if (veiculo.tipo_frota !== 'ADMINISTRATIVA') {
    throw new AppError('O veículo não pertence à frota administrativa', 400);
  }
  const conflitoVeiculo = await viagensConflitantes(trx, inicio, fim)
    .where('vf.veiculo_id', dados.veiculo_id)
    .first('vf.id');
  if (conflitoVeiculo) {
    throw new AppError('O veículo já possui viagem no período solicitado', 409);
  }

  // 3. Valida motorista
  const motorista = await bloquearMotorista(trx, dados.motorista_id);
  if (motorista.tipo_motorista !== 'FROTA') {
    throw new AppError('O motorista não pertence à frota administrativa', 400);
  }
  await exigirContaMotoristaElegivel(trx, motorista);
  await garantirCnhValida(trx, dados.motorista_id, ultimoDiaDaSolicitacao(solicitacao));
  const conflitoMotorista = await viagensConflitantes(trx, inicio, fim)
    .where('vf.motorista_id', dados.motorista_id)
    .first('vf.id');
  if (conflitoMotorista) {
    throw new AppError('O motorista já possui viagem no período solicitado', 409);
  }

  // Os locks dos recursos podem ter demorado. Confira o prazo junto da gravação.
  if (await solicitacaoViagemModel.prazoDeAgendamentoVencido(trx, solicitacao.id)) {
    throw erroSolicitacaoExpirada();
  }

  // 4. Cria o registro da viagem
  const [viagem] = await trx('viagens_frota')
    .insert({
      solicitacao_id: dados.solicitacao_id,
      veiculo_id: dados.veiculo_id,
      motorista_id: dados.motorista_id,
      status: 'AGENDADA',
      inicio_previsto: inicio,
      fim_previsto: fim,
      ...(versaoRoteiroAprovada !== null ? { versao_roteiro_aprovada: versaoRoteiroAprovada } : {}),
    })
    .returning('id');

  return viagem.id as number;
}

async function alocarOrdemSvo(
  trx: Knex.Transaction,
  dados: AlocarOrdemSvoInput,
  autorId: number,
  ordemReprogramada?: number,
  estimativaRoteiro?: EstimativaRoteiroSvo,
) {
  // 1. Valida a solicitação SVO
  const solicitacao = await trx('solicitacoes_svo').where({ id: dados.solicitacao_id }).forUpdate().first();
  if (!solicitacao || solicitacao.excluida_em) {
    throw new AppError('Solicitação SVO não encontrada', 404);
  }
  if (solicitacao.status !== (ordemReprogramada ? 'EM_ANDAMENTO' : 'CONFIRMADA')) {
    throw new AppError('A solicitação SVO deve estar confirmada antes da alocação', 409);
  }
  const ordemPendente = await trx('ordens_svo')
    .where({ solicitacao_id: dados.solicitacao_id })
    .where({ status: ordemReprogramada ? 'ALOCADA' : 'AGUARDANDO_ALOCACAO' })
    .modify((q) => { if (ordemReprogramada) q.where('id', ordemReprogramada); })
    .forUpdate()
    .first('id', 'equipe_id');
  if (!ordemPendente) {
    throw new AppError('A solicitação SVO não possui ordem aguardando alocação', 409);
  }

  // 2. Valida veiculo e capacidade (RNF10)
  const veiculo = await bloquearVeiculo(trx, dados.veiculo_id);
  if (veiculo.tipo_frota !== 'SVO') {
    throw new AppError('O veículo não pertence à frota SVO', 400);
  }
  if (!Number.isInteger(dados.capacidade_utilizada) || dados.capacidade_utilizada < 1 ||
      dados.capacidade_utilizada > 4 || dados.capacidade_utilizada > veiculo.capacidade_maxima) {
    throw new AppError('O veículo não tem capacidade suficiente', 409);
  }

  // 3. Valida motorista
  const motorista = await bloquearMotorista(trx, dados.motorista_id);
  if (motorista.tipo_motorista !== 'SVO') {
    throw new AppError('O motorista não pertence ao SVO', 400);
  }
  const inicio = new Date(dados.inicio_previsto);
  const fim = new Date(dados.fim_previsto);
  await garantirCnhValida(trx, dados.motorista_id, ultimoDiaDaSolicitacao({
    data_saida_desejada: inicio, data_chegada_desejada: fim,
  }));

  // 4. Valida a equipe, se informada
  const mesmaEquipe = ordemReprogramada !== undefined && ordemPendente.equipe_id === (dados.equipe_id ?? null);
  const designacoesAtuais: { usuario_id: number }[] = mesmaEquipe && dados.integrantes_ids === undefined && dados.equipe_id
    ? await trx('ordens_svo_integrantes').where({ ordem_id: ordemPendente.id })
      .whereNull('revogado_em').select('usuario_id')
    : [];
  const integrantes = dados.integrantes_ids ?? designacoesAtuais.map((d) => d.usuario_id);
  if (dados.equipe_id) {
    const equipe = await trx('equipes_svo').where({ id: dados.equipe_id }).forUpdate().first('id');
    if (!equipe) {
      throw new AppError('Equipe SVO não encontrada', 404);
    }
  }
  await exigirContaMotoristaElegivel(trx, motorista, integrantes);

  const conflitoAdministrativo = await viagensConflitantes(trx, inicio, fim)
    .andWhere((q) => q.where('vf.veiculo_id', dados.veiculo_id).orWhere('vf.motorista_id', dados.motorista_id))
    .first('vf.id');
  if (conflitoAdministrativo) throw new AppError('Um recurso já está reservado no período solicitado', 409, 'CONFLITO_AGENDA');
  const roteiro = dados.roteiro_svo;
  if (roteiro && !env.recursosOperacionais.flags.mapasSvo) {
    throw new AppError(
      'O roteiro compartilhado SVO está desativado neste ambiente.',
      404,
      'RECURSO_DESATIVADO'
    );
  }
  const vinculado = ordemReprogramada ? await deslocamentoDaOrdem(trx, ordemReprogramada, true) : undefined;
  if (vinculado?.tem_roteiro && roteiro?.deslocamentoId !== vinculado.id) {
    throw new AppError('Reprograme a ordem junto ao roteiro que a contém', 409);
  }
  const ordensCompartilhadas = roteiro?.deslocamentoId
    ? await contextoAgendaRoteiroSvo(
      trx,
      roteiro.deslocamentoId,
      dados.veiculo_id,
      dados.motorista_id,
      { inicio, fim },
      ordemReprogramada,
    )
    : undefined;
  const conflitos = await validarAgendaSvo(trx, {
    ordemId: ordemPendente.id, autorId, veiculoId: dados.veiculo_id,
    motoristaId: dados.motorista_id, equipeId: dados.equipe_id, integrantesIds: integrantes, inicio, fim,
    confirmar: dados.confirmar_intervalo_reduzido, token: dados.token_confirmacao,
    deslocamentoId: roteiro?.deslocamentoId, ordensCompartilhadas,
  });

  if (dados.equipe_id || integrantes.length || ordemReprogramada) {
    await atualizarDesignacoesSvo(trx, { ordemId: ordemPendente.id, equipeId: dados.equipe_id ?? null,
      integrantes, lotacao: veiculo.lotacao_cabine, inicio, fim, autorId, ordensCompartilhadas });
  }

  // 5. Aloca a ordem gerada na confirmação, preservando seu identificador.
  await trx('ordens_svo')
    .where({ id: ordemPendente.id })
    .update({
      veiculo_id: dados.veiculo_id,
      motorista_id: dados.motorista_id,
      equipe_id: dados.equipe_id ?? null,
      capacidade_utilizada: dados.capacidade_utilizada,
      inicio_previsto: inicio,
      fim_previsto: fim,
      liberada_em: null,
      status: 'ALOCADA',
    });

  if (roteiro) {
    await salvarRoteiroNoAgendamentoSvo(
      trx,
      ordemPendente.id,
      dados.veiculo_id,
      dados.motorista_id,
      roteiro,
      autorId,
      estimativaRoteiro,
    );
  }
  if (conflitos.length) {
    await registrarAuditoria(trx, autorId, `CONFIRMOU_INTERVALO_SVO ordem=${ordemPendente.id} inicio=${inicio.toISOString()} fim=${fim.toISOString()}`);
    for (const conflito of conflitos) {
      await registrarAuditoria(trx, autorId, `INTERVALO_SVO ordem=${ordemPendente.id} recurso=${conflito.recurso}${conflito.descricao} reserva=${conflito.ordem_id} inicio=${conflito.inicio} fim=${conflito.fim} minutos=${conflito.intervalo_minutos}`);
    }
  }
  return ordemPendente.id as number;
}

async function registrarAuditoria(trx: Knex.Transaction, autorId: number, acao: string) {
  await auditoriaModel.registrar(
    {
      usuario_id: autorId,
      acao,
      modulo: MODULOS_AUDITORIA.VIAGENS,
    },
    trx
  );
}

export async function travarSolicitacaoAntesDaViagemAdministrativa(
  trx: Knex.Transaction,
  viagemId: number,
  modo: 'SHARE' | 'UPDATE',
): Promise<void> {
  // Ordem canônica de bloqueio alinhada aos triggers da SCRUM-280, revisões da SCRUM-281 e paradas da SCRUM-285:
  // sempre travar solicitacoes_viagem antes de viagens_frota para impedir deadlock (40P01).
  const ref = await trx('viagens_frota')
    .where({ id: viagemId })
    .first<{ solicitacao_id: number | null }>('solicitacao_id');
  if (ref?.solicitacao_id == null) return;
  const consulta = trx('solicitacoes_viagem').where({ id: ref.solicitacao_id });
  await (modo === 'UPDATE' ? consulta.forUpdate() : consulta.forShare()).first('id');
}

export async function buscarParaAtualizar(trx: Knex.Transaction, tipo: TipoOperacao, id: number) {
  const viagem = await trx(OPERACOES[tipo].tabela).where({ id }).forUpdate().first();
  if (!viagem) {
    throw new AppError('Viagem não encontrada', 404);
  }
  return viagem;
}

async function detalhar(trx: Knex.Transaction, tipo: TipoOperacao, id: number): Promise<ViagemDetalhada> {
  const viagem = await viagemModel.buscarPorId(tipo, id, trx);
  if (!viagem) {
    throw new AppError('Viagem não encontrada', 404);
  }
  return viagem;
}

export async function registrarCheckpointParadaAdministrativa(
  trx: Knex.Transaction,
  viagemId: number,
  paradaId: number,
  autor: AutorMarcoGps,
  gps: EntradaMarcoGps,
  opcoes?: { sessaoValidada?: SessaoOperacionalValidada; auditorId?: number },
) {
  const executar = async () => {
    await travarSolicitacaoAntesDaViagemAdministrativa(trx, viagemId, 'SHARE');
    const viagem = await buscarParaAtualizar(trx, 'ADMINISTRATIVA', viagemId);
    await garantirAcessoAoRegistro(trx, autor, 'ADMINISTRATIVA', viagem, 'paradas_adm.decidir_confirmacao');
    if (gps.versao === null) throw new AppError('Informe a versão da parada.', 422, 'GPS_MARCO_CONFLITO');
    const marco = { operacao: 'ADMINISTRATIVA', viagemId, etapa: 'PARADA', paradaId, versao: gps.versao } as const;
    await validarParadaDoMarco(trx, marco);
    const parada = await trx('solicitacoes_viagem_paradas')
      .where({ id: paradaId, solicitacao_id: viagem.solicitacao_id }).forShare().first('estado');
    if (parada?.estado !== 'REALIZADA') {
      throw new AppError('A decisão operacional da parada é necessária.', 409, 'GPS_PARADA_SEM_DECISAO');
    }
    const recibo = await prepararReenvioMarco(
      trx,
      autor,
      viagem,
      'ADMINISTRATIVA:PARADA:' + viagemId + ':' + paradaId,
      gps,
      undefined,
      undefined,
      opcoes?.sessaoValidada,
    );
    if (recibo?.existente) return recibo.existente;
    if (viagem.status !== 'EM_ANDAMENTO') throw new AppError('A viagem precisa estar em andamento.', 409);
    const anterior = await trx('checkpoints_gps').where({ viagem_frota_id: viagemId, etapa: 'PARADA', parada_id: paradaId }).first('id');
    if (anterior) throw new AppError('Parada já possui checkpoint.', 409, 'GPS_MARCO_CONFLITO');
    const checkpointId = await gravarMarcoGps(trx, marco, autor, viagem, gps, true, viagem.data_hora_efetiva_saida);
    await registrarAuditoria(trx, opcoes?.auditorId ?? autor.id, 'REGISTROU_CHECKPOINT_PARADA viagem=' + viagemId + ' parada=' + paradaId);
    return recibo!.confirmar(checkpointId);
  };

  if (opcoes?.sessaoValidada && opcoes?.auditorId !== undefined) {
    // O disparo por gestor já teve a sessão HTTP revalidada no chamador; valida sob lock a sessão do motorista titular.
    return executarComSessaoTerceiro(
      {
        usuarioId: autor.id,
        versaoSessao: opcoes.sessaoValidada.versao,
        sessaoExp: Math.floor(opcoes.sessaoValidada.expiraEm / 1000),
      },
      executar,
    );
  }
  return executar();
}

export const viagemService = {
  async consultarPoliticaGps(tipo: TipoOperacao, id: number, autor: AutorMarcoGps) {
    return db.transaction(async trx => {
      if (tipo === 'SVO') await travarAgendaSvo(trx);
      else await travarSolicitacaoAntesDaViagemAdministrativa(trx, id, 'SHARE');
      const viagem = await buscarParaAtualizar(trx, tipo, id);
      await garantirAcessoAoRegistro(trx, autor, tipo, viagem, 'gps.consultar_politica');
      await revalidarAutorGps(trx, autor);
      const modoNova = env.recursosOperacionais.flags.gpsObrigatorio;
      const ligado = tipo === 'SVO' ? await deslocamentoDaOrdem(trx, id, true) : undefined;
      const emCurso = tipo === 'SVO' && !ligado && viagem.veiculo_id
        ? await deslocamentoEmCursoDoVeiculo(trx, viagem.veiculo_id, true)
        : undefined;
      const deslocamento = ligado ?? (emCurso?.motorista_id === viagem.motorista_id && !emCurso?.tem_roteiro ? emCurso : undefined);
      const marco: Marco = tipo === 'SVO'
        ? { operacao: tipo, deslocamentoId: deslocamento?.id ?? 0, etapa: 'SAIDA' }
        : { operacao: tipo, viagemId: id, etapa: 'SAIDA' };
      const atorPolitica = await carregarAutorizacaoTravada(autor.id, trx);
      const opPolitica = operacaoDaFrota(tipo)!;
      const ehGestorPolitica = concessaoDaOperacao(atorPolitica, 'gps.consultar_politica', opPolitica)?.alcance !== 'VINCULADO';
      if (ehGestorPolitica && !atorPolitica.administradorOriginal &&
          !await gestorCompetenteGps(trx, autor.id, marco)) throw new AppError('Gestor sem acesso ao marco.', 403);
      const versao = tipo === 'SVO' && !deslocamento ? null : await versaoAtualMarco(trx, marco);
      const gpsObrigatorio = tipo === 'ADMINISTRATIVA'
        ? viagem.status === 'AGENDADA' ? modoNova : viagem.gps_obrigatorio_na_saida === true
        : !deslocamento || deslocamento.status === 'PLANEJADO' ? modoNova : deslocamento.gps_obrigatorio_na_saida === true;
      const referencia = deslocamento?.status === 'EM_CURSO' && exigeEncerramentoFisicoSvo(deslocamento)
        ? await ordemReferenciaFinalizacaoSvo(trx, deslocamento.id) : undefined;
      return {
        versao, gpsObrigatorio, deslocamentoId: deslocamento?.id ?? null,
        saidaFisicaRegistrada: tipo === 'SVO' ? !!deslocamento && deslocamento.status !== 'PLANEJADO' : !!viagem.data_hora_efetiva_saida,
        ordemReferenciaFinal: referencia && !referencia.pendente ? referencia.referenciaId ?? null : null,
      };
    });
  },
  async registrarChegadaLocalSvo(ordemId: number, autor: AutorMarcoGps, gps?: EntradaMarcoGps) {
    const atorInicial = await carregarAutorizacao(autor.id, db);
    if (concessaoDaOperacao(atorInicial, 'coletas_svo.registrar_chegada', 'SVO')?.alcance !== 'VINCULADO') {
      throw new AppError('Apenas o motorista SVO responsável pode registrar a chegada ao local', 403);
    }
    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);

      const ordem = await buscarParaAtualizar(trx, 'SVO', ordemId);

      await garantirAcessoAoRegistro(trx, autor, 'SVO', ordem, 'coletas_svo.registrar_chegada');
      await garantirMotoristaSvoResponsavel(trx, autor.id, ordem.motorista_id);

      const recibo = await prepararReenvioMarco(trx, autor, ordem, 'SVO:CHEGADA:' + ordemId, gps);
      if (recibo?.existente) return { ...await detalhar(trx, 'SVO', ordemId), marcoGps: recibo.existente };

      if (ordem.status !== 'EM_DESLOCAMENTO') {
        throw new AppError(
          'Apenas coletas em deslocamento podem registrar chegada ao local',
          409
        );
      }

      const deslocamento = await deslocamentoDaOrdem(trx, ordemId, true);
      const checkpointId = deslocamento
        ? await gravarMarcoGps(trx, { operacao: 'SVO', deslocamentoId: deslocamento.id, ordemId, etapa: 'CHEGADA' },
          autor, ordem, gps, deslocamento.gps_obrigatorio_na_saida === true, deslocamento.data_hora_saida)
        : null;
      if (!deslocamento && gps) throw new AppError('Deslocamento físico não identificado.', 409);
      const marcoGps = await recibo?.confirmar(checkpointId);
      if (deslocamento?.tem_roteiro) await registrarEtapaRoteiroSvo(trx, deslocamento.id, ordemId, 'COLETA', autor.id);
      await trx('ordens_svo')
        .where({ id: ordemId })
        .update({ status: 'NO_LOCAL' });

      await registrarAuditoria(
        trx,
        autor.id,
        `CHEGOU_LOCAL_SVO id=${ordemId}`
      );
      // S6 (SCRUM-235): só na central, sem push
      await notificacaoSvoService.publicarChegadaLocal(ordemId, autor.id, trx);

      return { ...await detalhar(trx, 'SVO', ordemId), ...(marcoGps && { marcoGps }) };
    });
  },

  async reprogramarOrdemSvo(id: number, dados: AlocarOrdemSvoInput, autor: Autor) {
    await autorizarOperacaoSvo(db, autor.id, 'coletas_svo.reprogramar', 'Você não tem permissão para gerenciar este tipo de viagem');
    if (dados.roteiro_svo && !env.recursosOperacionais.flags.mapasSvo) {
      throw new AppError(
        'O roteiro compartilhado SVO está desativado neste ambiente.',
        404,
        'RECURSO_DESATIVADO'
      );
    }
    const estimativaRoteiro = dados.roteiro_svo
      ? await estimarRoteiroSvo(dados.roteiro_svo.roteiro)
      : undefined;
    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);
      await autorizarOperacaoSvo(trx, autor.id, 'coletas_svo.reprogramar', 'Você não tem permissão para gerenciar este tipo de viagem');
      const anterior = await buscarParaAtualizar(trx, 'SVO', id);
      if (anterior.status !== 'ALOCADA') throw new AppError('Apenas coletas agendadas podem ser reprogramadas', 409);
      if (dados.solicitacao_id !== anterior.solicitacao_id) throw new AppError('Solicitação não corresponde à ordem', 409);
      const equipeAntes = await notificacaoSvoService.equipeParaAvisos(trx, id);
      await alocarOrdemSvo(trx, dados, autor.id, id, estimativaRoteiro);
      await trx('alertas_atraso_svo').where({ ordem_afetada_id: id }).whereNull('resolvido_em')
        .update({ resolvido_em: trx.fn.now() });
      await sincronizarStatus(trx, anterior.veiculo_id, anterior.motorista_id);
      await sincronizarStatus(trx, dados.veiculo_id, dados.motorista_id);
      await reavaliarFilaSvo(trx, autor.id);
      const acao = `REPROGRAMOU_SVO id=${id} inicio=${dados.inicio_previsto} fim=${dados.fim_previsto} veiculo=${dados.veiculo_id} motorista=${dados.motorista_id} equipe=${dados.equipe_id ?? 'nenhuma'}`;
      const equipeDepois = await notificacaoSvoService.equipeParaAvisos(trx, id);
      if (equipeAntes && equipeDepois) {
        const auditoriaId = await auditoriaModel.registrarComId({
          usuario_id: autor.id, modulo: MODULOS_AUDITORIA.VIAGENS, acao,
        }, trx);
        await notificacaoSvoService.publicarDesignacoes(equipeAntes, equipeDepois, autor.id, trx, auditoriaId);
      } else {
        await registrarAuditoria(trx, autor.id, acao);
      }
      return detalhar(trx, 'SVO', id);
    });
  },
  async consultarAlertasSvo(autor: Autor, pagina: number, limite: number) {
    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);
      await autorizarOperacaoSvo(trx, autor.id, 'coletas_svo.consultar_alertas', 'Você não tem permissão para gerenciar este tipo de viagem');
      await reavaliarFilaSvo(trx, autor.id);
      const consulta = () => trx('alertas_atraso_svo as a')
        .join('ordens_svo as anterior', 'anterior.id', 'a.ordem_em_atraso_id')
        .join('ordens_svo as afetada', 'afetada.id', 'a.ordem_afetada_id')
        .whereNull('a.resolvido_em');
      const [dados, contagem] = await Promise.all([
        consulta()
        .select('a.id', 'a.ordem_em_atraso_id', 'a.ordem_afetada_id', 'a.criado_em',
          'anterior.fim_previsto as fim_previsto_anterior', 'afetada.inicio_previsto as inicio_previsto_afetada')
        .orderBy('afetada.inicio_previsto').orderBy('afetada.id').orderBy('a.id')
        .limit(limite).offset((pagina - 1) * limite),
        consulta().count<{ total: string }[]>({ total: 'a.id' }).first(),
      ]);
      const total = Number(contagem?.total ?? 0);
      return { dados, paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) } };
    });
  },
  async listarOrdensPendentesSvo(autor: Autor, pagina: number, limite: number) {
    await autorizarOperacaoSvo(db, autor.id, 'coletas_svo.consultar_pendentes', 'Você não tem permissão para gerenciar este tipo de viagem');
    return viagemModel.listarOrdensPendentesSvo(pagina, limite);
  },
  async listarMinhasAdministrativas(autor: Autor, pagina: number, limite: number) {
    exigirCapacidade(
      await carregarAutorizacao(autor.id, db),
      'viagens.consultar_proprias',
      { operacao: 'ADM', titularId: autor.id },
      'Você não tem permissão para esta consulta',
    );
    return viagemModel.listarAdministrativasDoSolicitante(autor.id, pagina, limite);
  },
  async listar(autor: Autor): Promise<ViagemDetalhada[]> {
    const ator = await carregarAutorizacao(autor.id, db);
    const frotasGerenciais = await frotasGerenciaisAutorizadas(db, ator, 'viagens.consultar');
    const frotasVinculadas: TipoOperacao[] = [
      ...(!frotasGerenciais.includes('ADMINISTRATIVA') && permiteCapacidade(ator, 'viagens.consultar', { operacao: 'ADM', vinculado: true })
        ? (['ADMINISTRATIVA'] as const) : []),
      ...(!frotasGerenciais.includes('SVO') && permiteCapacidade(ator, 'viagens.consultar', { operacao: 'SVO', vinculado: true })
        ? (['SVO'] as const) : []),
    ];
    if (!frotasGerenciais.length && !frotasVinculadas.length) {
      throw new AppError('Você não tem permissão para consultar viagens', 403);
    }

    const listas: ViagemDetalhada[] = [];
    if (frotasGerenciais.length) {
      listas.push(...await viagemModel.listar(frotasGerenciais));
    }
    if (frotasVinculadas.length) {
      listas.push(...await viagemModel.listar(frotasVinculadas, autor.id));
    }
    if (!listas.length || !frotasGerenciais.includes('ADMINISTRATIVA')) return listas;

    const concessaoReprogramar = concessaoDaOperacao(ator, 'viagens.reprogramar_adm', 'ADM');
    const reprogramarTodas = concessaoReprogramar?.alcance === 'OPERACAO';
    const unidades = concessaoReprogramar?.alcance === 'UNIDADES'
      ? await unidadeModel.idsDasUnidadesDoGestor(autor.id) : [];
    return listas.map((v) => v.tipo_operacao === 'ADMINISTRATIVA' ? {
      ...v,
      pode_reprogramar: v.status === 'AGENDADA' && !v.data_hora_efetiva_saida && !v.data_hora_efetiva_chegada &&
        (reprogramarTodas || (concessaoReprogramar?.alcance === 'UNIDADES' && v.unidade_id != null && unidades.includes(v.unidade_id))),
    } : v);
  },
  // A6: somente o período muda; os recursos, a aprovação, as evidências e os horários reais permanecem.
  async reprogramarAdministrativa(id: number, dados: ReprogramarViagemAdministrativaInput, autor: Autor): Promise<ViagemDetalhada> {
    if (!concessaoDaOperacao(await carregarAutorizacao(autor.id, db), 'viagens.reprogramar_adm', 'ADM')) {
      throw new AppError('Sem permissão para reprogramar', 403);
    }
    if (dados.tipo_operacao !== 'ADMINISTRATIVA') throw new AppError('Operação inválida', 400);
    const inicio = new Date(dados.inicio_previsto);
    const fim = new Date(dados.fim_previsto);
    if (!Number.isFinite(inicio.getTime()) || !Number.isFinite(fim.getTime()) || fim <= inicio) {
      throw new AppError('O término planejado deve ser posterior ao início', 400);
    }
    return db.transaction(async (trx) => {
      await travarSolicitacaoAntesDaViagemAdministrativa(trx, id, 'SHARE');
      const viagem = await buscarParaAtualizar(trx, 'ADMINISTRATIVA', id);
      const solicitacao = await trx('solicitacoes_viagem').where({ id: viagem.solicitacao_id }).first();
      if (!solicitacao) throw new AppError('Solicitação da viagem não encontrada', 404);
      // A competência geral para analisar solicitações não concede reprogramação de unidade alheia.
      const ator = await carregarAutorizacaoTravada(autor.id, trx);
      const concessao = concessaoDaOperacao(ator, 'viagens.reprogramar_adm', 'ADM');
      const unidadeAssociada = concessao?.alcance === 'UNIDADES' && solicitacao.unidade_id != null
        ? Boolean(await trx('gestores_unidades')
            .where({ unidade_id: solicitacao.unidade_id, usuario_id: autor.id }).forShare().first('unidade_id'))
        : undefined;
      exigirCapacidade(
        ator,
        'viagens.reprogramar_adm',
        { operacao: 'ADM', unidadeAssociada },
        concessao?.alcance === 'UNIDADES'
          ? 'Você não tem autorização para reprogramar esta unidade'
          : 'Sem permissão para reprogramar',
      );
      const chave = dados.chave_idempotencia.toLowerCase();
      const anterior = await trx('reprogramacoes_viagem_frota').where({ viagem_id: id, chave }).first();
      if (anterior) {
        if (anterior.autor_id !== autor.id || anterior.versao_esperada !== dados.versao_programacao ||
          new Date(anterior.inicio_previsto).getTime() !== inicio.getTime() ||
          new Date(anterior.fim_previsto).getTime() !== fim.getTime()) {
          throw new AppError('Chave de reprogramação já utilizada com outros dados', 409);
        }
        // Mesmo se a viagem foi reprogramada novamente, o retry nunca reaplica o comando.
        return detalhar(trx, 'ADMINISTRATIVA', id);
      }
      if (viagem.status !== 'AGENDADA' || solicitacao.status !== 'AGENDADA' ||
          viagem.data_hora_efetiva_saida != null || viagem.data_hora_efetiva_chegada != null) {
        throw new AppError('Somente viagens agendadas e ainda não iniciadas podem ser reprogramadas', 409);
      }
      if (viagem.versao_programacao !== dados.versao_programacao) {
        throw new AppError('A programação mudou. Atualize a viagem antes de tentar novamente.', 409, 'PROGRAMACAO_DESATUALIZADA');
      }
      const periodo = periodoDaSolicitacao({
        data_saida_desejada: viagem.inicio_previsto ?? solicitacao.data_saida_desejada,
        data_chegada_desejada: viagem.fim_previsto ?? solicitacao.data_chegada_desejada,
      });
      const mudou = periodo.inicio.getTime() !== inicio.getTime() || periodo.fim.getTime() !== fim.getTime();
      let auditoriaId: number | null = null;
      if (mudou) {
        // Mesma ordem e mesmas linhas bloqueadas pela criação/alocação e início: veículo, motorista.
        // A viagem está bloqueada desde a leitura, portanto cancelamento/início e retries são serializados.
        const veiculo = await bloquearVeiculo(trx, viagem.veiculo_id);
        if (veiculo.tipo_frota !== 'ADMINISTRATIVA') throw new AppError('Veículo fora da frota administrativa', 400);
        const motorista = await bloquearMotorista(trx, viagem.motorista_id);
        if (motorista.tipo_motorista !== 'FROTA') throw new AppError('Motorista fora da frota administrativa', 400);
        await exigirContaMotoristaElegivel(trx, motorista);
        await garantirCnhValida(trx, viagem.motorista_id, ultimoDiaDaSolicitacao({
          data_saida_desejada: inicio, data_chegada_desejada: fim,
        }));
        const conflito = () => viagensConflitantes(trx, inicio, fim).whereNot('vf.id', id);
        if (await conflito().where('vf.veiculo_id', viagem.veiculo_id).first('vf.id')) {
          throw new AppError('O veículo já possui viagem no período planejado', 409, 'CONFLITO_AGENDA');
        }
        if (await conflito().where('vf.motorista_id', viagem.motorista_id).first('vf.id')) {
          throw new AppError('O motorista já possui viagem no período planejado', 409, 'CONFLITO_AGENDA');
        }
        // Evidências e exceções são vinculadas ao mesmo registro, condutor, veículo e fase.
        // Nenhum desses vínculos muda: preserva-se a autorização e a validade original das evidências.
        await trx('viagens_frota').where({ id }).update({
          inicio_previsto: inicio, fim_previsto: fim, versao_programacao: viagem.versao_programacao + 1,
        });
        auditoriaId = await auditoriaModel.registrarComId({
          usuario_id: autor.id, modulo: MODULOS_AUDITORIA.VIAGENS,
          acao: `REPROGRAMOU_VIAGEM id=${id} antes=${periodo.inicio.toISOString()}/${periodo.fim.toISOString()} depois=${inicio.toISOString()}/${fim.toISOString()}`,
        }, trx);
        if (configNotificacoes.ativas) {
          const destinatarios = await buscarDestinatariosViagemAdministrativa(trx, id);
          const avisos = montarAvisosViagemReprogramada(id, `auditoria:${auditoriaId}`);
          await publicarNotificacao(trx, prepararEventoViagem(id, avisos.motorista, autor.id, destinatarios.motorista));
          const motoristas = new Set(destinatarios.motorista);
          await publicarNotificacao(trx, prepararEventoViagem(id, avisos.solicitante, autor.id,
            destinatarios.solicitante.filter((uid) => !motoristas.has(uid))));
        }
      }
      // Persiste inclusive a resposta sem alteração: retry posterior não se transforma em mudança.
      await trx('reprogramacoes_viagem_frota').insert({
        viagem_id: id, chave, autor_id: autor.id, versao_esperada: dados.versao_programacao,
        inicio_previsto: inicio, fim_previsto: fim, auditoria_id: auditoriaId,
      });
      return detalhar(trx, 'ADMINISTRATIVA', id);
    });
  },

  async criar(dados: CriarViagemInput, autor: Autor, aoAutorizar?: (tipo: TipoOperacao) => void): Promise<ViagemDetalhada> {
    await autorizarNaFrota(db, autor.id, 'viagens.agendar', dados.tipo_operacao, 'Você não tem permissão para gerenciar este tipo de viagem');
    aoAutorizar?.(dados.tipo_operacao);
    let estimativaRoteiro: EstimativaRoteiroSvo | undefined;
    let estimativaRoteiroAdm: ResultadoCalculoRoteiroAdministrativo | undefined;
    if (dados.tipo_operacao === 'SVO' && dados.roteiro_svo) {
      if (!env.recursosOperacionais.flags.mapasSvo) {
        throw new AppError(
          'O roteiro compartilhado SVO está desativado neste ambiente.',
          404,
          'RECURSO_DESATIVADO'
        );
      }
      estimativaRoteiro = await estimarRoteiroSvo(dados.roteiro_svo.roteiro);
    }
    if (dados.tipo_operacao === 'ADMINISTRATIVA' && dados.roteiro_administrativo) {
      if (!env.recursosOperacionais.flags.multiplasParadas) {
        throw new AppError(
          'O planejamento de múltiplas paradas está desativado neste ambiente.',
          404,
          'RECURSO_DESATIVADO'
        );
      }
      await preValidarGestorSolicitacaoRoteiro(dados.solicitacao_id, autor);
      estimativaRoteiroAdm = await estimarRoteiroAdministrativo(dados.roteiro_administrativo.roteiro);
    }

    return db.transaction(async (trx) => {
      const id =
        dados.tipo_operacao === 'SVO'
          ? (await travarAgendaSvo(trx), await alocarOrdemSvo(trx, dados, autor.id, undefined, estimativaRoteiro))
          : await criarViagemFrota(trx, dados, autor, estimativaRoteiroAdm);

      // Veículo → RESERVADO e motorista → DESIGNADO
      await sincronizarStatus(trx, dados.veiculo_id, dados.motorista_id);
      await atualizarSolicitacao(
        trx,
        dados.tipo_operacao,
        dados.solicitacao_id,
        OPERACOES[dados.tipo_operacao].solicitacaoAtendida
      );
      if (dados.tipo_operacao === 'SVO') {
        await reavaliarFilaSvo(trx, autor.id);
        // S3 (SCRUM-234): motorista e integrantes designados, individualmente
        await notificacaoSvoService.publicarDesignacoes(null, await notificacaoSvoService.equipeParaAvisos(trx, id), autor.id, trx);
      }

      await registrarAuditoria(
        trx,
        autor.id,
        `${dados.tipo_operacao === 'SVO' ? 'ALOCOU_ORDEM_SVO' : 'CRIOU_VIAGEM'} tipo=${dados.tipo_operacao} id=${id} veiculo=${dados.veiculo_id} motorista=${dados.motorista_id}`
      );

      if (dados.tipo_operacao === 'ADMINISTRATIVA' && configNotificacoes.ativas) {
        const destinatarios = await buscarDestinatariosViagemAdministrativa(trx, id);
        const aviso = montarAvisoViagemAgendada(id);
        await publicarNotificacao(
          trx,
          prepararEventoViagem(id, aviso, autor.id, destinatarios.motorista)
        );
      }

      return detalhar(trx, dados.tipo_operacao, id);
    });
  },

  // evidenciaId: foto do odômetro enviada antes em POST /evidencias-odometro (SCRUM-208)
  async iniciarViagem(tipo: TipoOperacao, viagemId: number, kmInicial: number, autor: AutorMarcoGps, evidenciaId?: number, gps?: EntradaMarcoGps) {
    const operacao = OPERACOES[tipo];
    const operacaoRbac = operacaoDaFrota(tipo);
    const atorInicial = await carregarAutorizacao(autor.id, db);
    const concessaoInicial = operacaoRbac ? concessaoDaOperacao(atorInicial, 'viagens.iniciar', operacaoRbac) : undefined;
    if (!concessaoInicial || (tipo === 'SVO' && concessaoInicial.alcance !== 'VINCULADO')) {
      throw new AppError('Você não tem permissão para gerenciar este tipo de viagem', 403);
    }

    return db.transaction(async (trx) => {
      if (tipo === 'SVO') {
        await travarAgendaSvo(trx);
      } else {
        await travarSolicitacaoAntesDaViagemAdministrativa(trx, viagemId, 'SHARE');
      }
      let viagem = await buscarParaAtualizar(trx, tipo, viagemId);
      await garantirAcessoAoRegistro(trx, autor, tipo, viagem, 'viagens.iniciar');
      if (tipo === 'SVO') await garantirMotoristaSvoResponsavel(trx, autor.id, viagem.motorista_id);
      const recibo = await prepararReenvioMarco(trx, autor, viagem, tipo + ':SAIDA:' + viagemId, gps, kmInicial, evidenciaId);
      if (recibo?.existente) return { ...await detalhar(trx, tipo, viagemId), marcoGps: recibo.existente };

      if (viagem.status !== operacao.agendada) {
        throw new AppError('Apenas viagens agendadas podem ser iniciadas', 400);
      }
      if (tipo === 'SVO') {
        await reavaliarFilaSvo(trx, autor.id);
        viagem = await buscarParaAtualizar(trx, tipo, viagemId);
      }
      if (tipo === 'SVO' && viagem.inicio_previsto && !viagem.liberada_em) {
        throw new AppError('Coleta ainda não liberada: verifique prioridade e disponibilidade dos recursos', 409);
      }

      // A saída só pode ser registrada com destino definido (BL18), independentemente da interface
      const colunasSolicitacao = tipo === 'ADMINISTRATIVA'
        ? [operacao.colunaDestino, 'versao_roteiro']
        : [operacao.colunaDestino];
      const solicitacao = await trx(operacao.tabelaSolicitacao)
        .where({ id: viagem.solicitacao_id })
        .first(...colunasSolicitacao);
      const destino = solicitacao?.[operacao.colunaDestino];
      if (typeof destino !== 'string' || destino.trim() === '') {
        throw new AppError('Informe o destino antes de registrar a saída do veículo', 400);
      }

      // Valida veiculo e quilometragem
      const veiculo = await bloquearVeiculo(trx, viagem.veiculo_id);
      if (await manutencaoModel.temManutencaoAtiva(viagem.veiculo_id, undefined, trx)) {
        throw new AppError('O veículo está em manutenção', 400);
      }
      if (kmInicial < veiculo.km_atual) {
        throw new AppError(
          `O km inicial não pode ser menor que o km atual do veículo (${veiculo.km_atual})`,
          400
        );
      }
      await exigirContaMotoristaElegivel(trx, await bloquearMotorista(trx, viagem.motorista_id));

      // Na frota administrativa, o veículo e o motorista fazem uma viagem por vez.
      // No SVO, as ordens alocadas no mesmo veículo seguem juntas.
      if (tipo === 'ADMINISTRATIVA') {
        if ((await situacaoDoRecurso(trx, 'veiculo_id', viagem.veiculo_id)).emAndamento) {
          throw new AppError('O veículo já está em outra viagem em andamento', 409);
        }
        if ((await situacaoDoRecurso(trx, 'motorista_id', viagem.motorista_id)).emAndamento) {
          throw new AppError('O motorista já está em outra viagem em andamento', 409);
        }
      }

      const gpsObrigatorio = env.recursosOperacionais.flags.gpsObrigatorio;
      const deslocamentoAnterior = tipo === 'SVO' && (gpsObrigatorio || gps)
        ? await deslocamentoDaOrdem(trx, viagemId, true) ?? await deslocamentoEmCursoDoVeiculo(trx, viagem.veiculo_id, true)
        : undefined;
      const primeiraSaida = deslocamentoAnterior?.status !== 'EM_CURSO';

      // Foto da saída: confirmada na mesma transação, ou a transição não acontece
      const evidenciaSaida = await registrarEvidenciaNaTransicao(trx, {
        tipo, viagemId, viagem, fase: 'SAIDA', km: kmInicial, evidenciaId, autorId: autor.id,
      });

      let checkpointId: number | null = null;
      if (tipo === 'ADMINISTRATIVA') {
        checkpointId = await gravarMarcoGps(trx, { operacao: tipo, viagemId, etapa: 'SAIDA' }, autor, viagem, gps,
          gpsObrigatorio, viagem.gps_marco_disponivel_em, evidenciaSaida);
      } else if (gpsObrigatorio || gps) {
        const deslocamento = await deslocamentoDaOrdem(trx, viagemId, true);
        if (!deslocamento) throw new AppError('Deslocamento físico não identificado.', 409);
        if (primeiraSaida) {
          checkpointId = await gravarMarcoGps(trx, { operacao: tipo, deslocamentoId: deslocamento.id, etapa: 'SAIDA' },
            autor, viagem, gps, gpsObrigatorio, viagem.gps_marco_disponivel_em ?? viagem.data_hora_chamado, evidenciaSaida, viagemId);
          if (gpsObrigatorio) await trx('deslocamentos_svo').where({ id: deslocamento.id }).update({ gps_obrigatorio_na_saida: true });
        } else if (gps?.evidencia) {
          throw new AppError('A saída física do deslocamento já foi registrada.', 409, 'GPS_MARCO_CONFLITO');
        }
      }
      const marcoGps = await recibo?.confirmar(checkpointId);
      // Atualiza a viagem
      const versaoRoteiroInicio = tipo === 'ADMINISTRATIVA' && typeof solicitacao?.versao_roteiro === 'number'
        ? solicitacao.versao_roteiro
        : undefined;
      await trx(operacao.tabela)
        .where({ id: viagemId })
        .update({
          status: operacao.emAndamento,
          km_inicial: kmInicial,
          ...(tipo === 'ADMINISTRATIVA' && gpsObrigatorio && { gps_obrigatorio_na_saida: true }),
          ...(versaoRoteiroInicio !== undefined && { versao_roteiro_inicio: versaoRoteiroInicio }),
          ...(operacao.colunaSaida && { [operacao.colunaSaida]: new Date() }),
        });

      // Veículo → EM_USO e motorista → EM_VIAGEM
      await sincronizarStatus(trx, viagem.veiculo_id, viagem.motorista_id);

      await registrarAuditoria(trx, autor.id,
        `INICIOU_VIAGEM tipo=${tipo} id=${viagemId} km_inicial=${kmInicial}${evidenciaSaida ? ` evidencia=${evidenciaSaida}` : ''}`);

      if (tipo === 'ADMINISTRATIVA' && configNotificacoes.ativas) {
        const destinatarios = await buscarDestinatariosViagemAdministrativa(trx, viagemId);
        const avisos = montarAvisosAndamentoViagem(viagemId, 'INICIADA');

        await publicarNotificacao(
          trx,
          prepararEventoViagem(viagemId, avisos.gestor, autor.id, destinatarios.gestores)
        );

        const gestores = new Set(destinatarios.gestores);
        const solicitantes = destinatarios.solicitante.filter(id => !gestores.has(id));

        await publicarNotificacao(
          trx,
          prepararEventoViagem(viagemId, avisos.solicitante, autor.id, solicitantes)
        );
      }

      return { ...await detalhar(trx, tipo, viagemId), ...(marcoGps && { marcoGps }) };
    });
  },

  async finalizarViagem(tipo: TipoOperacao, viagemId: number, kmFinal: number, autor: AutorMarcoGps, evidenciaId?: number, gps?: EntradaMarcoGps) {
    const operacao = OPERACOES[tipo];
    const operacaoRbac = operacaoDaFrota(tipo);
    const atorInicial = await carregarAutorizacao(autor.id, db);
    const concessaoInicial = operacaoRbac ? concessaoDaOperacao(atorInicial, 'viagens.finalizar', operacaoRbac) : undefined;
    if (!concessaoInicial || (tipo === 'SVO' && concessaoInicial.alcance !== 'VINCULADO')) {
      throw new AppError('Você não tem permissão para gerenciar este tipo de viagem', 403);
    }

    return db.transaction(async (trx) => {
      if (tipo === 'SVO') await travarAgendaSvo(trx);
      else await travarSolicitacaoAntesDaViagemAdministrativa(trx, viagemId, 'UPDATE');
      const viagem = await buscarParaAtualizar(trx, tipo, viagemId);
      await garantirAcessoAoRegistro(trx, autor, tipo, viagem, 'viagens.finalizar');
      if (tipo === 'SVO') await garantirMotoristaSvoResponsavel(trx, autor.id, viagem.motorista_id);
      const recibo = await prepararReenvioMarco(trx, autor, viagem, tipo + ':FINALIZAR:' + viagemId, gps, kmFinal, evidenciaId);
      if (recibo?.existente) return { ...await detalhar(trx, tipo, viagemId), marcoGps: recibo.existente };

      const emAndamento = tipo === 'SVO' ? ordemSvoEmCurso(viagem.status) : viagem.status === operacao.emAndamento;
      if (!emAndamento) {
        throw new AppError('Apenas viagens em andamento podem ser finalizadas', 400);
      }

      // A quilometragem final é validada aqui, independentemente da interface (BL17)
      if (viagem.km_inicial === null || viagem.km_inicial === undefined) {
        throw new AppError('A viagem não possui km inicial registrado', 409);
      }
      if (kmFinal < viagem.km_inicial) {
        throw new AppError(`O km final não pode ser menor que o km inicial (${viagem.km_inicial})`, 400);
      }

      // Foto da chegada: confirmada na mesma transação, ou a transição não acontece
      const transicao = {
        tipo, viagemId, viagem, fase: 'CHEGADA' as const, km: kmFinal, evidenciaId, autorId: autor.id,
      };
      const deslocamento = tipo === 'SVO' ? await deslocamentoDaOrdem(trx, viagemId, true) : undefined;
      const conclusaoFisicaSeparada = deslocamento && exigeEncerramentoFisicoSvo(deslocamento);
      if (deslocamento?.gps_obrigatorio_na_saida && viagem.status !== 'NO_LOCAL') {
        throw new AppError('Registre a chegada ao local antes de entregar a ordem.', 409);
      }
      if (conclusaoFisicaSeparada && evidenciaId !== undefined) {
        throw new AppError('Informe a foto de chegada somente na finalização física do deslocamento', 409);
      }
      const evidenciaChegada = conclusaoFisicaSeparada ? undefined : await registrarEvidenciaNaTransicao(trx, transicao);
      const alvoGps = deslocamento ?? (tipo === 'SVO' && gps ? await deslocamentoDaOrdem(trx, viagemId, true) : undefined);
      if (tipo === 'SVO' && gps && !alvoGps) throw new AppError('Deslocamento físico não identificado.', 409);
      const checkpointId = tipo === 'ADMINISTRATIVA'
        ? await gravarMarcoGps(trx, { operacao: tipo, viagemId, etapa: 'FINAL' }, autor, viagem, gps,
          viagem.gps_obrigatorio_na_saida === true, viagem.data_hora_efetiva_saida, evidenciaChegada)
        : alvoGps
          ? await gravarMarcoGps(trx, { operacao: tipo, etapa: 'ENTREGA', deslocamentoId: alvoGps.id, ordemId: viagemId },
            autor, viagem, gps, alvoGps.gps_obrigatorio_na_saida === true, viagem.data_hora_saida)
          : null;
      const marcoGps = await recibo?.confirmar(checkpointId);
      if (conclusaoFisicaSeparada && deslocamento) await validarProgressaoOdometroSvo(trx, deslocamento, kmFinal);
      if (deslocamento?.tem_roteiro) {
        await registrarEtapaRoteiroSvo(trx, deslocamento.id, viagemId, 'ENTREGA', autor.id);
      }

      // Atualiza a viagem
      const agoraConclusao = new Date();
      await trx(operacao.tabela)
        .where({ id: viagemId })
        .update({
          status: 'CONCLUIDA',
          km_final: kmFinal,
          [operacao.colunaChegada]: agoraConclusao,
        });
      // Prazo de guarda das fotos (12 meses) conta da conclusão real
      const conclusao = await concluirOperacao(trx, transicao);

      // Atualiza km do veiculo sem reduzir o valor já registrado
      await trx('veiculos')
        .where({ id: viagem.veiculo_id })
        .update({ km_atual: trx.raw('GREATEST(km_atual, ?)', [kmFinal]) });

      // Veículo e motorista voltam para DISPONIVEL (ou RESERVADO/DESIGNADO, se houver outra viagem agendada)
      await sincronizarStatus(trx, viagem.veiculo_id, viagem.motorista_id);
      await atualizarSolicitacao(trx, tipo, viagem.solicitacao_id, operacao.solicitacaoConcluida);
      if (tipo === 'SVO') {
        const solSvo = await trx('solicitacoes_svo')
          .where({ id: viagem.solicitacao_id })
          .first('canal_origem');
        if (solSvo?.canal_origem === 'EXTERNA') {
          await acompanhamentoExternoSvoModel.registrarEncerramentoOperacional(
            viagem.solicitacao_id,
            agoraConclusao,
            trx
          );
        }
        await trx('alertas_atraso_svo').where({ ordem_em_atraso_id: viagemId })
          .whereNull('resolvido_em').update({ resolvido_em: trx.fn.now() });
        await reavaliarFilaSvo(trx, autor.id);
        // S7 (SCRUM-235): uma vez por deslocamento físico, quando a última ordem termina. Sem push
        if (conclusao) await notificacaoSvoService.publicarConclusaoColeta(conclusao, viagemId, autor.id, trx);
        else await notificacaoSvoService.avisarProximoPedidoDoDeslocamento(viagemId, 'CHEGADA', trx);
      }

      await registrarAuditoria(trx, autor.id,
        `FINALIZOU_VIAGEM tipo=${tipo} id=${viagemId} km_final=${kmFinal}${evidenciaChegada ? ` evidencia=${evidenciaChegada}` : ''}`);

      if (tipo === 'ADMINISTRATIVA' && configNotificacoes.ativas) {
        const destinatarios = await buscarDestinatariosViagemAdministrativa(trx, viagemId);
        const avisos = montarAvisosAndamentoViagem(viagemId, 'FINALIZADA');

        await publicarNotificacao(
          trx,
          prepararEventoViagem(via…5326 tokens truncated… { id: number; equipe_id: number; perfil: string; ativo: boolean; desvinculado_em: Date | null }[];
  equipe?: object;
  outrasViagens: Record<
    'veiculo_id' | 'motorista_id',
    { em_andamento: boolean; agendada: boolean }
  >;
  inserts: { tabela: string; valores: Record<string, unknown> }[];
  updates: { tabela: string; valores: Record<string, unknown> }[];
}

const { mockDb, mockTrx, ref } = vi.hoisted(() => {
  const trx = Object.assign(vi.fn(), { raw: vi.fn(), fn: { now: () => new Date('2099-01-01T00:00:00Z') } });

  return {
    mockTrx: trx,
    mockDb: {
      transaction: vi.fn(async (callback: Function) => callback(trx)),
    },
    ref: { estado: undefined as unknown as Estado },
  };
});

vi.mock('../config/database', () => ({
  db: mockDb,
}));
vi.mock('../models/unidadeModel', () => ({
  unidadeModel: {
    estaAssociadoPorNome: vi.fn(async () => true),
    idsDasUnidadesDoGestor: vi.fn(async () => [3]),
  },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa((id) => {
      if (id === 1 || id === 201) return 'ADMINISTRADOR';
      if (id === 3 || id === 5 || id === 43 || id === 203) return 'GESTOR_FROTA';
      if (id === 4 || id === 42 || id === 202) return 'GESTOR_SVO';
      if (id === 40 || id === 205) return 'SOLICITANTE';
      if (id === 99) return 'MOTORISTA_SVO';
      if (id === 204) return 'MOTORISTA_FROTA';
      if (id === 30) return 'MOTORISTA_FROTA';
      if (id === 31) return 'MOTORISTA_SVO';
      return undefined;
    }),
  };
});
vi.mock('../services/filaSvoService', () => ({ reavaliarFilaSvo: vi.fn() }));
vi.mock('../services/publicacaoNotificacoes', () => ({
  publicarNotificacao: vi.fn(async () => ({ criadas: 1 })),
}));
// A suíte unitária administrativa não simula tabelas de notificações SVO.
// As suítes HTTP/PostgreSQL S3-S8 validam o serviço real sem esse mock.
vi.mock('../services/notificacaoSvoService', () => ({
  notificacaoSvoService: {
    equipeParaAvisos: vi.fn(async () => null),
    publicarDesignacoes: vi.fn(),
    publicarCancelamento: vi.fn(),
    publicarChegadaLocal: vi.fn(),
    publicarConclusaoColeta: vi.fn(),
    avisarProximoPedidoDoDeslocamento: vi.fn(),
  },
}));
// O vínculo das fotos do odômetro tem testes próprios (evidenciaOdometroTransicao.test.ts)
vi.mock('../services/evidenciaOdometroTransicao', () => ({
  registrarEvidenciaNaTransicao: vi.fn(async () => undefined),
  deslocamentoDaOrdem: vi.fn().mockResolvedValue(undefined),
  concluirOperacao: vi.fn(async () => undefined),
}));

vi.mock('../models/veiculoModel', () => ({
  veiculoModel: { atualizarStatus: vi.fn() },
}));

vi.mock('../models/motoristaModel', () => ({
  motoristaModel: { atualizarStatus: vi.fn() },
}));

vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar: vi.fn() },
  MODULOS_AUDITORIA: { VIAGENS: 'VIAGENS' },
}));

vi.mock('../models/viagemModel', () => ({
  viagemModel: {
    listar: vi.fn().mockResolvedValue([]),
    listarAdministrativasDoSolicitante: vi.fn().mockResolvedValue({ dados: [], paginacao: {} }),
    buscarPorId: vi.fn(async (tipo: string, id: number) => ({
      id,
      tipo_operacao: tipo,
    })),
  },
}));

import { reavaliarFilaSvo } from '../services/filaSvoService';
import { registrarEvidenciaNaTransicao, concluirOperacao } from '../services/evidenciaOdometroTransicao';
import { viagemService } from '../services/viagemService';
import { publicarNotificacao } from '../services/publicacaoNotificacoes';
import { veiculoModel } from '../models/veiculoModel';
import { motoristaModel } from '../models/motoristaModel';
import { auditoriaModel } from '../models/auditoriaModel';
import { viagemModel } from '../models/viagemModel';

describe('Consulta própria administrativa', () => {
  it('repassa ao modelo o ID autenticado e a paginação', async () => {
    await viagemService.listarMinhasAdministrativas({ id: 42, perfil: PERFIS.GESTOR_SVO }, 2, 10);
    expect(viagemModel.listarAdministrativasDoSolicitante).toHaveBeenCalledWith(42, 2, 10);
  });

  it('nega outros perfis mesmo se o serviço for chamado diretamente', async () => {
    await expect(viagemService.listarMinhasAdministrativas(
      { id: 43, perfil: PERFIS.GESTOR_FROTA }, 1, 20,
    )).rejects.toMatchObject({ statusCode: 403 });
  });
});

const temChamada = (
  chamadas: Chamada[],
  metodo: string,
  primeiroArgumento?: unknown
) =>
  chamadas.some(
    ([m, args]) =>
      m === metodo &&
      (primeiroArgumento === undefined ||
        args[0] === primeiroArgumento)
  );

function filtrarLinhas<T extends object>(linhas: T[], chamadas: Chamada[]): T[] {
  return linhas.filter((linha) => {
    const valor = (campo: unknown) => linha[campo as keyof T];
    const corresponde = ([metodo, [campo, criterio]]: Chamada): boolean => {
      switch (metodo) {
        case 'where':
        case 'orWhere':
          return typeof campo === 'string'
            ? valor(campo) === criterio
            : Object.entries(campo as object).every(([chave, esperado]) => valor(chave) === esperado);
        case 'whereNot':
          return !Object.entries(campo as object).every(([chave, esperado]) => valor(chave) === esperado);
        case 'whereIn':
        case 'orWhereIn':
          return (criterio as unknown[]).includes(valor(campo));
        case 'whereNull':
          return valor(campo) === null;
        case 'andWhere':
          return (campo as Chamada[]).some(corresponde);
        default:
          return true;
      }
    };
    return chamadas.every(corresponde);
  });
}

function responder(
  tabela: string,
  chamadas: Chamada[],
  terminal: 'first' | 'await'
) {
  const estado = ref.estado;

  if (temChamada(chamadas, 'insert')) {
    return [{ id: 99 }];
  }

  if (temChamada(chamadas, 'update')) {
    const [, [valores]] = chamadas.find(
      ([m]) => m === 'update'
    )!;

    estado.updates.push({
      tabela,
      valores: valores as Record<string, unknown>,
    });

    return 1;
  }

  switch (tabela) {
    case 'solicitacoes_viagem':
      if (temChamada(chamadas, 'where', 'data_saida_desejada')) {
        return estado.resultadosPrazo?.shift() ? estado.solicitacao : undefined;
      }
      return estado.solicitacao;

    case 'solicitacoes_svo':
      return estado.solicitacaoSvo;

    case 'equipes_svo':
      return estado.equipe;
    case 'ordens_svo_integrantes':
      return filtrarLinhas(estado.designacoes, chamadas);
    case 'equipes_svo_integrantes as v':
      return filtrarLinhas(estado.vinculos.map((vinculo) => ({
        'v.equipe_id': vinculo.equipe_id,
        'u.perfil': vinculo.perfil,
        'u.ativo': vinculo.ativo,
        'v.desvinculado_em': vinculo.desvinculado_em,
        'u.id': vinculo.id,
        id: vinculo.id,
      })), chamadas);

    case 'usuarios as conta_motorista':
      return { ativo: true, removido_em: null };

    case 'usuarios': {
      if (temChamada(chamadas, 'forShare') && !temChamada(chamadas, 'whereIn', 'id')) {
        const motorista = estado.motorista;
        const perfil = motorista?.tipo_motorista === 'SVO' ? PERFIS.MOTORISTA_SVO : PERFIS.MOTORISTA_FROTA;
        return filtrarLinhas([{ id: motorista?.usuario_id, perfil, ativo: true }], chamadas)[0];
      }
      const filtroIds = chamadas.find(
        ([metodo, argumentos]) =>
          metodo === 'whereIn' && argumentos[0] === 'id'
      );

      if (filtroIds) {
        const ids = filtroIds[1][1] as number[];
        return [
          { id: 30, perfil: PERFIS.MOTORISTA_FROTA },
          { id: 40, perfil: PERFIS.SOLICITANTE },
          { id: 5, perfil: PERFIS.GESTOR_FROTA },
        ].filter((usuario) => ids.includes(usuario.id));
      }

      return [];
    }

    case 'veiculos':
      return estado.veiculo;

    case 'motoristas': {
      if (temChamada(chamadas, 'where', 'validade_cnh')) {
        return estado.cnhValida
          ? { id: estado.motorista?.id }
          : undefined;
      }

      const filtro = chamadas.find(
        ([metodo, argumentos]) =>
          metodo === 'where' &&
          typeof argumentos[0] === 'object' &&
          argumentos[0] !== null &&
          'usuario_id' in argumentos[0]
      );

      if (filtro) {
        const criterios = filtro[1][0] as {
          id: number;
          usuario_id: number;
        };

        const usuarioCorresponde =
          estado.motorista?.usuario_id === criterios.usuario_id ||
          (estado.motorista?.usuario_id === 30 && criterios.usuario_id === 31);
        if (
          estado.motorista?.id !== criterios.id ||
          !usuarioCorresponde
        ) {
          return undefined;
        }
      }

      return estado.motorista;
    }

    case 'viagens_frota as vf':
      if (temChamada(chamadas, 'join', 'motoristas as m')) {
        return {
          motoristaUsuarioId: 30,
          solicitanteUsuarioId: estado.solicitanteNotificacaoId ?? 40,
          unidadeId: 3,
        };
      }
      if (temChamada(chamadas, 'andWhere')) return estado.conflito.veiculo ?? estado.conflito.motorista;
      return temChamada(chamadas, 'where', 'vf.veiculo_id')
        ? estado.conflito.veiculo
        : estado.conflito.motorista;

    case 'viagens_frota':
      return temChamada(chamadas, 'forUpdate')
        ? estado.viagem
        : estado.viagemAtivaDaSolicitacao;

    case 'ordens_svo':
      if (terminal === 'await') return filtrarLinhas(estado.ordensDaAgenda, chamadas);
      if (chamadas.some(([m, args]) => m === 'where' && (args[0] as { status?: string })?.status === 'AGUARDANDO_ALOCACAO')) {
        return estado.ordemPendente;
      }
      if (temChamada(chamadas, 'forUpdate')) return estado.viagem ?? estado.ordemPendente;
      return estado.ordemAtivaDaSolicitacao;

    case 'deslocamentos_svo as d':
      return [];

    default:
      return undefined;
  }
}

function criarConsulta(tabela: string, chamadas: Chamada[] = []) {
  const consulta: Record<string, any> = {};

  for (const metodo of [
    'where',
    'whereIn',
    'whereNot',
    'orWhere',
    'orWhereIn',
    'whereNull',
    'orWhereNull',
    'orWhereNotIn',
    'distinct',
    'orderBy',
    'groupBy',
    'whereRaw',
    'join',
    'leftJoin',
    'select',
    'forUpdate',
    'forShare',
    'insert',
    'returning',
    'update',
  ]) {
    consulta[metodo] = (...argumentos: unknown[]) => {
      chamadas.push([metodo, argumentos]);
      return consulta;
    };
  }
  consulta.modify = (callback: (q: unknown) => void) => { callback(consulta); return consulta; };
  consulta.andWhere = (callback: (q: unknown) => void) => {
    const grupo: Chamada[] = [];
    callback(criarConsulta(tabela, grupo));
    chamadas.push(['andWhere', [grupo]]);
    return consulta;
  };

  consulta.pluck = async (coluna: string) => {
    if (tabela === 'usuarios as u' && coluna === 'u.id') {
      const filtroObj = chamadas
        .filter(([metodo]) => metodo === 'where')
        .map(([, argumentos]) => argumentos[0])
        .find((arg): arg is Record<string, unknown> => typeof arg === 'object' && arg !== null && 'p.codigo' in arg);
      if (!filtroObj || filtroObj['u.ativo'] !== true) return [];
      const codigo = filtroObj['p.codigo'];
      if (codigo === 'viagens.agendar') return [3, 5];
      if (codigo === 'viagens.consultar') {
        const ids = chamadas.find(([m, a]) => m === 'whereIn' && a[0] === 'u.id')?.[1][1] as number[] | undefined;
        return ids?.includes(30) ? [30] : [];
      }
      if (codigo === 'solicitacoes_adm.consultar_proprias') {
        const ids = chamadas.find(([m, a]) => m === 'whereIn' && a[0] === 'u.id')?.[1][1] as number[] | undefined;
        const solicitanteId = ref.estado.solicitanteNotificacaoId ?? 40;
        return ids?.includes(solicitanteId) && solicitanteId !== 5 ? [solicitanteId] : (ids?.includes(solicitanteId) ? [solicitanteId] : []);
      }
      return [];
    }
    if (tabela !== 'usuarios' || coluna !== 'id') return [];

    const filtros = chamadas
      .filter(([metodo]) => metodo === 'where')
      .map(([, argumentos]) => argumentos);

    const filtroPerfil = filtros.some((argumentos) =>
      (argumentos[0] === 'perfil' &&
        argumentos[1] === PERFIS.GESTOR_FROTA) ||
      (typeof argumentos[0] === 'object' &&
        argumentos[0] !== null &&
        (argumentos[0] as Record<string, unknown>).perfil === PERFIS.GESTOR_FROTA)
    );

    const filtroAtivo = filtros.some((argumentos) =>
      (argumentos[0] === 'ativo' && argumentos[1] === true) ||
      (typeof argumentos[0] === 'object' &&
        argumentos[0] !== null &&
        (argumentos[0] as Record<string, unknown>).ativo === true)
    );

    return filtroPerfil && filtroAtivo ? [3, 5] : [];
  };

  consulta.first = async () =>
    responder(tabela, chamadas, 'first');

  consulta.then = (resolve: Function, reject: Function) =>
    Promise.resolve(
      responder(tabela, chamadas, 'await')
    ).then(resolve as any, reject as any);

  return consulta;
}

function situacao(sql: string) {
  const estado = ref.estado;

  const coluna = sql.includes('motorista_id')
    ? 'motorista_id'
    : 'veiculo_id';

  const statusAtual =
    estado.updates
      .filter((u) =>
        ['viagens_frota', 'ordens_svo'].includes(u.tabela)
      )
      .at(-1)?.valores.status ??
    (estado.inserts.length
      ? 'AGENDADA'
      : (estado.viagem as { status?: string } | undefined)
          ?.status);

  return {
    rows: [
      {
        em_andamento:
          estado.outrasViagens[coluna].em_andamento ||
          ['EM_ANDAMENTO', 'EM_DESLOCAMENTO', 'NO_LOCAL'].includes(
            String(statusAtual)
          ),

        agendada:
          estado.outrasViagens[coluna].agendada ||
          ['AGENDADA', 'ALOCADA'].includes(
            String(statusAtual)
          ),
      },
    ],
  };
}

const gestorFrota = {
  id: 3,
  perfil: PERFIS.GESTOR_FROTA,
};

const gestorSvo = {
  id: 4,
  perfil: PERFIS.GESTOR_SVO,
};

const motoristaFrota = {
  id: 30,
  perfil: PERFIS.MOTORISTA_FROTA,
};

const motoristaSvo = {
  id: 31,
  perfil: PERFIS.MOTORISTA_SVO,
};

const recursosOriginais = env.recursosOperacionais;

beforeEach(() => {
  configNotificacoes.ativas = true;
  env.recursosOperacionais = carregarRecursosOperacionais({ GPS_OBRIGATORIO_ATIVO: 'false' });
  vi.clearAllMocks();

  ref.estado = {
    solicitacao: {
      id: 1,
      solicitante_id: 40,
      unidade_id: 3,
      status: 'APROVADA',
      destino: 'Itabaiana',
      data_saida_desejada: '2026-11-10T08:00:00',
      data_chegada_desejada: '2026-11-10T17:00:00',
    },

    solicitacaoSvo: {
      id: 7,
      status: 'EM_TRIAGEM',
      local_ocorrencia: 'Rua A, 100',
    },

    veiculo: {
      id: 10,
      tipo_frota: 'ADMINISTRATIVA',
      status: 'DISPONIVEL',
      km_atual: 1000,
      capacidade_maxima: 4,
    },

    motorista: {
      id: 20,
      usuario_id: 30,
      tipo_motorista: 'FROTA',
      status: 'DISPONIVEL',
    },

    cnhValida: true,
    conflito: {},
    ordensDaAgenda: [],
    designacoes: [],
    vinculos: [],
    equipe: { id: 2 },

    outrasViagens: {
      veiculo_id: {
        em_andamento: false,
        agendada: false,
      },
      motorista_id: {
        em_andamento: false,
        agendada: false,
      },
    },

    inserts: [],
    updates: [],
  };

  mockTrx.mockImplementation((tabela: string) => {
    const consulta = criarConsulta(tabela);
    const insert = consulta.insert;

    consulta.insert = (
      valores: Record<string, unknown>
    ) => {
      ref.estado.inserts.push({ tabela, valores });
      return insert(valores);
    };

    return consulta;
  });

  mockTrx.raw.mockImplementation((sql: string) =>
    sql.includes('bool_or')
      ? Promise.resolve(situacao(sql))
      : sql
  );
});

afterEach(() => {
  env.recursosOperacionais = recursosOriginais;
});

describe('viagemService.listar', () => {
  it('deve listar apenas o tipo de viagem do perfil', async () => {
    await viagemService.listar({
      id: 3,
      perfil: PERFIS.GESTOR_FROTA,
    });

    expect(viagemModel.listar).toHaveBeenCalledWith([
      'ADMINISTRATIVA',
    ]);

    await viagemService.listar({
      id: 1,
      perfil: PERFIS.ADMINISTRADOR,
    });

    expect(viagemModel.listar).toHaveBeenCalledWith([
      'ADMINISTRATIVA',
      'SVO',
    ]);
  });

  it('deve filtrar viagens administrativas pelo motorista autenticado', async () => {
    await viagemService.listar(motoristaFrota);

    expect(viagemModel.listar).toHaveBeenCalledWith(
      ['ADMINISTRATIVA'],
      30
    );
  });

  it('deve filtrar ordens SVO pelo motorista autenticado', async () => {
    await viagemService.listar(motoristaSvo);

    expect(viagemModel.listar).toHaveBeenCalledWith(
      ['SVO'],
      31
    );
  });

  it('deve manter a consulta do gestor SVO sem filtro de motorista', async () => {
    await viagemService.listar(gestorSvo);

    expect(viagemModel.listar).toHaveBeenCalledWith([
      'SVO',
    ]);
  });
});

describe('viagemService.criar (administrativa)', () => {
  const dados = {
    tipo_operacao: 'ADMINISTRATIVA' as const,
    solicitacao_id: 1,
    veiculo_id: 10,
    motorista_id: 20,
  };

  it('deve impedir o gestor SVO de criar viagem administrativa', async () => {
    const aoAutorizar = vi.fn();
    await expect(
      viagemService.criar(dados, gestorSvo, aoAutorizar)
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(aoAutorizar).not.toHaveBeenCalled();
    expect(mockDb.transaction).not.toHaveBeenCalled();
  });

  it('deve rejeitar solicitação inexistente', async () => {
    ref.estado.solicitacao = undefined;

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('deve rejeitar solicitação que não está aprovada', async () => {
    ref.estado.solicitacao = {
      ...ref.estado.solicitacao,
      status: 'PENDENTE_APROVACAO',
    };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Apenas solicitações aprovadas podem ser agendadas',
    });
  });

  it('deve rejeitar solicitação que já tem viagem ativa', async () => {
    ref.estado.viagemAtivaDaSolicitacao = { id: 5 };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('deve rejeitar veículo da frota SVO', async () => {
    ref.estado.veiculo = {
      ...ref.estado.veiculo,
      tipo_frota: 'SVO',
    };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('deve rejeitar veículo em manutenção', async () => {
    ref.estado.veiculo = {
      ...ref.estado.veiculo,
      status: 'MANUTENCAO',
    };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('deve rejeitar veículo com viagem no mesmo período', async () => {
    ref.estado.conflito.veiculo = { id: 5 };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('deve rejeitar motorista do SVO', async () => {
    ref.estado.motorista = {
      ...ref.estado.motorista,
      tipo_motorista: 'SVO',
    };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('deve rejeitar motorista com CNH vencida', async () => {
    ref.estado.cnhValida = false;

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('deve rejeitar motorista com viagem no mesmo período', async () => {
    ref.estado.conflito.motorista = { id: 5 };

    await expect(
      viagemService.criar(dados, gestorFrota)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('rejeita se o prazo venceu enquanto a transação aguardava os recursos', async () => {
    ref.estado.resultadosPrazo = [false, true];
    await expect(viagemService.criar(dados, gestorFrota)).rejects.toMatchObject({
      statusCode: 409, codigo: 'SOLICITACAO_EXPIRADA',
    });
    expect(ref.estado.inserts).toEqual([]);
  });

  it('deve agendar, reservar os recursos e auditar no módulo de viagens', async () => {
    const aoAutorizar = vi.fn();
    await expect(
      viagemService.criar(dados, gestorFrota, aoAutorizar)
    ).resolves.toEqual({
      id: 99,
      tipo_operacao: 'ADMINISTRATIVA',
    });
    expect(aoAutorizar).toHaveBeenCalledOnce();
    expect(aoAutorizar).toHaveBeenCalledWith('ADMINISTRATIVA');

    expect(ref.estado.inserts).toContainEqual({
      tabela: 'viagens_frota',
      valores: expect.objectContaining({
        status: 'AGENDADA',
      }),
    });

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'RESERVADO',
      mockTrx
    );

    expect(motoristaModel.atualizarStatus).toHaveBeenCalledWith(
      20,
      'DESIGNADO',
      mockTrx
    );

    expect(auditoriaModel.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        modulo: 'VIAGENS',
      }),
      mockTrx
    );

    expect(publicarNotificacao).toHaveBeenCalledTimes(1);
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_AGENDADA',
        operacao: 'Administrativo',
        referencia: { tipo: 'VIAGEM_FROTA', id: 99 },
        autorId: 3,
        destinatarios: [30],
        urlDestino: '/viagens',
        push: expect.objectContaining({ categoria: 'VIAGENS' }),
      })
    );
    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_viagem',
      valores: { status: 'AGENDADA' },
    });
  });

  it('não deve sobrescrever o status de recursos em outra viagem em andamento', async () => {
    ref.estado.outrasViagens.veiculo_id.em_andamento = true;
    ref.estado.outrasViagens.motorista_id.em_andamento = true;

    await viagemService.criar(dados, gestorFrota);

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'EM_USO',
      mockTrx
    );

    expect(motoristaModel.atualizarStatus).toHaveBeenCalledWith(
      20,
      'EM_VIAGEM',
      mockTrx
    );
  });

  it('agenda com a flag desligada sem consultar os destinatários', async () => {
    configNotificacoes.ativas = false;
    await viagemService.criar(dados, gestorFrota);
    expect(mockTrx.mock.calls.filter(([tabela]) => tabela === 'usuarios')).toHaveLength(1);
    expect(publicarNotificacao).not.toHaveBeenCalled();
  });
});

describe('viagemService.criar (SVO)', () => {
  const dados = {
    tipo_operacao: 'SVO' as const,
    solicitacao_id: 7,
    veiculo_id: 10,
    motorista_id: 20,
    equipe_id: 2,
    integrantes_ids: [40],
    inicio_previsto: '2099-11-20T16:00:00Z',
    fim_previsto: '2099-11-20T18:00:00Z',
    capacidade_utilizada: 2,
  };
  const reserva: OrdemAgenda = {
    id: 3,
    status: 'ALOCADA',
    veiculo_id: 11,
    motorista_id: 21,
    equipe_id: 2,
    inicio_previsto: '2099-11-20T15:00:00Z',
    fim_previsto: '2099-11-20T17:00:00Z',
  };
  const designacao: Designacao = {
    id: 1, ordem_id: 3, equipe_id: 9, usuario_id: 40, revogado_em: null,
  };

  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    ref.estado.veiculo = { ...ref.estado.veiculo, tipo_frota: 'SVO', lotacao_cabine: 2 };
    ref.estado.motorista = { ...ref.estado.motorista, tipo_motorista: 'SVO' };
    ref.estado.solicitacaoSvo = { id: 7, status: 'CONFIRMADA' };
    ref.estado.ordemPendente = { id: 99, data_hora_saida: null };
    ref.estado.vinculos = [{
      id: 40, equipe_id: 2, perfil: PERFIS.INTEGRANTE_SVO, ativo: true, desvinculado_em: null,
    }];
  });

  it('deve impedir o gestor de frota de alocar ordem SVO', async () => {
    const aoAutorizar = vi.fn();
    await expect(viagemService.criar(dados, gestorFrota, aoAutorizar)).rejects.toMatchObject({ statusCode: 403 });
    expect(aoAutorizar).not.toHaveBeenCalled();
  });

  it('deve rejeitar solicitação SVO concluída', async () => {
    ref.estado.solicitacaoSvo = { id: 7, status: 'CONCLUIDA' };
    await expect(viagemService.criar(dados, gestorSvo)).rejects.toMatchObject({ statusCode: 409 });
  });

  it.each(['EM_TRIAGEM', 'EM_ANDAMENTO', 'CANCELADA'])('deve rejeitar alocação de solicitação %s', async (status) => {
    ref.estado.solicitacaoSvo = { id: 7, status };
    await expect(viagemService.criar(dados, gestorSvo)).rejects.toMatchObject({ statusCode: 409 });
    expect(ref.estado.inserts).toEqual([]);
    expect(ref.estado.updates).toEqual([]);
  });

  it('deve rejeitar solicitação confirmada sem ordem pendente', async () => {
    ref.estado.ordemPendente = undefined;
    await expect(viagemService.criar(dados, gestorSvo)).rejects.toMatchObject({ statusCode: 409 });
    expect(ref.estado.inserts).toEqual([]);
  });

  it.each([
    { tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', mensagem: 'O veículo não pertence à frota SVO' },
    { tipo_frota: 'SVO', status: 'MANUTENCAO', mensagem: 'O veículo está em manutenção' },
  ])('deve rejeitar veículo da frota $tipo_frota com status $status', async ({ tipo_frota, status, mensagem }) => {
    ref.estado.veiculo = { ...ref.estado.veiculo, tipo_frota, status };

    await expect(viagemService.criar(dados, gestorSvo)).rejects.toMatchObject({ statusCode: 400, message: mensagem });
    expect(ref.estado.inserts).toEqual([]);
    expect(ref.estado.updates).toEqual([]);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it.each([1, 2, 4])('deve aceitar %i óbito(s) no limite do veículo com um integrante designado', async (capacidade) => {
    ref.estado.veiculo = { ...ref.estado.veiculo, capacidade_maxima: capacidade };
    const aoAutorizar = vi.fn();

    await expect(viagemService.criar({ ...dados, capacidade_utilizada: capacidade }, gestorSvo, aoAutorizar))
      .resolves.toEqual({ id: 99, tipo_operacao: 'SVO' });
    expect(aoAutorizar).toHaveBeenCalledOnce();
    expect(aoAutorizar).toHaveBeenCalledWith('SVO');
    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({ capacidade_utilizada: capacidade, status: 'ALOCADA' }),
    });
    expect(ref.estado.inserts).toEqual([{
      tabela: 'ordens_svo_integrantes',
      valores: expect.objectContaining({ ordem_id: 99, usuario_id: 40 }),
    }]);
  });

  it.each([
    { capacidadeMaxima: 1, capacidadeUtilizada: 2 },
    { capacidadeMaxima: 2, capacidadeUtilizada: 3 },
    { capacidadeMaxima: 5, capacidadeUtilizada: 5 },
  ])('deve rejeitar capacidade utilizada $capacidadeUtilizada em veículo com capacidade $capacidadeMaxima',
    async ({ capacidadeMaxima, capacidadeUtilizada }) => {
      ref.estado.veiculo = { ...ref.estado.veiculo, capacidade_maxima: capacidadeMaxima };

      await expect(viagemService.criar({ ...dados, capacidade_utilizada: capacidadeUtilizada }, gestorSvo))
        .rejects.toMatchObject({ statusCode: 409, message: 'O veículo não tem capacidade suficiente' });
      expect(ref.estado.inserts).toEqual([]);
      expect(ref.estado.updates).toEqual([]);
      expect(auditoriaModel.registrar).not.toHaveBeenCalled();
      expect(reavaliarFilaSvo).not.toHaveBeenCalled();
    },
  );

  it.each([
    { statusOrdem: 'ALOCADA', statusVeiculo: 'RESERVADO', agora: '2099-11-20T12:00:00Z' },
    { statusOrdem: 'EM_DESLOCAMENTO', statusVeiculo: 'EM_USO', agora: '2099-11-20T13:30:00Z' },
  ])('deve reservar veículo $statusVeiculo para outro motorista em período distinto', async ({ statusOrdem, statusVeiculo, agora }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(agora));
    ref.estado.veiculo = { ...ref.estado.veiculo, status: statusVeiculo };
    const coletaAnterior = {
      ...reserva, status: statusOrdem, veiculo_id: 10, equipe_id: 9, capacidade_utilizada: 3,
      inicio_previsto: '2099-11-20T13:00:00Z', fim_previsto: '2099-11-20T14:00:00Z',
    };
    ref.estado.ordensDaAgenda = [coletaAnterior];

    await expect(viagemService.criar({ ...dados, capacidade_utilizada: 3 }, gestorSvo))
      .resolves.toEqual({ id: 99, tipo_operacao: 'SVO' });
    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        veiculo_id: 10, motorista_id: 20, capacidade_utilizada: 3, status: 'ALOCADA', liberada_em: null,
        inicio_previsto: new Date(dados.inicio_previsto), fim_previsto: new Date(dados.fim_previsto),
      }),
    });
  });

  it.each([
    { recurso: 'veículo alocado a outro motorista', ordem: { veiculo_id: 10 } },
    { recurso: 'veículo em deslocamento', ordem: { veiculo_id: 10, status: 'EM_DESLOCAMENTO' } },
    { recurso: 'motorista alocado em outro veículo', ordem: { motorista_id: 20 } },
  ])('deve rejeitar sobreposição por $recurso', async ({ ordem }) => {
    ref.estado.ordensDaAgenda = [{ ...reserva, equipe_id: 9, ...ordem }];

    await expect(viagemService.criar(dados, gestorSvo))
      .rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
    expect(ref.estado.updates).toEqual([]);
    expect(ref.estado.inserts).toEqual([]);
  });

  it('deve rejeitar equipe inexistente', async () => {
    ref.estado.equipe = undefined;

    await expect(viagemService.criar(dados, gestorSvo)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('deve rejeitar equipe já reservada em outra coleta, mesmo com veículo e motorista diferentes', async () => {
    ref.estado.ordensDaAgenda = [reserva];

    await expect(viagemService.criar(dados, gestorSvo))
      .rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
    expect(ref.estado.updates).toEqual([]);
    expect(ref.estado.inserts).toEqual([]);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
    expect(reavaliarFilaSvo).not.toHaveBeenCalled();
  });

  it('deve alocar equipe sem escala quando a reserva sobreposta é de outra equipe com recursos distintos', async () => {
    ref.estado.ordensDaAgenda = [{ ...reserva, equipe_id: 9 }];

    await expect(viagemService.criar(dados, gestorSvo)).resolves.toEqual({ id: 99, tipo_operacao: 'SVO' });
    expect(mockTrx).not.toHaveBeenCalledWith('escalas_svo');
    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({ status: 'ALOCADA', equipe_id: 2, veiculo_id: 10, motorista_id: 20 }),
    });
    expect(ref.estado.inserts).toEqual([{
      tabela: 'ordens_svo_integrantes',
      valores: expect.objectContaining({ ordem_id: 99, equipe_id: 2, usuario_id: 40 }),
    }]);
  });

  it.each([
    { caso: 'reserva da mesma equipe fora do período', ordem: { inicio_previsto: '2099-11-20T19:00:00Z', fim_previsto: '2099-11-20T21:00:00Z' } },
    { caso: 'coleta da mesma equipe já concluída', ordem: { status: 'CONCLUIDA' } },
  ])('deve alocar a equipe com $caso', async ({ ordem }) => {
    ref.estado.ordensDaAgenda = [{ ...reserva, ...ordem }];

    await expect(viagemService.criar(dados, gestorSvo)).resolves.toEqual({ id: 99, tipo_operacao: 'SVO' });
    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({ status: 'ALOCADA', equipe_id: 2 }),
    });
  });

  it('deve rejeitar integrante reservado em outra coleta com equipe, veículo e motorista distintos', async () => {
    ref.estado.ordensDaAgenda = [{ ...reserva, equipe_id: 9 }];
    ref.estado.designacoes = [designacao];

    await expect(viagemService.criar(dados, gestorSvo))
      .rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
    expect(ref.estado.updates).toEqual([]);
    expect(ref.estado.inserts).toEqual([]);
  });

  it('deve reprogramar a ordem sem conflito com a própria reserva e preservar sua designação', async () => {
    const atual = { ...reserva, id: 99, solicitacao_id: 7, veiculo_id: 10, motorista_id: 20 };
    ref.estado.solicitacaoSvo = { id: 7, status: 'EM_ANDAMENTO' };
    ref.estado.viagem = atual;
    ref.estado.ordensDaAgenda = [atual];
    ref.estado.designacoes = [{ ...designacao, ordem_id: 99, equipe_id: 2 }];

    await expect(viagemService.reprogramarOrdemSvo(99, { ...dados, integrantes_ids: undefined }, gestorSvo))
      .resolves.toEqual({ id: 99, tipo_operacao: 'SVO' });
    expect(ref.estado.inserts).toEqual([]);
    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'ALOCADA', equipe_id: 2, inicio_previsto: new Date(dados.inicio_previsto),
        fim_previsto: new Date(dados.fim_previsto),
      }),
    });
    expect(ref.estado.updates.some(({ tabela }) => tabela === 'ordens_svo_integrantes')).toBe(false);
  });

  it('deve alocar sem equipe a ordem existente com a capacidade informada sem criar outra', async () => {
    await expect(viagemService.criar({ ...dados, equipe_id: null, integrantes_ids: undefined }, gestorSvo))
      .resolves.toEqual({ id: 99, tipo_operacao: 'SVO' });
    expect(ref.estado.inserts).toEqual([]);
    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'ALOCADA',
        capacidade_utilizada: 2,
        equipe_id: null,
      }),
    });

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'RESERVADO',
      mockTrx
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'EM_ANDAMENTO' },
    });
  });
});

describe('viagemService.iniciarViagem', () => {
  beforeEach(() => {
    ref.estado.viagem = {
      id: 5,
      status: 'AGENDADA',
      veiculo_id: 10,
      motorista_id: 20,
    };
  });

  it('impede gestor de iniciar coleta SVO', async () => {
    await expect(viagemService.iniciarViagem('SVO', 5, 1000, gestorSvo)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('deve rejeitar viagem que não está agendada', async () => {
    ref.estado.viagem = {
      id: 5,
      status: 'CONCLUIDA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await expect(
      viagemService.iniciarViagem(
        'ADMINISTRATIVA',
        5,
        1000,
        gestorFrota
      )
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it.each([undefined, null, '', '   '])('deve bloquear a saída sem destino (%j)', async (destino) => {
    ref.estado.solicitacao = { ...ref.estado.solicitacao, destino };

    await expect(viagemService.iniciarViagem('ADMINISTRATIVA', 5, 1000, gestorFrota)).rejects.toMatchObject({
      statusCode: 400,
      message: 'Informe o destino antes de registrar a saída do veículo',
    });
    expect(ref.estado.updates).toEqual([]);
    expect(veiculoModel.atualizarStatus).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('deve bloquear a saída de ordem SVO sem local de ocorrência', async () => {
    ref.estado.viagem = { id: 5, status: 'ALOCADA', veiculo_id: 10, motorista_id: 20 };
    ref.estado.solicitacaoSvo = { id: 7, status: 'EM_ANDAMENTO', local_ocorrencia: ' ' };

    await expect(viagemService.iniciarViagem('SVO', 5, 1000, motoristaSvo)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(ref.estado.updates).toEqual([]);
  });

  it('deve rejeitar km inicial menor que o km atual do veículo', async () => {
    await expect(
      viagemService.iniciarViagem(
        'ADMINISTRATIVA',
        5,
        999,
        gestorFrota
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      message:
        'O km inicial não pode ser menor que o km atual do veículo (1000)',
    });
  });

  it('deve rejeitar veículo em outra viagem em andamento', async () => {
    ref.estado.outrasViagens.veiculo_id.em_andamento = true;

    await expect(
      viagemService.iniciarViagem(
        'ADMINISTRATIVA',
        5,
        1000,
        gestorFrota
      )
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('deve iniciar a viagem e marcar veículo e motorista em uso', async () => {
    await viagemService.iniciarViagem(
      'ADMINISTRATIVA',
      5,
      1000,
      gestorFrota
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'viagens_frota',
      valores: expect.objectContaining({
        status: 'EM_ANDAMENTO',
        km_inicial: 1000,
        data_hora_efetiva_saida: expect.any(Date),
      }),
    });

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'EM_USO',
      mockTrx
    );

    expect(motoristaModel.atualizarStatus).toHaveBeenCalledWith(
      20,
      'EM_VIAGEM',
      mockTrx
    );
    expect(publicarNotificacao).toHaveBeenCalledTimes(2);
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_INICIADA',
        destinatarios: [5],
        urlDestino: '/viagens',
      })
    );
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_INICIADA',
        destinatarios: [40],
        urlDestino: '/solicitacoes',
      })
    );
    for (const [, evento] of vi.mocked(publicarNotificacao).mock.calls) {
      expect(evento.push).toBeUndefined();
    }
  });

  it('A8 nao duplica aviso quando solicitante tambem e gestor', async () => {
    ref.estado.solicitanteNotificacaoId = 5;

    await viagemService.iniciarViagem(
      'ADMINISTRATIVA',
      5,
      1000,
      gestorFrota
    );

    const eventos = vi.mocked(publicarNotificacao).mock.calls
      .map(([, evento]) => evento);

    expect(eventos).toHaveLength(2);
    expect(eventos[0]).toEqual(expect.objectContaining({
      tipo: 'VIAGEM_INICIADA',
      destinatarios: [5],
      urlDestino: '/viagens',
    }));
    expect(eventos[1]).toEqual(expect.objectContaining({
      tipo: 'VIAGEM_INICIADA',
      destinatarios: [],
      urlDestino: '/solicitacoes',
    }));

    const todasPessoas = eventos.flatMap((evento) => evento.destinatarios);
    expect(todasPessoas).toEqual([5]);
    expect(eventos.every((evento) => evento.push === undefined)).toBe(true);
  });

  it('deve iniciar ordem SVO em deslocamento', async () => {
    ref.estado.viagem = {
      id: 5,
      status: 'ALOCADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.iniciarViagem(
      'SVO',
      5,
      1000,
      motoristaSvo
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'EM_DESLOCAMENTO',
        km_inicial: 1000,
        data_hora_saida: expect.any(Date),
      }),
    });
  });

  it('deve permitir motorista da frota iniciar sua própria viagem', async () => {
    await expect(
      viagemService.iniciarViagem(
        'ADMINISTRATIVA',
        5,
        1000,
        motoristaFrota
      )
    ).resolves.toEqual({
      id: 5,
      tipo_operacao: 'ADMINISTRATIVA',
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'viagens_frota',
      valores: expect.objectContaining({
        status: 'EM_ANDAMENTO',
        km_inicial: 1000,
      }),
    });

    expect(auditoriaModel.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ usuario_id: 30 }),
      mockTrx
    );
  });

  it('deve permitir motorista SVO iniciar sua própria ordem', async () => {
    ref.estado.viagem = {
      id: 5,
      status: 'ALOCADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await expect(
      viagemService.iniciarViagem(
        'SVO',
        5,
        1000,
        motoristaSvo
      )
    ).resolves.toEqual({
      id: 5,
      tipo_operacao: 'SVO',
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'EM_DESLOCAMENTO',
        km_inicial: 1000,
      }),
    });
  });

  it('deve impedir motorista de iniciar viagem de outro motorista', async () => {
    const outroMotorista = {
      id: 99,
      perfil: PERFIS.MOTORISTA_FROTA,
    };

    await expect(
      viagemService.iniciarViagem(
        'ADMINISTRATIVA',
        5,
        1000,
        outroMotorista
      )
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(ref.estado.updates).toHaveLength(0);
  });
});

describe('viagemService.finalizarViagem', () => {
  it('impede gestor de finalizar coleta SVO', async () => {
    await expect(viagemService.finalizarViagem('SVO', 5, 1000, gestorSvo)).rejects.toMatchObject({ statusCode: 403 });
  });
  beforeEach(() => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 1,
      status: 'EM_ANDAMENTO',
      km_inicial: 1000,
      veiculo_id: 10,
      motorista_id: 20,
    };
  });

  it('deve impedir motorista de finalizar viagem de outro motorista', async () => {
    const outroMotorista = {
      id: 99,
      perfil: PERFIS.MOTORISTA_FROTA,
    };

    await expect(
      viagemService.finalizarViagem(
        'ADMINISTRATIVA',
        5,
        1050,
        outroMotorista
      )
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(ref.estado.updates).toHaveLength(0);
  });

  // BL17: a API valida a quilometragem final, sem depender da interface
  it.each([
    ['ADMINISTRATIVA', 'EM_ANDAMENTO', () => gestorFrota],
    ['SVO', 'EM_DESLOCAMENTO', () => motoristaSvo],
  ] as const)('deve rejeitar km final menor que o km inicial (%s) sem gravar nada', async (tipo, status, autor) => {
    ref.estado.viagem = { ...ref.estado.viagem, status };

    await expect(viagemService.finalizarViagem(tipo, 5, 999, autor())).rejects.toMatchObject({
      statusCode: 400,
      message: 'O km final não pode ser menor que o km inicial (1000)',
    });
    expect(ref.estado.updates).toHaveLength(0);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('deve permitir km final igual ao km inicial', async () => {
    await viagemService.finalizarViagem('ADMINISTRATIVA', 5, 1000, gestorFrota);

    expect(ref.estado.updates).toContainEqual({
      tabela: 'viagens_frota',
      valores: expect.objectContaining({ status: 'CONCLUIDA', km_final: 1000 }),
    });
  });

  it.each([null, undefined])('deve rejeitar a finalização quando o km inicial é %s', async (kmInicial) => {
    ref.estado.viagem = { ...ref.estado.viagem, km_inicial: kmInicial };

    await expect(viagemService.finalizarViagem('ADMINISTRATIVA', 5, 1050, gestorFrota)).rejects.toMatchObject({
      statusCode: 409,
      message: 'A viagem não possui km inicial registrado',
    });
    expect(ref.estado.updates).toHaveLength(0);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('deve concluir, atualizar o km do veículo e liberar os recursos', async () => {
    await viagemService.finalizarViagem(
      'ADMINISTRATIVA',
      5,
      1050,
      gestorFrota
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'viagens_frota',
      valores: expect.objectContaining({
        status: 'CONCLUIDA',
        km_final: 1050,
      }),
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_viagem',
      valores: { status: 'CONCLUIDA' },
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'veiculos',
      valores: {
        km_atual: 'GREATEST(km_atual, ?)',
      },
    });

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'DISPONIVEL',
      mockTrx
    );

    expect(motoristaModel.atualizarStatus).toHaveBeenCalledWith(
      20,
      'DISPONIVEL',
      mockTrx
    );
    expect(publicarNotificacao).toHaveBeenCalledTimes(2);
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_FINALIZADA',
        destinatarios: [5],
        urlDestino: '/viagens',
      })
    );
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_FINALIZADA',
        destinatarios: [40],
        urlDestino: '/solicitacoes',
      })
    );
    for (const [, evento] of vi.mocked(publicarNotificacao).mock.calls) {
      expect(evento.push).toBeUndefined();
    }
  });

  it('deve manter o veículo reservado se houver outra viagem agendada', async () => {
    ref.estado.outrasViagens.veiculo_id.agendada = true;

    await viagemService.finalizarViagem(
      'ADMINISTRATIVA',
      5,
      1050,
      gestorFrota
    );

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'RESERVADO',
      mockTrx
    );
  });

  it.each(['EM_DESLOCAMENTO', 'NO_LOCAL'])('deve concluir a solicitação SVO junto com a ordem em %s', async (status) => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 7,
      status,
      km_inicial: 1000,
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.finalizarViagem(
      'SVO',
      5,
      1050,
      motoristaSvo
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'CONCLUIDA',
        data_hora_conclusao: expect.any(Date),
      }),
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'CONCLUIDA' },
    });
  });

  it('deve permitir motorista da frota finalizar sua própria viagem', async () => {
    await expect(
      viagemService.finalizarViagem(
        'ADMINISTRATIVA',
        5,
        1050,
        motoristaFrota
      )
    ).resolves.toEqual({
      id: 5,
      tipo_operacao: 'ADMINISTRATIVA',
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'viagens_frota',
      valores: expect.objectContaining({
        status: 'CONCLUIDA',
        km_final: 1050,
      }),
    });

    expect(auditoriaModel.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ usuario_id: 30 }),
      mockTrx
    );
  });

  it('deve permitir motorista SVO finalizar sua própria ordem', async () => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 7,
      status: 'EM_DESLOCAMENTO',
      km_inicial: 1000,
      veiculo_id: 10,
      motorista_id: 20,
    };

    await expect(
      viagemService.finalizarViagem(
        'SVO',
        5,
        1050,
        motoristaSvo
      )
    ).resolves.toEqual({
      id: 5,
      tipo_operacao: 'SVO',
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'CONCLUIDA',
        km_final: 1050,
      }),
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'CONCLUIDA' },
    });
  });
});

describe('viagemService.cancelarViagem', () => {
  it('não define contexto quando o gestor não está autorizado a cancelar a operação', async () => {
    const aoAutorizar = vi.fn();
    await expect(viagemService.cancelarViagem('ADMINISTRATIVA', 5, gestorSvo, false, undefined, aoAutorizar))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(aoAutorizar).not.toHaveBeenCalled();
  });

  it('deve rejeitar viagem em andamento', async () => {
    ref.estado.viagem = {
      id: 5,
      status: 'EM_ANDAMENTO',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await expect(
      viagemService.cancelarViagem(
        'ADMINISTRATIVA',
        5,
        gestorFrota
      )
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('deve rejeitar viagem inexistente', async () => {
    ref.estado.viagem = undefined;

    await expect(
      viagemService.cancelarViagem(
        'ADMINISTRATIVA',
        5,
        gestorFrota
      )
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('deve cancelar, liberar os recursos e manter a solicitação aprovada', async () => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 1,
      status: 'AGENDADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    const aoAutorizar = vi.fn();
    await viagemService.cancelarViagem(
      'ADMINISTRATIVA',
      5,
      gestorFrota,
      false,
      undefined,
      aoAutorizar,
    );
    expect(aoAutorizar).toHaveBeenCalledOnce();
    expect(aoAutorizar).toHaveBeenCalledWith('ADMINISTRATIVA');

    expect(ref.estado.updates).toContainEqual({
      tabela: 'viagens_frota',
      valores: { status: 'CANCELADA' },
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_viagem',
      valores: { status: 'APROVADA' },
    });

    expect(veiculoModel.atualizarStatus).toHaveBeenCalledWith(
      10,
      'DISPONIVEL',
      mockTrx
    );

    expect(motoristaModel.atualizarStatus).toHaveBeenCalledWith(
      20,
      'DISPONIVEL',
      mockTrx
    );
    expect(publicarNotificacao).toHaveBeenCalledTimes(2);
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_CANCELADA',
        destinatarios: [30],
        urlDestino: '/viagens',
        push: expect.objectContaining({ categoria: 'VIAGENS' }),
      })
    );
    expect(publicarNotificacao).toHaveBeenCalledWith(
      mockTrx,
      expect.objectContaining({
        tipo: 'VIAGEM_CANCELADA',
        destinatarios: [40],
        urlDestino: '/solicitacoes',
      })
    );
  });

  it('A7 nao notifica gestor que tambem e solicitante', async () => {
    ref.estado.solicitanteNotificacaoId = 3;
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 1,
      status: 'AGENDADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.cancelarViagem(
      'ADMINISTRATIVA', 5, gestorFrota
    );

    const eventos = vi.mocked(publicarNotificacao).mock.calls
      .map(([, evento]) => evento);

    expect(eventos).toHaveLength(2);
    expect(eventos[0]).toEqual(expect.objectContaining({
      tipo: 'VIAGEM_CANCELADA',
      destinatarios: [30],
      urlDestino: '/viagens',
    }));
    expect(eventos[1]).toEqual(expect.objectContaining({
      tipo: 'VIAGEM_CANCELADA',
      destinatarios: [],
      urlDestino: '/solicitacoes',
    }));

    expect(eventos.flatMap((evento) => evento.destinatarios))
      .toEqual([30]);
  });

  it('deve cancelar também a solicitação quando pedido', async () => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 1,
      status: 'AGENDADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.cancelarViagem(
      'ADMINISTRATIVA',
      5,
      gestorFrota,
      true
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_viagem',
      valores: { status: 'CANCELADA' },
    });
  });

  it('deve devolver a solicitação SVO para triagem ao cancelar a ordem e limpar a confirmação', async () => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 7,
      status: 'ALOCADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.cancelarViagem(
      'SVO',
      5,
      gestorSvo
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: { status: 'CANCELADA' },
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'EM_TRIAGEM', confirmado_por: null, confirmado_em: null },
    });
  });

  it('deve cancelar ordem SVO aguardando alocação e devolver a solicitação à triagem', async () => {
    ref.estado.viagem = {
      id: 6,
      solicitacao_id: 7,
      status: 'AGUARDANDO_ALOCACAO',
      veiculo_id: null,
      motorista_id: null,
    };

    const aoAutorizar = vi.fn();
    await viagemService.cancelarViagem('SVO', 6, gestorSvo, false, undefined, aoAutorizar);
    expect(aoAutorizar).toHaveBeenCalledOnce();
    expect(aoAutorizar).toHaveBeenCalledWith('SVO');

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: { status: 'CANCELADA' },
    });
    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'EM_TRIAGEM', confirmado_por: null, confirmado_em: null },
    });
    // Sem veículo nem motorista, nada a liberar
    expect(ref.estado.updates.some((u) => u.tabela === 'veiculos' || u.tabela === 'motoristas')).toBe(false);
  });

  it('deve cancelar ordem SVO aguardando alocação junto com a solicitação', async () => {
    ref.estado.viagem = {
      id: 6,
      solicitacao_id: 7,
      status: 'AGUARDANDO_ALOCACAO',
      veiculo_id: null,
      motorista_id: null,
    };

    await viagemService.cancelarViagem('SVO', 6, gestorSvo, true);

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'CANCELADA' },
    });
  });

  it('não deve cancelar ordem SVO em deslocamento', async () => {
    ref.estado.viagem = {
      id: 6,
      solicitacao_id: 7,
      status: 'EM_DESLOCAMENTO',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await expect(viagemService.cancelarViagem('SVO', 6, gestorSvo)).rejects.toMatchObject({ statusCode: 400 });
    expect(ref.estado.updates).toEqual([]);
  });

  it('deve manter a confirmação quando a solicitação SVO também é cancelada', async () => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 7,
      status: 'ALOCADA',
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.cancelarViagem('SVO', 5, gestorSvo, true);

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'CANCELADA' },
    });
  });
});

describe('BL31 - registrarChegadaLocalSvo', () => {
  beforeEach(() => {
    ref.estado.viagem = {
      id: 5,
      status: 'EM_DESLOCAMENTO',
      veiculo_id: 10,
      motorista_id: 20,
    };
  });

  it('deve permitir que o motorista SVO registre a chegada ao local', async () => {
    await viagemService.registrarChegadaLocalSvo(5, motoristaSvo);

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: { status: 'NO_LOCAL' },
    });

    expect(auditoriaModel.registrar).toHaveBeenCalled();
  });

  it('BL31 - deve finalizar uma coleta SVO com status NO_LOCAL', async () => {
    ref.estado.viagem = {
      id: 5,
      solicitacao_id: 7,
      status: 'NO_LOCAL',
      km_inicial: 1000,
      veiculo_id: 10,
      motorista_id: 20,
    };

    await viagemService.finalizarViagem(
      'SVO',
      5,
      1050,
      motoristaSvo
    );

    expect(ref.estado.updates).toContainEqual({
      tabela: 'ordens_svo',
      valores: expect.objectContaining({
        status: 'CONCLUIDA',
        data_hora_conclusao: expect.any(Date),
      }),
    });

    expect(ref.estado.updates).toContainEqual({
      tabela: 'solicitacoes_svo',
      valores: { status: 'CONCLUIDA' },
    });
  });

  it.each(['ALOCADA', 'NO_LOCAL', 'CONCLUIDA', 'CANCELADA'])('rejeita chegada com status %s sem mutação', async (status) => {
    ref.estado.viagem = {
      id: 5,
      status,
      veiculo_id: 10,
      motorista_id: 20,
    };

    await expect(
      viagemService.registrarChegadaLocalSvo(5, motoristaSvo)
    ).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(ref.estado.updates).toHaveLength(0);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('deve impedir motorista SVO de registrar chegada de outro motorista', async () => {
    const outroMotorista = {
      id: 99,
      perfil: PERFIS.MOTORISTA_SVO,
    };

    await expect(
      viagemService.registrarChegadaLocalSvo(5, outroMotorista)
    ).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(ref.estado.updates).toHaveLength(0);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });
});


describe('autorização operacional SVO independente da interface', () => {
  it.each([
    [201, PERFIS.ADMINISTRADOR],
    [202, PERFIS.GESTOR_SVO],
    [203, PERFIS.GESTOR_FROTA],
    [204, PERFIS.MOTORISTA_FROTA],
    [205, PERFIS.SOLICITANTE],
  ] as const)('nega todas as transições ao perfil %s sem efeitos', async (id, perfil) => {
    const autor = { id, perfil };
    for (const operacao of [
      () => viagemService.iniciarViagem('SVO', 5, 1000, autor),
      () => viagemService.registrarChegadaLocalSvo(5, autor),
      () => viagemService.finalizarViagem('SVO', 5, 1050, autor),
    ]) await expect(operacao()).rejects.toMatchObject({ statusCode: 403 });
    expect(mockDb.transaction).not.toHaveBeenCalled();
    expect(ref.estado.updates).toEqual([]);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
    expect(veiculoModel.atualizarStatus).not.toHaveBeenCalled();
    expect(motoristaModel.atualizarStatus).not.toHaveBeenCalled();
  });
  it.each(['iniciar', 'finalizar'] as const)('nega %s a outro motorista sem tocar evidências ou fila', async (acao) => {
    ref.estado.viagem = { id: 5, motorista_id: 20, veiculo_id: 10,
      status: acao === 'iniciar' ? 'ALOCADA' : 'NO_LOCAL', km_inicial: 1000 };
    const outro = { id: 99, perfil: PERFIS.MOTORISTA_SVO };
    await expect(acao === 'iniciar' ? viagemService.iniciarViagem('SVO', 5, 1000, outro)
      : viagemService.finalizarViagem('SVO', 5, 1050, outro)).rejects.toMatchObject({ statusCode: 403 });
    expect(ref.estado.updates).toEqual([]);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
    expect(reavaliarFilaSvo).not.toHaveBeenCalled();
    expect(registrarEvidenciaNaTransicao).not.toHaveBeenCalled();
    expect(concluirOperacao).not.toHaveBeenCalled();
  });
  it('retorna 404 quando a ordem não existe', async () => {
    await expect(viagemService.registrarChegadaLocalSvo(404, motoristaSvo))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(ref.estado.updates).toEqual([]);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });
});
