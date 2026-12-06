import type { Knex } from 'knex';
import { db } from '../config/database';
import { PERFIS, type Perfil } from '../constants/perfis';
import { ORDENS_SVO_EM_CURSO } from '../constants/statusOrdemSvo';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import type { Veiculo } from '../models/veiculoModel';
import { recalcularStatusVeiculo } from './manutencaoService';

// SCRUM-407: retirar um veículo de circulação (INATIVO) e devolvê-lo, sem apagar histórico.
// O status não é editável pelo cadastro: só por estas duas ações, com motivo e auditoria.

export interface AutorSituacao {
  id: number;
  perfil: Perfil;
}

export interface PendenciaInativacao {
  tipo: 'VIAGEM_ADMINISTRATIVA' | 'ORDEM_SVO' | 'DESLOCAMENTO_SVO';
  id: number;
  status: string;
}

const ROTULO_PENDENCIA: Record<PendenciaInativacao['tipo'], string> = {
  VIAGEM_ADMINISTRATIVA: 'viagem administrativa',
  ORDEM_SVO: 'ordem SVO',
  DESLOCAMENTO_SVO: 'deslocamento SVO',
};

function garantirCompetencia(autor: AutorSituacao, veiculo: Veiculo) {
  const competente =
    autor.perfil === PERFIS.ADMINISTRADOR ||
    (autor.perfil === PERFIS.GESTOR_FROTA && veiculo.tipo_frota === 'ADMINISTRATIVA') ||
    (autor.perfil === PERFIS.GESTOR_SVO && veiculo.tipo_frota === 'SVO');
  if (!competente) throw new AppError('Você não tem permissão para alterar veículo nessa frota', 403);
}

// Mesma trava da criação, do início e da reprogramação de viagens (bloquearVeiculo) e da edição do
// veículo (buscarParaAtualizar): quem chegar depois espera e relê o estado já decidido.
async function travar(trx: Knex.Transaction, id: number): Promise<Veiculo> {
  const veiculo = await trx('veiculos').where({ id }).forUpdate().first();
  if (!veiculo) throw new AppError('Veículo não encontrado', 404);
  return veiculo;
}

// Compromissos de transporte que seriam quebrados. Manutenção aberta não impede: o veículo pode ir à
// oficina inativo (ex.: sinistro), e recalcularStatusVeiculo preserva o INATIVO ao concluí-la.
export async function pendenciasDeInativacao(trx: Knex.Transaction, veiculoId: number): Promise<PendenciaInativacao[]> {
  const [viagens, ordens, deslocamentos] = await Promise.all([
    trx('viagens_frota').where({ veiculo_id: veiculoId }).whereIn('status', ['AGENDADA', 'EM_ANDAMENTO']).select('id', 'status').orderBy('id'),
    trx('ordens_svo').where({ veiculo_id: veiculoId }).whereIn('status', ['ALOCADA', ...ORDENS_SVO_EM_CURSO]).select('id', 'status').orderBy('id'),
    trx('deslocamentos_svo').where({ veiculo_id: veiculoId, status: 'EM_CURSO' }).select('id', 'status').orderBy('id'),
  ]);
  return [
    ...viagens.map((v) => ({ tipo: 'VIAGEM_ADMINISTRATIVA' as const, id: v.id, status: v.status })),
    ...ordens.map((o) => ({ tipo: 'ORDEM_SVO' as const, id: o.id, status: o.status })),
    ...deslocamentos.map((d) => ({ tipo: 'DESLOCAMENTO_SVO' as const, id: d.id, status: d.status })),
  ];
}

export const situacaoVeiculoService = {
  async inativar(id: number, motivo: string, autor: AutorSituacao): Promise<Veiculo> {
    return db.transaction(async (trx) => {
      const veiculo = await travar(trx, id);
      garantirCompetencia(autor, veiculo);
      if (veiculo.status === 'INATIVO') throw new AppError('O veículo já está inativo', 409, 'VEICULO_JA_INATIVO');

      // Nada é cancelado automaticamente: quem inativa resolve as pendências antes
      const pendencias = await pendenciasDeInativacao(trx, id);
      if (pendencias.length) {
        const lista = pendencias.map((p) => `${ROTULO_PENDENCIA[p.tipo]} #${p.id}`).join(', ');
        throw new AppError(
          `O veículo tem compromissos ativos e não pode ser inativado. Resolva antes: ${lista}.`,
          409,
          'VEICULO_COM_PENDENCIAS',
          { pendencias },
        );
      }

      const [atualizado] = await trx('veiculos').where({ id }).update({ status: 'INATIVO' }).returning('*');
      await auditoriaModel.registrar({
        usuario_id: autor.id,
        acao: `INATIVOU_VEICULO id=${id} placa=${veiculo.placa} status=${veiculo.status}->INATIVO motivo="${motivo}"`,
        modulo: MODULOS_AUDITORIA.VEICULOS,
      }, trx);
      return atualizado;
    });
  },

  async reativar(id: number, motivo: string, autor: AutorSituacao): Promise<Veiculo> {
    return db.transaction(async (trx) => {
      const veiculo = await travar(trx, id);
      garantirCompetencia(autor, veiculo);
      if (veiculo.status !== 'INATIVO') throw new AppError('O veículo não está inativo', 409, 'VEICULO_NAO_INATIVO');

      // Sai do INATIVO e o status real é recalculado (manutenção, uso ou reserva), sem presumir DISPONIVEL
      await trx('veiculos').where({ id }).update({ status: 'DISPONIVEL' });
      await recalcularStatusVeiculo(trx, id);
      const atualizado = await trx('veiculos').where({ id }).first();
      await auditoriaModel.registrar({
        usuario_id: autor.id,
        acao: `REATIVOU_VEICULO id=${id} placa=${veiculo.placa} status=INATIVO->${atualizado.status} motivo="${motivo}"`,
        modulo: MODULOS_AUDITORIA.VEICULOS,
      }, trx);
      return atualizado;
    });
  },
};
