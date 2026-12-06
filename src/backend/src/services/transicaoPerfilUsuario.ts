import type { Knex } from 'knex';
import { PERFIS, type Perfil } from '../constants/perfis';
import { ORDENS_SVO_COM_RESERVA } from '../constants/statusOrdemSvo';
import { unidadesQuePodeGerir } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import { unidadeModel } from '../models/unidadeModel';

export async function manterVinculosNaTransicao(
  trx: Knex.Transaction, id: number, origem: Perfil, destino: Perfil,
): Promise<void> {
  if (origem === destino) return;
  if (origem === PERFIS.MOTORISTA_FROTA || origem === PERFIS.MOTORISTA_SVO) {
    const motorista = await trx('motoristas').where({ usuario_id: id })
      .whereIn('status', ['EM_VIAGEM', 'DESIGNADO']).first('id');
    if (motorista) {
      throw new AppError('Regularize o compromisso ativo do motorista antes de mudar sua classe', 409, 'VINCULO_OPERACIONAL_ATIVO');
    }
  }
  if (origem === PERFIS.INTEGRANTE_SVO) {
    const designacao = await trx('ordens_svo_integrantes as d').join('ordens_svo as o', 'o.id', 'd.ordem_id')
      .where('d.usuario_id', id).whereNull('d.revogado_em')
      .whereIn('o.status', [...ORDENS_SVO_COM_RESERVA]).first('d.id');
    if (designacao) {
      throw new AppError('Regularize as designações vigentes antes de mudar a classe do integrante', 409, 'VINCULO_OPERACIONAL_ATIVO');
    }
  }
  await unidadeModel.removerAssociacoesInvalidas(id, unidadesQuePodeGerir(destino), trx);
}
