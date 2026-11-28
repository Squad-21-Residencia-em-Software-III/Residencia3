import { describe, expect, it } from 'vitest';
import type { EvidenciaGeografica, HistoricoGeografico } from '../services/api/historicoGeograficoApi';
import { camadasDoHistorico, juntarEvidencias, rotaDoHistorico, versoesDoRoteiro } from './historicoGeografico';

const ponto = (
  tipo: EvidenciaGeografica['tipo'],
  hora: string | null,
  coordenadas: EvidenciaGeografica['coordenadas'] = null,
  extra: Partial<EvidenciaGeografica> = {},
): EvidenciaGeografica => ({ tipo, marco: null, capturadoEm: hora, recebidoEm: null, coordenadas, precisaoMetros: null, ...extra });

const c = (latitude: number, longitude: number) => ({ latitude, longitude });

function historico(parcial: Partial<HistoricoGeografico> = {}): HistoricoGeografico {
  return {
    operacao: 'ADMINISTRATIVA',
    id: 7,
    roteiroOriginal: { versao: 1, metodo: 'OSRM', distanciaMetros: 12000, geometriaPlanejada: 'abc' },
    alteracoes: [{ versao: 2, metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: 15000, geometriaPlanejada: null }],
    versaoUtilizada: 1,
    estadoEvidencias: 'DISPONIVEL',
    evidencias: [],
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

  it('juntar páginas não repete evidência', () => {
    const a = ponto('PONTO_PERIODICO', '2026-11-28T08:00:00-03:00', c(1, 1));
    const b = ponto('PONTO_PERIODICO', '2026-11-28T08:01:00-03:00', c(1, 2));
    expect(juntarEvidencias([a], [a, b])).toEqual([a, b]);
  });
});
