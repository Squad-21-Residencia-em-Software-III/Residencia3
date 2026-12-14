import { describe, expect, it, vi } from 'vitest';
import { criarRoteadorHistoricoGps } from '../services/historicoGpsRoteamento';
import { evidenciaGeograficaSchema, type EvidenciaGeografica } from '../validators/historicoGeograficoSchemas';

const instante = (minuto: number) => new Date(Date.UTC(2026, 10, 28, 8, minuto)).toISOString();

function codificarPolyline5(pontos: Array<{ latitude: number; longitude: number }>): string {
  let latitudeAnterior = 0;
  let longitudeAnterior = 0;
  let resultado = '';
  const codificar = (delta: number) => {
    let valor = delta < 0 ? -delta * 2 - 1 : delta * 2;
    while (valor >= 0x20) {
      resultado += String.fromCharCode((0x20 | (valor & 0x1f)) + 63);
      valor = Math.floor(valor / 32);
    }
    resultado += String.fromCharCode(valor + 63);
  };
  for (const ponto of pontos) {
    const latitude = Math.round(ponto.latitude * 1e5);
    const longitude = Math.round(ponto.longitude * 1e5);
    codificar(latitude - latitudeAnterior);
    codificar(longitude - longitudeAnterior);
    latitudeAnterior = latitude;
    longitudeAnterior = longitude;
  }
  return resultado;
}

const GEOMETRIA_OUTRA_REGIAO = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const radianos = (graus: number) => graus * Math.PI / 180;
function distanciaDaRota(pontos: Array<{ latitude: number; longitude: number }>): number {
  return pontos.slice(1).reduce((total, ponto, indice) => {
    const anterior = pontos[indice]!;
    const deltaLatitude = radianos(ponto.latitude - anterior.latitude);
    const deltaLongitude = radianos(ponto.longitude - anterior.longitude);
    const seno = Math.sin(deltaLatitude / 2) ** 2 + Math.cos(radianos(anterior.latitude)) *
      Math.cos(radianos(ponto.latitude)) * Math.sin(deltaLongitude / 2) ** 2;
    return total + 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, seno)));
  }, 0);
}

function pontosDaUrl(url: URL) {
  const lista = url.pathname.split('/v1/driving/')[1]?.split(';') ?? [];
  return lista.map((ponto) => {
    const [longitude, latitude] = ponto.split(',').map(Number);
    return { latitude: latitude!, longitude: longitude! };
  });
}

function pontoPeriodico(id: string, minuto: number, deslocamento = minuto / 1000): EvidenciaGeografica {
  const capturadoEm = instante(minuto);
  return evidenciaGeograficaSchema.parse({
    id,
    tipo: 'PONTO_PERIODICO',
    marco: null,
    origem: null,
    capturadoEm,
    recebidoEm: capturadoEm,
    coordenadas: { latitude: -10.9, longitude: -37 + deslocamento },
    precisaoMetros: 12,
  });
}

function checkpoint(id: string, minuto: number, longitude = -37): EvidenciaGeografica {
  const capturadoEm = instante(minuto);
  return evidenciaGeograficaSchema.parse({
    id,
    tipo: 'CHECKPOINT',
    marco: id === 'saida' ? 'SAIDA' : 'FINAL',
    origem: 'GPS',
    capturadoEm,
    recebidoEm: capturadoEm,
    coordenadas: { latitude: -10.9, longitude },
    precisaoMetros: 18,
  });
}

function roteadorComResposta(resposta: unknown, geometriaCompativel = true) {
  const urls: URL[] = [];
  const http: typeof fetch = async (entrada) => {
    const url = new URL(String(entrada));
    urls.push(url);
    let corpo = resposta;
    if (geometriaCompativel && typeof corpo === 'object' && corpo !== null && !Array.isArray(corpo)) {
      const dados = corpo as Record<string, unknown>;
      const solicitados = pontosDaUrl(url);
      if (url.pathname.includes('/route/') && Array.isArray(dados.routes)) {
        corpo = {
          ...dados,
          routes: dados.routes.map((rota) => ({
            ...(rota as Record<string, unknown>),
            distance: distanciaDaRota(solicitados),
            geometry: codificarPolyline5(solicitados),
          })),
        };
      } else if (url.pathname.includes('/match/') && Array.isArray(dados.matchings) && Array.isArray(dados.tracepoints)) {
        corpo = {
          ...dados,
          matchings: dados.matchings.map((match, matchIndex) => {
            const associados = (dados.tracepoints as Array<{ matchings_index: number } | null>)
              .flatMap((ponto, indice) => ponto?.matchings_index === matchIndex ? [solicitados[indice]!] : []);
            if (associados.length < 2) return match;
            return {
              ...(match as Record<string, unknown>),
              distance: distanciaDaRota(associados),
              geometry: codificarPolyline5(associados),
            };
          }),
        };
      }
    }
    return new Response(JSON.stringify(corpo), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };
  return {
    urls,
    roteador: criarRoteadorHistoricoGps({ ativo: true, baseUrl: 'https://osrm.institucional.example/osrm', timeoutMs: 3500, http }),
  };
}

const opcoes = { permiteEstimativaDeLacuna: true, intervaloMaximoMs: 120_000 };

describe('roteamento rodoviário de histórico GPS', () => {
  it.skipIf(process.env.HISTORICO_GPS_ROTEAMENTO_AUTORIZADO !== 'true' ||
    process.env.HISTORICO_GPS_ROTEAMENTO_URL !== 'http://127.0.0.1:5000')(
    'usa OSRM real para reconstruir amostras densas e estimar a lacuna em Aracaju', async () => {
      const baseUrl = 'http://127.0.0.1:5000';
      // Amostra coordenadas da própria malha pública, sem reutilizar dados de viagens.
      const resposta = await fetch(baseUrl + '/route/v1/driving/-37.073093,-10.947211;-37.0512,-10.9167'
        + '?geometries=geojson&overview=full', { redirect: 'error', signal: AbortSignal.timeout(3500) });
      expect(resposta.ok).toBe(true);
      const rota = (await resposta.json()).routes[0].geometry.coordinates as [number, number][];
      expect(rota.length).toBeGreaterThan(20);
      const evidencias = [0, 2, 4, 6, rota.length - 1].map((indice, i) => {
        const [longitude, latitude] = rota[indice]!;
        return { ...pontoPeriodico('qa-' + i, i === 4 ? 12 : i), coordenadas: { longitude, latitude } };
      });
      const roteador = criarRoteadorHistoricoGps({ ativo: true, baseUrl, timeoutMs: 3500 });
      const resultado = await roteador.reconstruir(evidencias, opcoes);
      expect(resultado.trechos).toEqual(expect.arrayContaining([
        expect.objectContaining({ classificacao: 'RECONSTRUIDO', metodo: 'OSRM_MATCH' }),
        expect.objectContaining({ classificacao: 'ESTIMADO', metodo: 'OSRM_ROUTE', confianca: null }),
      ]));
    },
  );

  it('não chama provedor quando desativado ou quando a retenção impede inferência', async () => {
    const http = vi.fn<typeof fetch>();
    const desativado = criarRoteadorHistoricoGps({ ativo: false, baseUrl: null, timeoutMs: 3500, http });
    await expect(desativado.reconstruir([checkpoint('saida', 0), checkpoint('final', 1)], opcoes))
      .resolves.toEqual({ estado: 'DESATIVADO', trechos: [] });

    const roteador = criarRoteadorHistoricoGps({ ativo: true, baseUrl: 'https://osrm.institucional.example', timeoutMs: 3500, http });
    await expect(roteador.reconstruir([checkpoint('saida', 0), checkpoint('final', 1)], {
      ...opcoes, permiteEstimativaDeLacuna: false,
    })).resolves.toEqual({ estado: 'RETENCAO', trechos: [] });
    expect(http).not.toHaveBeenCalled();
  });

  it('não estima continuidade sem parâmetros homologados da captura GPS', async () => {
    const http = vi.fn<typeof fetch>();
    const roteador = criarRoteadorHistoricoGps({ ativo: true, baseUrl: 'https://osrm.institucional.example', timeoutMs: 3500, http });
    await expect(roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], {
      permiteEstimativaDeLacuna: true,
    })).resolves.toEqual({ estado: 'CONTINUIDADE_INDETERMINADA', trechos: [] });
    expect(http).not.toHaveBeenCalled();
  });

  it('usa Route para duas amostras esparsas e devolve geometria rodoviária como estimativa', async () => {
    const { roteador, urls } = roteadorComResposta({
      code: 'Ok', routes: [{ distance: 1240.6, geometry: GEOMETRIA_OUTRA_REGIAO }],
    });
    const resultado = await roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], opcoes);

    expect(urls).toHaveLength(1);
    expect(urls[0]!.pathname).toContain('/route/v1/driving/');
    expect(urls[0]!.searchParams.get('overview')).toBe('full');
    expect(urls[0]!.searchParams.has('timestamps')).toBe(false);
    expect(urls[0]!.searchParams.toString()).not.toMatch(/p1|p2|motorista|ordem/i);
    expect(resultado).toMatchObject({
      estado: 'DISPONIVEL',
      trechos: [{ classificacao: 'ESTIMADO', origemEstimativa: 'EVIDENCIAS_ESPARSAS', metodo: 'OSRM_ROUTE', distanciaMetros: Math.round(distanciaDaRota(pontosDaUrl(urls[0]!))), geometria: codificarPolyline5(pontosDaUrl(urls[0]!)) }],
    });
    const repetida = await roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], opcoes);
    expect(repetida.trechos[0]!.id).toBe(resultado.trechos[0]!.id);
    expect(urls).toHaveLength(2); // Sem cache de geometrias históricas.
  });

  it('reconstrói a fronteira de páginas com uma evidência e usa Route sem perder o ponto anterior', async () => {
    const { roteador, urls } = roteadorComResposta({ code: 'Ok', routes: [{ distance: 1, geometry: GEOMETRIA_OUTRA_REGIAO }] });
    const anterior = pontoPeriodico('p1', 0);
    const atual = pontoPeriodico('p2', 1);
    await expect(roteador.reconstruir([anterior], opcoes)).resolves.toMatchObject({ estado: 'SEM_EVIDENCIAS', trechos: [] });
    const resultado = await roteador.reconstruir([anterior, atual], opcoes);
    expect(urls).toHaveLength(1);
    expect(urls[0]!.pathname.split('/').at(-1)).toBe('-37,-10.9;-36.999,-10.9');
    expect(resultado.trechos[0]).toMatchObject({ inicioEm: instante(0), fimEm: instante(1), metodo: 'OSRM_ROUTE' });

    const proxima = pontoPeriodico('p3', 2);
    const seguinte = await roteador.reconstruir([atual, proxima], opcoes);
    expect(urls).toHaveLength(2);
    expect(seguinte.trechos[0]!.id).not.toBe(resultado.trechos[0]!.id);
  });

  it('não aceita polyline espacialmente incompatível com as evidências mesmo que seja polyline5 válida', async () => {
    const { roteador } = roteadorComResposta({
      code: 'Ok', routes: [{ distance: 500000, geometry: GEOMETRIA_OUTRA_REGIAO }],
    }, false);
    await expect(roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], opcoes))
      .resolves.toEqual({ estado: 'SEM_CORRESPONDENCIA', trechos: [] });
  });

  it('não inventa horário de captura a partir do recebimento do lote', async () => {
    const { roteador, urls } = roteadorComResposta({
      code: 'Ok', routes: [{ distance: 1240, geometry: GEOMETRIA_OUTRA_REGIAO }],
    });
    const recebidoSemCaptura = evidenciaGeograficaSchema.parse({
      ...pontoPeriodico('p2', 1), capturadoEm: null, recebidoEm: instante(1),
    });
    const resultado = await roteador.reconstruir([pontoPeriodico('p1', 0), recebidoSemCaptura], opcoes);

    expect(resultado).toEqual({ estado: 'SEM_EVIDENCIAS', trechos: [] });
    expect(urls).toHaveLength(0);
  });

  it('usa Match para amostras periódicas densas, preservando sequência e timestamps reais', async () => {
    const { roteador, urls } = roteadorComResposta({
      code: 'Ok',
      matchings: [{ confidence: 0.91, distance: 1930.4, geometry: GEOMETRIA_OUTRA_REGIAO }],
      tracepoints: [{ matchings_index: 0 }, { matchings_index: 0 }, { matchings_index: 0 }],
    });
    const resultado = await roteador.reconstruir([
      pontoPeriodico('p1', 0), pontoPeriodico('p2', 1), pontoPeriodico('p3', 2),
    ], opcoes);

    expect(urls).toHaveLength(1);
    expect(urls[0]!.pathname).toContain('/match/v1/driving/');
    expect(urls[0]!.searchParams.get('timestamps')).toBe([
      Math.floor(Date.parse(instante(0)) / 1000), Math.floor(Date.parse(instante(1)) / 1000), Math.floor(Date.parse(instante(2)) / 1000),
    ].join(';'));
    expect(urls[0]!.searchParams.get('radiuses')).toBe('12;12;12');
    expect(resultado).toMatchObject({
      estado: 'DISPONIVEL',
      trechos: [{ classificacao: 'RECONSTRUIDO', metodo: 'OSRM_MATCH', confianca: 0.91, distanciaMetros: Math.round(distanciaDaRota(pontosDaUrl(urls[0]!))) }],
    });
  });

  it('preserva apenas correspondências contínuas quando o Match devolve pontos sem associação', async () => {
    const { roteador } = roteadorComResposta({
      code: 'Ok',
      matchings: [
        { confidence: 0.9, distance: 1500, geometry: GEOMETRIA_OUTRA_REGIAO },
        { confidence: 0.9, distance: 400, geometry: GEOMETRIA_OUTRA_REGIAO },
      ],
      tracepoints: [{ matchings_index: 0 }, { matchings_index: 0 }, null, { matchings_index: 1 }],
    });
    const resultado = await roteador.reconstruir([
      pontoPeriodico('p1', 0), pontoPeriodico('p2', 1), pontoPeriodico('p3', 2), pontoPeriodico('p4', 3),
    ], opcoes);
    expect(resultado.estado).toBe('PARCIAL');
    expect(resultado.trechos).toHaveLength(1);
    expect(resultado.trechos[0]).toMatchObject({ inicioEm: instante(0), fimEm: instante(1) });
  });

  it('rejeita correspondência de baixa confiança e resposta sem rota', async () => {
    const match = roteadorComResposta({
      code: 'Ok', matchings: [{ confidence: 0.69, distance: 900, geometry: GEOMETRIA_OUTRA_REGIAO }],
      tracepoints: [{ matchings_index: 0 }, { matchings_index: 0 }, { matchings_index: 0 }],
    });
    await expect(match.roteador.reconstruir([
      pontoPeriodico('p1', 0), pontoPeriodico('p2', 1), pontoPeriodico('p3', 2),
    ], opcoes)).resolves.toEqual({ estado: 'SEM_CORRESPONDENCIA', trechos: [] });

    const route = roteadorComResposta({ code: 'NoRoute', routes: [] });
    await expect(route.roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], opcoes))
      .resolves.toEqual({ estado: 'SEM_CORRESPONDENCIA', trechos: [] });
  });

  it('aborta chamadas canceladas e não faz cache de geometrias', async () => {
    const http = vi.fn<typeof fetch>();
    const roteador = criarRoteadorHistoricoGps({
      ativo: true, baseUrl: 'https://osrm.institucional.example', timeoutMs: 3500, http,
    });
    const cancelamento = new AbortController();
    cancelamento.abort();
    await expect(roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], {
      ...opcoes, signal: cancelamento.signal,
    })).rejects.toThrow();
    expect(http).not.toHaveBeenCalled();
  });

  it('ignora lacuna estimável entre dois pontos com coordenadas idênticas sem chamar OSRM Route', async () => {
    const { roteador, urls } = roteadorComResposta({
      code: 'Ok',
      routes: [{ distance: 0, geometry: GEOMETRIA_OUTRA_REGIAO }],
    });

    const resultado = await roteador.reconstruir(
      [pontoPeriodico('p1', 0), pontoPeriodico('p2', 20, 0)],
      opcoes,
    );

    expect(urls).toHaveLength(0);
    expect(resultado).toEqual({ estado: 'SEM_EVIDENCIAS', trechos: [] });
  });
});
