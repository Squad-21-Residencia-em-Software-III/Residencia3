import { describe, expect, it } from 'vitest';
import {
  classificarSegmentosPercurso,
  prepararIngestaoLotePercursoGps,
} from '../services/capturaPeriodicaGpsService';

const amostra1 = {
  tipo: 'PONTO' as const,
  sequencia: 1,
  coordenadas: { latitude: -10.9095, longitude: -37.0928 },
  precisaoMetros: 20,
  capturadoEm: '2026-11-29T10:00:00.000Z',
};

const amostra2 = {
  tipo: 'PONTO' as const,
  sequencia: 2,
  coordenadas: { latitude: -10.915, longitude: -37.08 },
  precisaoMetros: 25,
  capturadoEm: '2026-11-29T10:01:00.000Z',
};

const amostra3AposLacuna = {
  tipo: 'PONTO' as const,
  sequencia: 3,
  coordenadas: { latitude: -10.9234, longitude: -37.0566 },
  precisaoMetros: 30,
  capturadoEm: '2026-11-29T10:10:00.000Z',
};

describe('Captura periódica de percurso GPS e reconstrução honesta de lacunas (SCRUM-291)', () => {
  it('aceita lote válido, ordena amostras fora de ordem e deduplica chaveLote repetida', () => {
    const recebidoEm = new Date('2026-11-29T10:02:00.000Z');
    const resultado = prepararIngestaoLotePercursoGps(
      {
        operacao: 'ADMINISTRATIVA',
        viagemId: 10,
        chaveLote: 'lote-viagem-10-001',
        amostras: [amostra2, amostra1],
      },
      {
        motoristaAutenticadoId: 5,
        motoristaAtribuidoId: 5,
        operacaoAtiva: true,
        recebidoEm,
      }
    );

    expect(resultado.duplicado).toBe(false);
    expect(resultado.pontosAceitos).toBe(2);
    expect(resultado.amostrasOrdenadas.map((a) => a.sequencia)).toEqual([1, 2]);

    const repetido = prepararIngestaoLotePercursoGps(
      {
        operacao: 'ADMINISTRATIVA',
        viagemId: 10,
        chaveLote: 'lote-viagem-10-001',
        amostras: [amostra1],
      },
      {
        motoristaAutenticadoId: 5,
        motoristaAtribuidoId: 5,
        operacaoAtiva: true,
        recebidoEm,
        chavesJaProcessadas: new Set(['lote-viagem-10-001']),
      }
    );
    expect(repetido.duplicado).toBe(true);
    expect(repetido.pontosAceitos).toBe(0);
  });

  it('rejeita motorista não atribuído (403) e operação encerrada/inativa (409)', () => {
    expect(() =>
      prepararIngestaoLotePercursoGps(
        { operacao: 'SVO', viagemId: 1, chaveLote: 'lote-svo-0001', amostras: [amostra1] },
        { motoristaAutenticadoId: 9, motoristaAtribuidoId: 5, operacaoAtiva: true, recebidoEm: new Date() }
      )
    ).toThrow(/motorista atribuído/);

    expect(() =>
      prepararIngestaoLotePercursoGps(
        { operacao: 'SVO', viagemId: 1, chaveLote: 'lote-svo-0001', amostras: [amostra1] },
        { motoristaAutenticadoId: 5, motoristaAtribuidoId: 5, operacaoAtiva: false, recebidoEm: new Date() }
      )
    ).toThrow(/estiver ativo/);
  });

  it('separa segmentos OBSERVADOS de LACUNAS e rotula reconstrução como ESTIMADO sem prova de presença', () => {
    const segmentos = classificarSegmentosPercurso(
      [amostra1, amostra2, amostra3AposLacuna],
      { intervaloMaximoSegundos: 120, incluirEstimativaLacuna: true }
    );

    expect(segmentos).toHaveLength(3);
    expect(segmentos[0]?.classificacao).toBe('OBSERVADO');
    expect(segmentos[0]?.provaDePresenca).toBe(true);
    expect(segmentos[1]?.classificacao).toBe('LACUNA');
    expect(segmentos[1]?.provaDePresenca).toBe(false);
    expect(segmentos[2]?.classificacao).toBe('ESTIMADO');
    expect(segmentos[2]?.provaDePresenca).toBe(false);
  });
});
