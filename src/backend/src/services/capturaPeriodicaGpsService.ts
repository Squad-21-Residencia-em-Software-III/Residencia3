import { AppError } from '../errors/AppError';
import {
  INTERVALO_MAXIMO_CONTINUIDADE_SEGUNDOS,
  batchCapturaPeriodicaGpsSchema,
  type AmostraPercursoGps,
  type BatchCapturaPeriodicaGpsInput,
  type MotivoLacunaGps,
} from '../validators/capturaPeriodicaGpsSchemas';

export interface ContextoIngestaoPercurso {
  motoristaAutenticadoId: number;
  motoristaAtribuidoId: number;
  operacaoAtiva: boolean;
  recebidoEm: Date;
  chavesJaProcessadas?: ReadonlySet<string>;
}

export interface ResultadoIngestaoPercurso {
  duplicado: boolean;
  chaveLote: string;
  recebidoEm: string;
  pontosAceitos: number;
  lacunasAceitas: number;
  amostrasOrdenadas: AmostraPercursoGps[];
}

export type SegmentoPercurso =
  | {
      classificacao: 'OBSERVADO';
      provaDePresenca: true;
      inicioEm: string;
      fimEm: string;
      origem: { latitude: number; longitude: number };
      destino: { latitude: number; longitude: number };
    }
  | {
      classificacao: 'LACUNA';
      provaDePresenca: false;
      motivo: MotivoLacunaGps | 'INTERVALO_EXCEDIDO';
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

/**
 * Valida autorização do motorista atribuído, estado ativo da operação, idempotência do lote
 * e ordenação determinística das amostras (SCRUM-291).
 */
export function prepararIngestaoLotePercursoGps(
  entrada: unknown,
  contexto: ContextoIngestaoPercurso
): ResultadoIngestaoPercurso {
  const lote: BatchCapturaPeriodicaGpsInput = batchCapturaPeriodicaGpsSchema.parse(entrada);

  if (contexto.motoristaAutenticadoId !== contexto.motoristaAtribuidoId) {
    throw new AppError(
      'Apenas o motorista atribuído à operação ativa pode enviar amostras de percurso.',
      403,
      'GPS_ATOR_INDEVIDO'
    );
  }

  if (!contexto.operacaoAtiva) {
    throw new AppError(
      'Captura periódica só é aceita enquanto a viagem ou deslocamento estiver ativo.',
      409,
      'OPERACAO_NAO_ATIVA'
    );
  }

  if (contexto.chavesJaProcessadas?.has(lote.chaveLote)) {
    return {
      duplicado: true,
      chaveLote: lote.chaveLote,
      recebidoEm: contexto.recebidoEm.toISOString(),
      pontosAceitos: 0,
      lacunasAceitas: 0,
      amostrasOrdenadas: [],
    };
  }

  const ordenadas = [...lote.amostras].sort(
    (a, b) => instanteAmostra(a) - instanteAmostra(b) || a.sequencia - b.sequencia
  );

  let pontosAceitos = 0;
  let lacunasAceitas = 0;
  for (const amostra of ordenadas) {
    if (amostra.tipo === 'PONTO') pontosAceitos += 1;
    else lacunasAceitas += 1;
  }

  return {
    duplicado: false,
    chaveLote: lote.chaveLote,
    recebidoEm: contexto.recebidoEm.toISOString(),
    pontosAceitos,
    lacunasAceitas,
    amostrasOrdenadas: ordenadas,
  };
}

/**
 * Separa segmentos OBSERVADOS (entre pontos reais contínuos) de LACUNAS e eventual
 * trecho ESTIMADO (nunca prova de presença; jamais consumível por SCRUM-285).
 */
export function classificarSegmentosPercurso(
  amostras: readonly AmostraPercursoGps[],
  opcoes?: { intervaloMaximoSegundos?: number; incluirEstimativaLacuna?: boolean }
): SegmentoPercurso[] {
  const limiteMs =
    (opcoes?.intervaloMaximoSegundos ?? INTERVALO_MAXIMO_CONTINUIDADE_SEGUNDOS) * 1000;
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

    if (ultimoPonto) {
      const deltaMs = Date.parse(item.capturadoEm) - Date.parse(ultimoPonto.capturadoEm);
      if (deltaMs <= limiteMs) {
        segmentos.push({
          classificacao: 'OBSERVADO',
          provaDePresenca: true,
          inicioEm: ultimoPonto.capturadoEm,
          fimEm: item.capturadoEm,
          origem: ultimoPonto.coordenadas,
          destino: item.coordenadas,
        });
      } else {
        segmentos.push({
          classificacao: 'LACUNA',
          provaDePresenca: false,
          motivo: 'INTERVALO_EXCEDIDO',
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
