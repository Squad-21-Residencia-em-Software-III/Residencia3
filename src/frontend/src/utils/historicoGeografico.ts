import type {
  CheckpointGpsMapa,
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
  ReconstrucaoRodoviariaHistorica,
  RevisaoRoteiro,
  SegmentoHistorico,
  TrechoRodoviarioHistorico,
  TipoPontoPlanejado,
} from '../services/api/historicoGeograficoApi';
import { LIMITE_PRECISAO_CIRCULO_METROS, coordenadaMapaValida, decodificarPolyline5 } from './geometriaRota';

// Evidências permanecem nos pontos originais; só traçados rodoviários retornados pelo backend viram linhas.

export const ROTULO_MARCO: Record<MarcoEvidencia, string> = {
  SAIDA: 'Saída',
  PARADA: 'Parada',
  CHEGADA: 'Chegada ao local',
  ENTREGA: 'Entrega vinculada à ordem',
  FINAL: 'Finalização do deslocamento',
};

const TIPO_CHECKPOINT: Record<MarcoEvidencia, CheckpointGpsMapa['tipo']> = {
  SAIDA: 'SAIDA',
  PARADA: 'PARADA',
  CHEGADA: 'CHEGADA',
  ENTREGA: 'ENTREGA',
  FINAL: 'FINAL',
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

/** As ligações visuais entre coordenadas são descartadas; o mapa só recebe geometria rodoviária do backend. */
export function camadasDoHistorico(
  evidencias: EvidenciaGeografica[],
  segmentos: SegmentoHistorico[] = [],
  reconstrucaoRodoviaria?: ReconstrucaoRodoviariaHistorica,
): HistoricoGeograficoMapa {
  const checkpoints: CheckpointGpsMapa[] = [];
  const trechos: TrechoHistoricoMapa[] = [];
  const lacunas: LacunaGpsMapa[] = [];
  const lacunasVistas = new Map<string, number>();
  let geometriaRodoviariaInvalida = false;

  const incluirLacuna = (
    inicioEm: string | null,
    fimEm: string | null,
    motivo: string | null,
    id: string,
    origem: 'REGISTRADA' | 'INFERIDA',
  ) => {
    const chave = inicioEm && fimEm ? `${inicioEm}|${fimEm}` : id;
    const existente = lacunasVistas.get(chave);
    if (existente !== undefined) {
      if (origem === 'REGISTRADA') {
        lacunas[existente] = {
          ...lacunas[existente]!,
          motivo: motivo ? (ROTULO_MOTIVO_LACUNA[motivo] ?? null) : lacunas[existente]!.motivo,
          origem,
        };
      }
      return;
    }
    lacunasVistas.set(chave, lacunas.length);
    lacunas.push({
      id: `lacuna-${lacunas.length + 1}`,
      inicioEm: inicioEm ?? '',
      fimEm: fimEm ?? '',
      motivo: motivo ? (ROTULO_MOTIVO_LACUNA[motivo] ?? null) : null,
      origem,
    });
  };

  for (const s of segmentos) {
    if (s.classificacao !== 'LACUNA') continue;
    const origem = s.motivo === 'INTERVALO_EXCEDIDO' || s.motivo === 'CONTINUIDADE_INDETERMINADA'
      ? 'INFERIDA'
      : 'REGISTRADA';
    incluirLacuna(s.inicioEm, s.fimEm, s.motivo, `segmento-${s.inicioEm}`, origem);
  }

  for (const trecho of reconstrucaoRodoviaria?.trechos ?? []) {
    const decode = decodificarPolyline5(trecho.geometria);
    const pontos = decode.pontos.filter(coordenadaMapaValida);
    if (decode.invalida || pontos.length < 2) {
      geometriaRodoviariaInvalida = true;
      continue;
    }
    trechos.push({
      id: trecho.id,
      tipo: trecho.classificacao,
      origemEstimativa: trecho.origemEstimativa,
      metodo: trecho.metodo,
      inicioEm: trecho.inicioEm,
      fimEm: trecho.fimEm,
      distanciaMetros: trecho.distanciaMetros,
      confianca: trecho.confianca,
      pontos,
    });
  }

  let numeroParada = 0;
  for (const evidencia of evidencias) {
    if (evidencia.tipo === 'LACUNA') {
      incluirLacuna(evidencia.lacunaInicioEm, evidencia.lacunaFimEm, evidencia.lacunaMotivo, evidencia.id, 'REGISTRADA');
      continue;
    }
    if (evidencia.tipo === 'CHECKPOINT') {
      if (evidencia.marco === 'PARADA') numeroParada += 1;
      if (evidencia.origem !== 'GPS' || !coordenadaMapaValida(evidencia.coordenadas)) continue;
      const tipo = evidencia.marco ? TIPO_CHECKPOINT[evidencia.marco] : 'INTERMEDIARIO';
      const baixaPrecisao = evidencia.baixaPrecisao || (evidencia.precisaoMetros ?? 0) > LIMITE_PRECISAO_CIRCULO_METROS;
      const rotulo = evidencia.marco === 'PARADA'
        ? `Parada ${numeroParada}`
        : evidencia.marco ? ROTULO_MARCO[evidencia.marco] : 'Checkpoint GPS';
      checkpoints.push({
        id: `checkpoint-${evidencia.id}`,
        rotulo: baixaPrecisao ? `${rotulo} (baixa precisão)` : rotulo,
        simbolo: evidencia.marco === 'SAIDA' ? 'S'
          : evidencia.marco === 'PARADA' ? String(numeroParada)
            : evidencia.marco === 'CHEGADA' ? 'C'
              : evidencia.marco === 'ENTREGA' ? 'E'
                : evidencia.marco === 'FINAL' ? 'F' : '•',
        horario: horario(evidencia) ?? '',
        coordenadas: evidencia.coordenadas,
        precisaoMetros: evidencia.precisaoMetros,
        baixaPrecisao,
        categoria: 'CHECKPOINT',
        paradaId: evidencia.paradaId,
        ordemSvoId: evidencia.ordemSvoId,
        tipo,
      });
    } else if (evidencia.tipo === 'PONTO_PERIODICO' && coordenadaMapaValida(evidencia.coordenadas)) {
      const baixaPrecisao = evidencia.baixaPrecisao || (evidencia.precisaoMetros ?? 0) > LIMITE_PRECISAO_CIRCULO_METROS;
      checkpoints.push({
        id: `ponto-${evidencia.id}`,
        rotulo: baixaPrecisao ? 'Ponto periódico (baixa precisão)' : 'Ponto periódico',
        simbolo: '•',
        horario: horario(evidencia) ?? '',
        coordenadas: evidencia.coordenadas,
        precisaoMetros: evidencia.precisaoMetros,
        baixaPrecisao,
        categoria: 'PONTO_PERIODICO',
        tipo: 'PONTO_PERIODICO',
      });
    }
  }

  const estadoReconstrucao = reconstrucaoRodoviaria?.estado ?? 'DESATIVADO';
  return {
    checkpoints,
    trechos,
    lacunas,
    estadoReconstrucao: geometriaRodoviariaInvalida && estadoReconstrucao === 'DISPONIVEL'
      ? (trechos.length ? 'PARCIAL' : 'SEM_CORRESPONDENCIA')
      : estadoReconstrucao,
  };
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

function horarioOrdenacaoEvidencia(evidencia: EvidenciaGeografica): number {
  const valor = evidencia.tipo === 'LACUNA'
    ? evidencia.lacunaInicioEm ?? evidencia.capturadoEm ?? evidencia.recebidoEm
    : evidencia.capturadoEm ?? evidencia.ocorridoEm ?? evidencia.recebidoEm;
  const instante = valor ? Date.parse(valor) : Number.NaN;
  return Number.isFinite(instante) ? instante : Number.MAX_SAFE_INTEGER;
}

function compararEvidencias(a: EvidenciaGeografica, b: EvidenciaGeografica): number {
  const diferencaTempo = horarioOrdenacaoEvidencia(a) - horarioOrdenacaoEvidencia(b);
  if (diferencaTempo) return diferencaTempo;
  const prioridadeFonte = (e: EvidenciaGeografica) => e.tipo === 'CHECKPOINT' ? 0 : 1;
  const diferencaFonte = prioridadeFonte(a) - prioridadeFonte(b);
  if (diferencaFonte) return diferencaFonte;
  const idA = /^(?:checkpoint|percurso):(\d+)$/.exec(a.id)?.[1];
  const idB = /^(?:checkpoint|percurso):(\d+)$/.exec(b.id)?.[1];
  if (idA && idB && Number(idA) !== Number(idB)) return Number(idA) - Number(idB);
  return a.id.localeCompare(b.id);
}

/** Junta páginas sem repetir evidência pelo id persistido e mantém a ordem temporal estável. */
export function juntarEvidencias(atuais: EvidenciaGeografica[], novas: EvidenciaGeografica[]): EvidenciaGeografica[] {
  const vistas = new Set(atuais.map((e) => e.id));
  const resultado = [...atuais];
  for (const e of novas) {
    if (vistas.has(e.id)) continue;
    vistas.add(e.id);
    resultado.push(e);
  }
  return resultado.sort(compararEvidencias);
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
  return resultado.sort((a, b) => {
    const inicio = Date.parse(a.inicioEm) - Date.parse(b.inicioEm);
    if (inicio) return inicio;
    const fim = Date.parse(a.fimEm) - Date.parse(b.fimEm);
    if (fim) return fim;
    return a.classificacao.localeCompare(b.classificacao);
  });
}

/** Junta geometrias derivadas de páginas sem reter rotas após desativação ou mudança de retenção. */
export function juntarReconstrucoesRodoviarias(
  anterior: ReconstrucaoRodoviariaHistorica,
  pagina: ReconstrucaoRodoviariaHistorica,
): ReconstrucaoRodoviariaHistorica {
  const estados = [anterior.estado, pagina.estado];
  if (estados.includes('DESATIVADO')) return { estado: 'DESATIVADO', trechos: [] };
  if (estados.includes('RETENCAO')) return { estado: 'RETENCAO', trechos: [] };
  if (pagina.estado === 'CONTINUIDADE_INDETERMINADA' ||
      (anterior.estado === 'CONTINUIDADE_INDETERMINADA' && pagina.trechos.length === 0)) {
    return { estado: 'CONTINUIDADE_INDETERMINADA', trechos: [] };
  }

  const porId = new Map<string, TrechoRodoviarioHistorico>();
  for (const trecho of [...anterior.trechos, ...pagina.trechos]) {
    const mesmoId = porId.get(trecho.id);
    if (!mesmoId || trecho === pagina.trechos.find((atual) => atual.id === trecho.id)) {
      porId.set(trecho.id, trecho);
    }
  }

  const trechos = [...porId.values()].sort((a, b) => {
    const inicio = Date.parse(a.inicioEm) - Date.parse(b.inicioEm);
    if (inicio) return inicio;
    const fim = Date.parse(a.fimEm) - Date.parse(b.fimEm);
    if (fim) return fim;
    return a.id.localeCompare(b.id);
  });
  if (anterior.estado === 'CONTINUIDADE_INDETERMINADA' && trechos.length) {
    return { estado: 'PARCIAL', trechos: pagina.trechos };
  }
  if (trechos.length) {
    return { estado: estados.every((estado) => estado === 'DISPONIVEL') ? 'DISPONIVEL' : 'PARCIAL', trechos };
  }
  return {
    estado: estados.includes('SEM_CORRESPONDENCIA') || estados.includes('PARCIAL')
      ? 'SEM_CORRESPONDENCIA'
      : 'SEM_EVIDENCIAS',
    trechos: [],
  };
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
