import { request } from './http';

export interface DashboardData {
  periodo: { inicio: string | null; fim: string | null };
  solicitacoes_pendentes: number;
  /** SCRUM-318: aprovadas que ainda não viraram viagem (opcional até o back subir). */
  solicitacoes_aguardando_agendamento?: number;
  viagens_em_andamento: number;
  veiculos_disponiveis: {
    total: number;
    administrativa: number;
    svo: number;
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

