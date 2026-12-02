import { describe, expect, it } from 'vitest';
import { validarDecisaoManualParada } from '../services/decisaoManualParada';

const estado = { viagemAtiva: true, motoristaId: 2, atorId: 2, proximaParadaId: 3, versaoRoteiro: 4 };
const dados = { paradaId: 3, versaoRoteiro: 4, chaveIdempotencia: '3edd31b3-1377-4f97-a1a8-41949f5e8930' };
const evidenciaGpsValida = {
  origem: 'GPS' as const,
  gps: {
    latitude: -10.9095,
    longitude: -37.0748,
    precisaoMetros: 8,
    capturadoEm: '2026-12-01T13:00:00-03:00',
  },
};

describe('decisão manual de parada administrativa (SCRUM-285)', () => {
  it('vincula a decisão manual ao motorista, à próxima parada, à revisão e exige evidência tipada da SCRUM-288', () => {
    const naoRealizada = { ...dados, decisao: 'NAO_REALIZADA', motivo: '  Local fechado  ' };
    expect(validarDecisaoManualParada(naoRealizada, estado)).toMatchObject({ motivo: 'Local fechado' });

    const realizada = { ...dados, decisao: 'REALIZADA', evidencia: evidenciaGpsValida };
    expect(validarDecisaoManualParada(realizada, estado)).toMatchObject({
      decisao: 'REALIZADA',
      evidencia: evidenciaGpsValida,
    });

    // Rejeita objeto JSON arbitrário/fictício em REALIZADA.
    expect(() => validarDecisaoManualParada({ ...dados, decisao: 'REALIZADA', evidencia: { x: null } }, estado)).toThrow();
    expect(() => validarDecisaoManualParada({ ...dados, decisao: 'REALIZADA' }, estado)).toThrow();

    // Rejeita motivo vazio, versão obsoleta, parada fora da ordem e motorista alheio.
    expect(() => validarDecisaoManualParada({ ...naoRealizada, motivo: ' ' }, estado)).toThrow();
    expect(() => validarDecisaoManualParada(naoRealizada, { ...estado, versaoRoteiro: 5 }))
      .toThrow(expect.objectContaining({ statusCode: 409, codigo: 'PARADA_ESTADO_DESATUALIZADO' }));
    expect(() => validarDecisaoManualParada(naoRealizada, { ...estado, proximaParadaId: 6 }))
      .toThrow(expect.objectContaining({ statusCode: 409, codigo: 'PARADA_ESTADO_DESATUALIZADO' }));
    expect(() => validarDecisaoManualParada(naoRealizada, { ...estado, atorId: 1 }))
      .toThrow(expect.objectContaining({ statusCode: 403, codigo: 'PARADA_MOTORISTA_INDEVIDO' }));
  });
});
