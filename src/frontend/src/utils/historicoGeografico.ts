import type {
  CheckpointGpsMapa,
  CoordenadaMapa,
  HistoricoGeograficoMapa,
  LacunaGpsMapa,
  RotaPlanejadaMapa,
  TrechoHistoricoMapa,
} from '../types/mapa';
import type {
  EvidenciaGeografica,
  HistoricoGeografico,
  MarcoEvidencia,
  MetodoRoteiro,
} from '../services/api/historicoGeograficoApi';

// Converte o histórico da SCRUM-293 nas camadas do VisualizadorRotaMapa (SCRUM-292). Regras (Q55–Q60, D08):
// só pontos reais viram trecho observado; lacuna interrompe o traçado e nunca é ligada; nenhum ponto é
// inventado; o servidor não manda trecho estimado, então nenhum aparece como se fosse percorrido.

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

const horario = (e: EvidenciaGeografica) => e.capturadoEm ?? e.recebidoEm;

/** Checkpoints, trechos observados (pontos reais em sequência) e lacunas, na ordem recebida. */
export function camadasDoHistorico(evidencias: EvidenciaGeografica[]): HistoricoGeograficoMapa {
  const checkpoints: CheckpointGpsMapa[] = [];
  const trechos: TrechoHistoricoMapa[] = [];
  const lacunas: LacunaGpsMapa[] = [];
  let atual: CoordenadaMapa[] = [];

  const fecharTrecho = () => {
    // Um ponto isolado não forma percurso
    if (atual.length >= 2) trechos.push({ id: `trecho-${trechos.length + 1}`, tipo: 'OBSERVADO', pontos: atual });
    atual = [];
  };

  evidencias.forEach((evidencia, indice) => {
    if (evidencia.tipo === 'LACUNA') {
      fecharTrecho();
      const anterior = evidencias.slice(0, indice).reverse().find((e) => e.tipo !== 'LACUNA' && horario(e));
      const seguinte = evidencias.slice(indice + 1).find((e) => e.tipo !== 'LACUNA' && horario(e));
      lacunas.push({
        id: `lacuna-${lacunas.length + 1}`,
        inicioEm: (anterior && horario(anterior)) ?? horario(evidencia) ?? '',
        fimEm: (seguinte && horario(seguinte)) ?? horario(evidencia) ?? '',
        motivo: null,
      });
      return;
    }
    if (!evidencia.coordenadas) return;
    atual.push(evidencia.coordenadas);
    if (evidencia.tipo === 'CHECKPOINT') {
      checkpoints.push({
        id: `checkpoint-${indice}`,
        rotulo: evidencia.marco ? ROTULO_MARCO[evidencia.marco] : 'Registro',
        horario: horario(evidencia) ?? '',
        coordenadas: evidencia.coordenadas,
        precisaoMetros: evidencia.precisaoMetros,
        tipo: evidencia.marco ? TIPO_CHECKPOINT[evidencia.marco] : 'INTERMEDIARIO',
      });
    }
  });
  fecharTrecho();
  return { checkpoints, trechos, lacunas };
}

/** Juntar páginas sem repetir evidência (mesma chave, ex.: ao repetir uma página após falha). */
export function juntarEvidencias(atuais: EvidenciaGeografica[], novas: EvidenciaGeografica[]): EvidenciaGeografica[] {
  const chave = (e: EvidenciaGeografica) =>
    [e.tipo, e.marco, e.capturadoEm, e.recebidoEm, e.coordenadas?.latitude, e.coordenadas?.longitude].join('|');
  const vistas = new Set(atuais.map(chave));
  return [...atuais, ...novas.filter((e) => !vistas.has(chave(e)))];
}
