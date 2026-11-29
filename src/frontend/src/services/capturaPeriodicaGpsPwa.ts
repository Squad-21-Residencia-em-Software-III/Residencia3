export type MotivoLacunaPwa =
  | 'GPS_INDISPONIVEL'
  | 'PWA_SUSPENSO'
  | 'SEM_PERMISSAO_GPS'
  | 'SINAL_PERDIDO';

export interface PontoPwa {
  tipo: 'PONTO';
  sequencia: number;
  coordenadas: { latitude: number; longitude: number };
  precisaoMetros: number;
  capturadoEm: string;
}

export interface LacunaPwa {
  tipo: 'LACUNA';
  sequencia: number;
  motivo: MotivoLacunaPwa;
  inicioEm: string;
  fimEm: string;
}

export type AmostraPwa = PontoPwa | LacunaPwa;

/**
 * Controlador de captura periódica no PWA (SCRUM-291):
 * - Ativo apenas durante viagem em andamento com PWA visível (não promete coleta em background).
 * - Para imediatamente em logout, encerramento ou troca de viagem.
 * - Registra lacunas honestas em suspensão (visibilitychange) ou indisponibilidade de GPS.
 */
export function criarControladorCapturaPeriodicaPwa(deps: {
  aoEmitirAmostra: (amostra: AmostraPwa) => void;
  agora?: () => Date;
}) {
  const agora = deps.agora ?? (() => new Date());
  let watchId: number | null = null;
  let sequencia = 0;
  let suspensoEm: string | null = null;
  let ativo = false;

  function pararWatcher() {
    if (watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
    }
    watchId = null;
  }

  function iniciarWatcher() {
    if (!ativo || watchId !== null) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      const ts = agora().toISOString();
      deps.aoEmitirAmostra({
        tipo: 'LACUNA',
        sequencia: ++sequencia,
        motivo: 'GPS_INDISPONIVEL',
        inicioEm: ts,
        fimEm: ts,
      });
      return;
    }

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!ativo) return;
        deps.aoEmitirAmostra({
          tipo: 'PONTO',
          sequencia: ++sequencia,
          coordenadas: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
          },
          precisaoMetros: pos.coords.accuracy,
          capturadoEm: new Date(pos.timestamp || agora().getTime()).toISOString(),
        });
      },
      (err) => {
        if (!ativo) return;
        const ts = agora().toISOString();
        const motivo: MotivoLacunaPwa =
          err.code === 1 ? 'SEM_PERMISSAO_GPS' : 'GPS_INDISPONIVEL';
        deps.aoEmitirAmostra({
          tipo: 'LACUNA',
          sequencia: ++sequencia,
          motivo,
          inicioEm: ts,
          fimEm: ts,
        });
      },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 10000 }
    );
  }

  function aoMudarVisibilidade() {
    if (!ativo || typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      suspensoEm = agora().toISOString();
      pararWatcher();
    } else if (document.visibilityState === 'visible') {
      if (suspensoEm) {
        deps.aoEmitirAmostra({
          tipo: 'LACUNA',
          sequencia: ++sequencia,
          motivo: 'PWA_SUSPENSO',
          inicioEm: suspensoEm,
          fimEm: agora().toISOString(),
        });
        suspensoEm = null;
      }
      iniciarWatcher();
    }
  }

  return {
    iniciar() {
      if (ativo) return;
      ativo = true;
      suspensoEm = null;
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', aoMudarVisibilidade);
        if (document.visibilityState === 'visible') iniciarWatcher();
        else suspensoEm = agora().toISOString();
      } else {
        iniciarWatcher();
      }
    },
    parar() {
      if (!ativo) return;
      ativo = false;
      pararWatcher();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', aoMudarVisibilidade);
      }
      suspensoEm = null;
    },
    estaAtivo: () => ativo,
  };
}
