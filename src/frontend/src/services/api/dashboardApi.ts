import { request } from './http';

/**
 * SCRUM-400: o back devolve só a operação do perfil (Administrador: as duas; Gestor de Frota:
 * administrativa; Gestor SVO: SVO). Indicador fora do escopo vem como null ("não se aplica").
 */
export interface DashboardData {
  periodo: { inicio: string | null; fim: string | null };
  escopo?: { administrativa: boolean; svo: boolean };
  solicitacoes_pendentes: number | null;
  /** SCRUM-318: aprovadas que ainda não viraram viagem (opcional até o back subir). */
  solicitacoes_aguardando_agendamento?: number | null;
  /** Ordens de coleta SVO esperando veículo e equipe. */
  ordens_svo_aguardando_alocacao?: number | null;
  /** Deslocamentos físicos em curso; coleta compartilhada conta uma vez. */
  viagens_em_andamento: number;
  viagens_em_andamento_por_frota?: { administrativa: number | null; svo: number | null };
  veiculos_disponiveis: {
    total: number;
    administrativa: number | null;
    svo: number | null;
  };
  alertas: {
    total: number;
    veiculos_em_manutencao: number;
    motoristas_cnh_vencida: number;
    motoristas_cnh_impedida?: number;
    // SCRUM-309: informativos, fora do total
    motoristas_cnh_a_vencer?: number;
    motoristas_cnh_incompleta?: number;
    dias_aviso_cnh?: number;
    referencia_cnh?: string;
  };
}

export const dashboardApi = {
  consultar: (filtros?: { inicio?: string; fim?: string }) => {
    const params = new URLSearchParams();
    if (filtros?.inicio) params.set('inicio', filtros.inicio);
    if (filtros?.fim) params.set('fim', filtros.fim);
    const query = params.toString() ? `?${params.toString()}` : '';
    return request<DashboardData>('GET', `/dashboard${query}`);
  },
};

