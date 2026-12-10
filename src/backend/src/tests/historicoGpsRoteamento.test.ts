import { describe, expect, it, vi } from 'vitest';
import { criarRoteadorHistoricoGps } from '../services/historicoGpsRoteamento';
import { evidenciaGeograficaSchema, type EvidenciaGeografica } from '../validators/historicoGeograficoSchemas';

const GEOMETRIA = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const instante = (minuto: number) => new Date(Date.UTC(2026, 10, 28, 8, minuto)).toISOString();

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

function roteadorComResposta(resposta: unknown) {
  const urls: URL[] = [];
  const http: typeof fetch = async (entrada) => {
    urls.push(new URL(String(entrada)));
    return new Response(JSON.stringify(resposta), {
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

  it('usa Route para duas amostras esparsas e devolve geometria rodoviária como estimativa', async () => {
    const { roteador, urls } = roteadorComResposta({
      code: 'Ok', routes: [{ distance: 1240.6, geometry: GEOMETRIA }],
    });
    const resultado = await roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], opcoes);

    expect(urls).toHaveLength(1);
    expect(urls[0]!.pathname).toContain('/route/v1/driving/');
    expect(urls[0]!.searchParams.get('overview')).toBe('full');
    expect(urls[0]!.searchParams.has('timestamps')).toBe(false);
    expect(urls[0]!.searchParams.toString()).not.toMatch(/p1|p2|motorista|ordem/i);
    expect(resultado).toMatchObject({
      estado: 'DISPONIVEL',
      trechos: [{ classificacao: 'ESTIMADO', origemEstimativa: 'EVIDENCIAS_ESPARSAS', metodo: 'OSRM_ROUTE', distanciaMetros: 1241, geometria: GEOMETRIA }],
    });
    const repetida = await roteador.reconstruir([pontoPeriodico('p1', 0), pontoPeriodico('p2', 1)], opcoes);
    expect(repetida.trechos[0]!.id).toBe(resultado.trechos[0]!.id);
    expect(urls).toHaveLength(2); // Sem cache de geometrias históricas.
  });

  it('não inventa horário de captura a partir do recebimento do lote', async () => {
    const { roteador, urls } = roteadorComResposta({
      code: 'Ok', routes: [{ distance: 1240, geometry: GEOMETRIA }],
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
      matchings: [{ confidence: 0.91, distance: 1930.4, geometry: GEOMETRIA }],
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
      trechos: [{ classificacao: 'RECONSTRUIDO', metodo: 'OSRM_MATCH', confianca: 0.91, distanciaMetros: 1930 }],
    });
  });

  it('preserva apenas correspondências contínuas quando o Match devolve pontos sem associação', async () => {
    const { roteador } = roteadorComResposta({
      code: 'Ok',
      matchings: [
        { confidence: 0.9, distance: 1500, geometry: GEOMETRIA },
        { confidence: 0.9, distance: 400, geometry: GEOMETRIA },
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
      code: 'Ok', matchings: [{ confidence: 0.69, distance: 900, geometry: GEOMETRIA }],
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
});
