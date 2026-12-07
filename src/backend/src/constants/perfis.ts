export const PERFIS = {
  ADMINISTRADOR: 'ADMINISTRADOR',
  SOLICITANTE: 'SOLICITANTE',
  GESTOR_FROTA: 'GESTOR_FROTA',
  GESTOR_SVO: 'GESTOR_SVO',
  MOTORISTA_FROTA: 'MOTORISTA_FROTA',
  MOTORISTA_SVO: 'MOTORISTA_SVO',
  INTEGRANTE_SVO: 'INTEGRANTE_SVO',
  PERSONALIZADO: 'PERSONALIZADO',
} as const;

export type Perfil = (typeof PERFIS)[keyof typeof PERFIS];

/** Os 7 perfis legados equivalentes (preservados em `/api/usuarios/perfis`). */
export const LISTA_PERFIS = [
  PERFIS.ADMINISTRADOR,
  PERFIS.SOLICITANTE,
  PERFIS.GESTOR_FROTA,
  PERFIS.GESTOR_SVO,
  PERFIS.MOTORISTA_FROTA,
  PERFIS.MOTORISTA_SVO,
  PERFIS.INTEGRANTE_SVO,
] as const;

export const LISTA_PERFIS_CONTA = [...LISTA_PERFIS, PERFIS.PERSONALIZADO] as [Perfil, ...Perfil[]];

/** Identidades operacionais aceitas para contas vinculadas a classes personalizadas (D36/D39). */
export const PERFIS_IDENTIDADE_PERSONALIZADA: readonly Perfil[] = [
  PERFIS.PERSONALIZADO,
  PERFIS.SOLICITANTE,
  PERFIS.MOTORISTA_FROTA,
  PERFIS.MOTORISTA_SVO,
  PERFIS.INTEGRANTE_SVO,
];

export const DESCRICAO_PERFIS: Record<Perfil, string> = {
  ADMINISTRADOR: 'Gerenciamento do sistema, usuários, permissões e configurações gerais.',
  SOLICITANTE: 'Criação de solicitações de viagens institucionais e consulta do status da própria solicitação.',
  GESTOR_FROTA: 'Painéis, relatórios, cadastros de motoristas e veículos, análise e agendamento de solicitações.',
  GESTOR_SVO: 'Registro e triagem das solicitações da população e geração de ordens de coleta.',
  MOTORISTA_FROTA: 'Registro de viagens, abastecimentos e consulta dos veículos a ele vinculados.',
  MOTORISTA_SVO: 'Visualização das ordens alocadas e atualização do andamento dos atendimentos.',
  INTEGRANTE_SVO: 'Consulta das coletas para as quais foi designado individualmente.',
  PERSONALIZADO: 'Permissões governadas dinamicamente pela classe de usuário vinculada.',
};

export function tipoUsuarioDoPerfil(perfil: Perfil): string {
  return perfil === PERFIS.MOTORISTA_FROTA || perfil === PERFIS.MOTORISTA_SVO ? 'MOTORISTA' : perfil;
}

// Perfis que podem registrar solicitações administrativas (RF11).
export const PERFIS_SOLICITANTES = [PERFIS.ADMINISTRADOR, PERFIS.SOLICITANTE, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO] as const;
