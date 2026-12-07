import type { Knex } from 'knex';
import { PERFIS, type Perfil } from '../constants/perfis';
import { ORDENS_SVO_COM_RESERVA } from '../constants/statusOrdemSvo';
import { UNIDADES, unidadesQuePodeGerir, type NomeUnidade } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import type { ConcessaoRBAC } from '../models/classesAcessoModel';
import { unidadeModel } from '../models/unidadeModel';

export async function exigirContaMotoristaElegivel(
  trx: Knex.Transaction, motorista: { usuario_id: number; tipo_motorista: string },
  integrantes: number[] = [],
): Promise<void> {
  // Na alocação SVO, trava todas as contas na mesma ordem usada pelas mutações administrativas.
  if (integrantes.length) {
    await trx('usuarios').whereIn('id', [...new Set([motorista.usuario_id, ...integrantes])])
      .orderBy('id').forShare().select('id');
  }
  const perfil = motorista.tipo_motorista === 'SVO' ? PERFIS.MOTORISTA_SVO : PERFIS.MOTORISTA_FROTA;
  const conta = await trx('usuarios').where({ id: motorista.usuario_id, perfil, ativo: true })
    .forShare().first('id');
  if (!conta) {
    throw new AppError('A conta do motorista não está elegível para o compromisso', 409, 'MOTORISTA_INELEGIVEL');
  }
}

const CAPACIDADES_GESTAO_ADM_UNIDADE = new Set([
  'solicitacoes_adm.aprovar',
  'solicitacoes_adm.recusar',
  'viagens.agendar',
  'viagens.reprogramar_adm',
]);

export function unidadesPermitidasPorConcessoes(
  concessoes: ConcessaoRBAC[],
  codigoLegado?: string | null,
): NomeUnidade[] {
  if (codigoLegado === PERFIS.ADMINISTRADOR) return [];
  const permitidas = new Set<NomeUnidade>();
  for (const c of concessoes) {
    if (c.bloqueada) continue;
    if (c.operacao === 'SVO' && (c.alcance === 'UNIDADES' || c.alcance === 'OPERACAO')) {
      permitidas.add(UNIDADES.SVO);
    }
    if (
      c.operacao === 'ADM' &&
      (c.alcance === 'UNIDADES' || (c.alcance === 'OPERACAO' && CAPACIDADES_GESTAO_ADM_UNIDADE.has(c.codigo)))
    ) {
      permitidas.add(UNIDADES.HEMOSE);
      permitidas.add(UNIDADES.LACEN);
      permitidas.add(UNIDADES.SVO);
    }
  }
  return [...permitidas];
}

export async function manterVinculosNaTransicao(
  trx: Knex.Transaction,
  id: number,
  origem: Perfil,
  destino: Perfil,
  concessoesDestino?: ConcessaoRBAC[],
  codigoLegadoDestino?: string | null,
): Promise<void> {
  const mesmaIdentidade = origem === destino;
  if (!mesmaIdentidade && (origem === PERFIS.MOTORISTA_FROTA || origem === PERFIS.MOTORISTA_SVO)) {
    const motorista = await trx('motoristas').where({ usuario_id: id }).first('id');
    if (motorista && (
      await trx('viagens_frota').where({ motorista_id: motorista.id }).whereIn('status', ['AGENDADA', 'EM_ANDAMENTO']).first('id') ||
      await trx('ordens_svo').where({ motorista_id: motorista.id }).whereIn('status', [...ORDENS_SVO_COM_RESERVA]).first('id') ||
      await trx('deslocamentos_svo').where({ motorista_id: motorista.id }).whereIn('status', ['PLANEJADO', 'EM_CURSO']).first('id')
    )) {
      throw new AppError('Regularize o compromisso ativo do motorista antes de mudar sua classe', 409, 'VINCULO_OPERACIONAL_ATIVO');
    }
  }
  if (!mesmaIdentidade && origem === PERFIS.INTEGRANTE_SVO) {
    const designacao = await trx('ordens_svo_integrantes as d').join('ordens_svo as o', 'o.id', 'd.ordem_id')
      .where('d.usuario_id', id).whereNull('d.revogado_em')
      .andWhere((q) => q.whereIn('o.status', [...ORDENS_SVO_COM_RESERVA]).orWhereExists(
        trx('deslocamentos_svo_ordens as v').join('deslocamentos_svo as ds', 'ds.id', 'v.deslocamento_svo_id')
          .whereRaw('v.ordem_svo_id = o.id')
          .whereIn('ds.status', ['PLANEJADO', 'EM_CURSO']).select('v.ordem_svo_id'),
      )).first('d.id');
    if (designacao) {
      throw new AppError('Regularize as designações vigentes antes de mudar a classe do integrante', 409, 'VINCULO_OPERACIONAL_ATIVO');
    }
  }
  const unidadesValidas = concessoesDestino !== undefined
    ? unidadesPermitidasPorConcessoes(concessoesDestino, codigoLegadoDestino)
    : unidadesQuePodeGerir(destino);
  await unidadeModel.removerAssociacoesInvalidas(id, unidadesValidas, trx);
}
