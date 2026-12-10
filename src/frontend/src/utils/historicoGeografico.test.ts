import { describe, expect, it } from 'vitest';
import type { EvidenciaGeografica, ExecucaoEtapa, HistoricoGeografico, PontoPlanejado, SegmentoHistorico } from '../services/api/historicoGeograficoApi';
import {
  camadasDoHistorico,
  juntarEvidencias,
  juntarReconstrucoesRodoviarias,
  juntarSegmentos,
  linhasDeExecucao,
  planejamentoExibido,
  pontosDoPlanejamento,
  registrosSemPosicao,
  retencaoMudou,
  rotaDoHistorico,
  versoesDoRoteiro,
} from './historicoGeografico';

let sequencia = 0;
const ponto = (
  tipo: EvidenciaGeografica['tipo'],
  hora: string | null,
  coordenadas: EvidenciaGeografica['coordenadas'] = null,
  extra: Partial<EvidenciaGeografica> = {},
): EvidenciaGeografica => ({
  id: `e-${(sequencia += 1)}`,
  tipo,
  marco: null,
  origem: tipo === 'CHECKPOINT' ? 'GPS' : null,
  versaoRoteiro: null,
  paradaId: null,
  ordemSvoId: null,
  baixaPrecisao: false,
  ocorridoEm: null,
  capturadoEm: hora,
  recebidoEm: null,
  lacunaInicioEm: null,
  lacunaFimEm: null,
  lacunaMotivo: null,
  coordenadas,
  precisaoMetros: null,
  ...extra,
});

const c = (latitude: number, longitude: number) => ({ latitude, longitude });
const h = (min: number) => `2026-11-28T08:${String(min).padStart(2, '0')}:00-03:00`;
const ligacao = (de: number, ate: number, origem: ReturnType<typeof c>, destino: ReturnType<typeof c>): SegmentoHistorico =>
  ({ classificacao: 'LIGACAO_VISUAL', inicioEm: h(de), fimEm: h(ate), origem, destino });

const pp = (parcial: Partial<PontoPlanejado> & Pick<PontoPlanejado, 'tipo' | 'endereco'>): PontoPlanejado => ({
  ordem: null, coordenadas: null, estado: null, realizadaEm: null, paradaId: null, ordemSvoId: null, localDescartado: false, ...parcial,
});

function historico(parcial: Partial<HistoricoGeografico> = {}): HistoricoGeografico {
  return {
    deslocamentoId: null,
    roteiroOriginal: { versao: 1, metodo: 'OSRM', distanciaMetros: 12000, geometriaPlanejada: 'abc', retornarOrigem: false, pontos: [] },
    alteracoes: [{ versao: 2, metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: 15000, geometriaPlanejada: null, retornarOrigem: false, pontos: [] }],
    versaoUtilizada: 1,
    execucaoEtapas: [],
    estadoEvidencias: 'DISPONIVEL',
    estadoRetencao: null,
    evidencias: [],
    segmentos: [],
    reconstrucaoRodoviaria: { estado: 'DESATIVADO', trechos: [] },
    proximoCursor: null,
    ...parcial,
  };
}

describe('versões e rota do histórico', () => {
  it('lista original e alterações, marcando a usada na execução', () => {
    expect(versoesDoRoteiro(historico())).toEqual([
      { versao: 1, rotulo: 'Original', metodo: 'OSRM', distanciaMetros: 12000, utilizada: true },
      { versao: 2, rotulo: 'Alteração 1', metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: 15000, utilizada: false },
    ]);
  });

  it('a rota é a da versão usada; sem ela, a última aparece como planejamento disponível, não como executada', () => {
    expect(rotaDoHistorico(historico())).toMatchObject({ geometria: 'abc', formatoGeometria: 'polyline5', aproximada: false });
    expect(planejamentoExibido(historico())?.executada).toBe(true);
    expect(rotaDoHistorico(historico({ versaoUtilizada: null }))).toMatchObject({ metodo: 'HAVERSINE_APROXIMADO', aproximada: true });
    expect(planejamentoExibido(historico({ versaoUtilizada: null }))).toMatchObject({ executada: false, revisao: { versao: 2 } });
    // Versão informada mas ausente da lista: também não é tratada como executada
    expect(planejamentoExibido(historico({ versaoUtilizada: 7 }))?.executada).toBe(false);
    expect(rotaDoHistorico(historico({ roteiroOriginal: null, alteracoes: [] }))).toBeNull();
  });
});

describe('camadas do histórico', () => {
  it('sem segmento autorizado, nada é ligado: nem pontos periódicos, nem checkpoints entre si', () => {
    const camadas = camadasDoHistorico([
      ponto('CHECKPOINT', h(0), c(-10.9, -37.0), { marco: 'SAIDA', precisaoMetros: 12 }),
      ponto('PONTO_PERIODICO', h(5), c(-10.91, -37.01), { precisaoMetros: 20 }),
      ponto('PONTO_PERIODICO', h(40), c(-10.95, -37.05)),
      ponto('CHECKPOINT', h(50), c(-10.96, -37.06), { marco: 'FINAL', precisaoMetros: 200 }),
    ]);
    expect(camadas.trechos).toEqual([]);
    // Os pontos reais continuam no mapa como marcadores, com horário e precisão
    expect(camadas.checkpoints).toEqual([
      expect.objectContaining({ rotulo: 'Saída', simbolo: 'S', tipo: 'SAIDA', precisaoMetros: 12, categoria: 'CHECKPOINT' }),
      expect.objectContaining({ rotulo: 'Ponto periódico', simbolo: '•', tipo: 'PONTO_PERIODICO', horario: h(5), precisaoMetros: 20, categoria: 'PONTO_PERIODICO' }),
      expect.objectContaining({ rotulo: 'Ponto periódico', tipo: 'PONTO_PERIODICO', horario: h(40) }),
      expect.objectContaining({ rotulo: 'Finalização do deslocamento (baixa precisão)', simbolo: 'F', tipo: 'FINAL', precisaoMetros: 200, baixaPrecisao: true }),
    ]);
    expect(camadas.trechos).toEqual([]);
  });

  it('dois pontos separados por intervalo excedido (lacuna só no segmento) não ganham linha', () => {
    const a = c(1, 1);
    const b = c(1, 2);
    const camadas = camadasDoHistorico(
      [ponto('PONTO_PERIODICO', h(0), a), ponto('PONTO_PERIODICO', h(30), b)],
      [{ classificacao: 'LACUNA', motivo: 'INTERVALO_EXCEDIDO', inicioEm: h(0), fimEm: h(30) }],
    );
    expect(camadas.trechos).toEqual([]);
    expect(camadas.lacunas).toEqual([{ id: 'lacuna-1', inicioEm: h(0), fimEm: h(30), motivo: 'intervalo longo entre registros', origem: 'INFERIDA' }]);
    expect(camadas.checkpoints).toHaveLength(2);
  });

  it('ignora ligações visuais históricas e não fabrica linhas a partir de coordenadas', () => {
    const [a, b, d, e, f] = [c(1, 1), c(1, 2), c(1, 3), c(1, 4), c(1, 5)];
    const camadas = camadasDoHistorico(
      [ponto('PONTO_PERIODICO', h(0), a), ponto('PONTO_PERIODICO', h(1), b), ponto('PONTO_PERIODICO', h(2), d),
        ponto('PONTO_PERIODICO', h(20), e), ponto('PONTO_PERIODICO', h(21), f)],
      [
        ligacao(0, 1, a, b),
        ligacao(1, 2, b, d),
        { classificacao: 'LACUNA', motivo: 'CONTINUIDADE_INDETERMINADA', inicioEm: h(2), fimEm: h(20) },
        ligacao(20, 21, e, f),
      ],
    );
    expect(camadas.trechos).toEqual([]);
    // Cada amostra segue acessível como marcador próprio, sem linha geométrica local.
    expect(camadas.checkpoints).toHaveLength(5);
    expect(camadas.lacunas).toEqual([{ id: 'lacuna-1', inicioEm: h(2), fimEm: h(20), motivo: 'continuidade não confirmada', origem: 'INFERIDA' }]);
  });

  it('ignora segmento estimado legado; lacuna repetida (evidência e segmento) entra uma vez', () => {
    const camadas = camadasDoHistorico(
      [ponto('LACUNA', null, null, { lacunaInicioEm: h(1), lacunaFimEm: h(9), lacunaMotivo: 'SINAL_PERDIDO' })],
      [
        { classificacao: 'LACUNA', motivo: 'SINAL_PERDIDO', inicioEm: h(1), fimEm: h(9) },
        { classificacao: 'ESTIMADO', inicioEm: h(1), fimEm: h(9), origem: c(1, 2), destino: c(1, 3) },
      ],
    );
    expect(camadas.trechos).toEqual([]);
    expect(camadas.lacunas).toEqual([{ id: 'lacuna-1', inicioEm: h(1), fimEm: h(9), motivo: 'sinal perdido', origem: 'REGISTRADA' }]);
  });

  it('lacuna sem início ou fim do servidor não tem horário inventado pelos vizinhos', () => {
    const camadas = camadasDoHistorico([
      ponto('CHECKPOINT', h(0), c(-10.9, -37.0), { marco: 'SAIDA' }),
      ponto('LACUNA', h(10)),
      ponto('PONTO_PERIODICO', h(20), null),
    ]);
    expect(camadas.lacunas).toEqual([{ id: 'lacuna-1', inicioEm: '', fimEm: '', motivo: null, origem: 'REGISTRADA' }]);
    expect(camadas.trechos).toEqual([]);
    expect(camadas.checkpoints).toHaveLength(1);
  });

  it('marco sem GPS não vira ponto no mapa e aparece como registro sem localização; baixa precisão é marcada', () => {
    const evidencias = [
      ponto('CHECKPOINT', h(0), null, { marco: 'SAIDA', origem: 'DISPENSA', ocorridoEm: '2026-11-28T07:58:00-03:00' }),
      ponto('CHECKPOINT', '2026-11-28T09:00:00-03:00', c(1, 1), { marco: 'FINAL', baixaPrecisao: true, precisaoMetros: 300 }),
    ];
    const camadas = camadasDoHistorico(evidencias);
    expect(camadas.checkpoints).toEqual([expect.objectContaining({ rotulo: 'Finalização do deslocamento (baixa precisão)', tipo: 'FINAL', baixaPrecisao: true })]);
    expect(registrosSemPosicao(evidencias)).toEqual([
      { id: evidencias[0]!.id, rotulo: 'Saída por dispensa de GPS', horario: '2026-11-28T07:58:00-03:00' },
    ]);
  });

  it('mantém lacunas e checkpoints sem gerar uma reconstrução geométrica local', () => {
    const a = c(-10.9, -37.0);
    const b = c(-10.91, -37.01);
    const evidencias = [
      ponto('CHECKPOINT', h(0), a, { marco: 'SAIDA' }),
      ponto('LACUNA', null, null, { lacunaInicioEm: h(1), lacunaFimEm: h(3), lacunaMotivo: 'SINAL_PERDIDO' }),
      ponto('PONTO_PERIODICO', h(4), b),
    ];

    const camadas = camadasDoHistorico(evidencias);
    expect(camadas.trechos).toEqual([]);
    expect(camadas.checkpoints).toHaveLength(2);
    expect(camadas.lacunas).toEqual([
      { id: 'lacuna-1', inicioEm: h(1), fimEm: h(3), motivo: 'sinal perdido', origem: 'REGISTRADA' },
    ]);
  });

  it('decodifica apenas geometrias rodoviárias recebidas do servidor', () => {
    const geometria = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
    const camadas = camadasDoHistorico([], [], {
      estado: 'DISPONIVEL',
      trechos: [{
        id: 'rota-sintetica', classificacao: 'RECONSTRUIDO', origemEstimativa: 'AMOSTRAS_DENSAS',
        metodo: 'OSRM_MATCH', inicioEm: h(0), fimEm: h(2), distanciaMetros: 12000,
        confianca: 0.93, geometria,
      }],
    });
    expect(camadas.trechos).toEqual([expect.objectContaining({
      id: 'rota-sintetica', tipo: 'RECONSTRUIDO', metodo: 'OSRM_MATCH', confianca: 0.93,
      pontos: [c(38.5, -120.2), c(40.7, -120.95), c(43.252, -126.453)],
    })]);
    expect(camadas.estadoReconstrucao).toBe('DISPONIVEL');
  });

  it('rebaixa estado quando a geometria recebida não pode ser decodificada', () => {
    const camadas = camadasDoHistorico([], [], {
      estado: 'DISPONIVEL', trechos: [{
        id: 'rota-invalida', classificacao: 'ESTIMADO', origemEstimativa: 'EVIDENCIAS_ESPARSAS',
        metodo: 'OSRM_ROUTE', inicioEm: h(0), fimEm: h(1), distanciaMetros: 1000, confianca: null,
        geometria: 'inválida',
      }],
    });
    expect(camadas.trechos).toEqual([]);
    expect(camadas.estadoReconstrucao).toBe('SEM_CORRESPONDENCIA');
  });
});

describe('juntar páginas', () => {
  it('evidência não se repete pelo id, nem entre páginas nem dentro da mesma página', () => {
    const a = ponto('PONTO_PERIODICO', h(0), c(1, 1));
    const b = ponto('PONTO_PERIODICO', h(1), c(1, 2));
    expect(juntarEvidencias([a], [{ ...a }, b, { ...b }])).toEqual([a, b]);
  });

  it('segmento só se repete quando o conteúdo é o mesmo', () => {
    const s1 = ligacao(0, 1, c(1, 1), c(1, 2));
    const s2 = ligacao(0, 1, c(1, 1), c(1, 3));
    expect(juntarSegmentos([s1], [{ ...s1 }, s2, { ...s2 }])).toEqual([s1, s2]);
  });

  it('retenção diferente entre páginas é detectada (cada classe, estimativa e data do descarte)', () => {
    const base = historico({ estadoRetencao: { checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DISPONIVEL', permiteEstimativaDeLacuna: true, descartadoEm: null } });
    expect(retencaoMudou(base, base)).toBe(false);
    const com = (r: Partial<NonNullable<HistoricoGeografico['estadoRetencao']>>) =>
      historico({ estadoRetencao: { ...base.estadoRetencao!, ...r } });
    expect(retencaoMudou(base, com({ pontosIntermediarios: 'DESCARTADO_RETENCAO' }))).toBe(true);
    expect(retencaoMudou(base, com({ checkpoints: 'DESCARTADO_RETENCAO' }))).toBe(true);
    expect(retencaoMudou(base, com({ permiteEstimativaDeLacuna: false }))).toBe(true);
    expect(retencaoMudou(base, com({ descartadoEm: '2026-12-01T00:00:00Z' }))).toBe(true);
    expect(retencaoMudou(base, historico({ estadoEvidencias: 'DESCARTADO' }))).toBe(true);
  });

  it('mantém continuidade indeterminada ao juntar página sem trecho rodoviário', () => {
    expect(juntarReconstrucoesRodoviarias(
      { estado: 'CONTINUIDADE_INDETERMINADA', trechos: [] },
      { estado: 'SEM_EVIDENCIAS', trechos: [] },
    )).toEqual({ estado: 'CONTINUIDADE_INDETERMINADA', trechos: [] });
  });
});

describe('pontos do planejamento e execução das etapas', () => {
  const original = {
    versao: 1, metodo: 'INDISPONIVEL' as const, distanciaMetros: null, geometriaPlanejada: null, retornarOrigem: false,
    pontos: [
      pp({ tipo: 'ORIGEM', endereco: 'Sede', coordenadas: c(1, 1) }),
      pp({ tipo: 'PARADA', ordem: 1, endereco: 'Parada A', coordenadas: c(1, 2), estado: 'REALIZADA', paradaId: 31 }),
      pp({ tipo: 'PARADA', ordem: 2, endereco: 'Parada B', coordenadas: c(1, 3), estado: 'NAO_REALIZADA', paradaId: 32, localDescartado: true }),
      pp({ tipo: 'DESTINO', endereco: 'HUSE' }),
    ],
  };

  it('usa os pontos da versão utilizada, numera as intermediárias e mostra o estado', () => {
    const pontos = pontosDoPlanejamento(historico({ roteiroOriginal: original, alteracoes: [] }));
    expect(pontos.map((p) => [p.tipo, p.ordem, p.rotulo, p.endereco])).toEqual([
      ['ORIGEM', undefined, 'Origem', 'Sede'],
      ['PARADA', 1, 'Parada 1 (realizada)', 'Parada A'],
      ['PARADA', 2, 'Parada 2 (não realizada)', 'Local removido pela retenção'],
      ['DESTINO', undefined, 'Destino', 'HUSE'],
    ]);
    expect(pontos[2]!.coordenadas).toBeNull();
  });

  it('sem a versão usada, o planejamento aparece sem estado de execução', () => {
    const pontos = pontosDoPlanejamento(historico({ roteiroOriginal: original, alteracoes: [], versaoUtilizada: null }));
    expect(pontos.map((p) => p.rotulo)).toEqual(['Origem', 'Parada 1', 'Parada 2', 'Destino']);
  });

  it('etapa feita na v1 e roteiro revisado na v2: o endereço é o da v1, não o atual', () => {
    const v2 = { ...original, versao: 2, pontos: [pp({ tipo: 'PARADA', ordem: 1, endereco: 'Endereço novo', paradaId: 31 })] };
    const linhas = linhasDeExecucao(historico({
      roteiroOriginal: original,
      alteracoes: [v2],
      versaoUtilizada: 2,
      execucaoEtapas: [
        { tipo: 'PARADA', paradaId: 31, ordemSvoId: null, estadoOperacional: 'REALIZADA', realizadaEm: h(10), versaoExecucao: 1, vinculoExecucao: 'CHECKPOINT', localDescartado: false },
        { tipo: 'PARADA', paradaId: 32, ordemSvoId: null, estadoOperacional: 'NAO_REALIZADA', realizadaEm: null, versaoExecucao: null, vinculoExecucao: 'INDETERMINADO', localDescartado: false },
        { tipo: 'PARADA', paradaId: 33, ordemSvoId: null, estadoOperacional: 'PENDENTE', realizadaEm: null, versaoExecucao: null, vinculoExecucao: 'NAO_APLICAVEL', localDescartado: false },
      ],
    }));
    expect(linhas.map(({ titulo, estado, versao }) => [titulo, estado, versao])).toEqual([
      ['Parada 1: Parada A', 'realizada', 'executada na versão 1'],
      // Sem versão comprovada, nenhum endereço é projetado sobre a etapa
      ['Parada 2', 'não realizada', 'versão da execução não identificada'],
      ['Parada 3', 'pendente', 'sem execução'],
    ]);
  });

  it('parada removida numa revisão não ganha número; pendente que ficou no roteiro continua numerada', () => {
    const base = { metodo: 'INDISPONIVEL' as const, distanciaMetros: null, geometriaPlanejada: null, retornarOrigem: false };
    const etapa = (paradaId: number, estadoOperacional: ExecucaoEtapa['estadoOperacional'], vinculoExecucao: ExecucaoEtapa['vinculoExecucao'], versaoExecucao: number | null) =>
      ({ tipo: 'PARADA' as const, paradaId, ordemSvoId: null, estadoOperacional, realizadaEm: estadoOperacional === 'REALIZADA' ? h(10) : null, versaoExecucao, vinculoExecucao, localDescartado: false });
    const linhas = linhasDeExecucao(historico({
      roteiroOriginal: { ...base, versao: 1, pontos: [pp({ tipo: 'PARADA', ordem: 1, endereco: 'LACEN', paradaId: 1 }), pp({ tipo: 'PARADA', ordem: 2, endereco: 'HEMOSE antigo', paradaId: 2 })] },
      alteracoes: [{ ...base, versao: 2, pontos: [
        pp({ tipo: 'PARADA', ordem: 1, endereco: 'LACEN', paradaId: 1 }),
        pp({ tipo: 'PARADA', ordem: 2, endereco: 'HEMOSE', paradaId: 3 }),
        pp({ tipo: 'PARADA', ordem: 3, endereco: 'HUSE', paradaId: 4 }),
      ] }],
      versaoUtilizada: 2,
      // Ordem do servidor: a removida vem por último
      execucaoEtapas: [etapa(1, 'REALIZADA', 'CHECKPOINT', 2), etapa(3, 'REALIZADA', 'CHECKPOINT', 2), etapa(4, 'PENDENTE', 'NAO_APLICAVEL', null), etapa(2, 'PENDENTE', 'NAO_APLICAVEL', null)],
    }));
    expect(linhas.map(({ titulo, estado, versao }) => [titulo, estado, versao])).toEqual([
      ['Parada 1: LACEN', 'realizada', 'executada na versão 2'],
      ['Parada 2: HEMOSE', 'realizada', 'executada na versão 2'],
      ['Parada 3', 'pendente', 'sem execução'],
      ['Parada removida do roteiro: HEMOSE antigo', 'não executada', 'removida na versão 2'],
    ]);
    expect(new Set(linhas.map((l) => l.chave)).size).toBe(4);
  });

  it('SVO: coletas e entregas numeradas por tipo, pela ordem; local removido pela retenção', () => {
    const linhas = linhasDeExecucao(historico({
      roteiroOriginal: { ...original, pontos: [pp({ tipo: 'COLETA', endereco: 'Residência', ordemSvoId: 5 })] },
      alteracoes: [],
      execucaoEtapas: [
        { tipo: 'COLETA', paradaId: null, ordemSvoId: 5, estadoOperacional: 'REALIZADA', realizadaEm: h(5), versaoExecucao: 1, vinculoExecucao: 'SNAPSHOT', localDescartado: false },
        { tipo: 'ENTREGA', paradaId: null, ordemSvoId: 5, estadoOperacional: 'REALIZADA', realizadaEm: h(30), versaoExecucao: 1, vinculoExecucao: 'SNAPSHOT', localDescartado: true },
      ],
    }));
    expect(linhas.map((l) => l.titulo)).toEqual(['Coleta 1: Residência', 'Entrega 1: local removido pela retenção']);
  });
});
