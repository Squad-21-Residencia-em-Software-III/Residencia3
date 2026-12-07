import { PERFIS, type Perfil } from '../constants/perfis';
import { DIAS_AVISO_CNH } from '../constants/situacaoCnh';
import { AppError } from '../errors/AppError';
import { dashboardModel, type TipoFrota } from '../models/dashboardModel';
import type { ConsultarDashboardInput } from '../validators/dashboardSchemas';
import { permiteCapacidade, type AutorizacaoAtual } from './autorizacaoService';
import { ultimoDiaDaSolicitacao } from './disponibilidadeService';

/**
 * SCRUM-400: cada gestor vê só a própria operação, como nas listas de veículos e motoristas.
 * Indicador fora do escopo vem como null ("não se aplica"), nunca como um zero enganoso.
 */
export interface Dashboard {
  periodo: { inicio: string | null; fim: string | null };
  escopo: { administrativa: boolean; svo: boolean };
  /** Solicitações administrativas (aprovação e agendamento são do Admin e do Gestor de Frota). */
  solicitacoes_pendentes: number | null;
  /** SCRUM-318: aprovadas que ainda não viraram viagem. */
  solicitacoes_aguardando_agendamento: number | null;
  /** Ordens de coleta SVO esperando veículo e equipe. */
  ordens_svo_aguardando_alocacao: number | null;
  /** Deslocamentos físicos em curso; coleta compartilhada conta uma vez. */
  viagens_em_andamento: number;
  viagens_em_andamento_por_frota: { administrativa: number | null; svo: number | null };
  veiculos_disponiveis: { total: number; administrativa: number | null; svo: number | null };
  alertas: {
    total: number;
    veiculos_em_manutencao: number;
    motoristas_cnh_vencida: number;
    motoristas_cnh_impedida: number;
    // SCRUM-309: informativos; não entram no total, que segue contando só impedimentos
    motoristas_cnh_a_vencer: number;
    motoristas_cnh_incompleta: number;
    /** Janela, em dias, do aviso "a vencer" e dia civil (Brasília) de referência. */
    dias_aviso_cnh: number;
    referencia_cnh: string;
  };
}

// Indicadores aprovados para o dashboard (docs/frontend.md, seção 10).
// O período vale para solicitações e viagens; veículos e alertas refletem a situação atual.
export function escopoDoPerfil(perfil: Perfil): { administrativa: boolean; svo: boolean } {
  if (perfil === PERFIS.ADMINISTRADOR) return { administrativa: true, svo: true };
  if (perfil === PERFIS.GESTOR_FROTA) return { administrativa: true, svo: false };
  if (perfil === PERFIS.GESTOR_SVO) return { administrativa: false, svo: true };
  return { administrativa: false, svo: false };
}

export function escopoDaAutorizacao(
  ator: AutorizacaoAtual,
  associadoSvo: boolean,
): { administrativa: boolean; svo: boolean } {
  return {
    administrativa: permiteCapacidade(ator, 'dashboard.indicadores', { operacao: 'ADM' }),
    svo: permiteCapacidade(ator, 'dashboard.indicadores', { operacao: 'SVO', unidadeAssociada: associadoSvo }),
  };
}

export const dashboardService = {
  async consultar(
    filtros: ConsultarDashboardInput,
    autor: Perfil | { ator: AutorizacaoAtual; associadoSvo: boolean },
  ): Promise<Dashboard> {
    const escopo = typeof autor === 'string'
      ? escopoDoPerfil(autor)
      : escopoDaAutorizacao(autor.ator, autor.associadoSvo);
    if (!escopo.administrativa && !escopo.svo) {
      throw new AppError('Você não tem permissão para acessar este recurso', 403);
    }
    const hoje = ultimoDiaDaSolicitacao({ data_saida_desejada: new Date() });
    const frotas: TipoFrota[] = [
      ...(escopo.administrativa ? (['ADMINISTRATIVA'] as const) : []),
      ...(escopo.svo ? (['SVO'] as const) : []),
    ];
    const indicadores = await dashboardModel.indicadores({ ...filtros, hoje, frotas });
    const adm = <T>(valor: T) => (escopo.administrativa ? valor : null);
    const svo = <T>(valor: T) => (escopo.svo ? valor : null);
    const viagensAdm = escopo.administrativa ? indicadores.viagens_em_andamento_administrativa : 0;
    const viagensSvo = escopo.svo ? indicadores.viagens_em_andamento_svo : 0;

    return {
      periodo: { inicio: filtros.inicio ?? null, fim: filtros.fim ?? null },
      escopo,
      solicitacoes_pendentes: adm(indicadores.solicitacoes_pendentes),
      solicitacoes_aguardando_agendamento: adm(indicadores.solicitacoes_aguardando_agendamento),
      ordens_svo_aguardando_alocacao: svo(indicadores.ordens_svo_aguardando_alocacao),
      viagens_em_andamento: viagensAdm + viagensSvo,
      viagens_em_andamento_por_frota: { administrativa: adm(viagensAdm), svo: svo(viagensSvo) },
      veiculos_disponiveis: {
        total: indicadores.veiculos_disponiveis,
        administrativa: adm(indicadores.veiculos_disponiveis_administrativa),
        svo: svo(indicadores.veiculos_disponiveis_svo),
      },
      alertas: {
        total: indicadores.veiculos_em_manutencao + indicadores.motoristas_cnh_impedida,
        veiculos_em_manutencao: indicadores.veiculos_em_manutencao,
        motoristas_cnh_vencida: indicadores.motoristas_cnh_vencida,
        motoristas_cnh_impedida: indicadores.motoristas_cnh_impedida,
        motoristas_cnh_a_vencer: indicadores.motoristas_cnh_a_vencer,
        motoristas_cnh_incompleta: indicadores.motoristas_cnh_incompleta,
        dias_aviso_cnh: DIAS_AVISO_CNH,
        referencia_cnh: hoje,
      },
    };
  },
};
