import type { Knex } from 'knex';
import { db } from '../config/database';
import { carregarAutorizacaoTravada, possuiConcessao } from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import type { CheckpointGpsRow } from '../models/checkpointGpsModel';
import { gestorCompetenteGps, revalidarAutorGps, type AutorMarcoGps } from './marcoGpsOperacional';

async function exigirGestor(trx: Knex.Transaction, autor: AutorMarcoGps, codigo: string) {
  const ator = await carregarAutorizacaoTravada(autor.id, trx);
  if (!possuiConcessao(ator, codigo)) {
    throw new AppError('A revisão exige perfil gerencial.', 403);
  }
}

function fila(trx: Knex.Transaction, autor: AutorMarcoGps) {
  return trx<CheckpointGpsRow>('checkpoints_gps')
    .where({ origem: 'EMERGENCIA', revisao_pendente: true })
    .whereRaw('autor_gps_competente(?, operacao, viagem_frota_id)', [autor.id]);
}

export const revisaoEmergenciaGpsService = {
  async pendentes(autor: AutorMarcoGps, apos: number) {
    return db.transaction(async trx => {
      await exigirGestor(trx, autor, 'gps.consultar_emergencias');
      await revalidarAutorGps(trx, autor);
      return fila(trx, autor).where('id', '>', apos).orderBy('id').limit(50)
        .select('id', 'operacao', 'etapa', 'viagem_frota_id', 'parada_id', 'versao_roteiro', 'deslocamento_svo_id',
          'ordem_svo_id', 'motivo', 'autor_id', 'recebido_em');
    });
  },
  async decidir(id: number, decisao: 'APROVADA' | 'RECUSADA', justificativa: string, autor: AutorMarcoGps) {
    return db.transaction(async trx => {
      await exigirGestor(trx, autor, 'gps.decidir_emergencia');
      const checkpoint = await trx<CheckpointGpsRow>('checkpoints_gps').where({ id, origem: 'EMERGENCIA' }).forUpdate().first();
      if (!checkpoint) throw new AppError('Emergência não encontrada.', 404);
      await revalidarAutorGps(trx, autor);
      const marco = checkpoint.operacao === 'SVO'
        ? { operacao: 'SVO', deslocamentoId: checkpoint.deslocamento_svo_id!, etapa: 'SAIDA' } as const
        : { operacao: 'ADMINISTRATIVA', viagemId: checkpoint.viagem_frota_id!, etapa: 'SAIDA' } as const;
      if (checkpoint.autor_id === autor.id || !await gestorCompetenteGps(trx, autor.id, marco)) {
        throw new AppError('A revisão exige gestor competente e independente.', 403);
      }
      if (!checkpoint.revisao_pendente) throw new AppError('Emergência já revisada.', 409);
      const [resultado] = await trx('checkpoints_gps').where({ id }).update({
        revisao_pendente: false, revisado_em: trx.fn.now(), revisado_por: autor.id,
        justificativa_revisao: justificativa, decisao_revisao: decisao,
      }).returning(['id', 'decisao_revisao', 'revisado_em', 'revisado_por', 'justificativa_revisao']);
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.VIAGENS,
        acao: 'REVISOU_EMERGENCIA_GPS checkpoint=' + id + ' decisao=' + decisao }, trx);
      return resultado;
    });
  },
};
