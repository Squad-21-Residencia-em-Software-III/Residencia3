import { Modal } from '../ui/Modal';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VisualizadorRotaMapa } from './VisualizadorRotaMapa';
import type { HistoricoGeograficoMapa, PontoRotaMapa, RotaPlanejadaMapa } from '../../types/mapa';
import * as suporteWebgl from '../../utils/suporteWebgl';
import {
  geometriasRotaAracajuSintetica,
  historicoAracajuSintetico,
  pontosRotaAracajuSintetica,
  rotaPlanejadaAracajuSintetica,
} from '../../fixtures/rotaAracajuSintetica';

function codificarValorPolyline5(valor: number): string {
  let v = valor < 0 ? ~(valor << 1) : valor << 1;
  let saida = '';
  while (v >= 0x20) {
    saida += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    v >>= 5;
  }
  saida += String.fromCharCode(v + 63);
  return saida;
}

function codificarPolyline5(pontos: { latitude: number; longitude: number }[]): string {
  let anteriorLat = 0;
  let anteriorLon = 0;
  let encoded = '';
  for (const ponto of pontos) {
    const lat = Math.round(ponto.latitude * 1e5);
    const lon = Math.round(ponto.longitude * 1e5);
    encoded += codificarValorPolyline5(lat - anteriorLat);
    encoded += codificarValorPolyline5(lon - anteriorLon);
    anteriorLat = lat;
    anteriorLon = lon;
  }
  return encoded;
}

// Fixture sintética (dados fictícios em Aracaju/SE)
const PONTOS_FIXTURE: PontoRotaMapa[] = [
  {
    id: 'orig',
    tipo: 'ORIGEM',
    rotulo: 'HEMOSE — Origem Sintética',
    endereco: 'Av. Tancredo Neves, Aracaju - SE',
    coordenadas: { latitude: -10.9472, longitude: -37.0731 },
  },
  {
    id: 'p1',
    tipo: 'PARADA',
    ordem: 1,
    rotulo: 'Parada 1 — Unidade Sintética A',
    endereco: 'Rua Capucho, 100',
    coordenadas: { latitude: -10.931, longitude: -37.065 },
  },
  {
    id: 'p2',
    tipo: 'PARADA',
    ordem: 2,
    rotulo: 'Parada 2 — Unidade Sintética B',
    endereco: 'Av. Augusto Franco, 500',
    coordenadas: { latitude: -10.922, longitude: -37.058 },
  },
  {
    id: 'dest',
    tipo: 'DESTINO',
    rotulo: 'LACEN — Destino Sintético',
    endereco: 'Av. Beira Mar, Aracaju - SE',
    coordenadas: { latitude: -10.9167, longitude: -37.0512 },
  },
];

const POLYLINE_VALIDA = codificarPolyline5([
  { latitude: -10.9472, longitude: -37.0731 },
  { latitude: -10.931, longitude: -37.065 },
  { latitude: -10.922, longitude: -37.058 },
  { latitude: -10.9167, longitude: -37.0512 },
]);

const ROTA_PLANEJADA_OSRM: RotaPlanejadaMapa = {
  geometria: POLYLINE_VALIDA,
  formatoGeometria: 'polyline5',
  distanciaMetros: 14800,
  metodo: 'OSRM',
  aproximada: false,
};

const HISTORICO_FIXTURE: HistoricoGeograficoMapa = {
  checkpoints: [
    {
      id: 'cp-1',
      rotulo: 'Saída',
      horario: '2026-11-28T08:05:00-03:00',
      coordenadas: { latitude: -10.9472, longitude: -37.0731 },
      precisaoMetros: 18,
      tipo: 'SAIDA',
    },
    {
      id: 'cp-2',
      rotulo: 'Retomada do sinal',
      horario: '2026-11-28T08:41:00-03:00',
      coordenadas: { latitude: -10.922, longitude: -37.058 },
      precisaoMetros: 220,
      tipo: 'INTERMEDIARIO',
    },
    {
      id: 'cp-3',
      rotulo: 'Chegada',
      horario: '2026-11-28T08:58:00-03:00',
      coordenadas: { latitude: -10.9167, longitude: -37.0512 },
      precisaoMetros: 12,
      tipo: 'CHEGADA',
    },
    {
      id: 'pt-1',
      rotulo: 'Ponto periódico',
      horario: '2026-11-28T08:46:00-03:00',
      coordenadas: { latitude: -10.919, longitude: -37.054 },
      precisaoMetros: 180,
      categoria: 'PONTO_PERIODICO',
      tipo: 'PONTO_PERIODICO',
    },
  ],
  trechos: [
    {
      id: 'obs-1',
      tipo: 'RECONSTRUIDO',
      origemEstimativa: 'AMOSTRAS_DENSAS',
      metodo: 'OSRM_MATCH',
      inicioEm: '2026-11-28T08:05:00-03:00',
      fimEm: '2026-11-28T08:21:00-03:00',
      distanciaMetros: 4100,
      confianca: 0.91,
      pontos: [
        { latitude: -10.9472, longitude: -37.0731 },
        { latitude: -10.935, longitude: -37.068 },
      ],
    },
    {
      id: 'est-1',
      tipo: 'ESTIMADO',
      origemEstimativa: 'EVIDENCIAS_ESPARSAS',
      metodo: 'OSRM_ROUTE',
      inicioEm: '2026-11-28T08:41:00-03:00',
      fimEm: '2026-11-28T08:46:00-03:00',
      distanciaMetros: 800,
      confianca: null,
      pontos: [
        { latitude: -10.922, longitude: -37.058 },
        { latitude: -10.919, longitude: -37.054 },
      ],
    },
    {
      id: 'obs-2',
      tipo: 'RECONSTRUIDO',
      origemEstimativa: 'AMOSTRAS_DENSAS',
      metodo: 'OSRM_MATCH',
      inicioEm: '2026-11-28T08:46:00-03:00',
      fimEm: '2026-11-28T08:58:00-03:00',
      distanciaMetros: 2300,
      confianca: 0.87,
      pontos: [
        { latitude: -10.919, longitude: -37.054 },
        { latitude: -10.9167, longitude: -37.0512 },
      ],
    },
  ],
  estadoReconstrucao: 'PARCIAL',
  lacunas: [
    {
      id: 'lac-1',
      inicioEm: '08:22',
      fimEm: '08:41',
    },
  ],
};

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchSpy);
  vi.spyOn(suporteWebgl, 'verificarSuporteWebgl').mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('VisualizadorRotaMapa', () => {
  it('renderiza no MapLibre três traçados rodoviários sintéticos distintos e controles independentes', async () => {
    const geometrias = Object.values(geometriasRotaAracajuSintetica);
    expect(new Set(geometrias.map((pontos) => JSON.stringify(pontos))).size).toBe(3);

    render(
      <VisualizadorRotaMapa
        titulo="Rotas sintéticas de Aracaju"
        pontos={pontosRotaAracajuSintetica}
        rotaPlanejada={rotaPlanejadaAracajuSintetica}
        historico={historicoAracajuSintetico}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    await waitFor(() => {
      for (const id of ['rota-planejada', 'rota-reconstruida', 'rota-estimada']) {
        expect(document.querySelector(`[data-source-id="${id}"]`)).toHaveAttribute('data-features-count', '1');
      }
      for (const id of ['rota-planejada-direcao', 'rota-reconstruida-direcao', 'rota-estimada-direcao']) {
        expect(document.querySelector(`[data-layer-id="${id}"]`)).toHaveAttribute('data-placement', 'line');
      }
    });

    expect(document.querySelectorAll('[data-testid="mock-maplibre-marker"]')).toHaveLength(8);
    expect(screen.getByText(/Lacunas no histórico GPS/i)).toBeInTheDocument();
    expect(screen.getByText(/Lacuna registrada \(.*08:10.*08:16\)/i)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(/Camadas do mapa/));
    for (const [botao, source] of [
      ['Rota planejada', 'rota-planejada'],
      ['Percurso reconstruído', 'rota-reconstruida'],
      ['Trechos estimados', 'rota-estimada'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: botao }));
      expect(document.querySelector(`[data-source-id="${source}"]`)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: botao }));
      expect(document.querySelector(`[data-source-id="${source}"]`)).toBeInTheDocument();
    }
  });

  it('renderiza polyline5, pins FSPH numerados, legenda e não chama OSRM/fetch', async () => {
    render(
      <VisualizadorRotaMapa
        titulo="Rota planejada"
        pontos={PONTOS_FIXTURE}
        rotaPlanejada={ROTA_PLANEJADA_OSRM}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();

    await waitFor(() => {
      const sourcePlanejada = document.querySelector('[data-source-id="rota-planejada"]');
      expect(sourcePlanejada).toBeInTheDocument();
      expect(sourcePlanejada).toHaveAttribute('data-features-count', '1');
    });

    // 4 pins FSPH oficiais (Origem, Parada 1, Parada 2, Destino)
    const pinsFsph = screen.getAllByRole('img', { name: /Sintétic/i });
    expect(pinsFsph).toHaveLength(4);
    expect(pinsFsph[0]).toHaveAttribute('src', '/assets/FSPH_PIN.png');

    expect(screen.getByText('14,8 km')).toBeInTheDocument();
    expect(screen.getByText(/Método: Rota calculada/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Legenda do mapa')).toHaveTextContent('Rota planejada (OSRM)');
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Rota planejada' }));
    expect(document.querySelector('[data-source-id="rota-planejada"]')).not.toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: /Sintétic/i })).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Rota planejada' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pontos do roteiro' }));
    expect(document.querySelector('[data-source-id="rota-planejada"]')).toBeInTheDocument();
    expect(screen.queryAllByRole('img', { name: /Sintétic/i })).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Pontos do roteiro' }));

    // Clicar no pin FSPH abre o balão de identificação, move foco e Escape fecha sem propagar para um modal pai
    const listenerModalPai = vi.fn();
    document.addEventListener('keydown', listenerModalPai);
    const botaoPin = screen.getByRole('button', { name: /Ver detalhes de Parada 1/i });
    fireEvent.click(botaoPin);
    const dialogoPin = screen.getByRole('dialog', { name: /Detalhes do ponto Parada 1/i });
    expect(dialogoPin).toHaveTextContent('Rua Capucho, 100');
    expect(dialogoPin).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: /Detalhes do ponto Parada 1/i }),
    ).not.toBeInTheDocument();
    expect(listenerModalPai).not.toHaveBeenCalled();
    expect(botaoPin).toHaveFocus();
    document.removeEventListener('keydown', listenerModalPai);
  });

  it('no modo expansivel inicia recolhido com resumo e abre o mapa sob demanda', async () => {
    render(
      <VisualizadorRotaMapa
        titulo="Rota da solicitação"
        pontos={PONTOS_FIXTURE}
        rotaPlanejada={ROTA_PLANEJADA_OSRM}
        exibicaoMapa="expansivel"
      />,
    );

    expect(screen.queryByTestId('mock-maplibre')).not.toBeInTheDocument();
    const botaoAbrir = screen.getByRole('button', { name: /Ver mapa da rota/i });
    expect(botaoAbrir).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(botaoAbrir);
    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Ocultar mapa/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('mock-maplibre')).not.toBeInTheDocument();
    });
  });

  it('não cria linha substituta quando não há polyline5', async () => {
    render(
      <VisualizadorRotaMapa
        pontos={[PONTOS_FIXTURE[0]!, PONTOS_FIXTURE[3]!]}
        rotaPlanejada={{ distanciaMetros: 8300, metodo: 'HAVERSINE_APROXIMADO', aproximada: true }}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-aproximada"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-layer-id="rota-planejada-linha"]')).not.toBeInTheDocument();

    expect(document.querySelector('[data-source-id="rota-planejada"]')).not.toBeInTheDocument();
    expect(screen.getByText(/Traçado rodoviário indisponível/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Legenda do mapa')).not.toHaveTextContent('Ligação aproximada');
  });

  it('descarta polyline5 inválida sem quebrar nem criar fallback em linha reta', async () => {
    render(
      <VisualizadorRotaMapa
        pontos={[PONTOS_FIXTURE[0]!, PONTOS_FIXTURE[3]!]}
        rotaPlanejada={{ geometria: '!!!corrompida!!!', formatoGeometria: 'polyline5' }}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    expect(screen.getByText(/geometria salva da rota está inválida/i)).toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-aproximada"]')).not.toBeInTheDocument();
    expect(screen.getByText(/sem uma linha substituta/i)).toBeInTheDocument();
  });

  it('trata 1 ponto centralizado e 0 pontos ocultando o mapa com resumo textual', async () => {
    const { rerender } = render(<VisualizadorRotaMapa pontos={[PONTOS_FIXTURE[0]!]} />);

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByTestId('mock-maplibre-marker')).toHaveLength(1);
    });
    expect(document.querySelector('[data-source-id="rota-aproximada"]')).not.toBeInTheDocument();

    rerender(
      <VisualizadorRotaMapa
        pontos={[
          {
            tipo: 'ORIGEM',
            rotulo: 'Sede sem coord',
            endereco: 'Rua Manual, 10',
            coordenadas: null,
          },
          {
            tipo: 'DESTINO',
            rotulo: 'Destino sem coord',
            endereco: 'Av. Manual, 20',
            coordenadas: null,
          },
        ]}
      />,
    );

    expect(screen.queryByTestId('mock-maplibre')).not.toBeInTheDocument();
    expect(screen.getByText(/Nenhum ponto possui coordenadas cadastradas/i)).toBeInTheDocument();
    expect(screen.getByText('Sede sem coord')).toBeInTheDocument();
    expect(screen.getByText('Destino sem coord')).toBeInTheDocument();
  });

  it('renderiza reconstruções e estimativas rodoviárias, incerteza independente, lacunas e direção sem chamar OSRM', async () => {
    render(
      <VisualizadorRotaMapa
        titulo="Histórico da viagem #418"
        pontos={[PONTOS_FIXTURE[0]!, PONTOS_FIXTURE[3]!]}
        rotaPlanejada={ROTA_PLANEJADA_OSRM}
        historico={HISTORICO_FIXTURE}
        odometro={{ kmInicial: 42110, kmFinal: 42126 }}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();

    await waitFor(() => {
      // Reconstruções rodoviárias permanecem separadas pela lacuna.
      const sourceReconstruida = document.querySelector('[data-source-id="rota-reconstruida"]');
      expect(sourceReconstruida).toHaveAttribute('data-features-count', '2');
      expect(document.querySelector('[data-layer-id="rota-planejada-linha"]')).toHaveAttribute('data-dasharray', '');
      expect(document.querySelector('[data-layer-id="rota-planejada-direcao"]')).toHaveAttribute('data-placement', 'line');
      expect(document.querySelector('[data-layer-id="rota-planejada-direcao"]')).toHaveAttribute('data-keep-upright', 'false');
      expect(document.querySelector('[data-layer-id="rota-reconstruida-linha"]')).toHaveAttribute('data-dasharray', '3,2');
      expect(document.querySelector('[data-layer-id="rota-reconstruida-direcao"]')).toHaveAttribute('data-placement', 'line');
      expect(document.querySelector('[data-layer-id="rota-reconstruida-direcao"]')).toHaveAttribute('data-keep-upright', 'false');

      // 1 trecho estimado pontilhado
      const layerEst = document.querySelector('[data-layer-id="rota-estimada-linha"]');
      expect(layerEst).toHaveAttribute('data-dasharray', '1,2.5');

      // Um círculo para checkpoint e outro independente para ponto periódico (>150m).
      expect(document.querySelector('[data-source-id="rota-incerteza-checkpoints"]')).toHaveAttribute('data-features-count', '1');
      expect(document.querySelector('[data-source-id="rota-incerteza-periodicos"]')).toHaveAttribute('data-features-count', '1');
    });

    // Aviso claro de interrupção de sinal GPS + item na linha do tempo
    expect(screen.getByText(/Lacunas no histórico GPS/i)).toBeInTheDocument();
    expect(screen.getByText(/Lacuna registrada \(08:22–08:41\)/i)).toBeInTheDocument();

    // Checkpoints com precisão e horário acessíveis
    expect(screen.getByText(/Precisão: ±220m/i)).toBeInTheDocument();
    expect(screen.getByText(/Precisão: ±18m/i)).toBeInTheDocument();

    // Comparativo neutro com odômetro (sem role="alert" de divergência)
    expect(screen.getByText('14,8 km')).toBeInTheDocument();
    expect(screen.getByText('16,0 km')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Zero chamadas OSRM/rede na renderização histórica
    expect(fetchSpy).not.toHaveBeenCalled();

    // Selecionar a linha cronológica centraliza a coordenada e abre o popup correspondente.
    const itemTimelineChegada = screen.getByRole('button', { name: /Chegada ·/ });
    fireEvent.click(itemTimelineChegada);
    expect(screen.getByRole('dialog', { name: /Detalhes do registro GPS Chegada/i })).toBeInTheDocument();
    fireEvent.click(itemTimelineChegada);

    // O checkpoint coincidente com o destino conserva marcador e popup próprios.
    fireEvent.click(screen.getByRole('button', { name: /Checkpoint Chegada/i }));
    const dialogoCheckpoint = screen.getByRole('dialog', { name: /Detalhes do registro GPS Chegada/i });
    expect(dialogoCheckpoint).toHaveTextContent(/28\/11\/2026/);
    expect(screen.getByRole('button', { name: /Ver detalhes de LACEN/i })).toBeInTheDocument();

    // Os controles independentes ocultam cada reconstrução e cada círculo por categoria.
    fireEvent.click(screen.getByText(/Camadas do mapa/));
    fireEvent.click(screen.getByRole('button', { name: 'Percurso reconstruído' }));
    expect(document.querySelector('[data-source-id="rota-reconstruida"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-estimada"]')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Percurso reconstruído' }));
    expect(document.querySelector('[data-source-id="rota-reconstruida"]')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Checkpoints GPS' }));
    expect(document.querySelector('[data-source-id="rota-incerteza-checkpoints"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-incerteza-periodicos"]')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Checkpoints GPS' }));

    fireEvent.click(screen.getByRole('button', { name: 'Pontos periódicos' }));
    expect(document.querySelector('[data-source-id="rota-incerteza-periodicos"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-incerteza-checkpoints"]')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pontos periódicos' }));
    expect(screen.getByRole('button', { name: /Ponto periódico Ponto periódico/ })).toBeInTheDocument();

  });

  it('mostra evidências e lacunas sem fabricar geometria enquanto o roteamento está desativado', async () => {
    const a = { latitude: -10.9472, longitude: -37.0731 };
    const b = { latitude: -10.9167, longitude: -37.0512 };
    const historico: HistoricoGeograficoMapa = {
      estadoReconstrucao: 'DESATIVADO',
      checkpoints: [
        { id: 'inicio', rotulo: 'Saída sintética', horario: '2026-11-28T08:00:00Z', coordenadas: a, precisaoMetros: 12, tipo: 'SAIDA' },
        { id: 'fim', rotulo: 'Final sintético', horario: '2026-11-28T08:40:00Z', coordenadas: b, precisaoMetros: 12, tipo: 'FINAL' },
      ],
      lacunas: [{ id: 'gap-inferida', inicioEm: '2026-11-28T08:10:00-03:00', fimEm: '2026-11-28T08:30:00-03:00', origem: 'INFERIDA' }],
    };
    render(<VisualizadorRotaMapa pontos={[]} historico={historico} />);

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-estimada-local"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-source-id="rota-reconstruida"]')).not.toBeInTheDocument();
    expect(screen.getByText(/roteamento do histórico está desativado/i)).toBeInTheDocument();
    expect(screen.getByText(/Intervalo inferido/i)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('apresenta fallback textual completo quando WebGL não está disponível', () => {
    vi.spyOn(suporteWebgl, 'verificarSuporteWebgl').mockReturnValue(false);

    render(
      <VisualizadorRotaMapa
        titulo="Rota sem WebGL"
        pontos={PONTOS_FIXTURE}
        rotaPlanejada={ROTA_PLANEJADA_OSRM}
        historico={HISTORICO_FIXTURE}
      />,
    );

    expect(screen.queryByTestId('mock-maplibre')).not.toBeInTheDocument();
    expect(screen.getByText(/Mapa indisponível no momento/i)).toBeInTheDocument();
    // Pontos, horários, precisão e legenda continuam acessíveis fora do canvas
    expect(screen.getByText('HEMOSE — Origem Sintética')).toBeInTheDocument();
    expect(screen.getByText(/Lacuna registrada/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Legenda do mapa')).toBeInTheDocument();
  });

  it('mantém paridade de chave e numeração entre lista e mapa quando há pontos sem coordenadas e sem id', async () => {
    render(
      <VisualizadorRotaMapa
        pontos={[
          { tipo: 'ORIGEM', rotulo: 'Origem Manual', endereco: 'Sem GPS', coordenadas: null },
          { tipo: 'PARADA', rotulo: 'Parada Sem Coord', endereco: 'Manual', coordenadas: null },
          {
            tipo: 'PARADA',
            rotulo: 'Parada Com Coord',
            endereco: 'Av. Beira Mar, 200',
            coordenadas: { latitude: -10.922, longitude: -37.058 },
          },
          {
            tipo: 'DESTINO',
            rotulo: 'Destino Com Coord',
            endereco: 'Rua Final, 99',
            coordenadas: { latitude: -10.9167, longitude: -37.0512 },
          },
        ]}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Ver detalhes de Parada Com Coord/i }),
      ).toBeInTheDocument();
    });

    // O badge no pin da segunda parada deve exibir "2" (igual à lista), não "1"
    const botaoPinParada2 = screen.getByRole('button', {
      name: /Ver detalhes de Parada Com Coord/i,
    });
    expect(botaoPinParada2).toHaveTextContent('2');

    // Clicar no Destino na lista deve abrir o card correspondente no mapa mesmo sem `id`
    const botaoListaDestino = screen.getByRole('button', { name: /^Destino Com Coord/i });
    fireEvent.click(botaoListaDestino);
    expect(botaoListaDestino).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('dialog', { name: /Detalhes do ponto Destino Com Coord/i }),
    ).toHaveTextContent('Rua Final, 99');
  });

  it('em viagem ida e volta mantém checkpoint e pin de retorno como marcadores independentes', async () => {
    const coordBase = { latitude: -10.9472, longitude: -37.0731 };
    render(
      <VisualizadorRotaMapa
        pontos={[
          { id: 'orig', tipo: 'ORIGEM', rotulo: 'Sede Saída', coordenadas: coordBase },
          {
            id: 'dest',
            tipo: 'DESTINO',
            rotulo: 'Unidade Destino',
            coordenadas: { latitude: -10.9167, longitude: -37.0512 },
          },
          { id: 'ret', tipo: 'RETORNO', rotulo: 'Sede Retorno', coordenadas: coordBase },
        ]}
        historico={{
          checkpoints: [
            {
              id: 'cp-s',
              tipo: 'SAIDA',
              rotulo: 'Início da viagem',
              horario: '08:00',
              coordenadas: coordBase,
              precisaoMetros: 15,
            },
            {
              id: 'cp-c',
              tipo: 'CHEGADA',
              rotulo: 'Retorno concluído',
              horario: '09:30',
              coordenadas: coordBase,
              precisaoMetros: 14,
            },
          ],
        }}
      />,
    );

    expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Ver detalhes de Sede Retorno/i }),
      ).toBeInTheDocument();
    });

    const pinRetorno = screen.getByRole('button', { name: /Ver detalhes de Sede Retorno/i });
    fireEvent.click(pinRetorno);
    const dialogoRetorno = screen.getByRole('dialog', { name: /Detalhes do ponto Sede Retorno/i });
    expect(dialogoRetorno).not.toHaveTextContent(/Retorno concluído/i);
    fireEvent.click(pinRetorno);

    fireEvent.click(screen.getByRole('button', { name: /Checkpoint Retorno concluído/i }));
    const dialogoCheckpoint = screen.getByRole('dialog', { name: /Detalhes do registro GPS Retorno concluído/i });
    expect(dialogoCheckpoint).toHaveTextContent(/Retorno concluído/i);
    expect(dialogoCheckpoint).not.toHaveTextContent(/Início da viagem/i);
  });
});

it('mantém a parada ausente na sequência e não mostra uma geometria ou distância parcial', async () => {
  const pontos = PONTOS_FIXTURE.map((p) => p.id === 'p1' ? { ...p, coordenadas: null } : p);
  render(<VisualizadorRotaMapa pontos={pontos} rotaPlanejada={ROTA_PLANEJADA_OSRM} />);
  expect(screen.getByText('Roteiro incompleto')).toBeInTheDocument();
  expect(screen.getByText('Parada 1 — Unidade Sintética A')).toBeInTheDocument();
  await screen.findByRole('button', { name: /Ver detalhes de Parada 2/i });
  expect(document.querySelector('[data-source-id="rota-planejada"], [data-source-id="rota-aproximada"]')).toBeNull();
  expect(screen.queryByText('14,8 km')).not.toBeInTheDocument();
});

it('preserva lacunas e separa pontos inválidos sem criar linhas com pontos isolados', async () => {
  const [a, b, c, d] = PONTOS_FIXTURE.map((p) => p.coordenadas!);
  const invalido = { latitude: Number.NaN, longitude: 0 };
  render(<VisualizadorRotaMapa pontos={PONTOS_FIXTURE} historico={{
    lacunas: HISTORICO_FIXTURE.lacunas,
    trechos: [
      { id: 'separado', tipo: 'RECONSTRUIDO', origemEstimativa: 'AMOSTRAS_DENSAS', metodo: 'OSRM_MATCH', inicioEm: '2026-11-28T08:00:00Z', fimEm: '2026-11-28T08:20:00Z', distanciaMetros: 4000, confianca: 0.9, pontos: [a!, b!, invalido, c!, invalido, c!, d!] },
      { id: 'solto', tipo: 'RECONSTRUIDO', origemEstimativa: 'AMOSTRAS_DENSAS', metodo: 'OSRM_MATCH', inicioEm: '2026-11-28T08:00:00Z', fimEm: '2026-11-28T08:20:00Z', distanciaMetros: 4000, confianca: 0.9, pontos: [a!] },
      { id: 'estimado', tipo: 'ESTIMADO', origemEstimativa: 'EVIDENCIAS_ESPARSAS', metodo: 'OSRM_ROUTE', inicioEm: '2026-11-28T08:00:00Z', fimEm: '2026-11-28T08:20:00Z', distanciaMetros: 4000, confianca: null, pontos: [a!, invalido, d!] },
    ],
  }} />);
  expect(screen.getByText('Lacunas no histórico GPS')).toBeInTheDocument();
  await waitFor(() => expect(document.querySelector('[data-source-id="rota-reconstruida"]'))
    .toHaveAttribute('data-features-count', '2'));
  expect(document.querySelector('[data-source-id="rota-estimada"]')).toBeNull();
});

it('restaura foco ao botão da lista textual que abriu o card', async () => {
  render(<VisualizadorRotaMapa pontos={PONTOS_FIXTURE} />);
  await screen.findByRole('button', { name: /Ver detalhes de Parada 1/i });
  const lista = screen.getByRole('button', { name: /Parada 1 — Unidade Sintética A Rua Capucho/i });
  fireEvent.click(lista);
  const card = screen.getByRole('dialog', { name: /Detalhes do ponto Parada 1/i });
  expect(card).toHaveFocus();
  card.focus();
  fireEvent.keyDown(card, { key: 'Escape' });
  expect(card).not.toBeInTheDocument();
  expect(lista).toHaveFocus();
});

it('deixa Escape fechar primeiro o diálogo superior e só então o card do mapa', async () => {
  function Pilha() {
    const [aberto, setAberto] = useState(false);
    return <Modal title="Roteiro no formulário" onClose={() => {}}>
      <button type="button" onClick={() => setAberto(true)}>Conferir</button>
      <VisualizadorRotaMapa pontos={PONTOS_FIXTURE} />
      <Modal title="Confirmação superior" isOpen={aberto} onClose={() => setAberto(false)}>
        <button type="button">Confirmar</button>
      </Modal>
    </Modal>;
  }
  render(<Pilha />);
  const pin = await screen.findByRole('button', { name: /Ver detalhes de Parada 1/i });
  fireEvent.click(pin);
  const card = screen.getByRole('dialog', { name: /Detalhes do ponto Parada 1/i });
  const conferir = screen.getByRole('button', { name: 'Conferir' });
  conferir.focus();
  fireEvent.click(conferir);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Confirmar' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Confirmação superior' })).not.toBeInTheDocument();
  expect(card).toBeInTheDocument();
  card.focus();
  fireEvent.keyDown(card, { key: 'Escape' });
  expect(card).not.toBeInTheDocument();
  expect(pin).toHaveFocus();
});

it('reinicia camadasVisiveis ao trocar de viagem ou histórico com o componente montado', async () => {
  const { rerender } = render(
    <VisualizadorRotaMapa
      pontos={PONTOS_FIXTURE}
      rotaPlanejada={ROTA_PLANEJADA_OSRM}
      historico={HISTORICO_FIXTURE}
    />,
  );

  expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
  await waitFor(() => {
    expect(document.querySelector('[data-source-id="rota-reconstruida"]')).toBeInTheDocument();
  });

  fireEvent.click(screen.getByText(/Camadas do mapa/));
  const botaoReconstruida = screen.getByRole('button', { name: 'Percurso reconstruído' });
  const botaoCheckpoints = screen.getByRole('button', { name: 'Checkpoints GPS' });

  fireEvent.click(botaoReconstruida);
  fireEvent.click(botaoCheckpoints);
  expect(botaoReconstruida).toHaveAttribute('aria-pressed', 'false');
  expect(botaoCheckpoints).toHaveAttribute('aria-pressed', 'false');
  expect(document.querySelector('[data-source-id="rota-reconstruida"]')).not.toBeInTheDocument();

  const outroHistorico: HistoricoGeograficoMapa = {
    ...HISTORICO_FIXTURE,
    checkpoints: HISTORICO_FIXTURE.checkpoints?.map((cp) => ({
      ...cp,
      id: `v2-${cp.id}`,
    })),
    trechos: HISTORICO_FIXTURE.trechos?.map((t) => ({
      ...t,
      id: `v2-${t.id}`,
    })),
  };

  rerender(
    <VisualizadorRotaMapa
      pontos={PONTOS_FIXTURE}
      rotaPlanejada={ROTA_PLANEJADA_OSRM}
      historico={outroHistorico}
    />,
  );

  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Percurso reconstruído' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Checkpoints GPS' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('[data-source-id="rota-reconstruida"]')).toBeInTheDocument();
  });
});

it('reativa pontosRoteiro ao clicar na lista textual quando a camada está oculta', async () => {
  render(<VisualizadorRotaMapa pontos={PONTOS_FIXTURE} rotaPlanejada={ROTA_PLANEJADA_OSRM} />);

  expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
  fireEvent.click(screen.getByText(/Camadas do mapa/));
  const botaoPontos = screen.getByRole('button', { name: 'Pontos do roteiro' });
  fireEvent.click(botaoPontos);
  expect(botaoPontos).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('button', { name: /Ver detalhes de Parada 1/i })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Parada 1 — Unidade Sintética A Rua Capucho/i }));

  expect(botaoPontos).toHaveAttribute('aria-pressed', 'true');
  expect(await screen.findByRole('dialog', { name: /Detalhes do ponto Parada 1/i })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Ver detalhes de Parada 1/i })).toBeInTheDocument();
});

it('preserva camadasVisiveis ao paginar historico com a mesma identidadeContexto', async () => {
  const { rerender } = render(
    <VisualizadorRotaMapa
      identidadeContexto="ADMINISTRATIVA:10"
      pontos={PONTOS_FIXTURE}
      rotaPlanejada={ROTA_PLANEJADA_OSRM}
      historico={HISTORICO_FIXTURE}
    />,
  );

  expect(await screen.findByTestId('mock-maplibre')).toBeInTheDocument();
  fireEvent.click(screen.getByText(/Camadas do mapa/));
  const botaoReconstruida = screen.getByRole('button', { name: 'Percurso reconstruído' });
  fireEvent.click(botaoReconstruida);
  expect(botaoReconstruida).toHaveAttribute('aria-pressed', 'false');

  const historicoPaginado: HistoricoGeograficoMapa = {
    ...HISTORICO_FIXTURE,
    checkpoints: [
      ...(HISTORICO_FIXTURE.checkpoints ?? []),
      {
        id: 'cp-extra',
        rotulo: 'Ponto paginado',
        horario: '2026-11-28T09:05:00-03:00',
        coordenadas: { latitude: -10.915, longitude: -37.05 },
        precisaoMetros: 12,
        tipo: 'INTERMEDIARIO',
      },
    ],
  };

  rerender(
    <VisualizadorRotaMapa
      identidadeContexto="ADMINISTRATIVA:10"
      pontos={PONTOS_FIXTURE}
      rotaPlanejada={ROTA_PLANEJADA_OSRM}
      historico={historicoPaginado}
    />,
  );

  expect(screen.getByRole('button', { name: 'Percurso reconstruído' })).toHaveAttribute('aria-pressed', 'false');
  expect(document.querySelector('[data-source-id="rota-reconstruida"]')).not.toBeInTheDocument();
});

it('usa token text-warning no aviso de baixa precisão e cor acessível na paleta protanopia', async () => {
  document.documentElement.setAttribute('data-paleta', 'protanopia');
  try {
    render(
      <VisualizadorRotaMapa
        pontos={PONTOS_FIXTURE}
        historico={HISTORICO_FIXTURE}
      />,
    );

    const marcador = await screen.findByRole('button', { name: /Checkpoint Retomada do sinal/i });
    expect(marcador.className).not.toContain('border-white');
    expect(marcador).toHaveStyle({ color: 'rgb(3, 105, 161)', backgroundColor: 'rgb(255, 255, 255)' });

    fireEvent.click(marcador);
    const dialogo = screen.getByRole('dialog', { name: /Detalhes do registro GPS Retomada do sinal/i });
    const aviso = within(dialogo).getByText(/Círculo de incerteza exibido/i);
    expect(aviso).toHaveClass('text-warning');
    expect(aviso).not.toHaveClass('text-amber-800');
  } finally {
    document.documentElement.removeAttribute('data-paleta');
  }
});
