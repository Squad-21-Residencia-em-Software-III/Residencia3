import { describe, expect, it } from 'vitest';
import type { EvidenciaGeografica, HistoricoGeografico } from '../services/api/historicoGeograficoApi';
import {
  camadasDoHistorico,
  juntarEvidencias,
  pontosDoPlanejamento,
  registrosSemPosicao,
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

function historico(parcial: Partial<HistoricoGeografico> = {}): HistoricoGeografico {
  return {
    deslocamentoId: null,
    roteiroOriginal: { versao: 1, metodo: 'OSRM', distanciaMetros: 12000, geometriaPlanejada: 'abc', retornarOrigem: false, pontos: [] },
    alteracoes: [{ versao: 2, metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: 15000, geometriaPlanejada: null, retornarOrigem: false, pontos: [] }],
    versaoUtilizada: 1,
    estadoEvidencias: 'DISPONIVEL',
    estadoRetencao: null,
    evidencias: [],
    segmentos: [],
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

  it('a rota é a da versão usada; sem ela, a última; aproximada quando não é OSRM', () => {
    expect(rotaDoHistorico(historico())).toMatchObject({ geometria: 'abc', formatoGeometria: 'polyline5', aproximada: false });
    expect(rotaDoHistorico(historico({ versaoUtilizada: null }))).toMatchObject({
      geometria: null,
      formatoGeometria: null,
      metodo: 'HAVERSINE_APROXIMADO',
      aproximada: true,
    });
    expect(rotaDoHistorico(historico({ roteiroOriginal: null, alteracoes: [] }))).toBeNull();
  });
});

describe('camadas do histórico', () => {
  it('checkpoints com o marco, trecho observado só com pontos reais e lacuna que interrompe', () => {
    const camadas = camadasDoHistorico([
      ponto('CHECKPOINT', '2026-11-28T08:00:00-03:00', c(-10.9, -37.0), { marco: 'SAIDA', precisaoMetros: 12 }),
      ponto('PONTO_PERIODICO', '2026-11-28T08:05:00-03:00', c(-10.91, -37.01)),
      ponto('LACUNA', null),
      ponto('PONTO_PERIODICO', '2026-11-28T08:20:00-03:00', c(-10.95, -37.05)),
      ponto('CHECKPOINT', '2026-11-28T08:30:00-03:00', c(-10.96, -37.06), { marco: 'FINAL', precisaoMetros: 200 }),
    ]);
    expect(camadas.checkpoints).toEqual([
      expect.objectContaining({ rotulo: 'Saída', tipo: 'SAIDA', precisaoMetros: 12 }),
      expect.objectContaining({ rotulo: 'Finalização', tipo: 'CHEGADA', precisaoMetros: 200 }),
    ]);
    // Dois trechos separados pela lacuna, nunca ligados por cima dela
    expect(camadas.trechos).toEqual([
      { id: 'trecho-1', tipo: 'OBSERVADO', pontos: [c(-10.9, -37.0), c(-10.91, -37.01)] },
      { id: 'trecho-2', tipo: 'OBSERVADO', pontos: [c(-10.95, -37.05), c(-10.96, -37.06)] },
    ]);
    expect(camadas.lacunas).toEqual([
      { id: 'lacuna-1', inicioEm: '2026-11-28T08:05:00-03:00', fimEm: '2026-11-28T08:20:00-03:00', motivo: null },
    ]);
    expect(camadas.trechos?.every((t) => t.tipo === 'OBSERVADO')).toBe(true);
  });

  it('ponto isolado não vira trecho, e evidência sem coordenada não inventa posição', () => {
    const camadas = camadasDoHistorico([
      ponto('CHECKPOINT', '2026-11-28T08:00:00-03:00', c(-10.9, -37.0), { marco: 'SAIDA' }),
      ponto('LACUNA', '2026-11-28T08:10:00-03:00'),
      ponto('PONTO_PERIODICO', '2026-11-28T08:20:00-03:00', null),
    ]);
    expect(camadas.trechos).toEqual([]);
    expect(camadas.checkpoints).toHaveLength(1);
    expect(camadas.lacunas?.[0]).toMatchObject({ inicioEm: '2026-11-28T08:00:00-03:00', fimEm: '2026-11-28T08:20:00-03:00' });
  });

  it('juntar páginas não repete evidência (mesmo id)', () => {
    const a = ponto('PONTO_PERIODICO', '2026-11-28T08:00:00-03:00', c(1, 1));
    const b = ponto('PONTO_PERIODICO', '2026-11-28T08:01:00-03:00', c(1, 2));
    expect(juntarEvidencias([a], [{ ...a }, b])).toEqual([a, b]);
  });

  it('lacuna usa início, fim e motivo do servidor; segmentos do servidor entram sem repetir', () => {
    const camadas = camadasDoHistorico(
      [
        ponto('PONTO_PERIODICO', '2026-11-28T08:00:00-03:00', c(1, 1)),
        ponto('LACUNA', null, null, { lacunaInicioEm: '2026-11-28T08:01:00-03:00', lacunaFimEm: '2026-11-28T08:09:00-03:00', lacunaMotivo: 'SINAL_PERDIDO' }),
        ponto('PONTO_PERIODICO', '2026-11-28T08:10:00-03:00', c(1, 2)),
      ],
      [
        { classificacao: 'LACUNA', motivo: 'SINAL_PERDIDO', inicioEm: '2026-11-28T08:01:00-03:00', fimEm: '2026-11-28T08:09:00-03:00' },
        { classificacao: 'LACUNA', motivo: 'INTERVALO_EXCEDIDO', inicioEm: '2026-11-28T08:20:00-03:00', fimEm: '2026-11-28T08:40:00-03:00' },
        { classificacao: 'ESTIMADO', inicioEm: '2026-11-28T08:20:00-03:00', fimEm: '2026-11-28T08:40:00-03:00', origem: c(1, 2), destino: c(1, 3) },
        { classificacao: 'LIGACAO_VISUAL', inicioEm: '2026-11-28T08:00:00-03:00', fimEm: '2026-11-28T08:10:00-03:00', origem: c(1, 1), destino: c(1, 2) },
      ],
    );
    expect(camadas.lacunas).toEqual([
      { id: 'lacuna-1', inicioEm: '2026-11-28T08:01:00-03:00', fimEm: '2026-11-28T08:09:00-03:00', motivo: 'sinal perdido' },
      { id: 'lacuna-2', inicioEm: '2026-11-28T08:20:00-03:00', fimEm: '2026-11-28T08:40:00-03:00', motivo: 'intervalo longo entre registros' },
    ]);
    // O estimado aparece como estimado; a ligação visual não vira trecho percorrido
    expect(camadas.trechos?.filter((t) => t.tipo === 'ESTIMADO')).toEqual([
      { id: 'estimado-1', tipo: 'ESTIMADO', pontos: [c(1, 2), c(1, 3)] },
    ]);
    expect(camadas.trechos?.filter((t) => t.tipo === 'OBSERVADO')).toHaveLength(0);
  });

  it('marco sem GPS não vira ponto no mapa e aparece como registro sem localização; baixa precisão é marcada', () => {
    const evidencias = [
      ponto('CHECKPOINT', '2026-11-28T08:00:00-03:00', null, { marco: 'SAIDA', origem: 'DISPENSA', ocorridoEm: '2026-11-28T07:58:00-03:00' }),
      ponto('CHECKPOINT', '2026-11-28T09:00:00-03:00', c(1, 1), { marco: 'FINAL', baixaPrecisao: true, precisaoMetros: 300 }),
    ];
    const camadas = camadasDoHistorico(evidencias);
    expect(camadas.checkpoints).toEqual([expect.objectContaining({ rotulo: 'Finalização (baixa precisão)' })]);
    expect(registrosSemPosicao(evidencias)).toEqual([
      { id: evidencias[0]!.id, rotulo: 'Saída por dispensa de GPS', horario: '2026-11-28T07:58:00-03:00' },
    ]);
  });
});

describe('pontos do planejamento', () => {
  it('usa os pontos da versão utilizada, numera as intermediárias e mostra o estado', () => {
    const pontos = pontosDoPlanejamento(historico({
      roteiroOriginal: {
        versao: 1, metodo: 'INDISPONIVEL', distanciaMetros: null, geometriaPlanejada: null, retornarOrigem: false,
        pontos: [
          { tipo: 'ORIGEM', ordem: null, endereco: 'Sede', coordenadas: c(1, 1), estado: null, realizadaEm: null, localDescartado: false },
          { tipo: 'PARADA', ordem: 1, endereco: 'Parada A', coordenadas: c(1, 2), estado: 'REALIZADA', realizadaEm: null, localDescartado: false },
          { tipo: 'PARADA', ordem: 2, endereco: 'Parada B', coordenadas: c(1, 3), estado: 'NAO_REALIZADA', realizadaEm: null, localDescartado: true },
          { tipo: 'DESTINO', ordem: null, endereco: 'HUSE', coordenadas: null, estado: null, realizadaEm: null, localDescartado: false },
        ],
      },
      alteracoes: [],
    }));
    expect(pontos.map((p) => [p.tipo, p.ordem, p.rotulo, p.endereco])).toEqual([
      ['ORIGEM', undefined, 'Origem', 'Sede'],
      ['PARADA', 1, 'Parada 1 (realizada)', 'Parada A'],
      ['PARADA', 2, 'Parada 2 (não realizada)', 'Local removido pela retenção'],
      ['DESTINO', undefined, 'Destino', 'HUSE'],
    ]);
    expect(pontos[2]!.coordenadas).toBeNull();
  });
});
