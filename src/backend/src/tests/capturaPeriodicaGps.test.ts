import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { CAPTURA_PERIODICA_GPS_PADRAO, parametrosCapturaPeriodica } from '../config/capturaPeriodicaGps';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { classificarSegmentosPercurso } from '../services/capturaPeriodicaGpsService';
import { batchCapturaPeriodicaGpsSchema } from '../validators/capturaPeriodicaGpsSchemas';

const ponto = {
  tipo: 'PONTO' as const, sequencia: 1, coordenadas: { latitude: 0, longitude: 0 },
  precisaoMetros: 151, capturadoEm: '2026-11-29T10:00:00.000Z',
};
const seguinte = { ...ponto, sequencia: 2, capturadoEm: '2026-11-29T10:01:00.000Z' };
const distante = { ...ponto, sequencia: 3, capturadoEm: '2026-11-29T10:10:00.000Z' };
const lacuna = {
  tipo: 'LACUNA' as const, sequencia: 2, motivo: 'PWA_SUSPENSO' as const,
  inicioEm: '2026-11-29T10:00:20.000Z', fimEm: '2026-11-29T10:00:59.000Z',
};
const lote = {
  operacao: 'ADMINISTRATIVA', viagemId: 1, chaveLote: randomUUID(), sessao: randomUUID(),
  geracao: randomUUID(), amostras: [seguinte, ponto],
};

describe('Contrato de amostras SCRUM-291', () => {
  it('valida lote fora de ordem e normaliza instantes com fuso', () => {
    const resultado = batchCapturaPeriodicaGpsSchema.parse({
      ...lote, amostras: [{ ...ponto, capturadoEm: '2026-11-29T07:00:00-03:00' }, seguinte],
    });
    expect(resultado.amostras).toEqual([ponto, seguinte]);
    expect(batchCapturaPeriodicaGpsSchema.parse(lote).amostras).toEqual([seguinte, ponto]);
  });

  it.each([
    { ...lote, motoristaId: 2 },
    { ...lote, chaveLote: 'chave-solta' },
    { ...lote, amostras: [ponto, ponto] },
    { ...lote, amostras: Array.from({ length: 51 }, (_, i) => ({ ...ponto, sequencia: i + 1 })) },
    { ...lote, amostras: [{ ...ponto, capturadoEm: '2026-02-30T10:00:00Z' }] },
    { ...lote, amostras: [{ ...ponto, capturadoEm: '2026-11-29T10:00:00.0001Z' }] },
    { ...lote, amostras: [{ ...ponto, precisaoMetros: Infinity }] },
    { ...lote, amostras: [{ ...ponto, coordenadas: { latitude: 90.01, longitude: 0 } }] },
    { ...lote, amostras: [{ ...ponto, coordenadas: { latitude: 0, longitude: NaN } }] },
    { ...lote, amostras: [{ ...ponto, coordenadas: { latitude: 0, longitude: 0, altitude: 99 } }] },
    { ...lote, amostras: [{ ...lacuna, fimEm: lacuna.inicioEm }] },
    { ...lote, amostras: [{ ...lacuna, precisaoMetros: 20 }] },
  ])('rejeita dados fora do contrato (%#)', (entrada) => {
    expect(batchCapturaPeriodicaGpsSchema.safeParse(entrada).success).toBe(false);
  });
});

describe('Representações históricas SCRUM-291', () => {
  it('separa ligação visual, lacuna e estimativa, sem inferir permanência', () => {
    const segmentos = classificarSegmentosPercurso([distante, seguinte, ponto], {
      intervaloMaximoSegundos: 120, incluirEstimativaLacuna: true,
    });
    expect(segmentos.map((item) => item.classificacao)).toEqual(['LIGACAO_VISUAL', 'LACUNA', 'ESTIMADO']);
    expect(segmentos.every((item) => item.provaDePresenca === false)).toBe(true);
  });

  it('respeita lacuna explícita e exige parâmetro para desenhar a ligação', () => {
    expect(classificarSegmentosPercurso([ponto, lacuna, distante], { intervaloMaximoSegundos: 1000 }))
      .toEqual([{ classificacao: 'LACUNA', provaDePresenca: false, motivo: lacuna.motivo,
        inicioEm: lacuna.inicioEm, fimEm: lacuna.fimEm }]);
    expect(classificarSegmentosPercurso([ponto, lacuna, seguinte, distante], {
      intervaloMaximoSegundos: 1000, incluirEstimativaLacuna: true, permiteEstimativaDeLacuna: false,
    })).toEqual([expect.objectContaining({ classificacao: 'LACUNA', motivo: lacuna.motivo })]);

    expect(classificarSegmentosPercurso([ponto, seguinte])[0])
      .toMatchObject({ classificacao: 'LACUNA', motivo: 'CONTINUIDADE_INDETERMINADA' });
  });
});

describe('Parâmetros da captura periódica de GPS', () => {
  const chaves = [
    'CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS',
    'CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS',
    'CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS',
    'CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS',
  ] as const;
  const anteriores = Object.fromEntries(chaves.map((k) => [k, process.env[k]]));
  const recursosOriginais = env.recursosOperacionais;

  afterEach(() => {
    env.recursosOperacionais = recursosOriginais;
    for (const chave of chaves) {
      if (anteriores[chave] === undefined) delete process.env[chave];
      else process.env[chave] = anteriores[chave];
    }
  });

  it('usa padrões seguros sobrescrevíveis e falha fechado quando desligado ou inválido', () => {
    for (const chave of chaves) delete process.env[chave];
    expect(parametrosCapturaPeriodica()).toEqual(CAPTURA_PERIODICA_GPS_PADRAO);

    process.env.CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS = '45';
    process.env.CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS = '80';
    process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = '180';
    expect(parametrosCapturaPeriodica()).toEqual({
      intervaloSegundos: 45,
      deslocamentoMetros: 80,
      continuidadeSegundos: 180,
    });

    process.env.CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS = '0';
    expect(() => parametrosCapturaPeriodica()).toThrow('Captura periódica indisponível.');

    process.env.CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS = '30';
    process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS = 'false';
    expect(() => parametrosCapturaPeriodica()).toThrow('Captura periódica indisponível.');

    delete process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS;
    env.recursosOperacionais = carregarRecursosOperacionais({ CAPTURA_PERIODICA_GPS_ATIVA: 'false' });
    expect(() => parametrosCapturaPeriodica()).toThrow('Captura periódica indisponível.');
  });
});
