import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { PERFIS } from '../constants/perfis';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';

import { ORDENS_SVO_COM_RESERVA, ORDENS_SVO_EM_CURSO } from '../constants/statusOrdemSvo';

export function consultarOcupacaoIndividualSvo(
  conn: Knex, integrantes: number[], inicio: Date, fim: Date, ignorarOrdem?: number,
) {
  const consulta = conn('ordens_svo_integrantes as d').join('ordens_svo as o', 'o.id', 'd.ordem_id')
    .whereIn('d.usuario_id', integrantes).whereNull('d.revogado_em')
    .whereIn('o.status', ORDENS_SVO_COM_RESERVA)
    .andWhere((q) => q.whereNull('o.inicio_previsto').orWhereNull('o.fim_previsto')
      .orWhere((emCurso) => emCurso.whereIn('o.status', ORDENS_SVO_EM_CURSO).whereNull('o.data_hora_conclusao')
        .where('o.fim_previsto', '<=', conn.fn.now())
        .andWhere((saida) => saida.whereNull('o.data_hora_saida').orWhere('o.data_hora_saida', '<', fim)))
      .orWhere((prevista) => prevista.where('o.inicio_previsto', '<', fim).where('o.fim_previsto', '>', inicio)));
  if (ignorarOrdem !== undefined) consulta.whereNot('o.id', ignorarOrdem);
  return consulta;
}

interface Designacao {
  ordemId: number; equipeId: number | null; integrantes: number[]; lotacao: number | null;
  inicio: Date; fim: Date; autorId: number;
  ordensCompartilhadas?: readonly number[];
}

export function validarLotacaoCabineSvo(lotacao: number | null, integrantes: number): void {
  if (!Number.isInteger(lotacao) || lotacao! < 1 || integrantes > lotacao! - 1) {
    throw new AppError('A lotação da cabine não comporta os integrantes selecionados', 409);
  }
}

/** Deve ser executado na transação que já detém a trava global da agenda SVO. */
export async function atualizarDesignacoesSvo(trx: Knex.Transaction, dados: Designacao): Promise<void> {
  const { ordemId, equipeId, integrantes, lotacao, inicio, fim, autorId } = dados;
  if (new Set(integrantes).size !== integrantes.length) throw new AppError('Integrante informado mais de uma vez', 400);
  if (!equipeId && integrantes.length) throw new AppError('Selecione uma equipe para designar integrantes', 400);
  if (equipeId && integrantes.length === 0) throw new AppError('Selecione pelo menos um integrante da equipe', 400);
  if (equipeId) validarLotacaoCabineSvo(lotacao, integrantes.length);
  const ordem = await trx('ordens_svo').where({ id: ordemId }).forUpdate().first('data_hora_saida');
  if (!ordem) throw new AppError('Ordem SVO não encontrada', 404);
  if (ordem.data_hora_saida) throw new AppError('Não é possível alterar designações após o início real', 409);
  const anteriores: { id: number; usuario_id: number; equipe_id: number }[] = await trx('ordens_svo_integrantes')
    .where({ ordem_id: ordemId }).whereNull('revogado_em').forUpdate().select('id', 'usuario_id', 'equipe_id');
  if (equipeId) {
    const vinculados = await trx('equipes_svo_integrantes as v').join('usuarios as u', 'u.id', 'v.usuario_id')
      .where({ 'v.equipe_id': equipeId, 'u.perfil': PERFIS.INTEGRANTE_SVO, 'u.ativo': true })
      .whereNull('v.desvinculado_em').whereIn('u.id', integrantes).orderBy('u.id').select('u.id').forShare('u', 'v');
    if (new Set(vinculados.map((v: { id: number }) => v.id)).size !== integrantes.length) {
      throw new AppError('Todos os integrantes devem possuir vínculo ativo com a equipe', 409);
    }
    const ocupacao = consultarOcupacaoIndividualSvo(trx, integrantes, inicio, fim, ordemId);
    if (dados.ordensCompartilhadas?.length) ocupacao.whereNotIn('d.ordem_id', dados.ordensCompartilhadas);
    const conflito = await ocupacao.first('d.id');
    if (conflito) throw new AppError('Um integrante já está ocupado no período solicitado', 409, 'CONFLITO_AGENDA');
  }
  for (const anterior of anteriores) {
    if (anterior.equipe_id === equipeId && integrantes.includes(anterior.usuario_id)) continue;
    await trx('ordens_svo_integrantes').where({ id: anterior.id }).update({ revogado_em: trx.fn.now(), revogado_por: autorId });
    await auditoriaModel.registrar({ usuario_id: autorId, modulo: MODULOS_AUDITORIA.VIAGENS,
      acao: `REVOGOU_DESIGNACAO_SVO ordem=${ordemId} usuario=${anterior.usuario_id}` }, trx);
  }
  for (const usuarioId of integrantes) {
    if (anteriores.some((a) => a.equipe_id === equipeId && a.usuario_id === usuarioId)) continue;
    await trx('ordens_svo_integrantes').insert({ ordem_id: ordemId, equipe_id: equipeId, usuario_id: usuarioId,
      designado_em: trx.fn.now(), designado_por: autorId });
    await auditoriaModel.registrar({ usuario_id: autorId, modulo: MODULOS_AUDITORIA.VIAGENS,
      acao: `DESIGNOU_INTEGRANTE_SVO ordem=${ordemId} usuario=${usuarioId}` }, trx);
  }
}

export async function consultarDesignacoesSvo(id: number) {
  const designacoes: { equipe_id: number | null; data_hora_saida: Date | null; usuario_id: number | null }[] =
    await db('ordens_svo as o')
      .leftJoin('ordens_svo_integrantes as d', function () {
        this.on('d.ordem_id', '=', 'o.id').onNull('d.revogado_em');
      })
      .where('o.id', id)
      .select('o.equipe_id', 'o.data_hora_saida', 'd.usuario_id')
      .orderBy('d.usuario_id');
  if (!designacoes.length) throw new AppError('Ordem SVO não encontrada', 404);
  return {
    equipe_id: designacoes[0].equipe_id,
    iniciada: Boolean(designacoes[0].data_hora_saida),
    integrantes_ids: designacoes.flatMap(({ usuario_id }) => usuario_id === null ? [] : [usuario_id]),
  };
}
