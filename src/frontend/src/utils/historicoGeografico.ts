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
  ExecucaoEtapa,
  HistoricoGeografico,
  MarcoEvidencia,
  MetodoRoteiro,
  OrigemCheckpoint,
  RevisaoRoteiro,
  SegmentoHistorico,
  TipoPontoPlanejado,
} from '../services/api/historicoGeograficoApi';

// Converte o histórico da SCRUM-293 nas camadas do VisualizadorRotaMapa (SCRUM-292). Regras (Q55–Q60, D08):
// linha só sai de segmento classificado pelo servidor; lacuna nunca é ligada; nenhum ponto é inventado;
// o trecho ESTIMADO aparece como estimado, nunca como percorrido.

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

/**
 * A versão do roteiro mostrada no mapa. `executada` só quando o servidor diz qual versão foi usada;
 * sem isso, a última versão conhecida aparece como planejamento disponível, nunca como executada.
 */
export function planejamentoExibido(historico: HistoricoGeografico): { revisao: RevisaoRoteiro; executada: boolean } | null {
  const revisoes = [...(historico.roteiroOriginal ? [historico.roteiroOriginal] : []), ...historico.alteracoes];
  const usada = historico.versaoUtilizada === null ? undefined : revisoes.find((r) => r.versao === historico.versaoUtilizada);
  if (usada) return { revisao: usada, executada: true };
  const ultima = revisoes[revisoes.length - 1];
  return ultima ? { revisao: ultima, executada: false } : null;
}

export function rotaDoHistorico(historico: HistoricoGeografico): RotaPlanejadaMapa | null {
  const usada = planejamentoExibido(historico)?.revisao;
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

const mesmaCoordenada = (a: CoordenadaMapa, b: CoordenadaMapa) => a.latitude === b.latitude && a.longitude === b.longitude;

/**
 * Camadas do mapa a partir do que o servidor autorizou (Q55–Q60, contrato da 293):
 * - Linha só sai de segmento do servidor: LIGACAO_VISUAL (liga dois pontos registrados, sem provar o
 *   trajeto) e ESTIMADO (reconstrução aproximada). Nada é ligado pelo cliente: nem checkpoints entre si,
 *   nem pontos de lados opostos de uma lacuna, nem a última posição de uma página com a primeira da seguinte.
 * - LACUNA nunca vira linha. Início, fim e motivo vêm do servidor; sem eles, o horário fica em branco.
 * - Checkpoints com GPS são marcadores. Ponto periódico que nenhum segmento usa (isolado) também vira
 *   marcador, com horário e precisão, para não sumir do mapa.
 */
export function camadasDoHistorico(evidencias: EvidenciaGeografica[], segmentos: SegmentoHistorico[] = []): HistoricoGeograficoMapa {
  const checkpoints: CheckpointGpsMapa[] = [];
  const trechos: TrechoHistoricoMapa[] = [];
  const lacunas: LacunaGpsMapa[] = [];
  const lacunasVistas = new Set<string>();

  const incluirLacuna = (inicioEm: string | null, fimEm: string | null, motivo: string | null, id: string) => {
    const chave = inicioEm && fimEm ? `${inicioEm}|${fimEm}` : id;
    if (lacunasVistas.has(chave)) return;
    lacunasVistas.add(chave);
    lacunas.push({
      id: `lacuna-${lacunas.length + 1}`,
      inicioEm: inicioEm ?? '',
      fimEm: fimEm ?? '',
      motivo: motivo ? (ROTULO_MOTIVO_LACUNA[motivo] ?? null) : null,
    });
  };

  // Ligações visuais consecutivas (o fim de uma é o começo da outra) formam uma só linha
  let corrente: { pontos: CoordenadaMapa[]; fimEm: string } | null = null;
  const fecharCorrente = () => {
    if (corrente) trechos.push({ id: `ligacao-${trechos.length + 1}`, tipo: 'OBSERVADO', pontos: corrente.pontos });
    corrente = null;
  };
  const usadas: CoordenadaMapa[] = [];
  for (const s of segmentos) {
    if (s.classificacao === 'LIGACAO_VISUAL') {
      usadas.push(s.origem, s.destino);
      const atual = corrente as { pontos: CoordenadaMapa[]; fimEm: string } | null;
      if (atual && atual.fimEm === s.inicioEm && mesmaCoordenada(atual.pontos[atual.pontos.length - 1]!, s.origem)) {
        atual.pontos.push(s.destino);
        atual.fimEm = s.fimEm;
      } else {
        fecharCorrente();
        corrente = { pontos: [s.origem, s.destino], fimEm: s.fimEm };
      }
      continue;
    }
    fecharCorrente();
    if (s.classificacao === 'LACUNA') incluirLacuna(s.inicioEm, s.fimEm, s.motivo, `segmento-${s.inicioEm}`);
    else trechos.push({ id: `estimado-${trechos.length + 1}`, tipo: 'ESTIMADO', pontos: [s.origem, s.destino] });
  }
  fecharCorrente();

  for (const evidencia of evidencias) {
    if (evidencia.tipo === 'LACUNA') {
      incluirLacuna(evidencia.lacunaInicioEm, evidencia.lacunaFimEm, evidencia.lacunaMotivo, evidencia.id);
      continue;
    }
    // Marco registrado sem GPS (dispensa, registro administrativo, emergência): sem posição, fica na lista
    if (!evidencia.coordenadas) continue;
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
    } else if (!usadas.some((c) => mesmaCoordenada(c, evidencia.coordenadas!))) {
      checkpoints.push({
        id: `ponto-${evidencia.id}`,
        rotulo: evidencia.baixaPrecisao ? 'Ponto isolado (baixa precisão)' : 'Ponto isolado',
        horario: horario(evidencia) ?? '',
        coordenadas: evidencia.coordenadas,
        precisaoMetros: evidencia.precisaoMetros,
        tipo: 'INTERMEDIARIO',
      });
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

/** Juntar páginas sem repetir evidência pelo id persistido, inclusive repetida dentro da mesma página. */
export function juntarEvidencias(atuais: EvidenciaGeografica[], novas: EvidenciaGeografica[]): EvidenciaGeografica[] {
  const vistas = new Set(atuais.map((e) => e.id));
  const resultado = [...atuais];
  for (const e of novas) {
    if (vistas.has(e.id)) continue;
    vistas.add(e.id);
    resultado.push(e);
  }
  return resultado;
}

const chaveSegmento = (s: SegmentoHistorico) =>
  s.classificacao === 'LACUNA'
    ? `LACUNA|${s.inicioEm}|${s.fimEm}|${s.motivo}`
    : `${s.classificacao}|${s.inicioEm}|${s.fimEm}|${s.origem.latitude},${s.origem.longitude}|${s.destino.latitude},${s.destino.longitude}`;

/** Juntar segmentos de várias páginas sem repetir (mesma classificação, intervalo e conteúdo). */
export function juntarSegmentos(atuais: SegmentoHistorico[], novos: SegmentoHistorico[]): SegmentoHistorico[] {
  const vistos = new Set(atuais.map(chaveSegmento));
  const resultado = [...atuais];
  for (const s of novos) {
    const chave = chaveSegmento(s);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    resultado.push(s);
  }
  return resultado;
}

/** A retenção mudou entre duas páginas: o que foi acumulado antes já não vale. */
export function retencaoMudou(antes: HistoricoGeografico, depois: HistoricoGeografico): boolean {
  if (antes.estadoEvidencias !== depois.estadoEvidencias) return true;
  const a = antes.estadoRetencao;
  const b = depois.estadoRetencao;
  if (!a || !b) return a !== b;
  return a.checkpoints !== b.checkpoints || a.pontosIntermediarios !== b.pontosIntermediarios ||
    a.permiteEstimativaDeLacuna !== b.permiteEstimativaDeLacuna || a.descartadoEm !== b.descartadoEm;
}

const ROTULO_TIPO_ETAPA: Record<ExecucaoEtapa['tipo'], string> = { PARADA: 'Parada', COLETA: 'Coleta', ENTREGA: 'Entrega' };
const ROTULO_ESTADO_ETAPA: Record<ExecucaoEtapa['estadoOperacional'], string> = {
  PENDENTE: 'pendente',
  REALIZADA: 'realizada',
  NAO_REALIZADA: 'não realizada',
};

/**
 * Parada (ADM) que nunca foi decidida e saiu do roteiro numa revisão: aparece numa versão e não está na
 * última. Não ganha número de parada (o número é a posição no roteiro executado) e mostra em que versão
 * saiu. Parada pendente sem registro em nenhuma versão continua numerada: não há como afirmar a remoção.
 */
function removidaDoRoteiro(e: ExecucaoEtapa, revisoes: RevisaoRoteiro[]): { ponto: RevisaoRoteiro['pontos'][number]; versao: number } | null {
  if (e.tipo !== 'PARADA' || e.paradaId === null || e.estadoOperacional !== 'PENDENTE' || e.vinculoExecucao !== 'NAO_APLICAVEL') return null;
  const temParada = (r: RevisaoRoteiro) => r.pontos.some((p) => p.tipo === 'PARADA' && p.paradaId === e.paradaId);
  const ultima = revisoes.at(-1);
  if (!ultima || temParada(ultima)) return null;
  let ultimaComParada = -1;
  revisoes.forEach((r, i) => { if (temParada(r)) ultimaComParada = i; });
  if (ultimaComParada < 0) return null;
  const ponto = revisoes[ultimaComParada]!.pontos.find((p) => p.tipo === 'PARADA' && p.paradaId === e.paradaId)!;
  return { ponto, versao: revisoes[ultimaComParada + 1]!.versao };
}

export interface LinhaExecucao {
  chave: string;
  titulo: string;
  estado: string;
  realizadaEm: string | null;
  versao: string;
}

/**
 * Execução de cada etapa em texto. O endereço vem da versão em que a etapa foi executada, só quando o
 * servidor comprova essa versão; sem comprovação, nenhum endereço é projetado sobre a etapa.
 */
export function linhasDeExecucao(historico: HistoricoGeografico): LinhaExecucao[] {
  const revisoes = [...(historico.roteiroOriginal ? [historico.roteiroOriginal] : []), ...historico.alteracoes]
    .sort((a, b) => a.versao - b.versao);
  const contagem: Record<string, number> = {};
  return historico.execucaoEtapas.map((e, i) => {
    const remocao = removidaDoRoteiro(e, revisoes);
    if (remocao) {
      const endereco = e.localDescartado || remocao.ponto.localDescartado ? 'local removido pela retenção' : remocao.ponto.endereco;
      return {
        chave: `${e.tipo}-${e.paradaId ?? i}`,
        titulo: `${ROTULO_TIPO_ETAPA[e.tipo]} removida do roteiro: ${endereco}`,
        estado: 'não executada',
        realizadaEm: null,
        versao: `removida na versão ${remocao.versao}`,
      };
    }
    contagem[e.tipo] = (contagem[e.tipo] ?? 0) + 1;
    const revisao = e.versaoExecucao === null ? undefined : revisoes.find((r) => r.versao === e.versaoExecucao);
    const ponto = revisao?.pontos.find((p) =>
      (e.paradaId !== null && p.paradaId === e.paradaId) || (e.ordemSvoId !== null && p.ordemSvoId === e.ordemSvoId && p.tipo === e.tipo));
    const endereco = e.localDescartado || ponto?.localDescartado ? 'local removido pela retenção' : ponto?.endereco;
    const versao = e.vinculoExecucao === 'NAO_APLICAVEL'
      ? 'sem execução'
      : e.versaoExecucao !== null
        ? `executada na versão ${e.versaoExecucao}`
        : 'versão da execução não identificada';
    return {
      chave: `${e.tipo}-${e.paradaId ?? e.ordemSvoId ?? i}`,
      titulo: `${ROTULO_TIPO_ETAPA[e.tipo]} ${contagem[e.tipo]}${endereco ? `: ${endereco}` : ''}`,
      estado: ROTULO_ESTADO_ETAPA[e.estadoOperacional],
      realizadaEm: e.realizadaEm,
      versao,
    };
  });
}

const TIPO_PONTO_MAPA: Record<TipoPontoPlanejado, PontoRotaMapa['tipo']> = {
  ORIGEM: 'ORIGEM',
  PARADA: 'PARADA',
  COLETA: 'PARADA',
  ENTREGA: 'PARADA',
  DESTINO: 'DESTINO',
};
const ROTULO_ESTADO_PONTO: Record<string, string> = { REALIZADA: 'realizada', NAO_REALIZADA: 'não realizada' };

/**
 * Pontos planejados da versão mostrada (origem, paradas ou coletas e entregas, destino). O estado de
 * cada ponto só aparece quando a versão é a usada na execução; no planejamento disponível, não.
 */
export function pontosDoPlanejamento(historico: HistoricoGeografico): PontoRotaMapa[] {
  const exibido = planejamentoExibido(historico);
  if (!exibido) return [];
  const usada = exibido.revisao;
  let sequencia = 0;
  return usada.pontos.map((p, i) => {
    const intermediario = TIPO_PONTO_MAPA[p.tipo] === 'PARADA';
    if (intermediario) sequencia += 1;
    const base = p.tipo === 'ORIGEM' ? 'Origem' : p.tipo === 'DESTINO' ? 'Destino'
      : p.tipo === 'COLETA' ? `Coleta ${sequencia}` : p.tipo === 'ENTREGA' ? `Entrega ${sequencia}` : `Parada ${sequencia}`;
    const estado = exibido.executada && p.estado ? ROTULO_ESTADO_PONTO[p.estado] : undefined;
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
