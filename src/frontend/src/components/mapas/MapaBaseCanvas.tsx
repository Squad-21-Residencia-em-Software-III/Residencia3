import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import Map, { Marker, NavigationControl, type MapRef } from 'react-map-gl/maplibre';
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  ATRIBUICOES_MAPA,
  CENTRO_PADRAO_SERGIPE,
  PIN_FSPH_URL,
  obterEstiloMapa,
  type CoordenadaMapa,
  type TemaMapa,
  type VisaoInicialMapa,
} from '../../config/mapas';
import { movimentoReduzidoAtivo } from '../../utils/geometriaRota';

// O Vite publica o worker e suas dependências junto aos chunks do build.
setWorkerUrl(workerUrl);

export const LIMITE_CARREGAMENTO_MAPA_MS = 12_000;

export interface MarcadorMapaPadrao extends CoordenadaMapa {
  titulo?: string;
}

export type LimitesMapa = [[number, number], [number, number]];

export interface CentroControladoMapa extends Partial<VisaoInicialMapa> {
  /** Incremento opcional para re-centralizar no mesmo ponto após o usuário mover o mapa. */
  revisao?: number;
}

export interface MapaBaseCanvasProps {
  centroInicial?: Partial<VisaoInicialMapa>;
  /** Quando atualizado, centraliza o mapa suavemente no novo ponto (sem bloquear pan/zoom do usuário). */
  centroControlado?: CentroControladoMapa | null;
  /** Quando informado, enquadra todos os pontos via `fitBounds` (respeitando `prefers-reduced-motion`). */
  limitesControlados?: LimitesMapa | null;
  paddingLimites?: number;
  marcadorPadrao?: MarcadorMapaPadrao | null;
  marcadorArrastavel?: boolean;
  onDragEndMarcador?: (coordenada: CoordenadaMapa) => void;
  onClickMapa?: (coordenada: CoordenadaMapa) => void;
  altura?: string;
  tema?: TemaMapa;
  tituloAcessivel?: string;
  tentativa?: number;
  onErroCarregamento?: () => void;
  onCarregamentoConcluido?: () => void;
  children?: ReactNode;
}

export default function MapaBaseCanvas({
  centroInicial,
  centroControlado,
  limitesControlados = null,
  paddingLimites = 48,
  marcadorPadrao,
  marcadorArrastavel = false,
  onDragEndMarcador,
  onClickMapa,
  altura = '320px',
  tema = 'claro',
  tituloAcessivel = 'Mapa interativo da frota FSPH',
  tentativa = 0,
  onErroCarregamento,
  onCarregamentoConcluido,
  children,
}: MapaBaseCanvasProps) {
  const latitude =
    centroControlado?.latitude ??
    centroInicial?.latitude ??
    marcadorPadrao?.latitude ??
    CENTRO_PADRAO_SERGIPE.latitude;
  const longitude =
    centroControlado?.longitude ??
    centroInicial?.longitude ??
    marcadorPadrao?.longitude ??
    CENTRO_PADRAO_SERGIPE.longitude;
  const zoom = centroControlado?.zoom ?? centroInicial?.zoom ?? CENTRO_PADRAO_SERGIPE.zoom;
  const estiloMapa = obterEstiloMapa(tema);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapaRef = useRef<MapRef | null>(null);
  const carregamento = useRef({ estiloPronto: false, recebeuTile: false, perdeuContexto: false });
  const prazo = useRef<number | undefined>(undefined);
  const removerListeners = useRef<(() => void) | undefined>(undefined);
  const aoFalhar = useRef(onErroCarregamento);
  const aoConcluir = useRef(onCarregamentoConcluido);
  const falhaComunicada = useRef(false);
  const prontoComunicado = useRef(false);
  const ultimaTentativa = useRef(tentativa);

  useEffect(() => {
    aoFalhar.current = onErroCarregamento;
    aoConcluir.current = onCarregamentoConcluido;
  }, [onErroCarregamento, onCarregamentoConcluido]);

  const cancelarPrazo = useCallback(() => {
    window.clearTimeout(prazo.current);
    prazo.current = undefined;
  }, []);
  const reportarFalha = useCallback(() => {
    if (falhaComunicada.current) return;
    falhaComunicada.current = true;
    prontoComunicado.current = false;
    cancelarPrazo();
    aoFalhar.current?.();
  }, [cancelarPrazo]);
  const aguardar = useCallback(
    (mapaRecuperado: () => boolean) => {
      if (prazo.current !== undefined) return;
      prazo.current = window.setTimeout(() => {
        prazo.current = undefined;
        if (!mapaRecuperado()) reportarFalha();
      }, LIMITE_CARREGAMENTO_MAPA_MS);
    },
    [reportarFalha],
  );
  const recuperado = useCallback(() => {
    const { estiloPronto, recebeuTile, perdeuContexto } = carregamento.current;
    return estiloPronto && recebeuTile && !perdeuContexto;
  }, []);
  const liberarPrazoSeRecuperado = useCallback(() => {
    if (!recuperado()) return;
    cancelarPrazo();
    if (prontoComunicado.current) return;
    prontoComunicado.current = true;
    falhaComunicada.current = false;
    aoConcluir.current?.();
  }, [cancelarPrazo, recuperado]);
  const registrarEstilo = useCallback(() => {
    carregamento.current.estiloPronto = true;
    liberarPrazoSeRecuperado();
  }, [liberarPrazoSeRecuperado]);

  const registrarMapa = useCallback(
    (referencia: MapRef | null) => {
      mapaRef.current = referencia;
      removerListeners.current?.();
      removerListeners.current = undefined;
      if (!referencia) return;
      const mapa = referencia.getMap();

      const perdeuContexto = () => {
        carregamento.current = { estiloPronto: false, recebeuTile: false, perdeuContexto: true };
        cancelarPrazo();
        aguardar(recuperado);
      };
      const restaurouContexto = () => {
        carregamento.current.perdeuContexto = false;
        if (mapa.isStyleLoaded()) registrarEstilo();
        liberarPrazoSeRecuperado();
      };

      mapa.on('style.load', registrarEstilo);
      mapa.on('webglcontextlost', perdeuContexto);
      mapa.on('webglcontextrestored', restaurouContexto);
      removerListeners.current = () => {
        mapa.off('style.load', registrarEstilo);
        mapa.off('webglcontextlost', perdeuContexto);
        mapa.off('webglcontextrestored', restaurouContexto);
      };
    },
    [aguardar, cancelarPrazo, liberarPrazoSeRecuperado, recuperado, registrarEstilo],
  );

  useEffect(() => {
    const mapa = mapaRef.current?.getMap();
    const tentandoNovamente = ultimaTentativa.current !== tentativa;
    ultimaTentativa.current = tentativa;
    falhaComunicada.current = false;
    prontoComunicado.current = false;
    carregamento.current.estiloPronto = !tentandoNovamente && !!mapa?.isStyleLoaded();
    carregamento.current.recebeuTile = false;
    if (tentandoNovamente) mapa?.setStyle(estiloMapa, { diff: false });
    aguardar(recuperado);
    return cancelarPrazo;
  }, [estiloMapa, tentativa, aguardar, cancelarPrazo, recuperado]);

  const latControlada = centroControlado?.latitude;
  const lonControlada = centroControlado?.longitude;
  const zoomControlado = centroControlado?.zoom;
  const revisaoCentro = centroControlado?.revisao;

  useEffect(() => {
    if (latControlada === undefined || lonControlada === undefined) return;
    const instancia = mapaRef.current;
    if (!instancia) return;
    const movimentoReduzido = movimentoReduzidoAtivo();
    const opcoes = {
      center: [lonControlada, latControlada] as [number, number],
      ...(zoomControlado !== undefined ? { zoom: zoomControlado } : {}),
    };
    if (movimentoReduzido && typeof instancia.jumpTo === 'function') {
      instancia.jumpTo(opcoes);
    } else if (typeof instancia.flyTo === 'function') {
      instancia.flyTo({ ...opcoes, duration: 350 });
    }
  }, [latControlada, lonControlada, zoomControlado, revisaoCentro]);

  const limitesRef = useRef<LimitesMapa | null>(limitesControlados);
  limitesRef.current = limitesControlados;

  const aplicarFitBounds = useCallback(
    (limites: LimitesMapa | null) => {
      if (!limites) return;
      const instancia = mapaRef.current;
      if (!instancia || typeof instancia.fitBounds !== 'function') return;
      const movimentoReduzido = movimentoReduzidoAtivo();
      instancia.fitBounds(limites, {
        padding: paddingLimites,
        maxZoom: 16,
        duration: movimentoReduzido ? 0 : 350,
      });
    },
    [paddingLimites],
  );

  const chaveLimites = limitesControlados ? JSON.stringify(limitesControlados) : null;

  useEffect(() => {
    if (!chaveLimites) return;
    aplicarFitBounds(limitesRef.current);
  }, [chaveLimites, aplicarFitBounds]);

  useEffect(() => {
    const elemento = containerRef.current;
    if (!elemento || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      mapaRef.current?.resize?.();
    });
    observer.observe(elemento);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative isolate w-full overflow-hidden rounded-xl border border-border bg-neutral-bg"
      style={{ height: altura }}
      role="region"
      aria-label={tituloAcessivel}
    >
      <Map
        ref={registrarMapa}
        initialViewState={{ latitude, longitude, zoom }}
        mapStyle={estiloMapa}
        // Uma falha ao trocar o estilo não deve deixar o estilo anterior contar como carregado.
        styleDiffing={false}
        style={{ width: '100%', height: '100%' }}
        attributionControl={false}
        onClick={
          onClickMapa
            ? (evento) => {
                onClickMapa({
                  latitude: evento.lngLat.lat,
                  longitude: evento.lngLat.lng,
                });
              }
            : undefined
        }
        onLoad={() => {
          registrarEstilo();
          aplicarFitBounds(limitesRef.current);
        }}
        onSourceData={(evento) => {
          if (
            evento.tile?.hasData() &&
            (evento.source?.type === 'vector' || evento.source?.type === 'raster')
          ) {
            carregamento.current.recebeuTile = true;
            liberarPrazoSeRecuperado();
          }
        }}
        onError={(evento) => {
          const mapa = evento.target;
          if (!mapa) {
            reportarFalha();
            return;
          }
          // Preserve tiles que ainda renderizam durante falhas de rede ou de recursos.
          if (recuperado()) {
            aguardar(() => !!mapa.isStyleLoaded() && mapa.queryRenderedFeatures().length > 0);
          }
        }}
      >
        <NavigationControl position="top-right" showCompass={false} />

        {marcadorPadrao && (
          <Marker
            latitude={marcadorPadrao.latitude}
            longitude={marcadorPadrao.longitude}
            anchor="bottom"
            draggable={marcadorArrastavel}
            onDragEnd={
              onDragEndMarcador
                ? (evento) => {
                    onDragEndMarcador({
                      latitude: evento.lngLat.lat,
                      longitude: evento.lngLat.lng,
                    });
                  }
                : undefined
            }
          >
            <img
              src={PIN_FSPH_URL}
              alt={marcadorPadrao.titulo ?? 'Localização marcada no mapa'}
              className={`h-9 w-9 drop-shadow-md select-none ${marcadorArrastavel ? 'cursor-grab active:cursor-grabbing' : ''}`}
              draggable={false}
            />
          </Marker>
        )}

        {children}
      </Map>

      <div
        className="pointer-events-auto absolute right-2 bottom-2 z-50 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-surface px-2 py-1 text-[11px] text-text-strong shadow-sm backdrop-blur-xs"
        aria-label="Atribuições cartográficas"
      >
        {ATRIBUICOES_MAPA.map((item, indice) => (
          <span key={item.nome} className="inline-flex items-center gap-1">
            {indice > 0 && <span aria-hidden="true">·</span>}
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-text-subtle underline-offset-2 hover:text-text"
            >
              {item.nome}
            </a>
          </span>
        ))}
      </div>
    </div>
  );
}
