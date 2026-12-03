export type MotivoLacunaPwa = 'GPS_INDISPONIVEL' | 'PWA_SUSPENSO' | 'SEM_PERMISSAO_GPS' | 'SINAL_PERDIDO';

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
export interface AlvoCapturaPwa {
  operacao: 'ADMINISTRATIVA' | 'SVO';
  viagemId: number;
  sessao: string;
}
export interface ContextoCapturaPwa extends AlvoCapturaPwa {
  iniciadaEm: string;
  sessaoExpiraEm: string;
  parametros: { intervaloSegundos: number; deslocamentoMetros: number; continuidadeSegundos: number };
}

function mesmoAlvo(a: AlvoCapturaPwa | null, b: AlvoCapturaPwa | null) {
  return a?.operacao === b?.operacao && a?.viagemId === b?.viagemId && a?.sessao === b?.sessao;
}

function deslocamentoMetros(a: PontoPwa['coordenadas'], b: PontoPwa['coordenadas']) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * rad / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) *
    Math.sin((b.longitude - a.longitude) * rad / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function criarControladorCapturaPeriodicaPwa(deps: {
  obterContexto: (signal: AbortSignal) => Promise<ContextoCapturaPwa | null>;
  sessaoValida: () => boolean;
  aoEmitirAmostra: (contexto: ContextoCapturaPwa, geracao: string, amostra: AmostraPwa) => void;
  agora?: () => number;
  geo?: Pick<Geolocation, 'watchPosition' | 'clearWatch'>;
  documento?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  janela?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  online?: () => boolean;
  ehFalhaDeConexao?: (erro: unknown) => boolean;
  novaGeracao?: () => string;
}) {
  const agora = deps.agora ?? Date.now;
  const documento = deps.documento ?? document;
  const janela = deps.janela ?? window;
  const geo = deps.geo ?? navigator.geolocation;
  const online = deps.online ?? (() => navigator.onLine);
  const novaGeracao = deps.novaGeracao ?? (() => crypto.randomUUID());
  let ativo = false;
  let contexto: ContextoCapturaPwa | null = null;
  let geracao = '';
  let sequencia = 0;
  let watchId: number | null = null;
  let cicloWatcher = 0;
  let revalidacao: AbortController | null = null;
  let validade: ReturnType<typeof setTimeout> | undefined;
  let suspensoEm: number | null = null;
  let lacuna: { inicio: number; motivo: MotivoLacunaPwa } | null = null;
  let ultimoPonto: PontoPwa | null = null;
  let ultimoInstante = 0;
  let contextoRevalidado = false;

  const visivel = () => documento.visibilityState === 'visible';
  const podeCapturar = () => ativo && visivel() && deps.sessaoValida() && contexto !== null &&
    agora() < Date.parse(contexto.sessaoExpiraEm);

  function pararWatcher() {
    cicloWatcher++;
    if (watchId !== null) geo?.clearWatch(watchId);
    watchId = null;
  }

  function fecharLacuna(fim: number) {
    if (lacuna && contexto && fim > lacuna.inicio && deps.sessaoValida()) {
      deps.aoEmitirAmostra(contexto, geracao, {
        tipo: 'LACUNA', sequencia: ++sequencia, motivo: lacuna.motivo,
        inicioEm: new Date(lacuna.inicio).toISOString(), fimEm: new Date(fim).toISOString(),
      });
      ultimoInstante = fim;
      ultimoPonto = null;
    }
    lacuna = null;
  }

  function abrirLacuna(motivo: MotivoLacunaPwa, instante = agora()) {
    if (lacuna?.motivo === motivo) return;
    fecharLacuna(instante);
    lacuna = { inicio: Math.max(ultimoInstante, instante), motivo };
  }

  function iniciarWatcher() {
    if (!podeCapturar() || watchId !== null) return;
    if (!geo) {
      abrirLacuna('GPS_INDISPONIVEL');
      return;
    }
    const ciclo = ++cicloWatcher;
    const atual = () => ciclo === cicloWatcher && podeCapturar();
    const registrado = geo.watchPosition((pos) => {
      if (!atual() || !contexto) return;
      const { latitude, longitude, accuracy } = pos.coords;
      const instante = pos.timestamp;
      if (![latitude, longitude, accuracy, instante].every(Number.isFinite) ||
          Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0 ||
          instante < Math.max(Date.parse(contexto.iniciadaEm), ultimoInstante, lacuna?.inicio ?? 0) ||
          instante > agora()) return;

      const coordenadas = { latitude, longitude };
      if (ultimoPonto && !lacuna) {
        const intervalo = instante - Date.parse(ultimoPonto.capturadoEm);
        const parametros = contexto.parametros;
        if (intervalo < 1000 || (intervalo < parametros.intervaloSegundos * 1000 &&
          deslocamentoMetros(ultimoPonto.coordenadas, coordenadas) < parametros.deslocamentoMetros)) return;
      }
      fecharLacuna(instante);
      ultimoPonto = {
        tipo: 'PONTO', sequencia: ++sequencia, coordenadas, precisaoMetros: accuracy,
        capturadoEm: new Date(instante).toISOString(),
      };
      ultimoInstante = instante;
      deps.aoEmitirAmostra(contexto, geracao, ultimoPonto);
    }, (erro) => {
      if (!atual()) return;
      abrirLacuna(erro.code === 1 ? 'SEM_PERMISSAO_GPS' : ultimoPonto ? 'SINAL_PERDIDO' : 'GPS_INDISPONIVEL');
    }, { enableHighAccuracy: true, maximumAge: 0 });
    if (atual()) watchId = registrado;
    else geo.clearWatch(registrado);
  }

  function limparAlvo() {
    pararWatcher();
    clearTimeout(validade);
    contexto = null;
    suspensoEm = null;
    ultimoPonto = null;
    ultimoInstante = 0;
    lacuna = null;
    contextoRevalidado = false;
  }

  async function revalidar() {
    if (!ativo || !visivel() || !deps.sessaoValida() || !online()) return;
    revalidacao?.abort();
    const consulta = new AbortController();
    revalidacao = consulta;
    try {
      const proximo = await deps.obterContexto(consulta.signal);
      if (consulta.signal.aborted || revalidacao !== consulta || !visivel() || !deps.sessaoValida()) return;
      if (!mesmoAlvo(contexto, proximo)) {
        limparAlvo();
        sequencia = 0;
        geracao = proximo ? novaGeracao() : '';
      }
      if (!proximo) return;
      contexto = proximo;
      clearTimeout(validade);
      const restante = Date.parse(proximo.sessaoExpiraEm) - agora();
      if (!Number.isFinite(restante) || restante <= 0) {
        limparAlvo();
        return;
      }
      validade = setTimeout(limparAlvo, restante);
      if (suspensoEm !== null) {
        abrirLacuna('PWA_SUSPENSO', suspensoEm);
        fecharLacuna(agora());
        suspensoEm = null;
      }
      contextoRevalidado = true;
      iniciarWatcher();
    } catch (erro) {
      if (!consulta.signal.aborted && online() && !deps.ehFalhaDeConexao?.(erro)) limparAlvo();
    } finally {
      if (revalidacao === consulta) revalidacao = null;
    }
  }

  function suspender() {
    contextoRevalidado = false;
    revalidacao?.abort();
    pararWatcher();
    if (contexto && suspensoEm === null) {
      suspensoEm = agora();
      fecharLacuna(suspensoEm);
    }
  }
  const aoMudarVisibilidade = () => visivel() ? void revalidar() : suspender();
  const aoConectar = () => { void revalidar(); };
  const aoOcultarPagina = () => suspender();
  const aoDesconectar = () => { contextoRevalidado = false; };

  return {
    iniciar() {
      if (ativo) return;
      ativo = true;
      documento.addEventListener('visibilitychange', aoMudarVisibilidade);
      janela.addEventListener('online', aoConectar);
      janela.addEventListener('offline', aoDesconectar);
      janela.addEventListener('pageshow', aoConectar);
      janela.addEventListener('pagehide', aoOcultarPagina);
      void revalidar();
    },
    revalidar,
    suspender,
    confirmouPonto(alvo: AlvoCapturaPwa, geracaoRecebida: string, amostra: AmostraPwa | undefined) {
      return contextoRevalidado && podeCapturar() && online() && !lacuna && suspensoEm === null &&
        mesmoAlvo(contexto, alvo) && geracao === geracaoRecebida && amostra?.tipo === 'PONTO' &&
        ultimoPonto?.sequencia === amostra.sequencia;
    },
    parar() {
      if (!ativo) return;
      ativo = false;
      revalidacao?.abort();
      limparAlvo();
      documento.removeEventListener('visibilitychange', aoMudarVisibilidade);
      janela.removeEventListener('online', aoConectar);
      janela.removeEventListener('offline', aoDesconectar);
      janela.removeEventListener('pageshow', aoConectar);
      janela.removeEventListener('pagehide', aoOcultarPagina);
    },
  };
}
