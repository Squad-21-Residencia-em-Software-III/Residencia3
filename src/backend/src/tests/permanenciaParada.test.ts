import { describe, expect, it } from 'vitest';
import { carregarParametrosConfirmacaoParadas } from '../config/env';
import { avaliarPermanenciaParada } from '../services/permanenciaParada';

const ids = { viagemId: 1, paradaId: 2, motoristaId: 3, versaoRoteiro: 4 };
const coordenadas = { latitude: -10, longitude: -37 };
const amostra = (capturadoEm: number, extra: Partial<Parameters<typeof avaliarPermanenciaParada>[0]['amostras'][number]> = {}) => ({
  ...ids,
  tipo: 'GPS_REAL' as const,
  coordenadas,
  precisaoMetros: 4,
  capturadoEm,
  recebidoEm: capturadoEm + 100,
  ...extra,
});

// Parâmetros sintéticos apenas para testes (não representam aceite institucional).
const parametros = { intervaloMaximoMs: 15_000, precisaoMaximaMetros: 15, frescorMaximoMs: 15_000 };
const segmentoFinal = [240_000, 255_000, 270_000, 285_000, 300_000].map((t, i) =>
  amostra(t, { geracao: 'gen-1', sequencia: i + 1 }),
);
const contexto = {
  habilitada: true,
  operacao: 'ADMINISTRATIVA' as const,
  parada: { ...ids, coordenadas, pendente: true },
  pedido: { ...ids, registradoEm: 0, respondido: false },
  agora: 300_500,
  amostras: segmentoFinal,
  parametros,
};

describe('permanência automática para parada administrativa (SCRUM-285 / C03)', () => {
  it('exige 5 min de espera sem resposta e 1 min contínuo real dentro de 100 m mantido até agora', () => {
    expect(avaliarPermanenciaParada(contexto)).toMatchObject({ capturadoEm: 300_000 });
    // Menos de 5 min sem resposta -> nulo.
    expect(avaliarPermanenciaParada({ ...contexto, agora: 299_999 })).toBeNull();
    // 30 s é insuficiente (exige >= 1 min).
    expect(avaliarPermanenciaParada({ ...contexto, amostras: segmentoFinal.slice(2) })).toBeNull();
    // Passagem rápida / intervalo acima do máximo -> nulo.
    expect(avaliarPermanenciaParada({ ...contexto, amostras: [amostra(240_000), amostra(300_000)] })).toBeNull();
  });

  it('rejeita permanência antiga quando o veículo saiu da zona ou houve suspensão PWA antes de agora', () => {
    // 1 min no início (0..60s) e sem amostras recentes em 300s (saída/suspensão PWA) -> não confirma.
    const inicioApenas = [0, 15_000, 30_000, 45_000, 60_000].map((t) => amostra(t));
    expect(avaliarPermanenciaParada({ ...contexto, amostras: inicioApenas })).toBeNull();

    // 1 min no início seguido de saída do raio -> não retém confirmação anterior.
    expect(avaliarPermanenciaParada({
      ...contexto,
      amostras: [...inicioApenas, amostra(295_000, { coordenadas: { latitude: -10.01, longitude: -37 } })],
    })).toBeNull();
  });

  it('deduplica reenvios idênticos fora de ordem, tolera pequeno descompasso de relógio e rejeita conflito de conteúdo', () => {
    // Reenvio idêntico e ordem embaralhada continuam confirmando.
    const comReenvio = [...segmentoFinal, segmentoFinal[4]!, segmentoFinal[2]!].reverse();
    expect(avaliarPermanenciaParada({ ...contexto, amostras: comReenvio })).toMatchObject({ capturadoEm: 300_000 });

    // Relógio do aparelho 1 s adiantado em relação ao servidor é tolerado.
    const comRelogioAdiantado = segmentoFinal.map((p) => ({ ...p, recebidoEm: p.capturadoEm - 1_000 }));
    expect(avaliarPermanenciaParada({ ...contexto, amostras: comRelogioAdiantado })).toMatchObject({ capturadoEm: 300_000 });

    // Conflito de conteúdo na mesma identidade persistida -> rejeita conservadoramente.
    const comConflito = [
      ...segmentoFinal,
      amostra(300_000, { geracao: 'gen-1', sequencia: 5, precisaoMetros: 9 }),
    ];
    expect(avaliarPermanenciaParada({ ...contexto, amostras: comConflito })).toBeNull();

    // Amostra de outro veículo/viagem é ignorada sem anular amostras válidas da operação.
    const comAlheia = [amostra(250_000, { viagemId: 999 }), ...segmentoFinal];
    expect(avaliarPermanenciaParada({ ...contexto, amostras: comAlheia })).toMatchObject({ capturadoEm: 300_000 });
  });

  it('não confirma com estimativa, lacuna, baixa precisão ou fora do raio', () => {
    for (const amostraRuim of [
      amostra(270_000, { tipo: 'ESTIMATIVA' }),
      amostra(270_000, { tipo: 'LACUNA', coordenadas: null, precisaoMetros: null }),
      amostra(270_000, { precisaoMetros: 90 }),
      amostra(270_000, { coordenadas: { ...coordenadas, latitude: -10.01 } }),
    ]) {
      expect(avaliarPermanenciaParada({
        ...contexto,
        amostras: [amostra(240_000), amostra(255_000), amostraRuim, amostra(285_000), amostra(300_000)],
      })).toBeNull();
    }
  });

  it('rejeita SVO, flag desligada, resposta prévia, vínculo divergente e parâmetros ausentes', () => {
    expect(avaliarPermanenciaParada({ ...contexto, habilitada: false })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, operacao: 'SVO' })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, pedido: { ...contexto.pedido, respondido: true } })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, parametros: undefined })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, parada: { ...contexto.parada, versaoRoteiro: 5 } })).toBeNull();
  });

  it('falha fechado na leitura de parâmetros do servidor quando ausentes ou fora de faixa', () => {
    expect(carregarParametrosConfirmacaoParadas({})).toBeNull();
    expect(carregarParametrosConfirmacaoParadas({ CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '15000' })).toBeNull();
    expect(carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '60000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15',
    })).toBeNull();
    expect(carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '15000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '150',
    })).toBeNull();
    expect(carregarParametrosConfirmacaoParadas({
      CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '15000',
      CONFIRMACAO_PARADAS_PRECISAO_MAXIMA_METROS: '15',
      CONFIRMACAO_PARADAS_FRESCOR_MAXIMO_MS: '30000',
      CONFIRMACAO_PARADAS_TOLERANCIA_RELOGIO_MS: '5000',
    })).toEqual({
      intervaloMaximoMs: 15_000,
      precisaoMaximaMetros: 15,
      frescorMaximoMs: 30_000,
      toleranciaRelogioMs: 5_000,
    });
  });
});
