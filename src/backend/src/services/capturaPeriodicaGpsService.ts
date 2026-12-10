import type { AmostraPercursoGps, MotivoLacunaGps } from '../validators/capturaPeriodicaGpsSchemas';

export type SegmentoPercurso =
  | {
      classificacao: 'LIGACAO_VISUAL';
      provaDePresenca: false;
      inicioEm: string;
      fimEm: string;
      origem: { latitude: number; longitude: number };
      destino: { latitude: number; longitude: number };
    }
  | {
      classificacao: 'LACUNA';
      provaDePresenca: false;
      motivo: MotivoLacunaGps | 'INTERVALO_EXCEDIDO' | 'CONTINUIDADE_INDETERMINADA';
      inicioEm: string;
      fimEm: string;
    }
  | {
      classificacao: 'ESTIMADO';
      provaDePresenca: false;
      metodologia: 'RECONSTRUCAO_APROXIMADA_NAO_PROBATORIA';
      inicioEm: string;
      fimEm: string;
      origem: { latitude: number; longitude: number };
      destino: { latitude: number; longitude: number };
    };

function instanteAmostra(amostra: AmostraPercursoGps): number {
  return Date.parse(amostra.tipo === 'PONTO' ? amostra.capturadoEm : amostra.inicioEm);
}

/** Produz representações para o histórico. A SCRUM-285 deve consumir as amostras GPS originais. */
export function classificarSegmentosPercurso(
  amostras: readonly AmostraPercursoGps[],
  opcoes?: {
    intervaloMaximoSegundos?: number;
    incluirEstimativaLacuna?: boolean;
    permiteEstimativaDeLacuna?: boolean;
  }
): SegmentoPercurso[] {
  const limite = opcoes?.intervaloMaximoSegundos;
  const limiteMs = limite !== undefined && Number.isFinite(limite) && limite > 0 ? limite * 1000 : null;
  const ordenadas = [...amostras].sort(
    (a, b) => instanteAmostra(a) - instanteAmostra(b) || a.sequencia - b.sequencia
  );

  const segmentos: SegmentoPercurso[] = [];
  let ultimoPonto: Extract<AmostraPercursoGps, { tipo: 'PONTO' }> | null = null;

  for (const item of ordenadas) {
    if (item.tipo === 'LACUNA') {
      segmentos.push({
        classificacao: 'LACUNA',
        provaDePresenca: false,
        motivo: item.motivo,
        inicioEm: item.inicioEm,
        fimEm: item.fimEm,
      });
      ultimoPonto = null;
      continue;
    }

    // Após descarte parcial, as amostras remanescentes não demonstram continuidade.
    if (ultimoPonto &&
        item.coordenadas.latitude === ultimoPonto.coordenadas.latitude &&
        item.coordenadas.longitude === ultimoPonto.coordenadas.longitude) {
      ultimoPonto = item;
      continue;
    }
    if (ultimoPonto && opcoes?.permiteEstimativaDeLacuna !== false) {
      const deltaMs = Date.parse(item.capturadoEm) - Date.parse(ultimoPonto.capturadoEm);
      if (limiteMs !== null && deltaMs <= limiteMs) {
        segmentos.push({
          classificacao: 'LIGACAO_VISUAL',
          provaDePresenca: false,
          inicioEm: ultimoPonto.capturadoEm,
          fimEm: item.capturadoEm,
          origem: ultimoPonto.coordenadas,
          destino: item.coordenadas,
        });
      } else {
        segmentos.push({
          classificacao: 'LACUNA',
          provaDePresenca: false,
          motivo: limiteMs === null ? 'CONTINUIDADE_INDETERMINADA' : 'INTERVALO_EXCEDIDO',
          inicioEm: ultimoPonto.capturadoEm,
          fimEm: item.capturadoEm,
        });
        if (opcoes?.incluirEstimativaLacuna) {
          segmentos.push({
            classificacao: 'ESTIMADO',
            provaDePresenca: false,
            metodologia: 'RECONSTRUCAO_APROXIMADA_NAO_PROBATORIA',
            inicioEm: ultimoPonto.capturadoEm,
            fimEm: item.capturadoEm,
            origem: ultimoPonto.coordenadas,
            destino: item.coordenadas,
          });
        }
      }
    }
    ultimoPonto = item;
  }

  return segmentos;
}
