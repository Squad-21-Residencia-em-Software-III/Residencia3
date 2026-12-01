import type { Knex } from 'knex';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import { chaveExcecao, excecoesDoRegistro } from '../models/excecaoOdometroModel';
import type { TipoOperacao } from '../validators/viagemSchemas';
import { lerEvidenciaVerificada } from './armazenamentoEvidencias';

/**
 * Vínculo das fotos do odômetro com o início e o fim das viagens (SCRUM-208).
 * Tudo roda dentro da transação de iniciar/finalizar: sem foto válida (ou fase já coberta),
 * a transição não acontece. Tabelas da SCRUM-210 (PR #170).
 */

export type FaseOdometro = 'SAIDA' | 'CHEGADA';

export const CODIGOS_EVIDENCIA = {
  OBRIGATORIA: 'EVIDENCIA_OBRIGATORIA',
  INVALIDA: 'EVIDENCIA_INVALIDA',
  EXPIRADA: 'EVIDENCIA_EXPIRADA',
} as const;

// A foto enviada fica provisória (STAGING) até ser usada numa transição dentro deste prazo
export const VALIDADE_PROVISORIA_MS = 30 * 60 * 1000;

// Status que ocupam a fase (índices únicos parciais da SCRUM-210)
export const STATUS_DA_FASE = ['ATIVA', 'EXPURGADA_RETENCAO'] as const;

export interface EvidenciaOdometroRow {
  id: number;
  tipo_operacao: TipoOperacao;
  fase: FaseOdometro;
  viagem_frota_id: number | null;
  deslocamento_svo_id: number | null;
  ordem_svo_id: number | null;
  veiculo_id: number;
  motorista_id: number;
  km_registrado: number;
  modalidade: 'FOTO' | 'EXCECAO_GESTOR';
  status: string;
  storage_key: string | null;
  mime_type: string | null;
  tamanho_bytes: number | null;
  sha256: string | null;
  auditoria_id: number | null;
  registrado_por: number;
  excecao_aprovada_por: number | null;
  excecao_aprovada_em: Date | null;
  excecao_justificativa: string | null;
  criado_em: Date;
}

export interface DeslocamentoSvo {
  id: number;
  veiculo_id: number;
  motorista_id: number;
  km_inicial: number;
  status: string;
  tem_roteiro?: boolean;
  gps_obrigatorio_na_saida?: boolean | null;
  data_hora_saida?: Date | null;
}

export function exigeEncerramentoFisicoSvo(deslocamento: DeslocamentoSvo) {
  return deslocamento.tem_roteiro === true || deslocamento.gps_obrigatorio_na_saida === true;
}

export function expiraEm(criadoEm: Date | string): Date {
  return new Date(new Date(criadoEm).getTime() + VALIDADE_PROVISORIA_MS);
}

/** Deslocamento físico ao qual a ordem SVO está ligada, se houver. */
export async function deslocamentoDaOrdem(
  conexao: Knex | Knex.Transaction,
  ordemId: number,
  travar = false
): Promise<DeslocamentoSvo | undefined> {
  const consulta = conexao('deslocamentos_svo as d')
    .join('deslocamentos_svo_ordens as dor', 'dor.deslocamento_svo_id', 'd.id')
    .where('dor.ordem_svo_id', ordemId)
    .first('d.id', 'd.veiculo_id', 'd.motorista_id', 'd.km_inicial', 'd.status', 'd.gps_obrigatorio_na_saida', 'd.data_hora_saida',
      conexao.raw('EXISTS (SELECT 1 FROM deslocamentos_svo_roteiros r WHERE r.deslocamento_id = d.id) AS tem_roteiro'));
  return travar ? consulta.forUpdate('d') : consulta;
}

/** Deslocamento SVO em curso do veículo (no máximo um, pelo índice único). */
export async function deslocamentoEmCursoDoVeiculo(
  conexao: Knex | Knex.Transaction,
  veiculoId: number,
  travar = false
): Promise<DeslocamentoSvo | undefined> {
  const consulta = conexao('deslocamentos_svo as d')
    .where({ 'd.veiculo_id': veiculoId, 'd.status': 'EM_CURSO' })
    .first('d.id', 'd.veiculo_id', 'd.motorista_id', 'd.km_inicial', 'd.status', 'd.gps_obrigatorio_na_saida', 'd.data_hora_saida',
      conexao.raw('EXISTS (SELECT 1 FROM deslocamentos_svo_roteiros r WHERE r.deslocamento_id = d.id) AS tem_roteiro'));
  return travar ? consulta.forUpdate() : consulta;
}

/** Evidência que ocupa a fase: foto confirmada, exceção autorizada ou foto expurgada. */
export async function evidenciaDaFase(
  conexao: Knex | Knex.Transaction,
  tipo: TipoOperacao,
  alvoId: number,
  fase: FaseOdometro
): Promise<EvidenciaOdometroRow | undefined> {
  return conexao<EvidenciaOdometroRow>('evidencias_odometro')
    .where({
      tipo_operacao: tipo,
      fase,
      [tipo === 'ADMINISTRATIVA' ? 'viagem_frota_id' : 'deslocamento_svo_id']: alvoId,
    })
    .whereIn('status', STATUS_DA_FASE)
    .first();
}

/** Identifica se há pendências e qual ordem é referência da finalização física de um deslocamento SVO. */
export async function ordemReferenciaFinalizacaoSvo(
  conexao: Knex | Knex.Transaction,
  deslocamentoId: number,
): Promise<{ pendente: boolean; ultimaConcluida: { id: number } | undefined; referenciaId: number | undefined }> {
  const ordens = conexao('ordens_svo as o')
    .join('deslocamentos_svo_ordens as v', 'v.ordem_svo_id', 'o.id')
    .where('v.deslocamento_svo_id', deslocamentoId);
  const pendente = Boolean(await ordens.clone().whereNotIn('o.status', ['CONCLUIDA', 'CANCELADA']).first('o.id'));
  if (pendente) return { pendente: true, ultimaConcluida: undefined, referenciaId: undefined };
  const ultimaConcluida = await ordens.clone().where('o.status', 'CONCLUIDA')
    .orderBy('o.data_hora_conclusao', 'desc', 'last').orderBy('o.id', 'desc').first('o.id');
  const cancelada = ultimaConcluida ? undefined : await ordens.clone().where('o.status', 'CANCELADA')
    .orderBy('o.id').first('o.id');
  return { pendente: false, ultimaConcluida, referenciaId: ultimaConcluida?.id ?? cancelada?.id };
}

export async function odometroMinimoSvo(
  trx: Knex.Transaction,
  deslocamento: Pick<DeslocamentoSvo, 'id' | 'km_inicial'>,
): Promise<number> {
  const ordens = await trx('ordens_svo as o')
    .join('deslocamentos_svo_ordens as v', 'v.ordem_svo_id', 'o.id')
    .where('v.deslocamento_svo_id', deslocamento.id)
    .whereNotNull('o.data_hora_saida')
    .first(trx.raw(`MAX(o.km_inicial) AS saida,
      MAX(o.km_final) FILTER (WHERE o.status = 'CONCLUIDA') AS entrega`));
  const evidencia = await trx('evidencias_odometro')
    .where({ tipo_operacao: 'SVO', deslocamento_svo_id: deslocamento.id })
    .whereIn('status', STATUS_DA_FASE)
    .max('km_registrado as km').first();
  return Math.max(deslocamento.km_inicial, ordens?.saida ?? 0, ordens?.entrega ?? 0, evidencia?.km ?? 0);
}

/** Consultar após bloquear o deslocamento e antes de gravar qualquer etapa ou evidência. */
export async function validarProgressaoOdometroSvo(
  trx: Knex.Transaction,
  deslocamento: DeslocamentoSvo,
  km: number,
): Promise<void> {
  const minimo = await odometroMinimoSvo(trx, deslocamento);
  if (km < minimo) {
    throw new AppError(`O odômetro não pode ser menor que o último marco válido do deslocamento (${minimo} km)`, 409);
  }
}

interface ViagemEmTransicao {
  veiculo_id: number;
  motorista_id: number;
  km_inicial?: number | null;
  data_hora_saida?: Date | null;
}

export interface Transicao {
  tipo: TipoOperacao;
  viagemId: number;
  viagem: ViagemEmTransicao;
  fase: FaseOdometro;
  km: number;
  evidenciaId?: number;
  autorId: number;
}

function erroEvidencia(mensagem: string, codigo: string): AppError {
  return new AppError(mensagem, 400, codigo);
}

// Confirma a foto provisória enviada para esta mesma viagem, fase e usuário
async function confirmarProvisoria(trx: Knex.Transaction, t: Transicao, deslocamentoId?: number): Promise<number> {
  const evidencia = await trx<EvidenciaOdometroRow>('evidencias_odometro')
    .where({ id: t.evidenciaId })
    .forUpdate()
    .first();
  const daViagem = evidencia && (t.tipo === 'ADMINISTRATIVA'
    ? evidencia.viagem_frota_id === t.viagemId
    : evidencia.ordem_svo_id === t.viagemId);
  if (
    !evidencia ||
    !daViagem ||
    (t.tipo === 'SVO' && evidencia.deslocamento_svo_id !== null && evidencia.deslocamento_svo_id !== deslocamentoId) ||
    evidencia.tipo_operacao !== t.tipo ||
    evidencia.fase !== t.fase ||
    evidencia.modalidade !== 'FOTO' ||
    evidencia.status !== 'STAGING' ||
    evidencia.registrado_por !== t.autorId
  ) {
    throw erroEvidencia('A foto informada não pertence a esta viagem ou já foi usada. Envie a foto novamente.', CODIGOS_EVIDENCIA.INVALIDA);
  }
  if (Date.now() >= expiraEm(evidencia.criado_em).getTime()) {
    throw erroEvidencia('A foto enviada expirou. Envie a foto novamente.', CODIGOS_EVIDENCIA.EXPIRADA);
  }
  if (!evidencia.storage_key || !evidencia.sha256 || !evidencia.tamanho_bytes) {
    throw erroEvidencia('O envio da foto ainda não foi concluído.', CODIGOS_EVIDENCIA.INVALIDA);
  }
  await lerEvidenciaVerificada(evidencia.storage_key, evidencia.tamanho_bytes, evidencia.sha256, trx);
  await trx('evidencias_odometro')
    .where({ id: evidencia.id })
    .update({
      status: 'ATIVA',
      km_registrado: t.km,
      ...(deslocamentoId === undefined ? {} : { deslocamento_svo_id: deslocamentoId }),
    });
  return evidencia.id;
}

async function registrarExcecao(trx: Knex.Transaction, t: Transicao, deslocamentoId?: number): Promise<number | undefined> {
  const motorista = await trx('motoristas').where({ id: t.viagem.motorista_id }).first('usuario_id');
  if (!motorista?.usuario_id) return undefined;
  const consulta = excecoesDoRegistro(trx, t.tipo, t.viagemId);
  const aprovada = await consulta.clone().where({
    fase: t.fase, status: 'APROVADA', motorista_id: t.viagem.motorista_id,
    veiculo_id: t.viagem.veiculo_id, solicitada_por: motorista.usuario_id,
  }).whereNull('encerrada_em').forUpdate().first();
  if (!aprovada) return undefined;

  const [evidencia] = await trx('evidencias_odometro').insert({
    ...chaveExcecao(t.tipo, t.viagemId),
    deslocamento_svo_id: deslocamentoId ?? null,
    fase: t.fase, modalidade: 'EXCECAO_GESTOR', status: 'ATIVA',
    veiculo_id: t.viagem.veiculo_id, motorista_id: t.viagem.motorista_id,
    motorista_usuario_id: motorista.usuario_id, km_registrado: t.km, registrado_por: t.autorId,
    excecao_aprovada_por: aprovada.decidida_por, excecao_aprovada_em: aprovada.decidida_em,
    excecao_justificativa: aprovada.justificativa, auditoria_id: aprovada.auditoria_decisao_id,
  }).returning<{ id: number }[]>('id');
  await consulta.where({ id: aprovada.id }).update({ encerrada_em: trx.fn.now(), evidencia_id: evidencia!.id });
  return evidencia!.id;
}

// A fase já coberta (foto de outra ordem do mesmo deslocamento ou exceção) dispensa nova foto.
// Sem cobertura: usa a foto enviada ou, com as fotos obrigatórias, recusa a transição.
async function cobrirFase(
  trx: Knex.Transaction,
  t: Transicao,
  alvoId: number,
  deslocamentoId?: number
): Promise<number | undefined> {
  if (await evidenciaDaFase(trx, t.tipo, alvoId, t.fase)) return undefined;
  if (t.evidenciaId !== undefined) return confirmarProvisoria(trx, t, deslocamentoId);
  if (env.excecoesOdometroAtivas) {
    const id = await registrarExcecao(trx, t, deslocamentoId);
    if (id !== undefined) return id;
  }
  if (env.fotosOdometroObrigatorias) {
    throw erroEvidencia(
      `Envie a foto do odômetro na ${t.fase === 'SAIDA' ? 'saída' : 'chegada'} para continuar.`,
      CODIGOS_EVIDENCIA.OBRIGATORIA
    );
  }
  return undefined;
}

/**
 * Liga a ordem SVO ao deslocamento físico do veículo: entra no deslocamento em curso (coletas que
 * seguem juntas compartilham as fotos) ou abre um novo.
 */
async function vincularDeslocamento(trx: Knex.Transaction, t: Transicao): Promise<DeslocamentoSvo> {
  const ligado = await deslocamentoDaOrdem(trx, t.viagemId, true);
  if (ligado?.status === 'PLANEJADO') {
    if (t.fase !== 'SAIDA') throw new AppError('Deslocamento ainda não iniciado', 409);
    const ocupado = await trx('deslocamentos_svo').where({ status: 'EM_CURSO' })
      .andWhere((q) => q.where('veiculo_id', ligado.veiculo_id).orWhere('motorista_id', ligado.motorista_id)).first('id');
    if (ocupado) throw new AppError('Recurso já está em outro deslocamento físico', 409);
    const roteiro = await trx('deslocamentos_svo_roteiros').where({ deslocamento_id: ligado.id }).first('versao');
    if (!roteiro) throw new AppError('Planejamento do deslocamento não publicado', 409);
    await trx('deslocamentos_svo').where({ id: ligado.id }).update({
      status: 'EM_CURSO', km_inicial: t.km, iniciado_por: t.autorId,
      data_hora_saida: trx.fn.now(), versao_roteiro_saida: roteiro.versao,
    });
    return { ...ligado, status: 'EM_CURSO', km_inicial: t.km };
  }
  if (ligado) {
    if (ligado.status !== 'EM_CURSO') throw new AppError('Deslocamento já encerrado', 409);
    return ligado;
  }

  let deslocamento = await deslocamentoEmCursoDoVeiculo(trx, t.viagem.veiculo_id, true);
  if (deslocamento?.tem_roteiro) {
    throw new AppError('A ordem precisa ser incluída no roteiro do deslocamento antes da saída', 409);
  }
  if (deslocamento && deslocamento.motorista_id !== t.viagem.motorista_id) {
    throw new AppError('O veículo já está em outro deslocamento SVO com outro motorista', 409);
  }
  if (!deslocamento) {
    const outro = await trx('deslocamentos_svo')
      .where({ motorista_id: t.viagem.motorista_id, status: 'EM_CURSO' })
      .first('id');
    if (outro) {
      throw new AppError('O motorista já está em outro deslocamento SVO com outro veículo', 409);
    }
    // Na finalização de uma coleta iniciada antes desta funcionalidade, a saída vem da própria ordem
    const kmInicial = t.fase === 'SAIDA' ? t.km : Math.min(t.viagem.km_inicial ?? t.km, t.km);
    [deslocamento] = await trx('deslocamentos_svo')
      .insert({
        veiculo_id: t.viagem.veiculo_id,
        motorista_id: t.viagem.motorista_id,
        iniciado_por: t.autorId,
        km_inicial: kmInicial,
        data_hora_saida: t.fase === 'SAIDA' ? trx.fn.now() : (t.viagem.data_hora_saida ?? trx.fn.now()),
      })
      .returning(['id', 'veiculo_id', 'motorista_id', 'km_inicial', 'status']);
  }
  await trx('deslocamentos_svo_ordens').insert({
    deslocamento_svo_id: deslocamento!.id,
    ordem_svo_id: t.viagemId,
    vinculado_por: t.autorId,
  });
  return deslocamento!;
}

/**
 * Chamado em iniciar/finalizar antes de gravar a transição. Devolve o id da foto confirmada,
 * quando houver, para constar na auditoria.
 */
export async function registrarEvidenciaNaTransicao(trx: Knex.Transaction, t: Transicao): Promise<number | undefined> {
  if (t.tipo === 'ADMINISTRATIVA') {
    return cobrirFase(trx, t, t.viagemId);
  }
  const deslocamento = await vincularDeslocamento(trx, t);
  await validarProgressaoOdometroSvo(trx, deslocamento, t.km);
  return cobrirFase(trx, t, deslocamento.id, deslocamento.id);
}

/**
 * Chamado em finalizar depois de gravar a viagem como concluída: inicia o prazo de guarda de
 * 12 meses a partir da conclusão real. No SVO, o deslocamento só termina com a última ordem.
 */
export type ConclusaoOperacao =
  | { deslocamentoId: number; ordens: number[] }
  | { deslocamentoId: null; ordens: [number] }
  | null;

/**
 * Também responde o que a finalização encerrou (avisos S7, SCRUM-235): o deslocamento físico e as ordens dele
 * quando esta é a última; a própria ordem, se ela não tem deslocamento (anterior às fotos); `null` se o
 * deslocamento continua (ainda há ordem em curso) ou na viagem administrativa.
 */
export async function concluirOperacao(trx: Knex.Transaction, t: Transicao, conclusaoFisica = false): Promise<ConclusaoOperacao> {
  const iniciarRetencao = (consulta: Knex.QueryBuilder) =>
    consulta
      .where({ status: 'ATIVA' })
      .whereNull('conclusao_operacao_em')
      .update({
        conclusao_operacao_em: trx.fn.now(),
        retencao_ate: trx.raw("CURRENT_TIMESTAMP + interval '12 months'"),
      });

  if (t.tipo === 'ADMINISTRATIVA') {
    await iniciarRetencao(trx('evidencias_odometro').where({ tipo_operacao: 'ADMINISTRATIVA', viagem_frota_id: t.viagemId }));
    return null;
  }

  const deslocamento = await deslocamentoDaOrdem(trx, t.viagemId, true);
  if (!deslocamento) return { deslocamentoId: null, ordens: [t.viagemId] };
  if (deslocamento.status !== 'EM_CURSO' || (exigeEncerramentoFisicoSvo(deslocamento) && !conclusaoFisica)) return null;
  const pendentes = await trx('deslocamentos_svo_ordens as dor')
    .join('ordens_svo as o', 'o.id', 'dor.ordem_svo_id')
    .where('dor.deslocamento_svo_id', deslocamento.id)
    .whereIn('o.status', conclusaoFisica ? ['ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL'] : ['EM_DESLOCAMENTO', 'NO_LOCAL'])
    .first('o.id');
  if (pendentes) return null;

  await trx('deslocamentos_svo')
    .where({ id: deslocamento.id })
    .update({
      status: 'CONCLUIDO',
      km_final: Math.max(t.km, deslocamento.km_inicial),
      finalizado_por: t.autorId,
      data_hora_conclusao: trx.fn.now(),
    });
  await iniciarRetencao(trx('evidencias_odometro').where({ tipo_operacao: 'SVO', deslocamento_svo_id: deslocamento.id }));
  if (conclusaoFisica) {
    await excecoesDoRegistro(trx, 'SVO', t.viagemId).where({ fase: 'CHEGADA' })
      .whereNull('encerrada_em').whereIn('status', ['PENDENTE', 'APROVADA'])
      .update({ encerrada_em: trx.fn.now() });
  }
  const ordens: number[] = await trx('deslocamentos_svo_ordens as v')
    .join('ordens_svo as o', 'o.id', 'v.ordem_svo_id')
    .where('v.deslocamento_svo_id', deslocamento.id).where('o.status', 'CONCLUIDA')
    .orderBy('v.ordem_svo_id').pluck('v.ordem_svo_id');
  return { deslocamentoId: deslocamento.id, ordens };
}
