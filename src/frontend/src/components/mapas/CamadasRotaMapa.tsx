import { useEffect, useRef, useState } from 'react';
import { Layer, Marker, Source } from 'react-map-gl/maplibre';
import { X } from 'lucide-react';
import { PIN_FSPH_URL } from '../../config/mapas';
import type { CheckpointGpsMapa, PontoRotaMapa } from '../../types/mapa';
import {
  LIMITE_PRECISAO_CIRCULO_METROS,
  formatarDataHoraCheckpoint,
  type GeoJsonFeatureCollectionLinhas,
  type GeoJsonFeatureCollectionPoligonos,
} from '../../utils/geometriaRota';

const LARGURA_OBSERVADO = 4.5;
const LARGURA_HALO_OBSERVADO = 7.5;
const TRACEJADO_OBSERVADO = [4, 4, 1, 4];
// MapLibre mede o tracejado em unidades da largura de cada linha.
const TRACEJADO_HALO_OBSERVADO = TRACEJADO_OBSERVADO.map(
  (parte) => parte * LARGURA_OBSERVADO / LARGURA_HALO_OBSERVADO,
);

export interface PontoRotaNormalizado extends PontoRotaMapa {
  chave: string;
  sigla: string;
}

export interface ItemSelecionadoMapa {
  tipo: 'ponto' | 'checkpoint';
  chave: string;
}

export interface CamadasRotaMapaProps {
  pontosComCoordenadas: PontoRotaNormalizado[];
  exibirPontosRoteiro: boolean;
  exibirRotaPlanejada: boolean;
  exibirObservado: boolean;
  exibirEstimado: boolean;
  exibirCheckpoints: boolean;
  exibirPontosPeriodicos: boolean;
  rotaPlanejadaGeoJson: GeoJsonFeatureCollectionLinhas | null;
  ligacaoAproximadaGeoJson: GeoJsonFeatureCollectionLinhas | null;
  observadoGeoJson: GeoJsonFeatureCollectionLinhas | null;
  estimadoGeoJson: GeoJsonFeatureCollectionLinhas | null;
  rotaEstimadaGeoJson: GeoJsonFeatureCollectionLinhas | null;
  circulosIncertezaGeoJson: GeoJsonFeatureCollectionPoligonos | null;
  checkpoints: CheckpointGpsMapa[];
  selecionado: ItemSelecionadoMapa | null;
  onSelecionar: (item: ItemSelecionadoMapa | null, botao?: HTMLButtonElement) => void;
  cores: {
    planejada: string;
    aproximada: string;
    observada: string;
    estimada: string;
  };
}

function corBadgePonto(ponto: PontoRotaMapa, corPlanejada: string): string {
  if (ponto.tipo === 'ORIGEM') return '#0e172e';
  if (ponto.tipo === 'DESTINO' || ponto.tipo === 'RETORNO') return '#1554b8';
  return corPlanejada;
}

function pontosCoincidentes(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): boolean {
  // ~25 metros: identifica marcadores próximos para deslocá-los apenas na tela.
  return (
    Math.abs(a.latitude - b.latitude) < 0.00025 && Math.abs(a.longitude - b.longitude) < 0.00025
  );
}

function deslocamentoVisualCheckpoint(
  checkpoint: CheckpointGpsMapa,
  checkpoints: CheckpointGpsMapa[],
  pontos: PontoRotaNormalizado[],
): { x: number; y: number } {
  const grupo = checkpoints.filter((outro) => pontosCoincidentes(checkpoint.coordenadas, outro.coordenadas));
  const colideComRoteiro = pontos.some((ponto) =>
    ponto.coordenadas && pontosCoincidentes(ponto.coordenadas, checkpoint.coordenadas),
  );
  if (grupo.length === 1 && !colideComRoteiro) return { x: 0, y: 0 };
  const indice = Math.max(0, grupo.findIndex((outro) => outro.id === checkpoint.id));
  const total = Math.max(grupo.length, colideComRoteiro ? 2 : 1);
  const angulo = (indice / total) * Math.PI * 2 - Math.PI / 2;
  const raio = Math.min(34, 24 + Math.max(0, grupo.length - 2) * 3);
  return { x: Math.round(Math.cos(angulo) * raio), y: Math.round(Math.sin(angulo) * raio) };
}

export default function CamadasRotaMapa({
  pontosComCoordenadas,
  exibirPontosRoteiro,
  exibirRotaPlanejada,
  exibirObservado,
  exibirEstimado,
  exibirCheckpoints,
  exibirPontosPeriodicos,
  rotaPlanejadaGeoJson,
  ligacaoAproximadaGeoJson,
  observadoGeoJson,
  estimadoGeoJson,
  rotaEstimadaGeoJson,
  circulosIncertezaGeoJson,
  checkpoints,
  selecionado,
  onSelecionar,
  cores,
}: CamadasRotaMapaProps) {
  const dialogoAtivoRef = useRef<HTMLDivElement | null>(null);
  const [popupAbaixoDoMarcador, setPopupAbaixoDoMarcador] = useState(false);
  useEffect(() => {
    const card = dialogoAtivoRef.current;
    if (selecionado && card?.isConnected && !card.closest('[inert], [hidden], [aria-hidden="true"]')) {
      card.focus({ preventScroll: true });
      const mapa = card.closest('.maplibregl-map')?.getBoundingClientRect();
      const marcador = card.closest('.maplibregl-marker')?.getBoundingClientRect();
      setPopupAbaixoDoMarcador(Boolean(mapa && marcador && marcador.top - card.offsetHeight - 8 < mapa.top));
    } else {
      setPopupAbaixoDoMarcador(false);
    }
  }, [selecionado]);

  const temHistorico = Boolean(
    (observadoGeoJson && observadoGeoJson.features.length > 0) ||
    (estimadoGeoJson && estimadoGeoJson.features.length > 0) ||
    (rotaEstimadaGeoJson && rotaEstimadaGeoJson.features.length > 0) ||
    checkpoints.length > 0,
  );

  const checkpointsVisiveis = checkpoints.filter((cp) =>
    cp.categoria === 'PONTO_PERIODICO' || cp.tipo === 'PONTO_PERIODICO'
      ? exibirPontosPeriodicos
      : exibirCheckpoints,
  );

  return (
    <>
      {/* Círculos de incerteza (> 150m) abaixo das linhas */}
      {(exibirCheckpoints || exibirPontosPeriodicos) && circulosIncertezaGeoJson && circulosIncertezaGeoJson.features.length > 0 && (
        <Source id="rota-incerteza" type="geojson" data={circulosIncertezaGeoJson}>
          <Layer
            id="rota-incerteza-fill"
            type="fill"
            paint={{
              'fill-color': cores.estimada,
              'fill-opacity': 0.16,
            }}
          />
          <Layer
            id="rota-incerteza-borda"
            type="line"
            paint={{
              'line-color': cores.estimada,
              'line-width': 1.5,
              'line-dasharray': [4, 3],
            }}
          />
        </Source>
      )}

      {/* Rota planejada OSRM (linha sólida com halo de contraste) */}
      {exibirRotaPlanejada && rotaPlanejadaGeoJson && rotaPlanejadaGeoJson.features.length > 0 && (
        <Source id="rota-planejada" type="geojson" data={rotaPlanejadaGeoJson}>
          <Layer
            id="rota-planejada-halo"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': '#ffffff',
              'line-width': 7.5,
              'line-opacity': temHistorico ? 0.55 : 0.9,
            }}
          />
          <Layer
            id="rota-planejada-linha"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': cores.planejada,
              'line-width': 4.5,
              'line-opacity': temHistorico ? 0.45 : 1,
            }}
          />
        </Source>
      )}

      {/* Ligação aproximada (sem polyline5 — linha tracejada longa) */}
      {exibirRotaPlanejada && ligacaoAproximadaGeoJson && ligacaoAproximadaGeoJson.features.length > 0 && (
        <Source id="rota-aproximada" type="geojson" data={ligacaoAproximadaGeoJson}>
          <Layer
            id="rota-aproximada-halo"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': '#ffffff',
              'line-width': 6,
              'line-opacity': 0.75,
            }}
          />
          <Layer
            id="rota-aproximada-linha"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': cores.aproximada,
              'line-width': 3.5,
              'line-dasharray': [4, 3],
            }}
          />
        </Source>
      )}

      {/* Trechos estimados do histórico (linha pontilhada) */}
      {exibirEstimado && estimadoGeoJson && estimadoGeoJson.features.length > 0 && (
        <Source id="rota-estimada" type="geojson" data={estimadoGeoJson}>
          <Layer
            id="rota-estimada-linha"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': cores.estimada,
              'line-width': 3.5,
              'line-dasharray': [1, 2.5],
            }}
          />
        </Source>
      )}

      {exibirEstimado && rotaEstimadaGeoJson && rotaEstimadaGeoJson.features.length > 0 && (
        <Source id="rota-estimada-local" type="geojson" data={rotaEstimadaGeoJson}>
          <Layer
            id="rota-estimada-local-linha"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': cores.estimada,
              'line-width': 3.5,
              'line-dasharray': [2, 2],
            }}
          />
        </Source>
      )}

      {/* Traço e ponto: os intervalos mantêm o planejado visível quando ambos coincidem. */}
      {exibirObservado && observadoGeoJson && observadoGeoJson.features.length > 0 && (
        <Source id="rota-observada" type="geojson" data={observadoGeoJson}>
          <Layer
            id="rota-observada-halo"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': '#ffffff',
              'line-width': LARGURA_HALO_OBSERVADO,
              'line-opacity': 0.88,
              'line-dasharray': TRACEJADO_HALO_OBSERVADO,
            }}
          />
          <Layer
            id="rota-observada-linha"
            type="line"
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{
              'line-color': cores.observada,
              'line-width': LARGURA_OBSERVADO,
              'line-dasharray': TRACEJADO_OBSERVADO,
            }}
          />
        </Source>
      )}

      {/* Evidências GPS permanecem independentes dos pins planejados. */}
      {checkpointsVisiveis.map((cp) => {
        const baixaPrecisao = Boolean(cp.baixaPrecisao || (
          typeof cp.precisaoMetros === 'number' &&
          cp.precisaoMetros > LIMITE_PRECISAO_CIRCULO_METROS
        ));
        const precisaoTexto =
          typeof cp.precisaoMetros === 'number' ? `±${Math.round(cp.precisaoMetros)}m` : null;
        const chave = `cp-${cp.id}`;
        const ativo = selecionado?.tipo === 'checkpoint' && selecionado.chave === chave;

        const deslocamento = deslocamentoVisualCheckpoint(cp, checkpointsVisiveis, pontosComCoordenadas);
        const periodico = cp.categoria === 'PONTO_PERIODICO' || cp.tipo === 'PONTO_PERIODICO';

        return (
          <Marker
            key={`checkpoint-${cp.id}`}
            latitude={cp.coordenadas.latitude}
            longitude={cp.coordenadas.longitude}
            anchor="center"
            style={{ zIndex: ativo ? 50 : 25 }}
          >
            <div className="relative flex items-center justify-center" style={{ transform: `translate(${deslocamento.x}px, ${deslocamento.y}px)` }}>
              {ativo && (
                <div
                  ref={dialogoAtivoRef}
                  tabIndex={-1}
                  role="dialog"
                  aria-label={`Detalhes do registro GPS ${cp.rotulo}`}
                  className={`absolute left-1/2 z-40 mb-2 w-56 -translate-x-1/2 rounded-lg border border-border bg-surface p-2.5 text-left text-xs text-text shadow-lg focus:outline-none ${popupAbaixoDoMarcador ? 'top-full mt-2' : 'bottom-full'}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display leading-snug font-bold text-text">{cp.rotulo}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelecionar(null);
                      }}
                      aria-label="Fechar detalhes do checkpoint"
                      className="rounded p-0.5 text-text-muted hover:bg-surface-alt hover:text-text"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                  <p className="mt-1 text-[0.6875rem] text-text-secondary">
                    Horário: <strong>{formatarDataHoraCheckpoint(cp.horario)}</strong>
                    {precisaoTexto ? ` · Precisão: ${precisaoTexto}` : ''}
                  </p>
                  {cp.paradaId != null && <p className="mt-0.5 text-[0.6875rem] text-text-secondary">Parada vinculada a este histórico</p>}
                  {cp.ordemSvoId != null && <p className="mt-0.5 text-[0.6875rem] text-text-secondary">Ordem vinculada a este histórico</p>}
                  {baixaPrecisao && (
                    <p className="mt-0.5 text-[0.6875rem] font-medium text-amber-800">
                      Círculo de incerteza exibido (&gt; {LIMITE_PRECISAO_CIRCULO_METROS}m)
                    </p>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelecionar(ativo ? null : { tipo: 'checkpoint', chave }, e.currentTarget);
                }}
                title={`${cp.rotulo} (${formatarDataHoraCheckpoint(cp.horario)}${precisaoTexto ? `, ${precisaoTexto}` : ''})`}
                aria-label={`${periodico ? 'Ponto periódico' : 'Checkpoint'} ${cp.rotulo}, ${formatarDataHoraCheckpoint(cp.horario)}${precisaoTexto ? `, precisão ${precisaoTexto}` : ''}`}
                aria-expanded={ativo}
                className={`${periodico ? 'h-2.5 w-2.5' : 'inline-flex h-7 min-w-7 items-center justify-center px-1 text-[0.625rem] font-bold'} cursor-pointer rounded-full border-2 border-white shadow-sm transition-transform hover:scale-125 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 focus-visible:outline-none ${ativo ? 'scale-125 ring-2 ring-primary' : ''}`}
                style={{
                  backgroundColor: baixaPrecisao ? cores.estimada : '#ffffff',
                  color: baixaPrecisao ? cores.estimada : cores.observada,
                  borderColor: baixaPrecisao ? cores.estimada : cores.observada,
                }}
              >{periodico ? null : cp.simbolo ?? 'G'}</button>
            </div>
          </Marker>
        );
      })}

      {/* Pins FSPH oficiais (Origem, Paradas numeradas 1..N, Destino/Retorno) */}
      {exibirPontosRoteiro && pontosComCoordenadas.map((ponto) => {
        if (!ponto.coordenadas) return null;
        const corBadge = corBadgePonto(ponto, cores.planejada);
        const { chave, sigla } = ponto;
        const ativo = selecionado?.tipo === 'ponto' && selecionado.chave === chave;

        return (
          <Marker
            key={chave}
            latitude={ponto.coordenadas.latitude}
            longitude={ponto.coordenadas.longitude}
            anchor="bottom"
            style={{ zIndex: ativo ? 35 : 20 }}
          >
            <div className="relative inline-flex items-end select-none">
              {ativo && (
                <div
                  ref={dialogoAtivoRef}
                  tabIndex={-1}
                  role="dialog"
                  aria-label={`Detalhes do ponto ${ponto.rotulo}`}
                  className={`absolute left-1/2 z-40 mb-2 w-64 -translate-x-1/2 rounded-lg border border-border bg-surface p-2.5 text-left text-xs text-text shadow-lg focus:outline-none ${popupAbaixoDoMarcador ? 'top-full mt-2' : 'bottom-full'}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display leading-snug font-bold text-text">{ponto.rotulo}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelecionar(null);
                      }}
                      aria-label="Fechar detalhes do ponto"
                      className="rounded p-0.5 text-text-muted hover:bg-surface-alt hover:text-text"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                  {ponto.endereco && (
                    <p className="mt-1 text-[0.6875rem] leading-snug text-text-secondary">
                      {ponto.endereco}
                    </p>
                  )}
                  <p className="mt-1 font-mono text-[0.6875rem] text-text-muted">
                    {ponto.coordenadas.latitude.toFixed(5)},{' '}
                    {ponto.coordenadas.longitude.toFixed(5)}
                  </p>

                </div>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelecionar(ativo ? null : { tipo: 'ponto', chave }, e.currentTarget);
                }}
                title={`${ponto.rotulo}${ponto.endereco ? `: ${ponto.endereco}` : ''}`}
                aria-label={`Ver detalhes de ${ponto.rotulo}`}
                aria-expanded={ativo}
                className="group relative inline-flex cursor-pointer items-end rounded-md focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 focus-visible:outline-none"
              >
                <img
                  src={PIN_FSPH_URL}
                  alt={`${ponto.rotulo}${ponto.endereco ? `: ${ponto.endereco}` : ''}`}
                  className={`h-9 w-9 drop-shadow-md transition-transform group-hover:scale-110 ${ativo ? 'scale-110' : ''}`}
                  draggable={false}
                />
                <span
                  aria-hidden="true"
                  className="absolute -top-1 -right-1 inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full border-2 border-white px-1 text-[0.625rem] font-bold text-white shadow-xs"
                  style={{ backgroundColor: corBadge }}
                >
                  {sigla}
                </span>
              </button>
            </div>
          </Marker>
        );
      })}
    </>
  );
}
