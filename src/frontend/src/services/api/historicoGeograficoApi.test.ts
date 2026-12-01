import { afterEach, describe, expect, it, vi } from 'vitest';
import { historicoGeograficoApi, normalizarHistorico } from './historicoGeograficoApi';

// Resposta no formato do `detalheHistoricoSchema` da SCRUM-293 (#243).
const RESPOSTA = {
  deslocamentoId: null,
  roteiroOriginal: {
    versao: 1,
    origemDados: 'PLANEJAMENTO',
    metodo: 'OSRM',
    distanciaMetros: 12000,
    geometriaPlanejada: 'abc',
    retornarOrigem: true,
    pontos: [
      { tipo: 'ORIGEM', ordem: null, endereco: 'Sede', coordenadas: { latitude: -10.9, longitude: -37.0 } },
      { tipo: 'PARADA', ordem: 1, endereco: 'Parada A', coordenadas: null, estado: 'REALIZADA', realizadaEm: '2026-11-28T09:00:00.000Z', paradaId: 4 },
      { tipo: 'DESTINO', ordem: null, endereco: 'HUSE', coordenadas: null, estadoLocal: 'DESCARTADO_RETENCAO' },
    ],
  },
  alteracoes: [{ versao: 2, origemDados: 'PLANEJAMENTO', metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: 15000, geometriaPlanejada: null, pontos: [] }],
  versaoUtilizada: 2,
  estadoEvidencias: 'DISPONIVEL',
  estadoRetencao: { checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DESCARTADO_RETENCAO', permiteEstimativaDeLacuna: false, descartadoEm: '2026-11-30T00:00:00.000Z' },
  evidencias: [
    {
      id: 'checkpoint-10', tipo: 'CHECKPOINT', marco: 'SAIDA', origem: 'DISPENSA', versaoRoteiro: 2, paradaId: null, ordemSvoId: null,
      baixaPrecisao: false, ocorridoEm: '2026-11-28T08:00:00.000Z', capturadoEm: null, recebidoEm: '2026-11-28T08:01:00.000Z',
      lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null, coordenadas: null, precisaoMetros: null,
    },
    {
      id: 'lacuna-3', tipo: 'LACUNA', marco: null, origem: null, versaoRoteiro: null, paradaId: null, ordemSvoId: null,
      baixaPrecisao: false, ocorridoEm: null, capturadoEm: '2026-11-28T08:10:00.000Z', recebidoEm: '2026-11-28T08:30:00.000Z',
      lacunaInicioEm: '2026-11-28T08:10:00.000Z', lacunaFimEm: '2026-11-28T08:25:00.000Z', lacunaMotivo: 'PWA_SUSPENSO',
      coordenadas: null, precisaoMetros: null,
    },
  ],
  segmentos: [
    { classificacao: 'LACUNA', provaDePresenca: false, motivo: 'PWA_SUSPENSO', inicioEm: '2026-11-28T08:10:00.000Z', fimEm: '2026-11-28T08:25:00.000Z' },
  ],
  proximoCursor: 'eyJ2IjoxfQ',
};

describe('historicoGeograficoApi (contrato da SCRUM-293)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lê o contrato real: pontos do planejamento, retenção, origem do marco e lacuna com motivo', () => {
    const h = normalizarHistorico(RESPOSTA);
    expect(h.roteiroOriginal?.pontos.map((p) => [p.tipo, p.estado, p.localDescartado])).toEqual([
      ['ORIGEM', null, false],
      ['PARADA', 'REALIZADA', false],
      ['DESTINO', null, true],
    ]);
    expect(h.alteracoes[0]!.geometriaPlanejada).toBeNull();
    expect(h.estadoRetencao).toEqual({ checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DESCARTADO_RETENCAO', descartadoEm: '2026-11-30T00:00:00.000Z' });
    expect(h.evidencias[0]).toMatchObject({ id: 'checkpoint-10', origem: 'DISPENSA', coordenadas: null, ocorridoEm: '2026-11-28T08:00:00.000Z' });
    expect(h.evidencias[1]).toMatchObject({ tipo: 'LACUNA', lacunaMotivo: 'PWA_SUSPENSO', lacunaFimEm: '2026-11-28T08:25:00.000Z' });
    expect(h.segmentos).toHaveLength(1);
    expect(h.proximoCursor).toBe('eyJ2IjoxfQ');
  });

  it('fora de DISPONIVEL, descarta evidências, segmentos e cursor', () => {
    const h = normalizarHistorico({ ...RESPOSTA, estadoEvidencias: 'DESCARTADO' });
    expect([h.evidencias, h.segmentos, h.proximoCursor]).toEqual([[], [], null]);
  });

  it('resposta fora do contrato vira erro, sem desenhar dado errado', () => {
    expect(() => normalizarHistorico({ ...RESPOSTA, estadoEvidencias: 'OK' })).toThrow('Resposta inesperada');
    expect(() => normalizarHistorico({ ...RESPOSTA, evidencias: [{ ...RESPOSTA.evidencias[0], id: '' }] })).toThrow();
    expect(() => normalizarHistorico({ ...RESPOSTA, segmentos: [{ ...RESPOSTA.segmentos[0], provaDePresenca: true }] })).toThrow();
    expect(() => normalizarHistorico({ ...RESPOSTA, proximoCursor: 'com espaço' })).toThrow();
  });

  it('consulta a rota da operação com cursor e limite de 100, sem cache', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(RESPOSTA), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await historicoGeograficoApi.consultar({ operacao: 'SVO', id: 11 }, { cursor: 'abc' });
    const [url, opcoes] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/viagens\/svo\/11\/historico-geografico\?/);
    expect(String(url)).toContain('cursor=abc');
    expect(String(url)).toContain('limite=100');
    expect(opcoes.cache).toBe('no-store');
  });
});
