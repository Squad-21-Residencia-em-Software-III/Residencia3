import { afterEach, describe, expect, it, vi } from 'vitest';
import { capturarPosicaoAtual, normalizarResultadoDecisao, paradasAdministrativasApi } from './paradasAdministrativasApi';

const resposta = (corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('paradasAdministrativasApi (contrato da SCRUM-285)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('REALIZADA leva a evidência GPS no formato da 288', async () => {
    const fetchMock = vi.fn().mockResolvedValue(resposta({ paradaId: 32, estado: 'REALIZADA', origemDecisao: 'MANUAL', decididoEm: '2026-12-01T13:00:00.000Z', checkpointId: 9 }));
    vi.stubGlobal('fetch', fetchMock);
    const gps = { latitude: -10.9, longitude: -37, precisaoMetros: 15, capturadoEm: '2026-12-01T13:00:00.000Z' };
    const r = await paradasAdministrativasApi.decidir(40, 32, { versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'REALIZADA', gps });
    const [url, opcoes] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/viagens\/administrativas\/40\/paradas\/32\/decidir$/);
    expect(JSON.parse(opcoes.body)).toEqual({ versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'REALIZADA', evidencia: { origem: 'GPS', gps } });
    expect(r).toMatchObject({ estado: 'REALIZADA', checkpointId: 9, origemDecisao: 'MANUAL' });
  });

  it('NAO_REALIZADA leva só o motivo, sem espaços nas pontas', async () => {
    const fetchMock = vi.fn().mockResolvedValue(resposta({ paradaId: 32, estado: 'NAO_REALIZADA', origemDecisao: 'MANUAL', decididoEm: null, checkpointId: null }));
    vi.stubGlobal('fetch', fetchMock);
    await paradasAdministrativasApi.decidir(40, 32, { versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'NAO_REALIZADA', motivo: ' Local fechado ' });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'NAO_REALIZADA', motivo: 'Local fechado' });
  });

  it('resposta fora do contrato vira erro', () => {
    expect(() => normalizarResultadoDecisao({ paradaId: 32, estado: 'PENDENTE' })).toThrow('Resposta inesperada');
  });

  it('captura de GPS: leitura nova e precisa; erros viram mensagem para o motorista', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback, _erro?: PositionErrorCallback, _opcoes?: PositionOptions) =>
      ok({ coords: { latitude: -10.9, longitude: -37, accuracy: 18 }, timestamp: Date.parse('2026-12-01T13:00:00.000Z') } as GeolocationPosition));
    await expect(capturarPosicaoAtual({ getCurrentPosition } as unknown as Geolocation)).resolves.toEqual({
      latitude: -10.9, longitude: -37, precisaoMetros: 18, capturadoEm: '2026-12-01T13:00:00.000Z',
    });
    expect(getCurrentPosition.mock.calls[0]![2]).toMatchObject({ enableHighAccuracy: true, maximumAge: 0 });

    const negado = { getCurrentPosition: (_: PositionCallback, erro: PositionErrorCallback) => erro({ code: 1 } as GeolocationPositionError) };
    await expect(capturarPosicaoAtual(negado as unknown as Geolocation)).rejects.toThrow(/bloqueada/);
    await expect(capturarPosicaoAtual(undefined)).rejects.toThrow(/não informa a localização/);
  });
});
