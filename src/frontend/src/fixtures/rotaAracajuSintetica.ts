import type { HistoricoGeograficoMapa, PontoRotaMapa, RotaPlanejadaMapa } from '../types/mapa';
import { decodificarPolyline5 } from '../utils/geometriaRota';

// Geometrias roteadas em vias do OSM para coordenadas inteiramente sintéticas de Aracaju.
// Não são trilhas GPS, nem reutilizam dados de viagens. A fonte é indicada na prévia local.
const POLYLINE_PLANEJADA_BASE64 = 'YGN5YUF4eWdhRlBcVlJERHBAYEBEP0ZDQEFAQz9BQUdXZ0BTT2VBZUFjQXdBY0BvQGlCX0NvQHFAY0dvSHFAeUBFSVldb0pnTFFTRUVPU1lbQ0VdYUB5QGNBaUJ7Ql9Db0NzQmNDX0BfQGFAXU1HfUF7QH1BYUFPSUVDX0BRV0tdS1tJU0VTQ3FAaEFDRj9KP04/WkNuQEFSRWJAP05FekBBZkBDbEA/XE5oQURYSnZARmJAakBgRUx4QUFQR1hLUlNSY0BYWVJRUltoQGFAfkBBQF9AaEFfRGBCbUFyQGVCYkFjRj9fQkNjQz91QD9NP00/aUNDcUFBZ0BDRT9tQldTY0NhQHtFP1FAU0JJSl9AYkBnQkBJRldkQGFDSGtARFtCT2hAfURCT05nQUp1QE5HTElKSUZJSFNCUUBNP0tBTUdbQU0/SURTQlFWY0FUfUBCSUZJRk9EUVp3QUhhQERLQkVERUZBRj9UP0o/UEFgQVRQRFRGdkNuQmhAXnpAZkBgQHFATFNPSWVBaUBRSVFLeUFjQGtCY0BNQ19EdUBXR2FFY0FpRGdBRUFfQmlAX0JpQGFBX0BxQGFAd0BvQGVCd0FhQXdAbEFxQntDfUFzQGZBQUJBQj9CP0REZkBKSGhCfEFzQG5BS0xPTktDSUFLP1E/fUJCcUE/T0BZPz9OUT9xQD95Q0FTP19CQEM/YUJAP2dGQH1CQWlBP11NVUFLb0BhRUNVQ09pQHtESHlAT0lPRX1CY0I/R0FFR0dHQUU/RUJNQWVDR1dBQ3NCQWVCP00/UUF5RT9NQFNWfUZzRUFPP0s/cUFAbURAaUZCcUE/b0M/QGZDP2BAbkJC';
const POLYLINE_RECONSTRUIDA_BASE64 = 'YGN5YUF4eWdhRlBcVlJERHBAYEBEP0ZDQEFAQz9BQUdXZ0BTT2VBZUFjQXdBY0BvQGlCX0NvQHFAY0dvSHFAeUBFSVldb0pnTFFTRUVPU1lbQ0VdYUB5QGNBaUJ7Ql9Db0NzQmNDX0BfQGFAXU1HfUF7QH1BYUFPSUVDX0BRV0tdS1tJU0VTQ3FAaEFDRj9KP04/WkNuQEFSRWJAP05FekBBZkBDbEA/XEM/';
const POLYLINE_ESTIMADA_BASE64 = 'bmR3YUFoZ2ZhRndAVV9BWX1EdUFKYUBAQ0VBb0BZZUBVT01WZ0BART9BP0VDQ0dHbUJpQWtCa0FgQHFATFNPSWVBaUBRSVFLeUFjQGtCY0BNQ19EdUBXR2FFY0FpRGdBRUFfQmlAX0JpQEZLSFN0QGNCRk9iQGFBSFNIT0RJXnVARk1yQGtCaEBzQUhVQkdCR0JFS0drQ2FCeUNnQm9DY0JpQmVBS0dDQ0FDQ0U/RUZzQkRzQT9HTnNEQHVAQFtCe0BIcUNCeUBMbUNHP08/RT91REFBaUNlQT99QD9nQUBtQUJjQT91Qz9ZP1M/Rz9hRENbP31FRF9GQXNFQU8/Sz9xQUBtREBpRkJxQT9vQz9AZkM/YEBuQkI=';

function decodificarGeometria(base64: string, rotulo: string) {
  const resultado = decodificarPolyline5(globalThis.atob(base64));
  if (resultado.invalida || resultado.pontos.length < 2) {
    throw new Error(`Geometria rodoviária inválida na fixture sintética: ${rotulo}`);
  }
  return resultado.pontos;
}

const pontosPlanejada = decodificarGeometria(POLYLINE_PLANEJADA_BASE64, 'planejada');
const pontosReconstruida = decodificarGeometria(POLYLINE_RECONSTRUIDA_BASE64, 'reconstruída');
const pontosEstimada = decodificarGeometria(POLYLINE_ESTIMADA_BASE64, 'estimada');
const pontoPeriodico = pontosEstimada[Math.floor(pontosEstimada.length / 2)]!;

export const pontosRotaAracajuSintetica: PontoRotaMapa[] = [
  {
    id: 'origem-sintetica',
    tipo: 'ORIGEM',
    rotulo: 'Origem sintética',
    endereco: 'Waypoint sintético · Aracaju/SE',
    coordenadas: { latitude: -10.947211, longitude: -37.073093 },
  },
  {
    id: 'parada-sintetica-1',
    tipo: 'PARADA',
    ordem: 1,
    rotulo: 'Parada sintética 1',
    endereco: 'Waypoint rodoviário sintético · Aracaju/SE',
    coordenadas: { latitude: -10.930928, longitude: -37.064983 },
  },
  {
    id: 'parada-sintetica-2',
    tipo: 'PARADA',
    ordem: 2,
    rotulo: 'Parada sintética 2',
    endereco: 'Waypoint rodoviário sintético · Aracaju/SE',
    coordenadas: { latitude: -10.925003, longitude: -37.059677 },
  },
  {
    id: 'destino-sintetico',
    tipo: 'DESTINO',
    rotulo: 'Destino sintético',
    endereco: 'Waypoint sintético · Aracaju/SE',
    coordenadas: { latitude: -10.9167, longitude: -37.0512 },
  },
];

export const rotaPlanejadaAracajuSintetica: RotaPlanejadaMapa = {
  geometria: globalThis.atob(POLYLINE_PLANEJADA_BASE64),
  formatoGeometria: 'polyline5',
  distanciaMetros: 8051,
  metodo: 'OSRM',
  aproximada: false,
};

export const historicoAracajuSintetico: HistoricoGeograficoMapa = {
  estadoReconstrucao: 'DISPONIVEL',
  checkpoints: [
    {
      id: 'saida-sintetica',
      rotulo: 'Saída sintética',
      simbolo: 'S',
      tipo: 'SAIDA',
      categoria: 'CHECKPOINT',
      horario: '2026-12-10T08:05:00-03:00',
      coordenadas: { latitude: -10.947211, longitude: -37.073093 },
      precisaoMetros: 18,
    },
    {
      id: 'checkpoint-antes-lacuna-sintetico',
      rotulo: 'Checkpoint antes da lacuna',
      simbolo: 'G',
      tipo: 'INTERMEDIARIO',
      categoria: 'CHECKPOINT',
      horario: '2026-12-10T08:08:00-03:00',
      coordenadas: { latitude: -10.937198, longitude: -37.065005 },
      precisaoMetros: 24,
    },
    {
      id: 'periodico-sintetico',
      rotulo: 'Ponto periódico sintético',
      simbolo: '•',
      tipo: 'PONTO_PERIODICO',
      categoria: 'PONTO_PERIODICO',
      horario: '2026-12-10T08:16:00-03:00',
      coordenadas: pontoPeriodico,
      precisaoMetros: 210,
      baixaPrecisao: true,
    },
    {
      id: 'chegada-sintetica',
      rotulo: 'Chegada sintética',
      simbolo: 'C',
      tipo: 'CHEGADA',
      categoria: 'CHECKPOINT',
      horario: '2026-12-10T08:20:00-03:00',
      coordenadas: { latitude: -10.9167, longitude: -37.0512 },
      precisaoMetros: 20,
    },
  ],
  trechos: [
    {
      id: 'reconstruido-sintetico',
      tipo: 'RECONSTRUIDO',
      origemEstimativa: 'AMOSTRAS_DENSAS',
      metodo: 'OSRM_ROUTE',
      inicioEm: '2026-12-10T08:05:00-03:00',
      fimEm: '2026-12-10T08:08:00-03:00',
      distanciaMetros: 1972,
      confianca: null,
      pontos: pontosReconstruida,
    },
    {
      id: 'estimado-lacuna-sintetico',
      tipo: 'ESTIMADO',
      origemEstimativa: 'LACUNA',
      metodo: 'OSRM_ROUTE',
      inicioEm: '2026-12-10T08:08:00-03:00',
      fimEm: '2026-12-10T08:20:00-03:00',
      distanciaMetros: 3915,
      confianca: null,
      pontos: pontosEstimada,
    },
  ],
  lacunas: [
    {
      id: 'lacuna-registrada-sintetica',
      inicioEm: '2026-12-10T08:10:00-03:00',
      fimEm: '2026-12-10T08:16:00-03:00',
      motivo: 'Intervalo sintético sem amostra GPS',
      origem: 'REGISTRADA',
    },
    {
      id: 'lacuna-inferida-sintetica',
      inicioEm: '2026-12-10T08:17:00-03:00',
      fimEm: '2026-12-10T08:19:00-03:00',
      motivo: 'Intervalo sintético excedido',
      origem: 'INFERIDA',
    },
  ],
};

export const geometriasRotaAracajuSintetica = {
  planejada: pontosPlanejada,
  reconstruida: pontosReconstruida,
  estimada: pontosEstimada,
};
