import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Map as MapIcon, WifiOff } from 'lucide-react';
import { PIN_FSPH_URL } from '../../config/mapas';
import type {
  CoordenadaMapa,
  HistoricoGeograficoMapa,
  MetodoDistanciaRota,
  OdometroRotaMapa,
  PontoRotaMapa,
  RotaPlanejadaMapa,
} from '../../types/mapa';
import { cn } from '../../utils/cn';
import {
  LIMITE_PRECISAO_CIRCULO_METROS,
  calcularDistanciaOdometroKm,
  calcularLimitesCoordenadas,
  coordenadaMapaValida,
  criarFeatureCollectionLinhas,
  decodificarPolyline5,
  formatarDataHoraCheckpoint,
  formatarDistanciaKm,
  gerarCirculoGeoJson,
  movimentoReduzidoAtivo,
  ordenarLinhaDoTempoGps,
  separarTrechoPorCoordenadasInvalidas,
} from '../../utils/geometriaRota';
import { Alert } from '../ui/Alert';
import type { ItemSelecionadoMapa, PontoRotaNormalizado } from './CamadasRotaMapa';
import { MapaBase } from './MapaBase';

const CamadasRotaMapaLazy = lazy(() => import('./CamadasRotaMapa'));

export type ExibicaoVisualizadorMapa = 'aberto' | 'expansivel';

type CamadasVisiveis = {
  pontosRoteiro: boolean;
  rotaPlanejada: boolean;
  reconstruidos: boolean;
  estimados: boolean;
  checkpoints: boolean;
  periodicos: boolean;
};

const CAMADAS_INICIAIS: CamadasVisiveis = {
  pontosRoteiro: true,
  rotaPlanejada: true,
  reconstruidos: true,
  estimados: true,
  checkpoints: true,
  periodicos: true,
};

export interface VisualizadorRotaMapaProps {
  titulo?: string;
  subtitulo?: string;
  /** Pontos do roteiro em ordem: origem, paradas intermediárias (1..N), destino e retorno opcional. */
  pontos: PontoRotaMapa[];
  /** Geometria e distância já salvas (nunca dispara nova consulta OSRM). */
  rotaPlanejada?: RotaPlanejadaMapa | null;
  /** Camadas opcionais de histórico GPS pós-viagem. */
  historico?: HistoricoGeograficoMapa | null;
  /** Odômetro real informado na viagem (exibido de forma estritamente informativa, sem alerta por divergência). */
  odometro?: OdometroRotaMapa | null;
  /** Identidade estável da viagem/contexto para preservar toggles de camadas durante paginação. */
  identidadeContexto?: string;
  /** `aberto` para detalhes; `expansivel` para modais/formulários e cards mobile. */
  exibicaoMapa?: ExibicaoVisualizadorMapa;
  alturaMapa?: string;
  mensagemFallback?: string;
  className?: string;
}

const ROTULO_METODO: Record<MetodoDistanciaRota, string> = {
  OSRM: 'Rota calculada',
  HAVERSINE_APROXIMADO: 'Distância aproximada',
  INDISPONIVEL: 'Indisponível',
};

const CORES_PADRAO = {
  planejada: '#1554b8',
  aproximada: '#475569',
  observada: '#15803d',
  estimada: '#b45309',
};

const CORES_DALTONISMO = {
  planejada: '#1d4ed8',
  aproximada: '#475569',
  observada: '#0369a1',
  estimada: '#c2410c',
};

const CORES_TRITANOPIA = {
  planejada: '#7e22ce',
  aproximada: '#475569',
  observada: '#0f766e',
  estimada: '#dc2626',
};

const MENSAGENS_RECONSTRUCAO = {
  DESATIVADO: ['Traçado histórico indisponível', 'O roteamento do histórico está desativado até a autorização institucional de um provedor. As posições registradas e lacunas permanecem no mapa.'],
  RETENCAO: ['Reconstrução limitada pela retenção', 'Não reconstruímos posições descartadas. O mapa mantém apenas evidências armazenadas e lacunas.'],
  CONTINUIDADE_INDETERMINADA: ['Continuidade GPS indeterminada', 'Os parâmetros homologados da captura GPS não estão disponíveis. As amostras não foram conectadas e permanecem visíveis com suas lacunas.'],
  SEM_EVIDENCIAS: ['Sem amostras suficientes', 'As evidências registradas permanecem disponíveis; não há pontos suficientes para traçar um percurso rodoviário.'],
  SEM_CORRESPONDENCIA: ['Sem correspondência rodoviária', 'Não foi possível associar as amostras à malha viária. As posições originais e lacunas permanecem disponíveis.'],
  PARCIAL: ['Reconstrução parcial', 'Cada trecho rodoviário permanece separado. As lacunas e amostras sem correspondência não são conectadas.'],
  DISPONIVEL: ['Percurso rodoviário reconstruído', 'Estimativa baseada em amostras GPS; não comprova todas as vias percorridas.'],
} as const;

function obterCoresPorPaletaAtiva() {
  if (typeof document === 'undefined') return CORES_PADRAO;
  const paleta = document.documentElement.getAttribute('data-paleta');
  if (paleta === 'protanopia' || paleta === 'deuteranopia') {
    return CORES_DALTONISMO;
  }
  if (paleta === 'tritanopia') {
    return CORES_TRITANOPIA;
  }
  return CORES_PADRAO;
}

function siglaPontoLista(ponto: PontoRotaMapa, indiceParada: number): string {
  if (ponto.tipo === 'ORIGEM') return 'O';
  if (ponto.tipo === 'DESTINO') return 'D';
  if (ponto.tipo === 'RETORNO') return 'R';
  return String(ponto.ordem ?? indiceParada);
}

function classeBadgePonto(tipo: PontoRotaMapa['tipo']): string {
  if (tipo === 'ORIGEM') return 'bg-navy-900 text-white';
  if (tipo === 'DESTINO' || tipo === 'RETORNO') return 'bg-action-primary text-on-action';
  return 'bg-action-primary text-on-action';
}

export function VisualizadorRotaMapa({
  titulo = 'Visualização da rota',
  subtitulo,
  pontos,
  rotaPlanejada = null,
  historico = null,
  odometro = null,
  identidadeContexto,
  exibicaoMapa = 'aberto',
  alturaMapa = '290px',
  mensagemFallback = 'O mapa interativo não pôde ser carregado neste dispositivo. Todos os pontos, horários e distâncias permanecem disponíveis no resumo abaixo.',
  className,
}: VisualizadorRotaMapaProps) {
  const [expandido, setExpandido] = useState(exibicaoMapa === 'aberto');
  const [conteudoMontado, setConteudoMontado] = useState(exibicaoMapa === 'aberto');
  const [animacaoAberta, setAnimacaoAberta] = useState(exibicaoMapa === 'aberto');
  const [cores, setCores] = useState(obterCoresPorPaletaAtiva);
  const [camadasVisiveis, setCamadasVisiveis] = useState(CAMADAS_INICIAIS);
  const [selecionado, setSelecionado] = useState<ItemSelecionadoMapa | null>(null);
  const [focoManual, setFocoManual] = useState<{
    coordenada: CoordenadaMapa;
    revisao: number;
  } | null>(null);
  const secao = useRef<HTMLElement>(null);
  const acionador = useRef<HTMLElement | null>(null);
  const fecharCard = (restaurarFoco: boolean) => {
    setSelecionado(null);
    setFocoManual(null);
    const botao = acionador.current;
    acionador.current = null;
    if (restaurarFoco && botao?.isConnected && !botao.closest('[inert], [hidden], [aria-hidden="true"]') &&
        (typeof botao.checkVisibility !== 'function' || botao.checkVisibility({ visibilityProperty: true }))) {
      botao.focus({ preventScroll: true });
    }
  };
  const timerFechamentoRef = useRef<number | undefined>(undefined);
  const rafAberturaRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const aberto = exibicaoMapa === 'aberto';
    setExpandido(aberto);
    setConteudoMontado(aberto);
    setAnimacaoAberta(aberto);
  }, [exibicaoMapa]);

  useEffect(() => {
    return () => {
      window.clearTimeout(timerFechamentoRef.current);
      if (rafAberturaRef.current !== undefined) {
        window.cancelAnimationFrame(rafAberturaRef.current);
      }
    };
  }, []);

  const alternarExpansao = (abrir: boolean) => {
    window.clearTimeout(timerFechamentoRef.current);
    if (rafAberturaRef.current !== undefined) {
      window.cancelAnimationFrame(rafAberturaRef.current);
      rafAberturaRef.current = undefined;
    }

    const movimentoReduzido = movimentoReduzidoAtivo();

    setExpandido(abrir);
    if (abrir) {
      setConteudoMontado(true);
      if (movimentoReduzido) {
        setAnimacaoAberta(true);
      } else {
        setAnimacaoAberta(false);
        rafAberturaRef.current = window.requestAnimationFrame(() => {
          rafAberturaRef.current = undefined;
          setAnimacaoAberta(true);
        });
      }
    } else {
      setAnimacaoAberta(false);
      if (movimentoReduzido) {
        setConteudoMontado(false);
      } else {
        timerFechamentoRef.current = window.setTimeout(() => {
          setConteudoMontado(false);
        }, 280);
      }
    }
  };

  // Acompanha trocas dinâmicas de paleta de daltonismo (SCRUM-307)
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const atualizar = () => setCores(obterCoresPorPaletaAtiva());
    const observer = new MutationObserver(atualizar);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-paleta'],
    });
    return () => observer.disconnect();
  }, []);

  // Limpa seleção/foco manual e reinicia camadas visíveis ao trocar de viagem/histórico reutilizando o mesmo componente
  const assinaturaDados = useMemo(() => {
    const assinaturaPontos = pontos
      .map(
        (p) =>
          `${p.id ?? ''}:${p.tipo}:${p.coordenadas?.latitude ?? ''},${p.coordenadas?.longitude ?? ''}`,
      )
      .join('|');
    const assinaturaHistorico = historico
      ? [
          historico.estadoReconstrucao ?? '',
          (historico.checkpoints ?? [])
            .map((cp) => `${cp.id}:${cp.horario}:${cp.coordenadas.latitude},${cp.coordenadas.longitude}`)
            .join('|'),
          (historico.trechos ?? [])
            .map((t) => `${t.id}:${t.tipo}:${t.inicioEm}:${t.fimEm}`)
            .join('|'),
          (historico.lacunas ?? [])
            .map((l) => `${l.id}:${l.inicioEm}:${l.fimEm}`)
            .join('|'),
        ].join('::')
      : '';
    return `${assinaturaPontos}::${assinaturaHistorico}`;
  }, [pontos, historico]);

  const chaveContexto = identidadeContexto ?? assinaturaDados;

  useEffect(() => {
    fecharCard(false);
    setCamadasVisiveis(CAMADAS_INICIAIS);
  }, [chaveContexto]);

  // Permite fechar o card flutuante pela tecla Escape sem fechar um Modal pai (fase de captura)
  useEffect(() => {
    if (!selecionado) return;
    const aoPressionarTecla = (evento: KeyboardEvent) => {
      const elemento = secao.current;
      if (evento.key !== 'Escape' || evento.defaultPrevented || !elemento ||
          elemento.closest('[inert], [hidden], [aria-hidden="true"]') ||
          !elemento.contains(document.activeElement)) return;
      evento.preventDefault();
      evento.stopPropagation();
      fecharCard(true);
    };
    document.addEventListener('keydown', aoPressionarTecla, true);
    return () => document.removeEventListener('keydown', aoPressionarTecla, true);
  }, [selecionado]);

  // Normaliza chave e sigla uma única vez sobre toda a lista para manter paridade exata entre lista e mapa
  const pontosNormalizados = useMemo<PontoRotaNormalizado[]>(() => {
    let contadorParada = 0;
    return pontos.map((ponto, indice) => {
      if (ponto.tipo === 'PARADA') contadorParada += 1;
      return {
        ...ponto,
        chave: ponto.id ?? `ponto-${ponto.tipo}-${indice}`,
        sigla: siglaPontoLista(ponto, contadorParada),
      };
    });
  }, [pontos]);

  const pontosComCoordenadas = useMemo(
    () => pontosNormalizados.filter((ponto) => coordenadaMapaValida(ponto.coordenadas)),
    [pontosNormalizados],
  );

  const decode = useMemo(() => {
    if (!rotaPlanejada?.geometria) return { pontos: [] as CoordenadaMapa[], invalida: false };
    if (rotaPlanejada.formatoGeometria && rotaPlanejada.formatoGeometria !== 'polyline5') {
      return { pontos: [] as CoordenadaMapa[], invalida: true };
    }
    return decodificarPolyline5(rotaPlanejada.geometria);
  }, [rotaPlanejada?.geometria, rotaPlanejada?.formatoGeometria]);

  const roteiroIncompleto = pontosComCoordenadas.length < pontosNormalizados.length;
  const temPolylineValida = !roteiroIncompleto && !decode.invalida && decode.pontos.length >= 2;
  const distanciaPlanejada = !roteiroIncompleto && Number.isFinite(rotaPlanejada?.distanciaMetros)
    ? rotaPlanejada?.distanciaMetros
    : null;

  const rotaPlanejadaGeoJson = useMemo(
    () => (temPolylineValida ? criarFeatureCollectionLinhas([decode.pontos]) : null),
    [temPolylineValida, decode.pontos],
  );

  const checkpointsValidos = useMemo(
    () => (historico?.checkpoints ?? []).filter((cp) => coordenadaMapaValida(cp.coordenadas)),
    [historico?.checkpoints],
  );

  const trechosEstimados = useMemo(
    () =>
      (historico?.trechos ?? [])
        .filter((t) => t.tipo === 'ESTIMADO')
        .flatMap((t) => separarTrechoPorCoordenadasInvalidas(t.pontos)),
    [historico?.trechos],
  );

  const trechosReconstruidos = useMemo(
    () => (historico?.trechos ?? [])
      .filter((t) => t.tipo === 'RECONSTRUIDO')
      .flatMap((t) => separarTrechoPorCoordenadasInvalidas(t.pontos)),
    [historico?.trechos],
  );

  const reconstruidoGeoJson = useMemo(
    () => trechosReconstruidos.length > 0 ? criarFeatureCollectionLinhas(trechosReconstruidos) : null,
    [trechosReconstruidos],
  );

  const estimadoGeoJson = useMemo(
    () => (trechosEstimados.length > 0 ? criarFeatureCollectionLinhas(trechosEstimados) : null),
    [trechosEstimados],
  );

  const circulosPrecisao = (categoria: 'CHECKPOINT' | 'PONTO_PERIODICO') => {
    const features = checkpointsValidos
      .filter((cp) => (cp.categoria === 'PONTO_PERIODICO' || cp.tipo === 'PONTO_PERIODICO') === (categoria === 'PONTO_PERIODICO'))
      .filter(
        (cp) =>
          typeof cp.precisaoMetros === 'number' &&
          Number.isFinite(cp.precisaoMetros) &&
          cp.precisaoMetros > LIMITE_PRECISAO_CIRCULO_METROS,
      )
      .map((cp) => gerarCirculoGeoJson(cp.coordenadas, cp.precisaoMetros!));
    return features.length ? { type: 'FeatureCollection' as const, features } : null;
  };
  const circulosCheckpointsGeoJson = useMemo(() => circulosPrecisao('CHECKPOINT'), [checkpointsValidos]);
  const circulosPeriodicosGeoJson = useMemo(() => circulosPrecisao('PONTO_PERIODICO'), [checkpointsValidos]);

  const lacunas = historico?.lacunas ?? [];

  const enquadramento = useMemo(() => {
    const todasCoords: CoordenadaMapa[] = [
      ...pontosComCoordenadas
        .map((p) => p.coordenadas)
        .filter((c): c is CoordenadaMapa => coordenadaMapaValida(c)),
      ...(temPolylineValida ? decode.pontos : []),
      ...trechosReconstruidos.flat(),
      ...trechosEstimados.flat(),
      ...checkpointsValidos.map((cp) => cp.coordenadas),
    ];
    return calcularLimitesCoordenadas(todasCoords);
  }, [
    pontosComCoordenadas,
    decode.pontos,
    temPolylineValida,
    trechosReconstruidos,
    trechosEstimados,
    checkpointsValidos,
  ]);

  const temCoordenadasParaMapa = Boolean(enquadramento.centroUnico || enquadramento.limites);
  const distanciaOdometroKm = calcularDistanciaOdometroKm(odometro);
  const metodoPlanejado: MetodoDistanciaRota =
    rotaPlanejada?.metodo ??
    (temPolylineValida
      ? 'OSRM'
      : rotaPlanejada?.aproximada
        ? 'HAVERSINE_APROXIMADO'
        : 'INDISPONIVEL');
  const exibirComparativoDistancia =
    typeof distanciaPlanejada === 'number' ||
    distanciaOdometroKm !== null;

  const resumoCompacto = useMemo(() => {
    const nomes = pontos.map((p) => p.rotulo).filter(Boolean);
    const trajeto = nomes.length > 0 ? nomes.join(' → ') : 'Roteiro sem pontos informados';
    const dist =
      typeof distanciaPlanejada === 'number'
        ? ` · ${formatarDistanciaKm(distanciaPlanejada)} (${ROTULO_METODO[metodoPlanejado]})`
        : '';
    return `${trajeto}${dist}`;
  }, [pontos, distanciaPlanejada, metodoPlanejado]);

  const linhaDoTempoGps = useMemo(
    () => ordenarLinhaDoTempoGps(checkpointsValidos, lacunas),
    [checkpointsValidos, lacunas],
  );

  const temPontosPeriodicos = checkpointsValidos.some((cp) => cp.categoria === 'PONTO_PERIODICO' || cp.tipo === 'PONTO_PERIODICO');
  const temCheckpoints = checkpointsValidos.some((cp) => cp.categoria !== 'PONTO_PERIODICO' && cp.tipo !== 'PONTO_PERIODICO');
  const controlesCamada = [
    { chave: 'pontosRoteiro' as const, rotulo: 'Pontos do roteiro', disponivel: pontosComCoordenadas.length > 0 },
    { chave: 'rotaPlanejada' as const, rotulo: 'Rota planejada', disponivel: Boolean(rotaPlanejadaGeoJson) },
    { chave: 'reconstruidos' as const, rotulo: 'Percurso reconstruído', disponivel: trechosReconstruidos.length > 0 },
    { chave: 'estimados' as const, rotulo: 'Trechos estimados', disponivel: trechosEstimados.length > 0 },
    { chave: 'checkpoints' as const, rotulo: 'Checkpoints GPS', disponivel: temCheckpoints },
    { chave: 'periodicos' as const, rotulo: 'Pontos periódicos', disponivel: temPontosPeriodicos },
  ].filter((camada) => camada.disponivel);

  return (
    <section
      ref={secao}
      aria-label={titulo}
      className={cn(
        'flex flex-col rounded-xl border border-border transition-colors duration-200',
        expandido ? 'bg-surface p-4' : 'bg-surface-alt px-3.5 py-3',
        className,
      )}
    >
      {/* Cabeçalho persistente */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-sm font-bold text-text">{titulo}</h3>
          {expandido ? (
            subtitulo && <p className="mt-0.5 text-xs text-text-muted">{subtitulo}</p>
          ) : (
            <p className="truncate text-xs text-text-muted">{resumoCompacto}</p>
          )}
        </div>

        {exibicaoMapa === 'expansivel' && (
          <button
            type="button"
            onClick={() => alternarExpansao(!expandido)}
            aria-expanded={expandido}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-xs font-semibold text-text-strong transition-colors hover:border-primary/50 hover:bg-primary-soft/60 hover:text-primary"
          >
            {!expandido && <MapIcon size={14} aria-hidden="true" />}
            <span>{expandido ? 'Ocultar mapa' : 'Ver mapa da rota'}</span>
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={cn(
                'transition-transform duration-300 ease-out motion-reduce:transition-none',
                expandido && 'rotate-180',
              )}
            />
          </button>
        )}
      </div>

      {/* Área expansível com transição suave de subir e descer */}
      <div
        aria-hidden={!expandido}
        inert={!expandido ? true : undefined}
        className={cn(
          'grid transition-[grid-template-rows,opacity,margin] duration-300 ease-out motion-reduce:transition-none',
          animacaoAberta ? 'mt-3 grid-rows-[1fr] opacity-100' : 'mt-0 grid-rows-[0fr] opacity-0',
        )}
      >
        <div className="overflow-hidden">
          {conteudoMontado && (
            <div className="flex flex-col gap-3">
              {/* Comparativo informativo de distância planejada vs. odômetro (sem alerta por divergência) */}
              {exibirComparativoDistancia && (
                <div
                  className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                  aria-label="Comparativo informativo de distância"
                >
                  {typeof distanciaPlanejada === 'number' && (
                    <div className="rounded-lg border border-border bg-surface-alt px-3 py-2.5">
                      <p className="text-[0.6875rem] font-semibold tracking-wide text-text-muted uppercase">
                        {rotaPlanejada?.aproximada || metodoPlanejado === 'HAVERSINE_APROXIMADO'
                          ? 'Distância estimada'
                          : 'Distância planejada'}
                      </p>
                      <p className="mt-0.5 font-display text-base font-bold text-text">
                        {formatarDistanciaKm(distanciaPlanejada)}
                      </p>
                      <p className="text-[0.6875rem] text-text-muted">
                        Método: {ROTULO_METODO[metodoPlanejado]}
                      </p>
                    </div>
                  )}

                  {distanciaOdometroKm !== null && odometro && (
                    <div className="rounded-lg border border-border bg-surface-alt px-3 py-2.5">
                      <p className="text-[0.6875rem] font-semibold tracking-wide text-text-muted uppercase">
                        Distância por odômetro
                      </p>
                      <p className="mt-0.5 font-display text-base font-bold text-text">
                        {distanciaOdometroKm.toLocaleString('pt-BR', {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        })}{' '}
                        km
                      </p>
                      <p className="text-[0.6875rem] text-text-muted">
                        {odometro.kmInicial?.toLocaleString('pt-BR')} km →{' '}
                        {odometro.kmFinal?.toLocaleString('pt-BR')} km · informativo
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Mensagens compactas preservam lacunas, retenção e a natureza estimada do traçado. */}
              {lacunas.length > 0 && (
                <Alert tone="warning" title="Lacunas no histórico GPS">
                  {`${lacunas.filter((lacuna) => lacuna.origem === 'REGISTRADA').length} registrada(s) e ${lacunas.filter((lacuna) => lacuna.origem === 'INFERIDA').length} inferida(s). Os intervalos permanecem visíveis na linha do tempo e não representam deslocamentos confirmados.`}
                </Alert>
              )}

              {historico?.estadoReconstrucao && (
                <Alert
                  tone={historico.estadoReconstrucao === 'RETENCAO' ? 'warning' : 'info'}
                  title={MENSAGENS_RECONSTRUCAO[historico.estadoReconstrucao][0]}
                >
                  {MENSAGENS_RECONSTRUCAO[historico.estadoReconstrucao][1]}
                </Alert>
              )}

              {roteiroIncompleto && (
                <Alert tone="info" title="Roteiro incompleto">
                  Faltam coordenadas em um ou mais pontos. A sequência está disponível na lista.
                </Alert>
              )}

              {decode.invalida && (
                <Alert tone="info">
                  A geometria salva da rota está inválida e foi ignorada.{' '}
                  Os pontos e a sequência do roteiro permanecem disponíveis, sem uma linha substituta.
                </Alert>
              )}

              {!roteiroIncompleto && pontosComCoordenadas.length >= 2 && !temPolylineValida && (
                <Alert tone="info">
                  Traçado rodoviário indisponível. Os pontos e a sequência são exibidos sem uma linha de substituição.
                </Alert>
              )}

              {!temCoordenadasParaMapa && (
                <Alert tone="info">
                  Nenhum ponto possui coordenadas cadastradas. O mapa foi ocultado e o roteiro segue
                  disponível em texto abaixo.
                </Alert>
              )}

              {/* Mapa interativo (oculto quando há 0 coordenadas válidas) */}
              {temCoordenadasParaMapa && (
                <MapaBase
                  altura={alturaMapa}
                  centroInicial={
                    enquadramento.centroUnico
                      ? {
                          latitude: enquadramento.centroUnico.latitude,
                          longitude: enquadramento.centroUnico.longitude,
                          zoom: 15,
                        }
                      : undefined
                  }
                  centroControlado={
                    focoManual
                      ? {
                          latitude: focoManual.coordenada.latitude,
                          longitude: focoManual.coordenada.longitude,
                          zoom: 15,
                          revisao: focoManual.revisao,
                        }
                      : enquadramento.centroUnico
                        ? {
                            latitude: enquadramento.centroUnico.latitude,
                            longitude: enquadramento.centroUnico.longitude,
                            zoom: 15,
                          }
                        : null
                  }
                  limitesControlados={enquadramento.limites}
                  onClickMapa={() => fecharCard(true)}
                  mensagemFallback={mensagemFallback}
                  tituloAcessivel={`Mapa: ${titulo}`}
                >
                  <Suspense fallback={null}>
                    <CamadasRotaMapaLazy
                      pontosComCoordenadas={pontosComCoordenadas}
                      exibirPontosRoteiro={camadasVisiveis.pontosRoteiro}
                      exibirRotaPlanejada={camadasVisiveis.rotaPlanejada}
                      exibirReconstruido={camadasVisiveis.reconstruidos}
                      exibirEstimado={camadasVisiveis.estimados}
                      exibirCheckpoints={camadasVisiveis.checkpoints}
                      exibirPontosPeriodicos={camadasVisiveis.periodicos}
                      rotaPlanejadaGeoJson={rotaPlanejadaGeoJson}
                      reconstruidoGeoJson={reconstruidoGeoJson}
                      estimadoGeoJson={estimadoGeoJson}
                      circulosCheckpointsGeoJson={circulosCheckpointsGeoJson}
                      circulosPeriodicosGeoJson={circulosPeriodicosGeoJson}
                      checkpoints={checkpointsValidos}
                      selecionado={selecionado}
                      onSelecionar={(item, botao) => {
                        if (!item) {
                          fecharCard(true);
                          return;
                        }
                        acionador.current = botao ?? null;
                        setSelecionado(item);
                        setFocoManual(null);
                      }}
                      cores={cores}
                    />
                  </Suspense>
                </MapaBase>
              )}

              {temCoordenadasParaMapa && controlesCamada.length > 0 && (
                <details className="rounded-lg border border-border bg-surface px-3 py-2">
                  <summary className="cursor-pointer text-xs font-semibold text-text focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none">
                    Camadas do mapa · {controlesCamada.filter((camada) => camadasVisiveis[camada.chave]).length} ativas
                  </summary>
                  <div role="group" aria-label="Controles de camadas do mapa" className="mt-2 flex flex-wrap gap-2">
                    {controlesCamada.map((camada) => (
                      <button
                        key={camada.chave}
                        type="button"
                        aria-pressed={camadasVisiveis[camada.chave]}
                        onClick={() => {
                          const tornarVisivel = !camadasVisiveis[camada.chave];
                          const checkpointSelecionado = selecionado?.tipo === 'checkpoint'
                            ? checkpointsValidos.find((cp) => `cp-${cp.id}` === selecionado.chave)
                            : undefined;
                          const selecionadoNaCamada =
                            (camada.chave === 'pontosRoteiro' && selecionado?.tipo === 'ponto') ||
                            (camada.chave === 'checkpoints' && checkpointSelecionado && checkpointSelecionado.categoria !== 'PONTO_PERIODICO' && checkpointSelecionado.tipo !== 'PONTO_PERIODICO') ||
                            (camada.chave === 'periodicos' && checkpointSelecionado && (checkpointSelecionado.categoria === 'PONTO_PERIODICO' || checkpointSelecionado.tipo === 'PONTO_PERIODICO'));
                          if (!tornarVisivel && selecionadoNaCamada) fecharCard(true);
                          setCamadasVisiveis((atuais) => ({ ...atuais, [camada.chave]: tornarVisivel }));
                        }}
                        className={cn(
                          'min-h-9 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 focus-visible:outline-none',
                          camadasVisiveis[camada.chave]
                            ? 'border-primary bg-primary-soft text-primary'
                            : 'border-border bg-surface text-text-muted hover:bg-surface-alt',
                        )}
                      >
                        {camada.rotulo}
                      </button>
                    ))}
                  </div>
                </details>
              )}

              {/* Legenda semântica (padrões visuais + texto, independente apenas de cor) */}
              {temCoordenadasParaMapa && (
                <div
                  aria-label="Legenda do mapa"
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-surface-alt px-3 py-2 text-xs text-text-secondary"
                >
                  {pontosComCoordenadas.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <img
                        src={PIN_FSPH_URL}
                        alt=""
                        aria-hidden="true"
                        className="h-4 w-4 object-contain"
                      />
                      Pontos do roteiro (FSPH)
                    </span>
                  )}

                  {temPolylineValida && (
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        aria-hidden="true"
                        className="inline-block w-5 border-t-[3px] border-solid"
                        style={{ borderTopColor: cores.planejada }}
                      />
                      Rota planejada (OSRM)
                    </span>
                  )}

                  {trechosReconstruidos.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        aria-hidden="true"
                        className="inline-block w-5 border-t-[3px] border-dashed"
                        style={{ borderTopColor: cores.observada }}
                      />
                      Reconstrução por amostras GPS (não comprova o percurso)
                    </span>
                  )}

                  {trechosEstimados.length > 0 && (
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        aria-hidden="true"
                        className="inline-block w-5 border-t-[3px] border-dotted"
                        style={{ borderTopColor: cores.estimada }}
                      />
                      Trecho rodoviário estimado (não comprova o percurso)
                    </span>
                  )}

                  {(circulosCheckpointsGeoJson || circulosPeriodicosGeoJson) && (
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <span
                        aria-hidden="true"
                        className="inline-block h-3.5 w-3.5 rounded-full border-[1.5px] border-dashed"
                        style={{
                          borderColor: cores.estimada,
                          backgroundColor: `${cores.estimada}26`,
                        }}
                      />
                      Incerteza &gt; {LIMITE_PRECISAO_CIRCULO_METROS}m
                    </span>
                  )}
                </div>
              )}

              {/* Resumo textual acessível (pontos do roteiro + linha do tempo de checkpoints/lacunas) */}
              <div className="flex flex-col gap-3">
                {pontos.length > 0 && (
                  <div className="rounded-lg border border-border bg-surface px-3.5 py-3">
                    <h4 className="mb-2 font-display text-xs font-bold text-text">
                      Pontos do roteiro
                    </h4>
                    <ol className="flex flex-col gap-2">
                      {pontosNormalizados.map((ponto) => {
                        const { chave, sigla } = ponto;
                        const temCoord = coordenadaMapaValida(ponto.coordenadas);
                        const ativo = selecionado?.tipo === 'ponto' && selecionado.chave === chave;

                        return (
                          <li key={`lista-${chave}`}>
                            {temCoord && temCoordenadasParaMapa ? (
                              <button
                                type="button"
                                aria-pressed={ativo}
                                onClick={(evento) => {
                                  if (ativo) {
                                    fecharCard(true);
                                  } else {
                                    acionador.current = evento.currentTarget;
                                    setCamadasVisiveis((atuais) => ({ ...atuais, pontosRoteiro: true }));
                                    setSelecionado({ tipo: 'ponto', chave });
                                    setFocoManual((anterior) => ({
                                      coordenada: ponto.coordenadas!,
                                      revisao: (anterior?.revisao ?? 0) + 1,
                                    }));
                                  }
                                }}
                                className={cn(
                                  'flex w-full cursor-pointer items-start gap-2.5 rounded-lg p-1.5 text-left text-xs text-text-secondary transition-colors hover:bg-primary-soft/60',
                                  ativo && 'bg-primary-soft ring-1 ring-primary/30',
                                )}
                              >
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    'mt-0.5 inline-flex h-[1.375rem] min-w-[1.375rem] shrink-0 items-center justify-center rounded-full px-1 text-[0.6875rem] font-bold',
                                    classeBadgePonto(ponto.tipo),
                                  )}
                                >
                                  {sigla}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="font-semibold text-text">{ponto.rotulo}</p>
                                  <p className="text-[0.75rem] text-text-muted">
                                    {ponto.endereco ??
                                      `${ponto.coordenadas!.latitude.toFixed(6)}, ${ponto.coordenadas!.longitude.toFixed(6)}`}
                                  </p>
                                </div>
                              </button>
                            ) : (
                              <div className="flex items-start gap-2.5 p-1.5 text-xs text-text-secondary">
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    'mt-0.5 inline-flex h-[1.375rem] min-w-[1.375rem] shrink-0 items-center justify-center rounded-full px-1 text-[0.6875rem] font-bold',
                                    classeBadgePonto(ponto.tipo),
                                  )}
                                >
                                  {sigla}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="font-semibold text-text">{ponto.rotulo}</p>
                                  <p className="text-[0.75rem] text-text-muted">
                                    {ponto.endereco ?? 'Sem coordenadas cadastradas'}
                                  </p>
                                </div>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}

                {linhaDoTempoGps.length > 0 && (
                  <div className="rounded-lg border border-border bg-surface px-3.5 py-3">
                    <h4 className="mb-2 font-display text-xs font-bold text-text">
                      Linha do tempo GPS
                    </h4>
                    <ol className="flex flex-col gap-2">
                      {linhaDoTempoGps.map((evento) => {
                        if (evento.tipo === 'lacuna') {
                          const { lacuna } = evento;
                          return (
                            <li
                              key={`lista-lacuna-${lacuna.id}`}
                              className="flex items-start gap-2 rounded-lg border border-dashed border-warning/40 bg-warning-bg px-2.5 py-2 text-xs text-warning"
                            >
                              <WifiOff size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                              <span>
                                <strong>
                                  {lacuna.origem === 'INFERIDA' ? 'Intervalo inferido' : 'Lacuna registrada'} (
                                  {formatarDataHoraCheckpoint(lacuna.inicioEm)}–
                                  {formatarDataHoraCheckpoint(lacuna.fimEm)})
                                </strong>
                                {' · '}
                                {lacuna.motivo ??
                                  'Sem registro de localização neste intervalo (não ligado no mapa)'}
                              </span>
                            </li>
                          );
                        }

                        const cp = evento.checkpoint;
                        const baixaPrecisao = Boolean(cp.baixaPrecisao || (
                          typeof cp.precisaoMetros === 'number' &&
                          cp.precisaoMetros > LIMITE_PRECISAO_CIRCULO_METROS
                        ));
                        const periodico = cp.categoria === 'PONTO_PERIODICO' || cp.tipo === 'PONTO_PERIODICO';
                        const camadaCheckpoint = periodico ? 'periodicos' : 'checkpoints';
                        return (
                          <li
                            key={`lista-cp-${cp.id}`}
                            className="flex items-start gap-2.5 text-xs text-text-secondary"
                          >
                            <button
                              type="button"
                              aria-pressed={selecionado?.tipo === 'checkpoint' && selecionado.chave === `cp-${cp.id}`}
                              onClick={(evento) => {
                                if (selecionado?.tipo === 'checkpoint' && selecionado.chave === `cp-${cp.id}`) {
                                  fecharCard(true);
                                  return;
                                }
                                acionador.current = evento.currentTarget;
                                setCamadasVisiveis((atuais) => ({ ...atuais, [camadaCheckpoint]: true }));
                                setSelecionado({ tipo: 'checkpoint', chave: `cp-${cp.id}` });
                                setFocoManual((anterior) => ({ coordenada: cp.coordenadas, revisao: (anterior?.revisao ?? 0) + 1 }));
                              }}
                              className="flex min-h-11 w-full items-start gap-2.5 rounded-lg p-1.5 text-left text-xs text-text-secondary transition-colors hover:bg-primary-soft/60 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
                            >
                              <span aria-hidden="true" className={cn('mt-1 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border bg-white text-[0.625rem] font-bold', periodico ? 'h-2.5 min-w-2.5 border-2' : 'px-1')}
                                style={{ borderColor: baixaPrecisao ? cores.estimada : cores.observada, color: baixaPrecisao ? cores.estimada : cores.observada }}>
                                {periodico ? '' : cp.simbolo ?? 'G'}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block font-semibold text-text">
                                  {cp.rotulo} · {formatarDataHoraCheckpoint(cp.horario)}
                                </span>
                                <span className="block text-[0.75rem] text-text-muted">
                                  {typeof cp.precisaoMetros === 'number'
                                    ? `Precisão: ±${Math.round(cp.precisaoMetros)}m${baixaPrecisao ? ` · Círculo de incerteza exibido (> ${LIMITE_PRECISAO_CIRCULO_METROS}m)` : ''}`
                                    : 'Precisão não informada'}
                                  {cp.paradaId != null ? ' · Parada vinculada a este histórico' : ''}
                                  {cp.ordemSvoId != null ? ' · Ordem vinculada a este histórico' : ''}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
