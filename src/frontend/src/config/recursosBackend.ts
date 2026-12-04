const env = import.meta.env;

function flagAtiva(valor: string | undefined, padrao = false): boolean {
  if (valor === undefined || valor === '') return padrao;
  return valor === 'true';
}

const recursosOperacionais = {
  mapasInternos: flagAtiva(env.VITE_MAPAS_INTERNOS_ATIVOS, true),
  multiplasParadas: flagAtiva(env.VITE_MULTIPLAS_PARADAS_ATIVAS, true),
  mapasSvo: flagAtiva(env.VITE_MAPAS_SVO_ATIVOS, true),
  portalSvo: flagAtiva(env.VITE_PORTAL_SVO_ATIVO, true),
  acompanhamentoExterno: flagAtiva(env.VITE_ACOMPANHAMENTO_EXTERNO_SVO_ATIVO, true),
  gpsObrigatorio: flagAtiva(env.VITE_GPS_OBRIGATORIO_ATIVO, true),
  capturaPeriodica: flagAtiva(env.VITE_CAPTURA_PERIODICA_GPS_ATIVA, true),
};

/**
 * Contratos da SCRUM-166. A implantação do frontend e do backend deve acompanhar a migration
 * de estado da agenda revisada pela frente DB, conforme docs/scrum-166-contrato-backend.md.
 */
export const RECURSOS_BACKEND = {
  ...recursosOperacionais,
  emergenciaGps:
    recursosOperacionais.gpsObrigatorio && flagAtiva(env.VITE_EMERGENCIA_GPS_ATIVA, false),
  confirmacaoAutomatica:
    recursosOperacionais.multiplasParadas &&
    recursosOperacionais.capturaPeriodica &&
    flagAtiva(env.VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA, true),

  /** SCRUM-178: recusa de solicitações SVO. */
  recusaSvo: true,

  /**
   * SCRUM-308: cadastro e edição de CNH na aba Motoristas (`POST`/`PATCH /motoristas`).
   * Ativo por padrão com kill switch `false`; mantenha alinhado com MOTORISTAS_ESCRITA_ATIVA no backend.
   */
  escritaMotoristas: flagAtiva(env.VITE_MOTORISTAS_ESCRITA_ATIVA, true),

  /**
   * SCRUM-310: conferência manual da CNH (`GET|POST /motoristas/:id/conferencias`).
   * Ativa por padrão com kill switch `false`; mantenha alinhada com CONFERENCIA_CNH_ATIVA no backend.
   */
  conferenciaCnh: flagAtiva(env.VITE_CONFERENCIA_CNH_ATIVA, true),

  /**
   * SCRUM-179: `GET /viagens/minhas`, viagens administrativas das solicitações do próprio usuário
   * (Gestor SVO acompanha só as próprias). Serviço: `viagensApi.listarMinhasAdministrativas`.
   */
  minhasViagensAdministrativas: true,

  /**
   * SCRUM-175 (banco) + SCRUM-181 (back): coluna `veiculos.lotacao_cabine` (pessoas na cabine,
   * motorista incluído), validada no cadastro e na edição de veículos SVO.
   */
  lotacaoCabine: true,

  /**
   * SCRUM-182: `GET /viagens/ordens-svo/pendentes`, ordens AGUARDANDO_ALOCACAO paginadas.
   * Desligado, a lista verifica o estado real da ordem no detalhe de cada solicitação confirmada. Serviço: `viagensApi.listarOrdensPendentesSvo`.
   */
  ordensPendentesSvo: true,

  /**
   * SCRUM-238: alertas no aparelho (Web Push). Depende do banco (SCRUM-236), do back (SCRUM-237) e
   * do service worker (SCRUM-239), conforme docs/scrum-238-contrato-push.md. Ativo por padrão no build
   * com kill switch `false`; a entrega real depende também de `VAPID_*` configuradas no backend.
   */
  webPush: flagAtiva(env.VITE_WEB_PUSH_ATIVO, true),

  /**
   * Fila local protegida em IndexedDB e sincronização automática na reconexão (PWA).
   * Ativa por padrão com kill switch `false`.
   */
  filaOffline: flagAtiva(env.VITE_FILA_OFFLINE_ATIVA, true),
};

export type RecursoBackend = keyof typeof RECURSOS_BACKEND;

export const recursoAtivo = (recurso: RecursoBackend): boolean => RECURSOS_BACKEND[recurso];
