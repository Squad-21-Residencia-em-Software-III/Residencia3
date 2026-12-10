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

// Tabela e status equivalentes de cada tipo de operaГ§ГЈo.
// solicitacao*: status que a solicitaГ§ГЈo recebe em cada etapa (null = nГЈo muda).
// A solicitaГ§ГЈo administrativa fica AGENDADA durante a viagem, CONCLUIDA ao final
// e volta a APROVADA (pode ser agendada de novo) quando a viagem Г© cancelada.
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
    // SolicitaГ§ГЈo SVO que volta Г  triagem precisa ser confirmada de novo (BL27):
    // a confirmaГ§ГЈo anterior nГЈo vale mais
    const limparConfirmacao = tipo === 'SVO' && status === OPERACOES.SVO.solicitacaoReaberta;
    await trx(OPERACOES[tipo].tabelaSolicitacao)
      .where({ id: solicitacaoId })
      .update(limparConfirmacao ? { status, confirmado_por: null, confirmado_em: null } : { status });
  }
}

// Tipos de operaГ§ГЈo que cada perfil pode consultar e gerenciar
export const TIPOS_POR_PERFIL: Partial<Record<Perfil, TipoOperacao[]>> = {
  [PERFIS.ADMINISTRADOR]: ['ADMINISTRATIVA', 'SVO'],
  [PERFIS.GESTOR_FROTA]: ['ADMINISTRATIVA'],
  [PERFIS.GESTOR_SVO]: ['SVO'],
};

export function garantirAcesso(perfil: Perfil, tipo: TipoOperacao): void {
  if (!(TIPOS_POR_PERFIL[perfil] ?? []).includes(tipo)) {
    throw new AppError(
      'VocГЄ nГЈo tem permissГЈo para gerenciar este tipo de viagem',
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
  if (!operacao) throw new AppError('VocГЄ nГЈo tem permissГЈo para esta viagem', 403);
  const ator = await carregarAutorizacaoTravada(autor.id, trx);
  const concessao = concessaoDaOperacao(ator, codigo, operacao);
  if (!concessao) {
    throw new AppError('VocГЄ nГЈo tem permissГЈo para gerenciar este tipo de viagem', 403);
  }
  if (concessao.alcance === 'VINCULADO') {
    const motorista = await trx('motoristas')
      .where({
        id: viagem.motorista_id,
        usuario_id: autor.id,
      })
      .first('id');
    if (!motorista) {
      throw new AppError('Esta viagem nГЈo estГЎ vinculada ao motorista autenticado', 403);
    }
    return;
  }
  const unidadeAssociada = operacao === 'SVO' && concessao.alcance === 'UNIDADES'
    ? await vinculacaoUnidadeSvo(ator, trx, true)
    : undefined;
  if (operacao === 'SVO' && concessao.alcance === 'UNIDADES' && !unidadeAssociada) {
    throw new AppError('VocГЄ nГЈo estГЎ associado Г  unidade SVO', 403);
  }
  exigirCapacidade(
    ator,
    codigo,
    { operacao, unidadeAssociada },
    'VocГЄ nГЈo tem permissГЈo para gerenciar este tipo de viagem',
  );
}

// SituaГ§ГЈo de um recurso considerando viagens administrativas e ordens SVO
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

// Recalcula o status do veГ­culo e do motorista a partir das viagens ativas.
// MANUTENCAO, INATIVO e AFASTADO sГЈo definidos fora das viagens e nГЈo sГЈo alterados.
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

// Busca e bloqueia as linhas para evitar alteraГ§Гµes simultГўneas
async function bloquearVeiculo(trx: Knex.Transaction, id: number) {
  const veiculo = await trx('veiculos').where({ id }).forUpdate().first();
  if (!veiculo) {
    throw new AppError('VeГ­culo nГЈo encontrado', 404);
  }
  if (STATUS_VEICULO_BLOQUEADO.includes(veiculo.status)) {
    throw new AppError(veiculo.status === 'INATIVO' ? 'O veГ­culo estГЎ inativo' : 'O veГ­culo estГЎ em manutenГ§ГЈo', 400);
  }
  return veiculo;
}

async function bloquearMotorista(trx: Knex.Transaction, id: number) {
  const motorista = await trx('motoristas').where({ id }).forUpdate().first();
  if (!motorista) {
    throw new AppError('Motorista nГЈo encontrado', 46пћЅ¶‰ћЛkєwµзH[ћJNВ‚€™]\›€ЫЫњЭ[NВџB‚™ќ[Э[Ы€Ъ]XXШ[КЬ[€Эљ[™КHВ€ЫЫњЭ\ЭYИH™Y‹™\ЭYОВ‚€ЫЫњЭЫЫ[HHЬ[љ[ЫY\К	Ы[ЭЬљ\ЭWЪY	КB€И	Ы[ЭЬљ\ЭWЪY	В€€	Э™ZXЭ[ЧЪY	ОВ‚€ЫЫњЭЭ]\Р]X[B€\ЭYЛќ\]\В€™љ[\Љ
JHO‚€ЙЭљXYЩ[њЧЩњ›ЭIЛ	ЫЬ™[њЧЬЭ›ЙЧKљ[ЫY\КKќX™[JB€
B€]
LJOЛќ[Ь™\ЛњЭ]\ИПВ€
\ЭYЛљ[њЩ\ќЛ›[™Э€И	РQСS‘QIВ€€
\ЭYЛќљXYЩ[H\ИИЭ]\ПО€Эљ[™ИH[™Yљ[™Y
B€ЛњЭ]\КNВ‚€™]\›€В€›ЭЬО€В€В€[WШ[™[Y[ќО‚€\ЭYЛ›Э]\ХљXYЩ[њЦШЫЫ[WK™[WШ[™[Y[ќИ€ЙСSWРS‘SQS•ЙЛ	СSWСTУРРSQS•ЙЛ	У“ЧУРРS	ЧKљ[ЫY\К€Эљ[™КЭ]\Р]X[
B€
K‚€YЩ[™YN‚€\ЭYЛ›Э]\ХљXYЩ[њЦШЫЫ[WKYЩ[™YH€ЙРQСS‘QIЛ	РSРРQIЧKљ[ЫY\К€Эљ[™КЭ]\Р]X[
B€
K€K€K€NВџB‚ЫЫњЭЩ\ЭЬ‘њ›ЭHHВ€Y€Л€\™љ[€T‘’TЛ‘СTХФ—С”“ХKџNВ‚ЫЫњЭЩ\ЭЬ”Э›ИHВ€Y€€\™љ[€T‘’TЛ‘СTХФ—ФХ“ЛџNВ‚ЫЫњЭ[ЭЬљ\ЭQњ›ЭHHВ€Y€М€\™љ[€T‘’TЛ“SХФ’TХWС”“ХKџNВ‚ЫЫњЭ[ЭЬљ\ЭTЭ›ИHВ€Y€МK€\™љ[€T‘’TЛ“SХФ’TХWФХ“ЛџNВ‚ЫЫњЭ™XЭ\њЫЬУЬљYЪ[Z\ИH[ќ‹њ™XЭ\њЫЬУЬ\XЪ[ЫZ\ОВ‚™Y›Ь™QXXЪ


HO€В€ЫЫ™љYУ›ЭYљXШXЫЩ\Л]]\ИHќYNВ€[ќ‹њ™XЭ\њЫЬУЬ\XЪ[ЫZ\ИHШ\њ™YШ\”™XЭ\њЫЬУЬ\XЪ[ЫZ\КИФЧУР”’QРUФ’SЧРUU“О€	Щ[ЩIИJNВ€љKЫX\ђ[[ШЪЬК
NВ‚€™Y‹™\ЭYИHВ€ЫЫXЪ]XШ[О€В€Y€K€ЫЫXЪ][ќWЪY€€[љYYWЪY€Л€Э]\О€	РT“ХђQIЛ€\Э[›О€	Т]XZX[IЛ€]WЬШZYWЩ\ЩZYN€	МЊЌ‹LLKLLЊЊ	Л€]WШЪYШYWЩ\ЩZYN€	МЊЌ‹LLKLLMОЊЊ	Л€K‚€ЫЫXЪ]XШ[ФЭ›О€В€Y€Л€Э]\О€	СSWХ’PQСSIЛ€ШШ[ЫШЫЬњ™[ЪXN€	ФќXHKL	Л€K‚€™ZXЭ[О€В€Y€L€\ЧЩњ›ЭN€	РQRS’TХђUUђIЛ€Э]\О€	СTФУ’U‘S	Л€ЫWШ]X[€L€Ш\XЪYYWЫX^[XN€€K‚€[ЭЬљ\ЭN€В€Y€Њ€\ЭX\љ[ЧЪY€М€\ЧЫ[ЭЬљ\ЭN€	С”“ХIЛ€Э]\О€	СTФУ’U‘S	Л€K‚€Ыљ[YN€ќYK€ЫЫ™›]О€ЯK€Ь™[њСPYЩ[™N€ЧK€\ЪYЫXЫЩ\О€ЧK€љ[Э[ЬО€ЧK€\]Z\N€ИY€€K‚€Э]\ХљXYЩ[њО€В€™ZXЭ[ЧЪY€В€[WШ[™[Y[ќО€[ЩK€YЩ[™YN€[ЩK€K€[ЭЬљ\ЭWЪY€В€[WШ[™[Y[ќО€[ЩK€YЩ[™YN€[ЩK€K€K‚€[њЩ\ќО€ЧK€\]\О€ЧK€NВ‚€[ШЪХћ›[ШЪТ[\[Y[ќ][ЫЉ
X™[N€Эљ[™КHO€В€ЫЫњЭЫЫњЭ[HHЬљX\ђЫЫњЭ[JX™[JNВ€ЫЫњЭ[њЩ\ќHЫЫњЭ[Kљ[њЩ\ќВ‚€ЫЫњЭ[Kљ[њЩ\ќH
€[Ь™\О€™XЫЬ™Эљ[™Л[љЫ›ЭЫЏ‚€
HO€В€™Y‹™\ЭYЛљ[њЩ\ќЛњ\Ъ
ИX™[K[Ь™\ИJNВ€™]\›€[њЩ\ќ
[Ь™\КNВ€NВ‚€™]\›€ЫЫњЭ[NВ€JNВ‚€[ШЪХћњ]Л›[ШЪТ[\[Y[ќ][ЫЉ
Ь[€Эљ[™КHO‚€Ь[љ[ЫY\К	Ш›ЫЫЫЬ‰КB€И›ЫZ\ЩKњ™\ЫЫ™JЪ]XXШ[КЬ[
JB€€Ь[€
NВџJNВ‚Yќ\‘XXЪ


HO€В€[ќ‹њ™XЭ\њЫЬУЬ\XЪ[ЫZ\ИH™XЭ\њЫЬУЬљYЪ[Z\ОВџJNВ‚™\ШЬљX™J	ЭљXYЩ[TЩ\ќљXЩK›\Э\‰Л

HO€В€]
	Щ]™H\Э\€\[\ИИ\ИHљXYЩ[HИ\™љ[	Л\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩK›\Э\ЉВ€Y€Л€\™љ[€T‘’TЛ‘СTХФ—С”“ХK€JNВ‚€^XЭ
љXYЩ[S[Щ[›\Э\ЉKќТ]™P™Y[ђШ[YЪ]
В€	РQRS’TХђUUђIЛ€JNВ‚€]ШZ]љXYЩ[TЩ\ќљXЩK›\Э\ЉВ€Y€K€\™љ[€T‘’TЛђQRS’TХђQФ‹€JNВ‚€^XЭ
љXYЩ[S[Щ[›\Э\ЉKќТ]™P™Y[ђШ[YЪ]
В€	РQRS’TХђUUђIЛ€	ФХ“ЙЛ€JNВ€JNВ‚€]
	Щ]™Hљ[\€љXYЩ[њИYZ[љ\Э]]\И[И[ЭЬљ\ЭH]][ќXШYЙЛ\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩK›\Э\Љ[ЭЬљ\ЭQњ›ЭJNВ‚€^XЭ
љXYЩ[S[Щ[›\Э\ЉKќТ]™P™Y[ђШ[YЪ]
€ЙРQRS’TХђUUђIЧK€М€
NВ€JNВ‚€]
	Щ]™Hљ[\€Ь™[њИХ“И[И[ЭЬљ\ЭH]][ќXШYЙЛ\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩK›\Э\Љ[ЭЬљ\ЭTЭ›КNВ‚€^XЭ
љXYЩ[S[Щ[›\Э\ЉKќТ]™P™Y[ђШ[YЪ]
€ЙФХ“ЙЧK€МB€
NВ€JNВ‚€]
	Щ]™HX[ќ\€HЫЫњЭ[HИЩ\ЭЬ€Х“ИЩ[Hљ[›ИH[ЭЬљ\ЭIЛ\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩK›\Э\ЉЩ\ЭЬ”Э›КNВ‚€^XЭ
љXYЩ[S[Щ[›\Э\ЉKќТ]™P™Y[ђШ[YЪ]
В€	ФХ“ЙЛ€JNВ€JNВџJNВ‚™\ШЬљX™J	ЭљXYЩ[TЩ\ќљXЩKЬљX\€
YZ[љ\Э]]JIЛ

HO€В€ЫЫњЭYЬИHВ€\ЧЫЬ\XШ[О€	РQRS’TХђUUђIИ\ИЫЫњЭ€ЫЫXЪ]XШ[ЧЪY€K€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]
	Щ]™H[\Y\€ИЩ\ЭЬ€Х“ИHЬљX\€љXYЩ[HYZ[љ\Э]]IЛ\Ю[И

HO€В€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›Л[Р]]Ьљ^\ЉB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ‚€^XЭ
[Р]]Ьљ^\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
[ШЪС‹ќ[њШXЭ[ЫЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H™Z™Z]\€ЫЫXЪ]pйриЫИ[™^\Э[ќIЛ\Ю[И

HO€В€™Y‹™\ЭYЛњЫЫXЪ]XШ[ИH[™Yљ[™YВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€ЫЫXЪ]pйриЫИ]YH°иЫИ\Э0иH\›ЭYIЛ\Ю[И

HO€В€™Y‹™\ЭYЛњЫЫXЪ]XШ[ИHВ€‹‹њ™Y‹™\ЭYЛњЫЫXЪ]XШ[Л€Э]\О€	ФS‘S•WРT“ХђPРSЙЛ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€€Y\ЬШYЩN€	Р\[\ИЫЫXЪ]pйрнY\И\›ЭY\ИЩ[HЩ\€YЩ[™Y\ЙЛ€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€ЫЫXЪ]pйриЫИ]YH°иH[HљXYЩ[H]]IЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[P]]QTЫЫXЪ]XШ[ИHИY€HNВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€JNВ‚€]
	Щ]™H™Z™Z]\€™pлXЭ[ИHњ›ЭHХ“ЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќ™ZXЭ[ИHВ€‹‹њ™Y‹™\ЭYЛќ™ZXЭ[Л€\ЧЩњ›ЭN€	ФХ“ЙЛ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€™pлXЭ[И[HX[ќ][°йриЫЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќ™ZXЭ[ИHВ€‹‹њ™Y‹™\ЭYЛќ™ZXЭ[Л€Э]\О€	УPS•USђРSЙЛ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€™pлXЭ[ИЫЫHљXYЩ[H›ИY\Ы[И\°л[ЩЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛЫЫ™›]Лќ™ZXЭ[ИHИY€HNВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€JNВ‚€]
	Щ]™H™Z™Z]\€[ЭЬљ\ЭHИХ“ЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›[ЭЬљ\ЭHHВ€‹‹њ™Y‹™\ЭYЛ›[ЭЬљ\ЭK€\ЧЫ[ЭЬљ\ЭN€	ФХ“ЙЛ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€[ЭЬљ\ЭHЫЫHУ’™[ЪYIЛ\Ю[И

HO€В€™Y‹™\ЭYЛЫљ[YHH[ЩNВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€[ЭЬљ\ЭHЫЫHљXYЩ[H›ИY\Ы[И\°л[ЩЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛЫЫ™›]Л›[ЭЬљ\ЭHHИY€HNВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€JNВ‚€]
	Ь™Z™Z]HЩHИ^›И™[Щ]H[њ]X[ќИH[њШpйриЫИYЭX\™]HЬИ™XЭ\њЫЬЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛњ™\Э[YЬФ^›ИHЩ[ЩKќYWNВ€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJJKњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€KЫЩYЫО€	ФУУPТUPРSЧСVTђQIЛ€JNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€JNВ‚€]
	Щ]™HYЩ[™\‹™\Щ\ќ\€ЬИ™XЭ\њЫЬИH]Y]\€›ИpмЩ[ИHљXYЩ[њЙЛ\Ю[И

HO€В€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭK[Р]]Ьљ^\ЉB€
Kњ™\ЫЫ™\ЛќС\]X[
В€Y€NK€\ЧЫЬ\XШ[О€	РQRS’TХђUUђIЛ€JNВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЫЩJ
NВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЪ]
	РQRS’TХђUUђIКNВ‚€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РQСS‘QIЛ€JK€JNВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	Ф‘TСT•ђQЙЛ€[ШЪХћ€
NВ‚€^XЭ
[ЭЬљ\ЭS[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€Њ€	СTТQУђQЙЛ€[ШЪХћ€
NВ‚€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉKќТ]™P™Y[ђШ[YЪ]
€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€[Щ[О€	Х’PQСS”ЙЛ€JK€[ШЪХћ€
NВ‚€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[Y[Y\КJNВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWРQСS‘QIЛ€Ь\XШ[О€	РYZ[љ\Э]]›ЙЛ€™Y™\™[ЪXN€И\О€	Х’PQСSWС”“ХIЛY€NHK€]]Ь’Y€Л€\Э[]\љ[ЬО€ММK€\›\Э[›О€	ЛЭљXYЩ[њЙЛ€\Ъ€^XЭ›Шљ™XЭЫЫќZ[љ[™КИШ]YЫЬљXN€	Х’PQСS”ЙИJK€JB€
NВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЭљXYЩ[IЛ€[Ь™\О€ИЭ]\О€	РQСS‘QIИK€JNВ€JNВ‚€]
	Ы°иЫИ]™HЫШњ™\ШЬ™]™\€ИЭ]\ИH™XЭ\њЫЬИ[HЭ]HљXYЩ[H[H[™[Y[ќЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Э]\ХљXYЩ[њЛќ™ZXЭ[ЧЪY™[WШ[™[Y[ќИHќYNВ€™Y‹™\ЭYЛ›Э]\ХљXYЩ[њЛ›[ЭЬљ\ЭWЪY™[WШ[™[Y[ќИHќYNВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJNВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	СSWХTУЙЛ€[ШЪХћ€
NВ‚€^XЭ
[ЭЬљ\ЭS[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€Њ€	СSWХ’PQСSIЛ€[ШЪХћ€
NВ€JNВ‚€]
	ШYЩ[™HЫЫHH›YИ\ЫYШYHЩ[HЫЫњЭ[\€ЬИ\Э[]0и\љ[ЬЙЛ\Ю[И

HO€В€ЫЫ™љYУ›ЭYљXШXЫЩ\Л]]\ИH[ЩNВ€]ШZ]љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭJNВ€^XЭ
[ШЪХћ›[ШЪЛШ[Л™љ[\Љ
ЭX™[WJHO€X™[HOOH	Э\ЭX\љ[ЬЙКJKќТ]™S[™Э
JNВ€^XЭ
X›XШ\“›ЭYљXШXШ[КK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВџJNВ‚™\ШЬљX™J	ЭљXYЩ[TЩ\ќљXЩKЬљX\€
Х“КIЛ

HO€В€ЫЫњЭYЬИHВ€\ЧЫЬ\XШ[О€	ФХ“ЙИ\ИЫЫњЭ€ЫЫXЪ]XШ[ЧЪY€Л€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€\]Z\WЪY€‹€[ќYЬ[ќ\ЧЪYО€НK€[љXЪ[ЧЬ™]љ\ЭО€	МЊNKLLKLЊMЋЊЊ‰Л€љ[WЬ™]љ\ЭО€	МЊNKLLKLЊNЊЊ‰Л€Ш\XЪYYWЭ][^YN€‹€NВ€ЫЫњЭ™\Щ\ќN€Ь™[PYЩ[™HHВ€Y€Л€Э]\О€	РSРРQIЛ€™ZXЭ[ЧЪY€LK€[ЭЬљ\ЭWЪY€ЊK€\]Z\WЪY€‹€[љXЪ[ЧЬ™]љ\ЭО€	МЊNKLLKLЊMNЊЊ‰Л€љ[WЬ™]љ\ЭО€	МЊNKLLKLЊMОЊЊ‰Л€NВ€ЫЫњЭ\ЪYЫXШ[О€\ЪYЫXШ[ИHВ€Y€KЬ™[WЪY€Л\]Z\WЪY€K\ЭX\љ[ЧЪY€™]›ЩШYЧЩ[N€ќ[€NВ‚€Yќ\‘XXЪ


HO€љKќ\ЩT™X[[Y\њК
JNВ‚€™Y›Ь™QXXЪ


HO€В€™Y‹™\ЭYЛќ™ZXЭ[ИHИ‹‹њ™Y‹™\ЭYЛќ™ZXЭ[Л\ЧЩњ›ЭN€	ФХ“ЙЛЭXШ[ЧШШXљ[™N€€NВ€™Y‹™\ЭYЛ›[ЭЬљ\ЭHHИ‹‹њ™Y‹™\ЭYЛ›[ЭЬљ\ЭK\ЧЫ[ЭЬљ\ЭN€	ФХ“ЙИNВ€™Y‹™\ЭYЛњЫЫXЪ]XШ[ФЭ›ИHИY€ЛЭ]\О€	РУУ‘’T“PQIИNВ€™Y‹™\ЭYЛ›Ь™[T[™[ќHHИY€NK]WЪЬWЬШZYN€ќ[NВ€™Y‹™\ЭYЛќљ[Э[ЬИHЮВ€Y€\]Z\WЪY€‹\™љ[€T‘’TЛ’S•QФђS•WФХ“Л]]›О€ќYK\Эљ[Э[YЧЩ[N€ќ[€WNВ€JNВ‚€]
	Щ]™H[\Y\€ИЩ\ЭЬ€Hњ›ЭHH[ШШ\€Ь™[HХ“ЙЛ\Ю[И

HO€В€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ‘њ›ЭK[Р]]Ьљ^\ЉJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ€^XЭ
[Р]]Ьљ^\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H™Z™Z]\€ЫЫXЪ]pйриЫИХ“ИЫЫЫpлYIЛ\Ю[И

HO€В€™Y‹™\ЭYЛњЫЫXЪ]XШ[ФЭ›ИHИY€ЛЭ]\О€	РУУђУRQIИNВ€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€JNВ‚€]™XXЪ
ЙСSWХ’PQСSIЛ	СSWРS‘SQS•ЙЛ	РРSђСSQIЧJJ	Щ]™H™Z™Z]\€[ШШpйриЫИHЫЫXЪ]pйриЫИ	\ЙЛ\Ю[И
Э]\КHO€В€™Y‹™\ЭYЛњЫЫXЪ]XШ[ФЭ›ИHИY€ЛЭ]\ИNВ€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€JNВ‚€]
	Щ]™H™Z™Z]\€ЫЫXЪ]pйриЫИЫЫ™љ\›XYHЩ[HЬ™[H[™[ќIЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Ь™[T[™[ќHH[™Yљ[™YВ€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€JNВ‚€]™XXЪ
В€И\ЧЩњ›ЭN€	РQRS’TХђUUђIЛЭ]\О€	СTФУ’U‘S	ЛY[њШYЩ[N€	УИ™pлXЭ[И°иЫИ\ќ[ЩH0ињ›ЭHХ“ЙИK€И\ЧЩњ›ЭN€	ФХ“ЙЛЭ]\О€	УPS•USђРSЙЛY[њШYЩ[N€	УИ™pлXЭ[И\Э0иH[HX[ќ][°йриЫЙИK€JJ	Щ]™H™Z™Z]\€™pлXЭ[ИHњ›ЭH	\ЧЩњ›ЭHЫЫHЭ]\И	Э]\ЙЛ\Ю[И
И\ЧЩњ›ЭKЭ]\ЛY[њШYЩ[HJHO€В€™Y‹™\ЭYЛќ™ZXЭ[ИHИ‹‹њ™Y‹™\ЭYЛќ™ZXЭ[Л\ЧЩњ›ЭKЭ]\ИNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€Y\ЬШYЩN€Y[њШYЩ[HJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]™XXЪ
МK‹JJ	Щ]™HXЩZ]\€	ZH0мШљ]ККH›И[Z]HИ™pлXЭ[ИЫЫH[H[ќYЬ[ќH\ЪYЫYЙЛ\Ю[И
Ш\XЪYYJHO€В€™Y‹™\ЭYЛќ™ZXЭ[ИHИ‹‹њ™Y‹™\ЭYЛќ™ZXЭ[ЛШ\XЪYYWЫX^[XN€Ш\XЪYYHNВ€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉИ‹‹™YЬЛШ\XЪYYWЭ][^YN€Ш\XЪYYHKЩ\ЭЬ”Э›Л[Р]]Ьљ^\ЉJB€њ™\ЫЫ™\ЛќС\]X[
ИY€NK\ЧЫЬ\XШ[О€	ФХ“ЙИJNВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЫЩJ
NВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЪ]
	ФХ“ЙКNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КИШ\XЪYYWЭ][^YN€Ш\XЪYYKЭ]\О€	РSРРQIИJK€JNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЮВ€X™[N€	ЫЬ™[њЧЬЭ›ЧЪ[ќYЬ[ќ\ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КИЬ™[WЪY€NK\ЭX\љ[ЧЪY€JK€WJNВ€JNВ‚€]™XXЪ
В€ИШ\XЪYYSX^[XN€KШ\XЪYYU][^YN€€K€ИШ\XЪYYSX^[XN€‹Ш\XЪYYU][^YN€ИK€ИШ\XЪYYSX^[XN€KШ\XЪYYU][^YN€HK€JJ	Щ]™H™Z™Z]\€Ш\XЪYYH][^YH	Ш\XЪYYU][^YH[H™pлXЭ[ИЫЫHШ\XЪYYH	Ш\XЪYYSX^[XIЛ€\Ю[И
ИШ\XЪYYSX^[XKШ\XЪYYU][^YHJHO€В€™Y‹™\ЭYЛќ™ZXЭ[ИHИ‹‹њ™Y‹™\ЭYЛќ™ZXЭ[ЛШ\XЪYYWЫX^[XN€Ш\XЪYYSX^[XHNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉИ‹‹™YЬЛШ\XЪYYWЭ][^YN€Ш\XЪYYU][^YHKЩ\ЭЬ”Э›КJB€њ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€KY\ЬШYЩN€	УИ™pлXЭ[И°иЫИ[HШ\XЪYYHЭYљXЪY[ќIИJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
™X][X\‘љ[TЭ›КK››ЭќТ]™P™Y[ђШ[Y

NВ€K€
NВ‚€]™XXЪ
В€ИЭ]\УЬ™[N€	РSРРQIЛЭ]\Х™ZXЭ[О€	Ф‘TСT•ђQЙЛYЫЬN€	МЊNKLLKLЊLЋЊЊ‰ИK€ИЭ]\УЬ™[N€	СSWСTУРРSQS•ЙЛЭ]\Х™ZXЭ[О€	СSWХTУЙЛYЫЬN€	МЊNKLLKLЊLОЊМЊ‰ИK€JJ	Щ]™H™\Щ\ќ\€™pлXЭ[И	Э]\Х™ZXЭ[И\HЭ]›И[ЭЬљ\ЭH[H\°л[ЩИ\Э[ќЙЛ\Ю[И
ИЭ]\УЬ™[KЭ]\Х™ZXЭ[ЛYЫЬHJHO€В€љKќ\ЩQZЩU[Y\њКИСZЩN€ЙС]IЧHJNВ€љKњЩ]Ю\Э[U[YJ™]И]JYЫЬJJNВ€™Y‹™\ЭYЛќ™ZXЭ[ИHИ‹‹њ™Y‹™\ЭYЛќ™ZXЭ[ЛЭ]\О€Э]\Х™ZXЭ[ИNВ€ЫЫњЭЫЫ]P[ќ\љ[Ь€HВ€‹‹њ™\Щ\ќKЭ]\О€Э]\УЬ™[K™ZXЭ[ЧЪY€L\]Z\WЪY€KШ\XЪYYWЭ][^YN€Л€[љXЪ[ЧЬ™]љ\ЭО€	МЊNKLLKLЊLОЊЊ‰Лљ[WЬ™]љ\ЭО€	МЊNKLLKLЊMЊЊ‰Л€NВ€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHШЫЫ]P[ќ\љ[Ь—NВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉИ‹‹™YЬЛШ\XЪYYWЭ][^YN€ИKЩ\ЭЬ”Э›КJB€њ™\ЫЫ™\ЛќС\]X[
ИY€NK\ЧЫЬ\XШ[О€	ФХ“ЙИJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€™ZXЭ[ЧЪY€L[ЭЬљ\ЭWЪY€ЊШ\XЪYYWЭ][^YN€ЛЭ]\О€	РSРРQIЛX™\YWЩ[N€ќ[€[љXЪ[ЧЬ™]љ\ЭО€™]И]JYЬЛљ[љXЪ[ЧЬ™]љ\ЭКKљ[WЬ™]љ\ЭО€™]И]JYЬЛ™љ[WЬ™]љ\ЭКK€JK€JNВ€JNВ‚€]™XXЪ
В€И™XЭ\њЫО€	Э™pлXЭ[И[ШШYИHЭ]›И[ЭЬљ\ЭIЛЬ™[N€И™ZXЭ[ЧЪY€LHK€И™XЭ\њЫО€	Э™pлXЭ[И[H\ЫШШ[Y[ќЙЛЬ™[N€И™ZXЭ[ЧЪY€LЭ]\О€	СSWСTУРРSQS•ЙИHK€И™XЭ\њЫО€	Ы[ЭЬљ\ЭH[ШШYИ[HЭ]›И™pлXЭ[ЙЛЬ™[N€И[ЭЬљ\ЭWЪY€ЊHK€JJ	Щ]™H™Z™Z]\€ЫШњ™\ЬЪpйриЫИЬ€	™XЭ\њЫЙЛ\Ю[И
ИЬ™[HJHO€В€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHЮИ‹‹њ™\Щ\ќK\]Z\WЪY€K‹‹›Ь™[HWNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJB€њ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€KЫЩYЫО€	РУУ‘“UЧРQСS‘IИJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€JNВ‚€]
	Щ]™H™Z™Z]\€\]Z\H[™^\Э[ќIЛ\Ю[И

HO€В€™Y‹™\ЭYЛ™\]Z\HH[™Yљ[™YВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€\]Z\H°иH™\Щ\ќYH[HЭ]HЫЫ]KY\Ы[ИЫЫH™pлXЭ[ИH[ЭЬљ\ЭHY™\™[ќ\ЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHЬ™\Щ\ќWNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJB€њ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€KЫЩYЫО€	РУУ‘“UЧРQСS‘IИJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
™X][X\‘љ[TЭ›КK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H[ШШ\€\]Z\HЩ[H\ШШ[H]X[™ИH™\Щ\ќHЫШњ™\ЬЭH0кHHЭ]H\]Z\HЫЫH™XЭ\њЫЬИ\Э[ќЬЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHЮИ‹‹њ™\Щ\ќK\]Z\WЪY€HWNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™\ЫЫ™\ЛќС\]X[
ИY€NK\ЧЫЬ\XШ[О€	ФХ“ЙИJNВ€^XЭ
[ШЪХћ
K››ЭќТ]™P™Y[ђШ[YЪ]
	Щ\ШШ[\ЧЬЭ›ЙКNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КИЭ]\О€	РSРРQIЛ\]Z\WЪY€‹™ZXЭ[ЧЪY€L[ЭЬљ\ЭWЪY€ЊJK€JNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЮВ€X™[N€	ЫЬ™[њЧЬЭ›ЧЪ[ќYЬ[ќ\ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КИЬ™[WЪY€NK\]Z\WЪY€‹\ЭX\љ[ЧЪY€JK€WJNВ€JNВ‚€]™XXЪ
В€ИШ\ЫО€	Ь™\Щ\ќHHY\ЫXH\]Z\H›ЬHИ\°л[ЩЙЛЬ™[N€И[љXЪ[ЧЬ™]љ\ЭО€	МЊNKLLKLЊNNЊЊ‰Лљ[WЬ™]љ\ЭО€	МЊNKLLKLЊЊNЊЊ‰ИHK€ИШ\ЫО€	ШЫЫ]HHY\ЫXH\]Z\H°иHЫЫЫpлYIЛЬ™[N€ИЭ]\О€	РУУђУRQIИHK€JJ	Щ]™H[ШШ\€H\]Z\HЫЫH	Ш\ЫЙЛ\Ю[И
ИЬ™[HJHO€В€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHЮИ‹‹њ™\Щ\ќK‹‹›Ь™[HWNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJKњ™\ЫЫ™\ЛќС\]X[
ИY€NK\ЧЫЬ\XШ[О€	ФХ“ЙИJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КИЭ]\О€	РSРРQIЛ\]Z\WЪY€€JK€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€[ќYЬ[ќH™\Щ\ќYИ[HЭ]HЫЫ]HЫЫH\]Z\K™pлXЭ[ИH[ЭЬљ\ЭH\Э[ќЬЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHЮИ‹‹њ™\Щ\ќK\]Z\WЪY€HWNВ€™Y‹™\ЭYЛ™\ЪYЫXЫЩ\ИHЩ\ЪYЫXШ[ЧNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉYЬЛЩ\ЭЬ”Э›КJB€њ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€KЫЩYЫО€	РУУ‘“UЧРQСS‘IИJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€JNВ‚€]
	Щ]™H™\›ЩЬ[X\€HЬ™[HЩ[HЫЫ™›]ИЫЫHH°мЬљXH™\Щ\ќHH™\Щ\ќ\€ЭXH\ЪYЫpйриЫЙЛ\Ю[И

HO€В€ЫЫњЭ]X[HИ‹‹њ™\Щ\ќKY€NKЫЫXЪ]XШ[ЧЪY€Л™ZXЭ[ЧЪY€L[ЭЬљ\ЭWЪY€ЊNВ€™Y‹™\ЭYЛњЫЫXЪ]XШ[ФЭ›ИHИY€ЛЭ]\О€	СSWРS‘SQS•ЙИNВ€™Y‹™\ЭYЛќљXYЩ[HH]X[В€™Y‹™\ЭYЛ›Ь™[њСPYЩ[™HHШ]X[NВ€™Y‹™\ЭYЛ™\ЪYЫXЫЩ\ИHЮИ‹‹™\ЪYЫXШ[ЛЬ™[WЪY€NK\]Z\WЪY€€WNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKњ™\›ЩЬ[X\“Ь™[TЭ›КNKИ‹‹™YЬЛ[ќYЬ[ќ\ЧЪYО€[™Yљ[™YKЩ\ЭЬ”Э›КJB€њ™\ЫЫ™\ЛќС\]X[
ИY€NK\ЧЫЬ\XШ[О€	ФХ“ЙИJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РSРРQIЛ\]Z\WЪY€‹[љXЪ[ЧЬ™]љ\ЭО€™]И]JYЬЛљ[љXЪ[ЧЬ™]љ\ЭКK€љ[WЬ™]љ\ЭО€™]И]JYЬЛ™љ[WЬ™]љ\ЭКK€JK€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\ЛњЫЫYJ
ИX™[HJHO€X™[HOOH	ЫЬ™[њЧЬЭ›ЧЪ[ќYЬ[ќ\ЙКJKќР™J[ЩJNВ€JNВ‚€]
	Щ]™H[ШШ\€Щ[H\]Z\HHЬ™[H^\Э[ќHЫЫHHШ\XЪYYH[™›Ь›XYHЩ[HЬљX\€Э]IЛ\Ю[И

HO€В€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKЬљX\ЉИ‹‹™YЬЛ\]Z\WЪY€ќ[[ќYЬ[ќ\ЧЪYО€[™Yљ[™YKЩ\ЭЬ”Э›КJB€њ™\ЫЫ™\ЛќС\]X[
ИY€NK\ЧЫЬ\XШ[О€	ФХ“ЙИJNВ€^XЭ
™Y‹™\ЭYЛљ[њЩ\ќКKќС\]X[
ЧJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РSРРQIЛ€Ш\XЪYYWЭ][^YN€‹€\]Z\WЪY€ќ[€JK€JNВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	Ф‘TСT•ђQЙЛ€[ШЪХћ€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	СSWРS‘SQS•ЙИK€JNВ€JNВџJNВ‚™\ШЬљX™J	ЭљXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[IЛ

HO€В€™Y›Ь™QXXЪ


HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\О€	РQСS‘QIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ€JNВ‚€]
	Ъ[\YHЩ\ЭЬ€H[љXЪX\€ЫЫ]HХ“ЙЛ\Ю[И

HO€В€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J	ФХ“ЙЛKLЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ€JNВ‚€]
	Щ]™H™Z™Z]\€љXYЩ[H]YH°иЫИ\Э0иHYЩ[™YIЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\О€	РУУђУRQIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€L€Щ\ЭЬ‘њ›ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]™XXЪ
Э[™Yљ[™Yќ[	ЙЛ	И	ЧJJ	Щ]™H›Ь]YX\€HШpлYHЩ[H\Э[›И
	ZЉIЛ\Ю[И
\Э[›КHO€В€™Y‹™\ЭYЛњЫЫXЪ]XШ[ИHИ‹‹њ™Y‹™\ЭYЛњЫЫXЪ]XШ[Л\Э[›ИNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J	РQRS’TХђUUђIЛKLЩ\ЭЬ‘њ›ЭJJKњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€€Y\ЬШYЩN€	Т[™›Ь›YHИ\Э[›И[ќ\ИH™YЪ\Э\€HШpлYHИ™pлXЭ[ЙЛ€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H›Ь]YX\€HШpлYHHЬ™[HХ“ИЩ[HШШ[HШЫЬњ°к›ЪXIЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHИY€KЭ]\О€	РSРРQIЛ™ZXЭ[ЧЪY€L[ЭЬљ\ЭWЪY€ЊNВ€™Y‹™\ЭYЛњЫЫXЪ]XШ[ФЭ›ИHИY€ЛЭ]\О€	СSWРS‘SQS•ЙЛШШ[ЫШЫЬњ™[ЪXN€	И	ИNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J	ФХ“ЙЛKL[ЭЬљ\ЭTЭ›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€JNВ‚€]
	Щ]™H™Z™Z]\€ЫH[љXЪX[Y[›Ь€]YHИЫH]X[И™pлXЭ[ЙЛ\Ю[И

HO€В€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€NNK€Щ\ЭЬ‘њ›ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€€Y\ЬШYЩN‚€	УИЫH[љXЪX[°иЫИЩHЩ\€Y[›Ь€]YHИЫH]X[И™pлXЭ[И
L
IЛ€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€™pлXЭ[И[HЭ]HљXYЩ[H[H[™[Y[ќЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Э]\ХљXYЩ[њЛќ™ZXЭ[ЧЪY™[WШ[™[Y[ќИHќYNВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€L€Щ\ЭЬ‘њ›ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€HJNВ€JNВ‚€]
	Щ]™H[љXЪX\€HљXYЩ[HHX\Ш\€™pлXЭ[ИH[ЭЬљ\ЭH[H\ЫЙЛ\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€L€Щ\ЭЬ‘њ›ЭB€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	СSWРS‘SQS•ЙЛ€ЫWЪ[љXЪX[€L€]WЪЬWЩY™]]WЬШZYN€^XЭ[ћJ]JK€JK€JNВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	СSWХTУЙЛ€[ШЪХћ€
NВ‚€^XЭ
[ЭЬљ\ЭS[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€Њ€	СSWХ’PQСSIЛ€[ШЪХћ€
NВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[Y[Y\КЉNВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWТS’PТPQIЛ€\Э[]\љ[ЬО€НWK€\›\Э[›О€	ЛЭљXYЩ[њЙЛ€JB€
NВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWТS’PТPQIЛ€\Э[]\љ[ЬО€НK€\›\Э[›О€	ЛЬЫЫXЪ]XЫЩ\ЙЛ€JB€
NВ€›Ь€
ЫЫњЭЛ]™[ќЧHЩ€љK›[ШЪЩY
X›XШ\“›ЭYљXШXШ[КK›[ШЪЛШ[КHВ€^XЭ
]™[ќЛњ\Ъ
KќР™U[™Yљ[™Y

NВ€B€JNВ‚€]
	РN[И\XШH]љ\ЫИ]X[™ИЫЫXЪ][ќH[X™[HHЩ\ЭЬ‰Л\Ю[И

HO€В€™Y‹™\ЭYЛњЫЫXЪ][ќS›ЭYљXШXШ[ТYHNВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€L€Щ\ЭЬ‘њ›ЭB€
NВ‚€ЫЫњЭ]™[ќЬИHљK›[ШЪЩY
X›XШ\“›ЭYљXШXШ[КK›[ШЪЛШ[В€›X\

Л]™[ќЧJHO€]™[ќКNВ‚€^XЭ
]™[ќЬКKќТ]™S[™Э
ЉNВ€^XЭ
]™[ќЬЦМJKќС\]X[
^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWТS’PТPQIЛ€\Э[]\љ[ЬО€НWK€\›\Э[›О€	ЛЭљXYЩ[њЙЛ€JJNВ€^XЭ
]™[ќЬЦМWJKќС\]X[
^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWТS’PТPQIЛ€\Э[]\љ[ЬО€ЧK€\›\Э[›О€	ЛЬЫЫXЪ]XЫЩ\ЙЛ€JJNВ‚€ЫЫњЭЩ\Ф\ЬЫШ\ИH]™[ќЬЛ™›]X\

]™[ќКHO€]™[ќЛ™\Э[]\љ[ЬКNВ€^XЭ
Щ\Ф\ЬЫШ\КKќС\]X[
НWJNВ€^XЭ
]™[ќЬЛ™]™\ћJ
]™[ќКHO€]™[ќЛњ\ЪOOH[™Yљ[™Y
JKќР™JќYJNВ€JNВ‚€]
	Щ]™H[љXЪX\€Ь™[HХ“И[H\ЫШШ[Y[ќЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\О€	РSРРQIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	ФХ“ЙЛ€K€L€[ЭЬљ\ЭTЭ›В€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	СSWСTУРРSQS•ЙЛ€ЫWЪ[љXЪX[€L€]WЪЬWЬШZYN€^XЭ[ћJ]JK€JK€JNВ€JNВ‚€]
	Щ]™H\›Z]\€[ЭЬљ\ЭHHњ›ЭH[љXЪX\€ЭXH°мЬљXHљXYЩ[IЛ\Ю[И

HO€В€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€L€[ЭЬљ\ЭQњ›ЭB€
B€
Kњ™\ЫЫ™\ЛќС\]X[
В€Y€K€\ЧЫЬ\XШ[О€	РQRS’TХђUUђIЛ€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	СSWРS‘SQS•ЙЛ€ЫWЪ[љXЪX[€L€JK€JNВ‚€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉKќТ]™P™Y[ђШ[YЪ]
€^XЭ›Шљ™XЭЫЫќZ[љ[™КИ\ЭX\љ[ЧЪY€МJK€[ШЪХћ€
NВ€JNВ‚€]
	Щ]™H\›Z]\€[ЭЬљ\ЭHХ“И[љXЪX\€ЭXH°мЬљXHЬ™[IЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\О€	РSРРQIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	ФХ“ЙЛ€K€L€[ЭЬљ\ЭTЭ›В€
B€
Kњ™\ЫЫ™\ЛќС\]X[
В€Y€K€\ЧЫЬ\XШ[О€	ФХ“ЙЛ€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	СSWСTУРРSQS•ЙЛ€ЫWЪ[љXЪX[€L€JK€JNВ€JNВ‚€]
	Щ]™H[\Y\€[ЭЬљ\ЭHH[љXЪX\€љXYЩ[HHЭ]›И[ЭЬљ\ЭIЛ\Ю[И

HO€В€ЫЫњЭЭ]›У[ЭЬљ\ЭHHВ€Y€NK€\™љ[€T‘’TЛ“SХФ’TХWС”“ХK€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€L€Э]›У[ЭЬљ\ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќТ]™S[™Э

NВ€JNВџJNВ‚™\ШЬљX™J	ЭљXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[IЛ

HO€В€]
	Ъ[\YHЩ\ЭЬ€Hљ[[^\€ЫЫ]HХ“ЙЛ\Ю[И

HO€В€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J	ФХ“ЙЛKLЩ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ€JNВ€™Y›Ь™QXXЪ


HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€K€Э]\О€	СSWРS‘SQS•ЙЛ€ЫWЪ[љXЪX[€L€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ€JNВ‚€]
	Щ]™H[\Y\€[ЭЬљ\ЭHHљ[[^\€љXYЩ[HHЭ]›И[ЭЬљ\ЭIЛ\Ю[И

HO€В€ЫЫњЭЭ]›У[ЭЬљ\ЭHHВ€Y€NK€\™љ[€T‘’TЛ“SХФ’TХWС”“ХK€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€LL€Э]›У[ЭЬљ\ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќТ]™S[™Э

NВ€JNВ‚€ЛИ“MО€HTH[YHH]Z[ЫY]YЩ[Hљ[[Щ[H\[™\€H[ќ\™XЩB€]™XXЪ
В€ЙРQRS’TХђUUђIЛ	СSWРS‘SQS•ЙЛ

HO€Щ\ЭЬ‘њ›ЭWK€ЙФХ“ЙЛ	СSWСTУРРSQS•ЙЛ

HO€[ЭЬљ\ЭTЭ›ЧK€H\ИЫЫњЭ
J	Щ]™H™Z™Z]\€ЫHљ[[Y[›Ь€]YHИЫH[љXЪX[
	\КHЩ[HЬ]\€YIЛ\Ю[И
\ЛЭ]\Л]]ЬЉHO€В€™Y‹™\ЭYЛќљXYЩ[HHИ‹‹њ™Y‹™\ЭYЛќљXYЩ[KЭ]\ИNВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J\ЛKNNK]]ЬЉ
JJKњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€€Y\ЬШYЩN€	УИЫHљ[[°иЫИЩHЩ\€Y[›Ь€]YHИЫH[љXЪX[
L
IЛ€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќТ]™S[™Э

NВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H\›Z]\€ЫHљ[[YЭX[[ИЫH[љXЪX[	Л\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J	РQRS’TХђUUђIЛKLЩ\ЭЬ‘њ›ЭJNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КИЭ]\О€	РУУђУRQIЛЫWЩљ[[€LJK€JNВ€JNВ‚€]™XXЪ
Ыќ[[™Yљ[™YJJ	Щ]™H™Z™Z]\€Hљ[[^pйриЫИ]X[™ИИЫH[љXЪX[0кH	\ЙЛ\Ю[И
ЫR[љXЪX[
HO€В€™Y‹™\ЭYЛќљXYЩ[HHИ‹‹њ™Y‹™\ЭYЛќљXYЩ[KЫWЪ[љXЪX[€ЫR[љXЪX[NВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J	РQRS’TХђUUђIЛKLLЩ\ЭЬ‘њ›ЭJJKњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€K€Y\ЬШYЩN€	РHљXYЩ[H°иЫИЬЬЭZHЫH[љXЪX[™YЪ\ЭYЙЛ€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќТ]™S[™Э

NВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™HЫЫЫZ\‹]X[^\€ИЫHИ™pлXЭ[ИHX™\\€ЬИ™XЭ\њЫЬЙЛ\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€LL€Щ\ЭЬ‘њ›ЭB€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РУУђУRQIЛ€ЫWЩљ[[€LL€JK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЭљXYЩ[IЛ€[Ь™\О€ИЭ]\О€	РУУђУRQIИK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	Э™ZXЭ[ЬЙЛ€[Ь™\О€В€ЫWШ]X[€	СФ‘PUTХ
ЫWШ]X[КIЛ€K€JNВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	СTФУ’U‘S	Л€[ШЪХћ€
NВ‚€^XЭ
[ЭЬљ\ЭS[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€Њ€	СTФУ’U‘S	Л€[ШЪХћ€
NВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[Y[Y\КЉNВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWС’SђSVђQIЛ€\Э[]\љ[ЬО€НWK€\›\Э[›О€	ЛЭљXYЩ[њЙЛ€JB€
NВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWС’SђSVђQIЛ€\Э[]\љ[ЬО€НK€\›\Э[›О€	ЛЬЫЫXЪ]XЫЩ\ЙЛ€JB€
NВ€›Ь€
ЫЫњЭЛ]™[ќЧHЩ€љK›[ШЪЩY
X›XШ\“›ЭYљXШXШ[КK›[ШЪЛШ[КHВ€^XЭ
]™[ќЛњ\Ъ
KќР™U[™Yљ[™Y

NВ€B€JNВ‚€]
	Щ]™HX[ќ\€И™pлXЭ[И™\Щ\ќYИЩHЭ]™\€Э]HљXYЩ[HYЩ[™YIЛ\Ю[И

HO€В€™Y‹™\ЭYЛ›Э]\ХљXYЩ[њЛќ™ZXЭ[ЧЪYYЩ[™YHHќYNВ‚€]ШZ]љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€LL€Щ\ЭЬ‘њ›ЭB€
NВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	Ф‘TСT•ђQЙЛ€[ШЪХћ€
NВ€JNВ‚€]™XXЪ
ЙСSWСTУРРSQS•ЙЛ	У“ЧУРРS	ЧJJ	Щ]™HЫЫЫZ\€HЫЫXЪ]pйриЫИХ“Иќ[ќИЫЫHHЬ™[H[H	\ЙЛ\Ю[И
Э]\КHO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€Л€Э]\Л€ЫWЪ[љXЪX[€L€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	ФХ“ЙЛ€K€LL€[ЭЬљ\ЭTЭ›В€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РУУђУRQIЛ€]WЪЬWШЫЫЫ\Ш[О€^XЭ[ћJ]JK€JK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РУУђУRQIИK€JNВ€JNВ‚€]
	Щ]™H\›Z]\€[ЭЬљ\ЭHHњ›ЭHљ[[^\€ЭXH°мЬљXHљXYЩ[IЛ\Ю[И

HO€В€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€LL€[ЭЬљ\ЭQњ›ЭB€
B€
Kњ™\ЫЫ™\ЛќС\]X[
В€Y€K€\ЧЫЬ\XШ[О€	РQRS’TХђUUђIЛ€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РУУђУRQIЛ€ЫWЩљ[[€LL€JK€JNВ‚€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉKќТ]™P™Y[ђШ[YЪ]
€^XЭ›Шљ™XЭЫЫќZ[љ[™КИ\ЭX\љ[ЧЪY€МJK€[ШЪХћ€
NВ€JNВ‚€]
	Щ]™H\›Z]\€[ЭЬљ\ЭHХ“Иљ[[^\€ЭXH°мЬљXHЬ™[IЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	СSWСTУРРSQS•ЙЛ€ЫWЪ[љXЪX[€L€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	ФХ“ЙЛ€K€LL€[ЭЬљ\ЭTЭ›В€
B€
Kњ™\ЫЫ™\ЛќС\]X[
В€Y€K€\ЧЫЬ\XШ[О€	ФХ“ЙЛ€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РУУђУRQIЛ€ЫWЩљ[[€LL€JK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РУУђУRQIИK€JNВ€JNВџJNВ‚™\ШЬљX™J	ЭљXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[IЛ

HO€В€]
	Ы°иЫИYљ[™HЫЫќ^И]X[™ИИЩ\ЭЬ€°иЫИ\Э0иH]]Ьљ^YИHШ[Щ[\€HЬ\pйриЫЙЛ\Ю[И

HO€В€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J	РQRS’TХђUUђIЛKЩ\ЭЬ”Э›Л[ЩK[™Yљ[™Y[Р]]Ьљ^\ЉJB€њ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ€^XЭ
[Р]]Ьљ^\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H™Z™Z]\€љXYЩ[H[H[™[Y[ќЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\О€	СSWРS‘SQS•ЙЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€Щ\ЭЬ‘њ›ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™H™Z™Z]\€љXYЩ[H[™^\Э[ќIЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HH[™Yљ[™YВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€Щ\ЭЬ‘њ›ЭB€
B€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€JNВ‚€]
	Щ]™HШ[Щ[\‹X™\\€ЬИ™XЭ\њЫЬИHX[ќ\€HЫЫXЪ]pйриЫИ\›ЭYIЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€K€Э]\О€	РQСS‘QIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€Щ\ЭЬ‘њ›ЭK€[ЩK€[™Yљ[™Y€[Р]]Ьљ^\‹€
NВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЫЩJ
NВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЪ]
	РQRS’TХђUUђIКNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЭљXYЩ[њЧЩњ›ЭIЛ€[Ь™\О€ИЭ]\О€	РРSђСSQIИK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЭљXYЩ[IЛ€[Ь™\О€ИЭ]\О€	РT“ХђQIИK€JNВ‚€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€L€	СTФУ’U‘S	Л€[ШЪХћ€
NВ‚€^XЭ
[ЭЬљ\ЭS[Щ[]X[^\”Э]\КKќТ]™P™Y[ђШ[YЪ]
€Њ€	СTФУ’U‘S	Л€[ШЪХћ€
NВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[Y[Y\КЉNВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWРРSђСSQIЛ€\Э[]\љ[ЬО€ММK€\›\Э[›О€	ЛЭљXYЩ[њЙЛ€\Ъ€^XЭ›Шљ™XЭЫЫќZ[љ[™КИШ]YЫЬљXN€	Х’PQСS”ЙИJK€JB€
NВ€^XЭ
X›XШ\“›ЭYљXШXШ[КKќТ]™P™Y[ђШ[YЪ]
€[ШЪХћ€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWРРSђСSQIЛ€\Э[]\љ[ЬО€НK€\›\Э[›О€	ЛЬЫЫXЪ]XЫЩ\ЙЛ€JB€
NВ€JNВ‚€]
	РMИ[И›ЭYљXШHЩ\ЭЬ€]YH[X™[HHЫЫXЪ][ќIЛ\Ю[И

HO€В€™Y‹™\ЭYЛњЫЫXЪ][ќS›ЭYљXШXШ[ТYHОВ€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€K€Э]\О€	РQСS‘QIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J€	РQRS’TХђUUђIЛKЩ\ЭЬ‘њ›ЭB€
NВ‚€ЫЫњЭ]™[ќЬИHљK›[ШЪЩY
X›XШ\“›ЭYљXШXШ[КK›[ШЪЛШ[В€›X\

Л]™[ќЧJHO€]™[ќКNВ‚€^XЭ
]™[ќЬКKќТ]™S[™Э
ЉNВ€^XЭ
]™[ќЬЦМJKќС\]X[
^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWРРSђСSQIЛ€\Э[]\љ[ЬО€ММK€\›\Э[›О€	ЛЭљXYЩ[њЙЛ€JJNВ€^XЭ
]™[ќЬЦМWJKќС\]X[
^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€\О€	Х’PQСSWРРSђСSQIЛ€\Э[]\љ[ЬО€ЧK€\›\Э[›О€	ЛЬЫЫXЪ]XЫЩ\ЙЛ€JJNВ‚€^XЭ
]™[ќЬЛ™›]X\

]™[ќКHO€]™[ќЛ™\Э[]\љ[ЬКJB€ќС\]X[
ММJNВ€JNВ‚€]
	Щ]™HШ[Щ[\€[X°к[HHЫЫXЪ]pйриЫИ]X[™ИYYЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€K€Э]\О€	РQСS‘QIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J€	РQRS’TХђUUђIЛ€K€Щ\ЭЬ‘њ›ЭK€ќYB€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЭљXYЩ[IЛ€[Ь™\О€ИЭ]\О€	РРSђСSQIИK€JNВ€JNВ‚€]
	Щ]™H]›Ы™\€HЫЫXЪ]pйриЫИХ“И\HљXYЩ[H[ИШ[Щ[\€HЬ™[HH[\\€HЫЫ™љ\›XpйриЫЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	РSРРQIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J€	ФХ“ЙЛ€K€Щ\ЭЬ”Э›В€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РРSђСSQIИK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	СSWХ’PQСSIЛЫЫ™љ\›XYЧЬЬЋ€ќ[ЫЫ™љ\›XYЧЩ[N€ќ[K€JNВ€JNВ‚€]
	Щ]™HШ[Щ[\€Ь™[HХ“ИYЭX\™[™И[ШШpйриЫИH]›Ы™\€HЫЫXЪ]pйриЫИ0иљXYЩ[IЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€‹€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	РQХPT‘S‘ЧРSРРPРSЙЛ€™ZXЭ[ЧЪY€ќ[€[ЭЬљ\ЭWЪY€ќ[€NВ‚€ЫЫњЭ[Р]]Ьљ^\€HљK™›Љ
NВ€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J	ФХ“ЙЛ‹Щ\ЭЬ”Э›Л[ЩK[™Yљ[™Y[Р]]Ьљ^\ЉNВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЫЩJ
NВ€^XЭ
[Р]]Ьљ^\ЉKќТ]™P™Y[ђШ[YЪ]
	ФХ“ЙКNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РРSђСSQIИK€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	СSWХ’PQСSIЛЫЫ™љ\›XYЧЬЬЋ€ќ[ЫЫ™љ\›XYЧЩ[N€ќ[K€JNВ€ЛИЩ[H™pлXЭ[И™[H[ЭЬљ\ЭKYHHX™\\‚€^XЭ
™Y‹™\ЭYЛќ\]\ЛњЫЫYJ
JHO€KќX™[HOOH	Э™ZXЭ[ЬЙИKќX™[HOOH	Ы[ЭЬљ\Э\ЙКJKќР™J[ЩJNВ€JNВ‚€]
	Щ]™HШ[Щ[\€Ь™[HХ“ИYЭX\™[™И[ШШpйриЫИќ[ќИЫЫHHЫЫXЪ]pйриЫЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€‹€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	РQХPT‘S‘ЧРSРРPРSЙЛ€™ZXЭ[ЧЪY€ќ[€[ЭЬљ\ЭWЪY€ќ[€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J	ФХ“ЙЛ‹Щ\ЭЬ”Э›ЛќYJNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РРSђСSQIИK€JNВ€JNВ‚€]
	Ы°иЫИ]™HШ[Щ[\€Ь™[HХ“И[H\ЫШШ[Y[ќЙЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€‹€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	СSWСTУРРSQS•ЙЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J	ФХ“ЙЛ‹Щ\ЭЬ”Э›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€JNВ‚€]
	Щ]™HX[ќ\€HЫЫ™љ\›XpйриЫИ]X[™ИHЫЫXЪ]pйриЫИХ“И[X°к[H0кHШ[Щ[YIЛ\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	РSРРQIЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩKШ[Щ[\•љXYЩ[J	ФХ“ЙЛKЩ\ЭЬ”Э›ЛќYJNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РРSђСSQIИK€JNВ€JNВџJNВ‚™\ШЬљX™J	Р“МHH™YЪ\Э\ђЪYШYSШШ[Э›ЙЛ

HO€В€™Y›Ь™QXXЪ


HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\О€	СSWСTУРРSQS•ЙЛ€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ€JNВ‚€]
	Щ]™H\›Z]\€]YHИ[ЭЬљ\ЭHХ“И™YЪ\Э™HHЪYШYH[ИШШ[	Л\Ю[И

HO€В€]ШZ]љXYЩ[TЩ\ќљXЩKњ™YЪ\Э\ђЪYШYSШШ[Э›КK[ЭЬљ\ЭTЭ›КNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	У“ЧУРРS	ИK€JNВ‚€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉKќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Р“МHH]™Hљ[[^\€[XHЫЫ]HХ“ИЫЫHЭ]\И“ЧУРРS	Л\Ю[И

HO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€ЫЫXЪ]XШ[ЧЪY€Л€Э]\О€	У“ЧУРРS	Л€ЫWЪ[љXЪX[€L€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J€	ФХ“ЙЛ€K€LL€[ЭЬљ\ЭTЭ›В€
NВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЫЬ™[њЧЬЭ›ЙЛ€[Ь™\О€^XЭ›Шљ™XЭЫЫќZ[љ[™КВ€Э]\О€	РУУђУRQIЛ€]WЪЬWШЫЫЫ\Ш[О€^XЭ[ћJ]JK€JK€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќРЫЫќZ[‘\]X[
В€X™[N€	ЬЫЫXЪ]XЫЩ\ЧЬЭ›ЙЛ€[Ь™\О€ИЭ]\О€	РУУђУRQIИK€JNВ€JNВ‚€]™XXЪ
ЙРSРРQIЛ	У“ЧУРРS	Л	РУУђУRQIЛ	РРSђСSQIЧJJ	Ь™Z™Z]HЪYШYHЫЫHЭ]\И	\ИЩ[H]]pйриЫЙЛ\Ю[И
Э]\КHO€В€™Y‹™\ЭYЛќљXYЩ[HHВ€Y€K€Э]\Л€™ZXЭ[ЧЪY€L€[ЭЬљ\ЭWЪY€Њ€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKњ™YЪ\Э\ђЪYШYSШШ[Э›КK[ЭЬљ\ЭTЭ›КB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€K€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќТ]™S[™Э

NВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ‚€]
	Щ]™H[\Y\€[ЭЬљ\ЭHХ“ИH™YЪ\Э\€ЪYШYHHЭ]›И[ЭЬљ\ЭIЛ\Ю[И

HO€В€ЫЫњЭЭ]›У[ЭЬљ\ЭHHВ€Y€NK€\™љ[€T‘’TЛ“SХФ’TХWФХ“Л€NВ‚€]ШZ]^XЭ
€љXYЩ[TЩ\ќљXЩKњ™YЪ\Э\ђЪYШYSШШ[Э›КKЭ]›У[ЭЬљ\ЭJB€
Kњ™Z™XЭЛќУX]ЪШљ™XЭ
В€Э]\РЫЩN€Л€JNВ‚€^XЭ
™Y‹™\ЭYЛќ\]\КKќТ]™S[™Э

NВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВџJNВ‚‚™\ШЬљX™J	Ш]]Ьљ^pйриЫИЬ\XЪ[Ы[Х“И[™\[™[ќHH[ќ\™XЩIЛ

HO€В€]™XXЪ
В€МЊKT‘’TЛђQRS’TХђQФ—K€МЊ‹T‘’TЛ‘СTХФ—ФХ“ЧK€МЊЛT‘’TЛ‘СTХФ—С”“ХWK€МЊT‘’TЛ“SХФ’TХWС”“ХWK€МЊKT‘’TЛ”УУPТUS•WK€H\ИЫЫњЭ
J	Ы™YШHЩ\И\И[њЪpйрнY\И[И\™љ[	\ИЩ[HY™Z]ЬЙЛ\Ю[И
Y\™љ[
HO€В€ЫЫњЭ]]Ь€HИY\™љ[NВ€›Ь€
ЫЫњЭЬ\XШ[ИЩ€В€

HO€љXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J	ФХ“ЙЛKL]]ЬЉK€

HO€љXYЩ[TЩ\ќљXЩKњ™YЪ\Э\ђЪYШYSШШ[Э›КK]]ЬЉK€

HO€љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J	ФХ“ЙЛKLL]]ЬЉK€JH]ШZ]^XЭ
Ь\XШ[К
JKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ€^XЭ
[ШЪС‹ќ[њШXЭ[ЫЉK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
™ZXЭ[У[Щ[]X[^\”Э]\КK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
[ЭЬљ\ЭS[Щ[]X[^\”Э]\КK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ€]™XXЪ
ЙЪ[љXЪX\‰Л	Щљ[[^\‰ЧH\ИЫЫњЭ
J	Ы™YШH	\ИHЭ]›И[ЭЬљ\ЭHЩ[HШШ\€]љY0к›ЪX\ИЭHљ[IЛ\Ю[И
XШ[КHO€В€™Y‹™\ЭYЛќљXYЩ[HHИY€K[ЭЬљ\ЭWЪY€Њ™ZXЭ[ЧЪY€L€Э]\О€XШ[ИOOH	Ъ[љXЪX\‰ИИ	РSРРQIИ€	У“ЧУРРS	ЛЫWЪ[љXЪX[€LNВ€ЫЫњЭЭ]›ИHИY€NK\™љ[€T‘’TЛ“SХФ’TХWФХ“ИNВ€]ШZ]^XЭ
XШ[ИOOH	Ъ[љXЪX\‰ИИљXYЩ[TЩ\ќљXЩKљ[љXЪX\•љXYЩ[J	ФХ“ЙЛKLЭ]›КB€€љXYЩ[TЩ\ќљXЩK™љ[[^\•љXYЩ[J	ФХ“ЙЛKLLЭ]›КJKњ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€ИJNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
™X][X\‘љ[TЭ›КK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
™YЪ\Э\‘]љY[ЪXSU[њЪXШ[КK››ЭќТ]™P™Y[ђШ[Y

NВ€^XЭ
ЫЫЫZ\“Ь\XШ[КK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВ€]
	Ь™]Ь›H]X[™ИHЬ™[H°иЫИ^\ЭIЛ\Ю[И

HO€В€]ШZ]^XЭ
љXYЩ[TЩ\ќљXЩKњ™YЪ\Э\ђЪYШYSШШ[Э›К[ЭЬљ\ЭTЭ›КJB€њ™Z™XЭЛќУX]ЪШљ™XЭ
ИЭ]\РЫЩN€JNВ€^XЭ
™Y‹™\ЭYЛќ\]\КKќС\]X[
ЧJNВ€^XЭ
]Y]ЬљXS[Щ[њ™YЪ\Э\ЉK››ЭќТ]™P™Y[ђШ[Y

NВ€JNВџJNВ