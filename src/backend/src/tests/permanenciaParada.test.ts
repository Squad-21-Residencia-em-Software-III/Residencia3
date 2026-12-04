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
    // O dispositivo suspendeu antes do prazo e a lacuna ainda não chegou, embora o ponto pareça fresco.
    const antesDaSuspensao = segmentoFinal.map(p => ({ ...p, capturadoEm: p.capturadoEm - 1000 }));
    expect(avaliarPermanenciaParada({ ...contexto, amostras: antesDaSuspensao })).toBeNull();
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
      amostra(270_000, { geracao: 'gen-1', sequencia: 3, tipo: 'ESTIMATIVA' }),
      amostra(270_000, { geracao: 'gen-1', sequencia: 3, tipo: 'LACUNA', coordenadas: null, precisaoMetros: null }),
      amostra(270_000, { geracao: 'gen-1', sequencia: 3, precisaoMetros: 90 }),
      amostra(270_000, { geracao: 'gen-1', sequencia: 3, coordenadas: { ...coordenadas, latitude: -10.01 } }),
    ]) {
      expect(avaliarPermanenciaParada({
        ...contexto,
        amostras: [
          amostra(240_000, { geracao: 'gen-1', sequencia: 1 }),
          amostra(255_000, { geracao: 'gen-1', sequencia: 2 }),
          amostraRuim,
          amostra(285_000, { geracao: 'gen-1', sequencia: 4 }),
          amostra(300_000, { geracao: 'gen-1', sequencia: 5 }),
        ],
      })).toBeNull();
    }
  });

  it('valida continuidade de geração e sequência SCRUM-291 (faltante, troca, lotes fora de ordem, identidade ausente e reinício válido)', () => {
    const params30s = { intervaloMaximoMs: 30_000, precisaoMaximaMetros: 15, frescorMaximoMs: 30_000 };

    // 1. Sequência faltante (1, 3, 4 sem a 2) dentro do intervalo máximo -> não confirma.
    expect(avaliarPermanenciaParada({
      ...contexto,
      agora: 360_000,
      parametros: params30s,
      amostras: [
        amostra(300_000, { geracao: 'gen-1', sequencia: 1 }),
        amostra(330_000, { geracao: 'gen-1', sequencia: 3 }),
        amostra(360_000, { geracao: 'gen-1', sequencia: 4 }),
      ],
    })).toBeNull();

    // 2. Troca de geração no meio da janela (gen-1 -> gen-2) -> reinicia o segmento e não confirma sem 1 min novo.
    expect(avaliarPermanenciaParada({
      ...contexto,
      agora: 360_000,
      parametros: params30s,
      amostras: [
        amostra(300_000, { geracao: 'gen-1', sequencia: 1 }),
        amostra(330_000, { geracao: 'gen-2', sequencia: 1 }),
        amostra(360_000, { geracao: 'gen-2', sequencia: 2 }),
      ],
    })).toBeNull();

    // 3. Lotes recebidos fora de ordem que se recompõem em cadeia contígua completa -> confirma.
    const loteB = [
      amostra(270_000, { geracao: 'gen-ooo', sequencia: 3, recebidoEm: 300_100 }),
      amostra(285_000, { geracao: 'gen-ooo', sequencia: 4, recebidoEm: 300_100 }),
      amostra(300_000, { geracao: 'gen-ooo', sequencia: 5, recebidoEm: 300_100 }),
    ];
    const loteA = [
      amostra(240_000, { geracao: 'gen-ooo', sequencia: 1, recebidoEm: 300_250 }),
      amostra(255_000, { geracao: 'gen-ooo', sequencia: 2, recebidoEm: 300_250 }),
    ];
    expect(avaliarPermanenciaParada({
      ...contexto,
      amostras: [...loteB, ...loteA],
    })).toMatchObject({ geracao: 'gen-ooo', sequencia: 5, capturadoEm: 300_000 });

    // 4. Lotes fora de ordem ainda incompletos (falta sequência 3) -> não confirma.
    expect(avaliarPermanenciaParada({
      ...contexto,
      amostras: [loteB[1]!, loteB[2]!, ...loteA],
    })).toBeNull();

    // 5. Identidade de cadeia ausente ou incompatível (geração vazia/nula ou sequência <= 0/não inteira) -> rejeita.
    for (const semIdentidade of [
      { geracao: null, sequencia: 3 },
      { geracao: '   ', sequencia: 3 },
      { geracao: 'gen-1', sequencia: null },
      { geracao: 'gen-1', sequencia: 0 },
      { geracao: 'gen-1', sequencia: -1 },
      { geracao: 'gen-1', sequencia: 2.5 },
    ]) {
      expect(avaliarPermanenciaParada({
        ...contexto,
        amostras: [
          amostra(240_000, { geracao: 'gen-1', sequencia: 1 }),
          amostra(255_000, { geracao: 'gen-1', sequencia: 2 }),
          amostra(270_000, semIdentidade),
          amostra(285_000, { geracao: 'gen-1', sequencia: 4 }),
          amostra(300_000, { geracao: 'gen-1', sequencia: 5 }),
        ],
      })).toBeNull();
    }

    // 6. Após reiniciar a cadeia (por sequência faltante, troca de geração ou lacuna explícita),
    //    um novo segmento contíguo completo de >= 1 min até agora volta a confirmar.
    const aposSequenciaFaltante = [
      amostra(210_000, { geracao: 'gen-1', sequencia: 1 }),
      // falta seq 2 -> reinicia na seq 3
      amostra(240_000, { geracao: 'gen-1', sequencia: 3 }),
      amostra(255_000, { geracao: 'gen-1', sequencia: 4 }),
      amostra(270_000, { geracao: 'gen-1', sequencia: 5 }),
      amostra(285_000, { geracao: 'gen-1', sequencia: 6 }),
      amostra(300_000, { geracao: 'gen-1', sequencia: 7 }),
    ];
    expect(avaliarPermanenciaParada({ ...contexto, amostras: aposSequenciaFaltante })).toMatchObject({ sequencia: 7 });

    const aposTrocaGeracao = [
      amostra(225_000, { geracao: 'gen-1', sequencia: 9 }),
      ...segmentoFinal.map((p, idx) => ({ ...p, geracao: 'gen-2', sequencia: idx + 1 })),
    ];
    expect(avaliarPermanenciaParada({ ...contexto, amostras: aposTrocaGeracao })).toMatchObject({
      geracao: 'gen-2',
      sequencia: 5,
    });

    const aposLacunaExplicita = [
      amostra(210_000, { geracao: 'gen-lac', sequencia: 1 }),
      amostra(225_000, { geracao: 'gen-lac', sequencia: 2, tipo: 'LACUNA', coordenadas: null, precisaoMetros: null }),
      ...[240_000, 255_000, 270_000, 285_000, 300_000].map((t, idx) =>
        amostra(t, { geracao: 'gen-lac', sequencia: idx + 3 }),
      ),
    ];
    expect(avaliarPermanenciaParada({ ...contexto, amostras: aposLacunaExplicita })).toMatchObject({
      geracao: 'gen-lac',
      sequencia: 7,
    });
  });

  it('rejeita SVO, flag desligada, resposta prévia, vínculo divergente e parâmetros ausentes', () => {
    expect(avaliarPermanenciaParada({ ...contexto, habilitada: false })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, operacao: 'SVO' })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, pedido: { ...contexto.pedido, respondido: true } })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, parametros: undefined })).toBeNull();
    expect(avaliarPermanenciaParada({ ...contexto, parada: { ...contexto.parada, versaoRoteiro: 5 } })).toBeNull();
  });

  it('usa padrões seguros sobrescrevíveis na leitura de parâmetros do servidor e falha fechado quando fora de faixa', () => {
    expect(carregarParametrosConfirmacaoParadas({})).toEqual({
      intervaloMaximoMs: 30_000,
      precisaoMaximaMetros: 50,
      frescorMaximoMs: 30_000,
      toleranciaRelogioMs: 5_000,
    });
    expect(carregarParametrosConfirmacaoParadas({ CONFIRMACAO_PARADAS_INTERVALO_MAXIMO_MS: '15000' })).toEqual({
      intervaloMaximoMs: 15_000,
      precisaoMaximaMetros: 50,
      frescorMaximoMs: 15_000,
      toleranciaRelogioMs: 5_000,
    });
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
