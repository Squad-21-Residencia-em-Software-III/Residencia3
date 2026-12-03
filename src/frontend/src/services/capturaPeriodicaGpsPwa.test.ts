import { afterEach, describe, expect, it, vi } from 'vitest';
import { criarControladorCapturaPeriodicaPwa, type ContextoCapturaPwa } from './capturaPeriodicaGpsPwa';

const base = new Date('2026-11-29T10:00:00.000Z').getTime();

function simularPwa() {
  let agora = base;
  let online = true;
  let autenticado = true;
  const documento = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const janela = new EventTarget();
  const callbacks: { sucesso: PositionCallback; erro: PositionErrorCallback }[] = [];
  const geo = {
    watchPosition: vi.fn((sucesso: PositionCallback, erro?: PositionErrorCallback | null) => {
      callbacks.push({ sucesso, erro: erro! });
      return callbacks.length;
    }),
    clearWatch: vi.fn(),
  };
  let contexto: ContextoCapturaPwa | null = {
    operacao: 'ADMINISTRATIVA', viagemId: 1, sessao: 'sessao-1', iniciadaEm: new Date(base - 5000).toISOString(),
    sessaoExpiraEm: new Date(base + 3600_000).toISOString(),
    parametros: { intervaloSegundos: 30, deslocamentoMetros: 50, continuidadeSegundos: 120 },
  };
  const obterContexto = vi.fn(async (_signal: AbortSignal) => contexto);
  const emitir = vi.fn();
  let contador = 0;
  const controlador = criarControladorCapturaPeriodicaPwa({
    obterContexto, aoEmitirAmostra: emitir, sessaoValida: () => autenticado, geo, documento, janela,
    agora: () => agora, online: () => online, novaGeracao: () => 'geracao-' + ++contador,
    ehFalhaDeConexao: (erro) => erro instanceof TypeError,
  });
  return {
    controlador, geo, emitir, obterContexto, callbacks,
    avancar: (ms: number) => { agora += ms; },
    gps: (id: number, latitude = 0, timestamp = agora) => callbacks[id - 1]!.sucesso({
      coords: { latitude, longitude: 0, accuracy: 15, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
      timestamp,
    } as GeolocationPosition),
    erroGps: (id: number, code = 2) => callbacks[id - 1]!.erro({ code } as GeolocationPositionError),
    visibilidade: (estado: DocumentVisibilityState) => {
      documento.visibilityState = estado;
      documento.dispatchEvent(new Event('visibilitychange'));
    },
    trocarAlvo: (alteracao: Partial<ContextoCapturaPwa> | null) => {
      contexto = alteracao ? { ...contexto!, ...alteracao } : null;
    },
    desligarInternet: () => { online = false; },
    logout: () => { autenticado = false; controlador.parar(); },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Controlador PWA, geolocalização e visibilidade simuladas', () => {
  it('usa um watcher, revalida ao retomar e ignora callbacks anteriores', async () => {
    vi.useFakeTimers();
    const pwa = simularPwa();
    pwa.controlador.iniciar();
    pwa.controlador.iniciar();
    await Promise.resolve();
    expect(pwa.geo.watchPosition).toHaveBeenCalledTimes(1);
    pwa.gps(1);
    const [alvo, geracao, pontoAnterior] = pwa.emitir.mock.calls[0]!;
    expect(pwa.controlador.confirmouPonto(alvo, geracao, pontoAnterior)).toBe(true);
    pwa.visibilidade('hidden');
    expect(pwa.geo.clearWatch).toHaveBeenCalledWith(1);
    pwa.avancar(15_000);
    pwa.gps(1);
    pwa.visibilidade('visible');
    expect(pwa.controlador.confirmouPonto(alvo, geracao, pontoAnterior)).toBe(false);
    expect(pwa.geo.watchPosition).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(pwa.obterContexto).toHaveBeenCalledTimes(2);
    expect(pwa.geo.watchPosition).toHaveBeenCalledTimes(2);
    pwa.gps(1);
    pwa.gps(2);
    expect(pwa.emitir.mock.calls.map(([, , item]) => [item.tipo, item.sequencia])).toEqual([
      ['PONTO', 1], ['LACUNA', 2], ['PONTO', 3],
    ]);
    expect(pwa.emitir.mock.calls[1]![2]).toMatchObject({ motivo: 'PWA_SUSPENSO' });
    expect(pwa.controlador.confirmouPonto(alvo, geracao, pontoAnterior)).toBe(false);
    expect(pwa.controlador.confirmouPonto(alvo, geracao, pwa.emitir.mock.calls[1]![2])).toBe(false);
    expect(pwa.controlador.confirmouPonto(alvo, geracao, pwa.emitir.mock.calls[2]![2])).toBe(true);
    pwa.controlador.parar();
    pwa.visibilidade('hidden');
    pwa.visibilidade('visible');
    expect(pwa.obterContexto).toHaveBeenCalledTimes(2);
  });

  it('encerra ao trocar viagem, finalizar e trocar a sessão autenticada', async () => {
    vi.useFakeTimers();
    const pwa = simularPwa();
    pwa.controlador.iniciar();
    await Promise.resolve();
    pwa.gps(1);
    pwa.trocarAlvo({ viagemId: 7, operacao: 'SVO' });
    await pwa.controlador.revalidar();
    pwa.gps(1);
    pwa.gps(2);
    expect(pwa.emitir.mock.calls.map(([alvo, geracao]) => [alvo.viagemId, geracao])).toEqual([
      [1, 'geracao-1'], [7, 'geracao-2'],
    ]);
    pwa.trocarAlvo({ sessao: 'sessao-2' });
    await pwa.controlador.revalidar();
    pwa.gps(2);
    pwa.logout();
    pwa.gps(3);
    expect(pwa.geo.clearWatch.mock.calls).toEqual([[1], [2], [3]]);
    expect(pwa.emitir).toHaveBeenCalledTimes(2);
  });

  it('preserva GPS offline e registra erro de GPS online como intervalo único', async () => {
    vi.useFakeTimers();
    const pwa = simularPwa();
    pwa.controlador.iniciar();
    await Promise.resolve();
    pwa.erroGps(1, 1);
    pwa.avancar(6000);
    pwa.erroGps(1, 1);
    pwa.gps(1);
    pwa.obterContexto.mockRejectedValueOnce(new TypeError('Sem internet apesar da interface ativa'));
    await pwa.controlador.revalidar();
    expect(pwa.geo.clearWatch).not.toHaveBeenCalled();
    pwa.desligarInternet();
    pwa.avancar(31_000);
    pwa.gps(1);
    expect(pwa.emitir.mock.calls.map(([, , item]) => item.motivo ?? item.tipo)).toEqual([
      'SEM_PERMISSAO_GPS', 'PONTO', 'PONTO',
    ]);
    pwa.visibilidade('hidden');
    pwa.visibilidade('visible');
    await Promise.resolve();
    expect(pwa.geo.watchPosition).toHaveBeenCalledTimes(1);
    pwa.controlador.parar();
  });

  it('descarta timestamp inválido, limita frequência e para por revogação operacional', async () => {
    vi.useFakeTimers();
    const pwa = simularPwa();
    pwa.controlador.iniciar();
    await Promise.resolve();
    pwa.gps(1, 0, NaN);
    pwa.gps(1);
    pwa.avancar(10);
    pwa.gps(1, 1);
    pwa.avancar(1100);
    pwa.gps(1, 1);
    expect(pwa.emitir).toHaveBeenCalledTimes(2);
    pwa.trocarAlvo(null);
    await pwa.controlador.revalidar();
    pwa.gps(1);
    expect(pwa.geo.clearWatch).toHaveBeenCalledWith(1);
    expect(pwa.emitir).toHaveBeenCalledTimes(2);
    pwa.controlador.parar();
  });
});
