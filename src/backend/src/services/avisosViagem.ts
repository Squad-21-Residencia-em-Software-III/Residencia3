import type { Knex } from 'knex';
import { usuariosComCapacidade } from './autorizacaoService';
import { AppError } from '../errors/AppError';

export interface VinculosViagemAdministrativa {
  motoristaUsuarioId: number;
  solicitanteUsuarioId: number;
  unidadeId: number | null;
}

export async function buscarVinculosViagemAdministrativa(
  trx: Knex.Transaction,
  viagemId: number
): Promise<VinculosViagemAdministrativa> {
  const viagem = await trx('viagens_frota as vf')
    .join('motoristas as m', 'm.id', 'vf.motorista_id')
    .join('solicitacoes_viagem as sv', 'sv.id', 'vf.solicitacao_id')
    .where('vf.id', viagemId)
    .select(
      'm.usuario_id as motoristaUsuarioId',
      'sv.solicitante_id as solicitanteUsuarioId',
      'sv.unidade_id as unidadeId'
    )
    .first<VinculosViagemAdministrativa>();

  if (!viagem) {
    throw new AppError('Viagem administrativa nao encontrada', 404);
  }

  return viagem;
}


export interface DestinatariosViagemAdministrativa {
  motorista: number[];
  solicitante: number[];
  gestores: number[];
}

export async function buscarDestinatariosViagemAdministrativa(
  trx: Knex.Transaction,
  viagemId: number
): Promise<DestinatariosViagemAdministrativa> {
  const vinculos = await buscarVinculosViagemAdministrativa(trx, viagemId);

  const motorista = await usuariosComCapacidade(trx, 'viagens.consultar', 'ADM', {
    somenteIds: [vinculos.motoristaUsuarioId],
    apenasAlcances: ['VINCULADO'],
  });

  const solicitante = await usuariosComCapacidade(trx, 'solicitacoes_adm.consultar_proprias', 'ADM', {
    somenteIds: [vinculos.solicitanteUsuarioId],
  });

  const gestores = await usuariosComCapacidade(trx, 'viagens.agendar', 'ADM', {
    apenasAlcances: ['OPERACAO', 'UNIDADES'],
    excluirCodigoLegado: ['ADMINISTRADOR'],
  });

  return { motorista, solicitante, gestores };
}

