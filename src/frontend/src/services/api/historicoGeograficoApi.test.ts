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
    expect(h.estadoRetencao).toEqual({
      checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DESCARTADO_RETENCAO', permiteEstimativaDeLacuna: false, descartadoEm: '2026-11-30T00:00:00.000Z',
    });
    expect(h.roteiroOriginal?.pontos[1]).toMatchObject({ paradaId: 4, ordemSvoId: null });
    expect(h.evidencias[0]).toMatchObject({ id: 'checkpoint-10', origem: 'DISPENSA', versaoRoteiro: 2, coordenadas: null, ocorridoEm: '2026-11-28T08:00:00.000Z' });
    expect(h.execucaoEtapas).toEqual([]);
    expect(h.evidencias[1]).toMatchObject({ tipo: 'LACUNA', lacunaMotivo: 'PWA_SUSPENSO', lacunaFimEm: '2026-11-28T08:25:00.000Z' });
    expect(h.segmentos).toHaveLength(1);
    expect(h.reconstrucaoRodoviaria).toEqual({ estado: 'DESATIVADO', trechos: [] });
    expect(h.proximoCursor).toBe('eyJ2IjoxfQ');
  });

  it('lê metadados do trecho rodoviário e rejeita confiança inválida', () => {
    const trecho = {
      id: 'reconstrucao-1', classificacao: 'RECONSTRUIDO', origemEstimativa: 'AMOSTRAS_DENSAS',
      metodo: 'OSRM_MATCH', inicioEm: '2026-11-28T08:00:00.000Z', fimEm: '2026-11-28T08:10:00.000Z',
      distanciaMetros: 2345, confianca: 0.92, geometria: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
    };
    const h = normalizarHistorico({
      ...RESPOSTA,
      reconstrucaoRodoviaria: { estado: 'DISPONIVEL', trechos: [trecho] },
    });
    expect(h.reconstrucaoRodoviaria).toEqual({ estado: 'DISPONIVEL', trechos: [trecho] });
    expect(() => normalizarHistorico({
      ...RESPOSTA,
      reconstrucaoRodoviaria: { estado: 'DISPONIVEL', trechos: [{ ...trecho, confianca: 1.1 }] },
    })).toThrow('Resposta inesperada');
    expect(() => normalizarHistorico({
      ...RESPOSTA,
      reconstrucaoRodoviaria: { estado: 'DISPONIVEL', trechos: [{ ...trecho, geometria: '?????' }] },
    })).toThrow('Resposta inesperada');
  });

  it('execução das etapas: versão só com vínculo comprovado; identificadores e estados validados', () => {
    const etapa = { tipo: 'PARADA', paradaId: 4, estadoOperacional: 'REALIZADA', realizadaEm: '2026-11-28T09:00:00.000Z', versaoExecucao: 1, vinculoExecucao: 'CHECKPOINT' };
    const h = normalizarHistorico({
      ...RESPOSTA,
      execucaoEtapas: [
        etapa,
        { ...etapa, paradaId: 5, versaoExecucao: 2, vinculoExecucao: 'INDETERMINADO' },
        { tipo: 'COLETA', ordemSvoId: 8, estadoOperacional: 'PENDENTE', realizadaEm: null, versaoExecucao: null, vinculoExecucao: 'NAO_APLICAVEL', estadoLocal: 'DESCARTADO_RETENCAO' },
      ],
    });
    expect(h.execucaoEtapas).toEqual([
      { tipo: 'PARADA', paradaId: 4, ordemSvoId: null, estadoOperacional: 'REALIZADA', realizadaEm: '2026-11-28T09:00:00.000Z', versaoExecucao: 1, vinculoExecucao: 'CHECKPOINT', localDescartado: false },
      // INDETERMINADO: a versão que veio não é tratada como comprovada
      { tipo: 'PARADA', paradaId: 5, ordemSvoId: null, estadoOperacional: 'REALIZADA', realizadaEm: '2026-11-28T09:00:00.000Z', versaoExecucao: null, vinculoExecucao: 'INDETERMINADO', localDescartado: false },
      { tipo: 'COLETA', paradaId: null, ordemSvoId: 8, estadoOperacional: 'PENDENTE', realizadaEm: null, versaoExecucao: null, vinculoExecucao: 'NAO_APLICAVEL', localDescartado: true },
    ]);
    expect(() => normalizarHistorico({ ...RESPOSTA, execucaoEtapas: [{ ...etapa, vinculoExecucao: 'TALVEZ' }] })).toThrow();
    expect(() => normalizarHistorico({ ...RESPOSTA, execucaoEtapas: [{ ...etapa, paradaId: 0 }] })).toThrow();
    expect(() => normalizarHistorico({ ...RESPOSTA, execucaoEtapas: [{ ...etapa, estadoOperacional: 'FEITA' }] })).toThrow();
  });

  it('exportação só baixa (quem chama decide salvar) e repassa o sinal de cancelamento', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('a;b', {
      status: 200, headers: { 'Content-Disposition': 'attachment; filename="historico-svo-11.csv"' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const controle = new AbortController();
    const arquivo = await historicoGeograficoApi.exportar({ operacao: 'SVO', id: 11 }, { signal: controle.signal });
    expect(arquivo.nome).toBe('historico-svo-11.csv');
    expect(await arquivo.blob.text()).toBe('a;b');
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/viagens\/svo\/11\/historico-geografico\/exportacao$/);
    expect(fetchMock.mock.calls[0]![1].signal).toBe(controle.signal);
  });

  it('exportação cancelada vira erro de cancelamento, sem arquivo', async () => {
    const controle = new AbortController();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => { controle.abort(); return Promise.reject(new DOMException('abort', 'AbortError')); }));
    await expect(historicoGeograficoApi.exportar({ operacao: 'ADMINISTRATIVA', id: 3 }, { signal: controle.signal }))
      .rejects.toMatchObject({ codigo: 'REQUISICAO_CANCELADA' });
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
