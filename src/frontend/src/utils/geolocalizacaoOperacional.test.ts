import { describe, expect, it, vi } from 'vitest';
import {
  LIMITE_PRECISAO_GPS_METROS,
  TENTATIVAS_GPS_MS,
  capturarPosicaoOperacional,
  ehErroGpsOperacional,
  precisaoGpsBaixa,
} from './geolocalizacaoOperacional';

function posicaoMock(
  overrides: Partial<GeolocationCoordinates> = {},
  timestamp = 1_764_700_000_000,
): GeolocationPosition {
  return {
    timestamp,
    coords: {
      latitude: -10.911104,
      longitude: -37.071682,
      accuracy: 18,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
      toJSON: () => ({}),
      ...overrides,
    },
    toJSON: () => ({}),
  };
}

describe('geolocalizacaoOperacional', () => {
  it('captura na primeira tentativa de 5 s e retorna coordenadas, precisão e ISO timestamp', async () => {
    const tentativas: Array<[number, number]> = [];
    const geo = {
      getCurrentPosition: vi.fn((sucesso: PositionCallback, _erro, opcoes?: PositionOptions) => {
        expect(opcoes?.timeout).toBe(TENTATIVAS_GPS_MS[0]);
        expect(opcoes?.enableHighAccuracy).toBe(true);
        expect(opcoes?.maximumAge).toBe(0);
        sucesso(posicaoMock({ accuracy: 22 }));
      }),
    };

    const res = await capturarPosicaoOperacional({
      geo,
      contextoSeguro: true,
      onTentativa: (n, ms) => tentativas.push([n, ms]),
    });

    expect(tentativas).toEqual([[1, 5_000]]);
    expect(res).toEqual({
      latitude: -10.911104,
      longitude: -37.071682,
      precisaoMetros: 22,
      capturadoEm: new Date(1_764_700_000_000).toISOString(),
    });
    expect(precisaoGpsBaixa(res)).toBe(false);
  });

  it('executa segunda tentativa de 15 s quando a primeira expira (timeout)', async () => {
    const tentativas: Array<[number, number]> = [];
    const geo = {
      getCurrentPosition: vi
        .fn()
        .mockImplementationOnce((_ok: PositionCallback, err: PositionErrorCallback) => {
          err({ code: 3, message: 'Timeout' } as GeolocationPositionError);
        })
        .mockImplementationOnce((ok: PositionCallback, _err, opcoes?: PositionOptions) => {
          expect(opcoes?.timeout).toBe(TENTATIVAS_GPS_MS[1]);
          ok(posicaoMock({ accuracy: 210 }));
        }),
    };

    const res = await capturarPosicaoOperacional({
      geo,
      contextoSeguro: true,
      onTentativa: (n, ms) => tentativas.push([n, ms]),
    });

    expect(tentativas).toEqual([
      [1, 5_000],
      [2, 15_000],
    ]);
    expect(res.precisaoMetros).toBe(210);
    expect(precisaoGpsBaixa(res)).toBe(true);
    expect(precisaoGpsBaixa({ precisaoMetros: LIMITE_PRECISAO_GPS_METROS })).toBe(false);
  });

  it('interrompe imediatamente em permissão negada sem executar a segunda tentativa', async () => {
    const geo = {
      getCurrentPosition: vi.fn((_ok: PositionCallback, err: PositionErrorCallback) => {
        err({ code: 1, message: 'Denied' } as GeolocationPositionError);
      }),
    };

    await expect(capturarPosicaoOperacional({ geo, contextoSeguro: true })).rejects.toSatisfy(
      (erro: unknown) => ehErroGpsOperacional(erro) && erro.falha === 'SEM_PERMISSAO',
    );
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('rejeita contexto inseguro (sem HTTPS) sem invocar geolocation', async () => {
    const geo = { getCurrentPosition: vi.fn() };
    await expect(capturarPosicaoOperacional({ geo, contextoSeguro: false })).rejects.toSatisfy(
      (erro: unknown) => ehErroGpsOperacional(erro) && erro.falha === 'CONTEXTO_INSEGURO',
    );
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
  });

  it('cancela imediatamente via AbortSignal e descarta resposta atrasada', async () => {
    const controller = new AbortController();
    let callbackAtrasado!: PositionCallback;
    const geo = {
      getCurrentPosition: vi.fn((ok: PositionCallback) => {
        callbackAtrasado = ok;
      }),
    };

    const promessa = capturarPosicaoOperacional({
      geo,
      contextoSeguro: true,
      signal: controller.signal,
    });
    controller.abort();

    await expect(promessa).rejects.toSatisfy(
      (erro: unknown) => ehErroGpsOperacional(erro) && erro.falha === 'CANCELADO',
    );
    // Callback atrasado após aborto não gera erro nem efeito colateral
    expect(() => callbackAtrasado(posicaoMock())).not.toThrow();
  });
});
