import type {
  CheckpointGpsMapa,
  CoordenadaMapa,
  HistoricoGeograficoMapa,
  LacunaGpsMapa,
  PontoRotaMapa,
  RotaPlanejadaMapa,
  TrechoHistoricoMapa,
} from '../types/mapa';
import type {
  EvidenciaGeografica,
  HistoricoGeografico,
  MarcoEvidencia,
  MetodoRoteiro,
  OrigemCheckpoint,
  SegmentoHistorico,
  TipoPontoPlanejado,
} from '../services/api/historicoGeograficoApi';

// Converte o histórico da SCRUM-293 nas camadas do VisualizadorRotaMapa (SCRUM-292). Regras (Q55–Q60, D08):
// só pontos reais viram trecho observado; lacuna interrompe o traçado e nunca é ligada; nenhum ponto é
// inventado; o trecho que o servidor classifica como ESTIMADO aparece como estimado, nunca como percorrido.

export const ROTULO_MARCO: Record<MarcoEvidencia, string> = {
  SAIDA: 'Saída',
  PARADA: 'Parada',
  CHEGADA: 'Chegada ao local',
  ENTREGA: 'Entrega',
  FINAL: 'Finalização',
};

const TIPO_CHECKPOINT: Record<MarcoEvidencia, CheckpointGpsMapa['tipo']> = {
  SAIDA: 'SAIDA',
  PARADA: 'PARADA',
  CHEGADA: 'CHEGADA',
  ENTREGA: 'CHEGADA',
  FINAL: 'CHEGADA',
};

export const ROTULO_METODO: Record<MetodoRoteiro, string> = {
  OSRM: 'Rota calculada',
  HAVERSINE_APROXIMADO: 'Distância aproximada (linha reta × 1,3)',
  INDISPONIVEL: 'Rota indisponível',
};

export interface VersaoRoteiro {
  versao: number;
  rotulo: string;
  metodo: MetodoRoteiro;
  distanciaMetros: number | null;
  utilizada: boolean;
}

/** Original, alterações e qual foi usada na execução (Q57). */
export function versoesDoRoteiro(historico: HistoricoGeografico): VersaoRoteiro[] {
  const revisoes = [
    ...(historico.roteiroOriginal ? [{ ...historico.roteiroOriginal, rotulo: 'Original' }] : []),
    ...historico.alteracoes.map((r, i) => ({ ...r, rotulo: `Alteração ${i + 1}` })),
  ];
  return revisoes.map(({ versao, rotulo, metodo, distanciaMetros }) => ({
    versao,
    rotulo,
    metodo,
    distanciaMetros,
    utilizada: versao === historico.versaoUtilizada,
  }));
}

/** O planejamento usado na execução; sem a informação, a última versão conhecida. */
export function rotaDoHistorico(historico: HistoricoGeografico): RotaPlanejadaMapa | null {
  const revisoes = [...(historico.roteiroOriginal ? [historico.roteiroOriginal] : []), ...historico.alteracoes];
  const usada = revisoes.find((r) => r.versao === historico.versaoUtilizada) ?? revisoes[revisoes.length - 1];
  if (!usada) return null;
  return {
    geometria: usada.geometriaPlanejada,
    formatoGeometria: usada.geometriaPlanejada ? 'polyline5' : null,
    distanciaMetros: usada.distanciaMetros,
    metodo: usada.metodo,
    aproximada: usada.metodo !== 'OSRM',
  };
}

const horario = (e: EvidenciaGeografica) => e.ocorridoEm ?? e.capturadoEm ?? e.recebidoEm;

export const ROTULO_MOTIVO_LACUNA: Record<string, string> = {
  GPS_INDISPONIVEL: 'GPS indisponível',
  PWA_SUSPENSO: 'aplicativo em segundo plano',
  SEM_PERMISSAO_GPS: 'sem permissão de localização',
  SINAL_PERDIDO: 'sinal perdido',
  INTERVALO_EXCEDIDO: 'intervalo longo entre registros',
  CONTINUIDADE_INDETERMINADA: 'continuidade não confirmada',
};

/**
 * Checkpoints, trechos observados (pontos reais em sequência) e lacunas, na ordem recebida.
 * As lacunas usam o início, o fim e o motivo informados pelo servidor; os segmentos LACUNA calculados
 * por ele (intervalo longo, continuidade indeterminada) entram também, sem repetir. Trecho ESTIMADO
 * vem marcado como estimado e nunca como percorrido (Q58).
 */
export function camadasDoHistorico(evidencias: EvidenciaGeografica[], segmentos: SegmentoHistorico[] = []): HistoricoGeograficoMapa {
  const checkpoints: CheckpointGpsMapa[] = [];
  const trechos: TrechoHistoricoMapa[] = [];
  const lacunas: LacunaGpsMapa[] = [];
  const lacunasVistas = new Set<string>();
  let atual: CoordenadaMapa[] = [];

  const fecharTrecho = () => {
    // Um ponto isolado não forma percurso
    if (atual.length >= 2) trechos.push({ id: `trecho-${trechos.length + 1}`, tipo: 'OBSERVADO', pontos: atual });
    atual = [];
  };
  const incluirLacuna = (inicioEm: string, fimEm: string, motivo: string | null) => {
    const chave = `${inicioEm}|${fimEm}`;
    if (lacunasVistas.has(chave)) return;
    lacunasVistas.add(chave);
    lacunas.push({ id: `lacuna-${lacunas.length + 1}`, inicioEm, fimEm, motivo: motivo ? (ROTULO_MOTIVO_LACUNA[motivo] ?? null) : null });
  };

  evidencias.forEach((evidencia, indice) => {
    if (evidencia.tipo === 'LACUNA') {
      fecharTrecho();
      const anterior = evidencias.slice(0, indice).reverse().find((e) => e.tipo !== 'LACUNA' && horario(e));
      const seguinte = evidencias.slice(indice + 1).find((e) => e.tipo !== 'LACUNA' && horario(e));
      incluirLacuna(
        evidencia.lacunaInicioEm ?? (anterior && horario(anterior)) ?? horario(evidencia) ?? '',
        evidencia.lacunaFimEm ?? (seguinte && horario(seguinte)) ?? horario(evidencia) ?? '',
        evidencia.lacunaMotivo,
      );
      return;
    }
    // Marco registrado sem GPS (dispensa, registro administrativo, emergência): sem posição, fica na lista
    if (!evidencia.coordenadas) return;
    atual.push(evidencia.coordenadas);
    if (evidencia.tipo === 'CHECKPOINT') {
      const rotulo = evidencia.marco ? ROTULO_MARCO[evidencia.marco] : 'Registro';
      checkpoints.push({
        id: `checkpoint-${evidencia.id}`,
        rotulo: evidencia.baixaPrecisao ? `${rotulo} (baixa precisão)` : rotulo,
        horario: horario(evidencia) ?? '',
        coordenadas: evidencia.coordenadas,
        precisaoMetros: evidencia.precisaoMetros,
        tipo: evidencia.marco ? TIPO_CHECKPOINT[evidencia.marco] : 'INTERMEDIARIO',
      });
    }
  });
  fecharTrecho();

  for (const s of segmentos) {
    if (s.classificacao === 'LACUNA') incluirLacuna(s.inicioEm, s.fimEm, s.motivo);
    else if (s.classificacao === 'ESTIMADO') {
      trechos.push({ id: `estimado-${trechos.length + 1}`, tipo: 'ESTIMADO', pontos: [s.origem, s.destino] });
    }
  }
  return { checkpoints, trechos, lacunas };
}

export const ROTULO_ORIGEM_SEM_GPS: Record<Exclude<OrigemCheckpoint, 'GPS'>, string> = {
  DISPENSA: 'dispensa de GPS',
  REGISTRO_ADMINISTRATIVO: 'registro administrativo',
  EMERGENCIA: 'emergência',
};

export interface RegistroSemPosicao {
  id: string;
  rotulo: string;
  horario: string | null;
}

/** Marcos registrados sem posição: aparecem como texto, nunca como ponto no mapa. */
export function registrosSemPosicao(evidencias: EvidenciaGeografica[]): RegistroSemPosicao[] {
  return evidencias
    .filter((e) => e.tipo === 'CHECKPOINT' && e.origem !== null && e.origem !== 'GPS')
    .map((e) => ({
      id: e.id,
      rotulo: `${e.marco ? ROTULO_MARCO[e.marco] : 'Registro'} por ${ROTULO_ORIGEM_SEM_GPS[e.origem as Exclude<OrigemCheckpoint, 'GPS'>]}`,
      horario: horario(e),
    }));
}

/** Juntar páginas sem repetir evidência (mesmo id, ex.: ao repetir uma página após falha). */
export function juntarEvidencias(atuais: EvidenciaGeografica[], novas: EvidenciaGeografica[]): EvidenciaGeografica[] {
  const vistas = new Set(atuais.map((e) => e.id));
  return [...atuais, ...novas.filter((e) => !vistas.has(e.id))];
}

const TIPO_PONTO_MAPA: Record<TipoPontoPlanejado, PontoRotaMapa['tipo']> = {
  ORIGEM: 'ORIGEM',
  PARADA: 'PARADA',
  COLETA: 'PARADA',
  ENTREGA: 'PARADA',
  DESTINO: 'DESTINO',
};
const ROTULO_ESTADO_PONTO: Record<string, string> = { REALIZADA: 'realizada', NAO_REALIZADA: 'não realizada' };

/** Pontos planejados da versão usada (origem, paradas ou coletas e entregas, destino), com o estado de cada um. */
export function pontosDoPlanejamento(historico: HistoricoGeografico): PontoRotaMapa[] {
  const revisoes = [...(historico.roteiroOriginal ? [historico.roteiroOriginal] : []), ...historico.alteracoes];
  const usada = revisoes.find((r) => r.versao === historico.versaoUtilizada) ?? revisoes[revisoes.length - 1];
  if (!usada) return [];
  let sequencia = 0;
  return usada.pontos.map((p, i) => {
    const intermediario = TIPO_PONTO_MAPA[p.tipo] === 'PARADA';
    if (intermediario) sequencia += 1;
    const base = p.tipo === 'ORIGEM' ? 'Origem' : p.tipo === 'DESTINO' ? 'Destino'
      : p.tipo === 'COLETA' ? `Coleta ${sequencia}` : p.tipo === 'ENTREGA' ? `Entrega ${sequencia}` : `Parada ${sequencia}`;
    const estado = p.estado ? ROTULO_ESTADO_PONTO[p.estado] : undefined;
    return {
      id: `planejado-${i}`,
      tipo: TIPO_PONTO_MAPA[p.tipo],
      ...(intermediario ? { ordem: sequencia } : {}),
      rotulo: estado ? `${base} (${estado})` : base,
      endereco: p.localDescartado ? 'Local removido pela retenção' : p.endereco,
      coordenadas: p.localDescartado ? null : p.coordenadas,
    };
  });
}
