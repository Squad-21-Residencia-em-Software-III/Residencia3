import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { CAPTURA_PERIODICA_GPS_PADRAO, parametrosCapturaPeriodica } from '../config/capturaPeriodicaGps';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { classificarSegmentosPercurso } from '../services/capturaPeriodicaGpsService';
import { classificarSegmentosDaPagina } from '../services/historicoGeograficoService';
import { batchCapturaPeriodicaGpsSchema } from '../validators/capturaPeriodicaGpsSchemas';
import { evidenciaGeograficaSchema } from '../validators/historicoGeograficoSchemas';

const ponto = {
  tipo: 'PONTO' as const, sequencia: 1, coordenadas: { latitude: 0, longitude: 0 },
  precisaoMetros: 151, capturadoEm: '2026-11-29T10:00:00.000Z',
};
const seguinte = {
  ...ponto, sequencia: 2, coordenadas: { latitude: 0, longitude: 0.001 },
  capturadoEm: '2026-11-29T10:01:00.000Z',
};
const distante = {
  ...ponto, sequencia: 3, coordenadas: { latitude: 0, longitude: 0.01 },
  capturadoEm: '2026-11-29T10:10:00.000Z',
};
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
  it('separa ligação visual e lacuna sem produzir estimativa geométrica local', () => {
    const segmentos = classificarSegmentosPercurso([distante, seguinte, ponto], {
      intervaloMaximoSegundos: 120,
    });
    expect(segmentos.map((item) => item.classificacao)).toEqual(['LIGACAO_VISUAL', 'LACUNA']);
    expect(segmentos.every((item) => item.provaDePresenca === false)).toBe(true);
  });

  it('respeita lacuna explícita e exige parâmetro para desenhar a ligação', () => {
    expect(classificarSegmentosPercurso([ponto, lacuna, distante], { intervaloMaximoSegundos: 1000 }))
      .toEqual([{ classificacao: 'LACUNA', provaDePresenca: false, motivo: lacuna.motivo,
        inicioEm: lacuna.inicioEm, fimEm: lacuna.fimEm }]);
    const aposSuspensao = classificarSegmentosPercurso([ponto, lacuna, seguinte, distante], {
      intervaloMaximoSegundos: 1000,
    });
    expect(aposSuspensao[0]).toMatchObject({ classificacao: 'LACUNA', motivo: lacuna.motivo });
    expect(aposSuspensao).toHaveLength(2);
    expect(aposSuspensao[1]).toMatchObject({ classificacao: 'LIGACAO_VISUAL', inicioEm: seguinte.capturadoEm });

    expect(classificarSegmentosPercurso([ponto, seguinte])[0])
      .toMatchObject({ classificacao: 'LACUNA', motivo: 'CONTINUIDADE_INDETERMINADA' });
  });

  it('não desenha um segmento artificial entre coordenadas repetidas', () => {
    const repetido = {
      ...seguinte,
      coordenadas: ponto.coordenadas,
      capturadoEm: '2026-11-29T10:00:30.000Z',
    };
    const posterior = {
      ...distante,
      coordenadas: { latitude: 0.01, longitude: 0.01 },
      capturadoEm: '2026-11-29T10:01:00.000Z',
    };
    const segmentos = classificarSegmentosPercurso([ponto, repetido, posterior], {
      intervaloMaximoSegundos: 120,
    });

    expect(segmentos).toHaveLength(1);
    expect(segmentos[0]).toMatchObject({
      classificacao: 'LIGACAO_VISUAL',
      inicioEm: repetido.capturadoEm,
      fimEm: posterior.capturadoEm,
      origem: ponto.coordenadas,
      destino: posterior.coordenadas,
    });
  });

  it('omite somente a linha de comprimento zero entre coordenadas iguais em intervalo curto', () => {
    const mesmaCoordenada = { ...seguinte, coordenadas: ponto.coordenadas, capturadoEm: '2026-11-29T10:00:30.000Z' };
    expect(classificarSegmentosPercurso([ponto, mesmaCoordenada], { intervaloMaximoSegundos: 120 })).toEqual([]);
  });

  it('preserva lacuna longa mesmo quando as coordenadas permanecem iguais', () => {
    const mesmaCoordenada = { ...seguinte, coordenadas: ponto.coordenadas, capturadoEm: '2026-11-29T11:00:00.000Z' };
    const segmentos = classificarSegmentosPercurso([ponto, mesmaCoordenada], { intervaloMaximoSegundos: 120 });
    expect(segmentos).toEqual([expect.objectContaining({
      classificacao: 'LACUNA', motivo: 'INTERVALO_EXCEDIDO', inicioEm: ponto.capturadoEm, fimEm: mesmaCoordenada.capturadoEm,
    })]);
  });

  it('marca continuidade indeterminada entre coordenadas iguais sem limite configurado', () => {
    const mesmaCoordenada = { ...seguinte, coordenadas: ponto.coordenadas };
    expect(classificarSegmentosPercurso([ponto, mesmaCoordenada])).toEqual([expect.objectContaining({
      classificacao: 'LACUNA', motivo: 'CONTINUIDADE_INDETERMINADA',
    })]);
  });

  it('mantém uma suspensão registrada entre posições iguais', () => {
    const mesmaCoordenada = { ...seguinte, coordenadas: ponto.coordenadas, capturadoEm: '2026-11-29T10:01:00.000Z' };
    const segmentos = classificarSegmentosPercurso([ponto, lacuna, mesmaCoordenada], { intervaloMaximoSegundos: 120 });
    expect(segmentos).toEqual([expect.objectContaining({ classificacao: 'LACUNA', motivo: 'PWA_SUSPENSO' })]);
  });

  it('considera checkpoints GPS para classificar ligações ao início e ao fim da captura periódica', () => {
    const recursosOriginais = env.recursosOperacionais;
    env.recursosOperacionais = carregarRecursosOperacionais({ CAPTURA_PERIODICA_GPS_ATIVA: 'true' });
    const checkpoint = (id: string, marco: 'SAIDA' | 'FINAL', capturadoEm: string, longitude: number) =>
      evidenciaGeograficaSchema.parse({
        id,
        tipo: 'CHECKPOINT',
        marco,
        origem: 'GPS',
        capturadoEm,
        recebidoEm: capturadoEm,
        coordenadas: { latitude: 0, longitude },
        precisaoMetros: 8,
      });
    const periodic = evidenciaGeograficaSchema.parse({
      id: 'periodico',
      tipo: 'PONTO_PERIODICO',
      marco: null,
      origem: null,
      capturadoEm: '2026-11-29T10:01:00.000Z',
      recebidoEm: '2026-11-29T10:01:00.000Z',
      coordenadas: { latitude: 0, longitude: 0.001 },
      precisaoMetros: 8,
    });

    const doCheckpoint = classificarSegmentosDaPagina([
      checkpoint('saida', 'SAIDA', '2026-11-29T10:00:00.000Z', 0),
      periodic,
    ]);
    const aoCheckpoint = classificarSegmentosDaPagina([
      periodic,
      checkpoint('final', 'FINAL', '2026-11-29T10:02:00.000Z', 0.002),
    ]);

    expect(doCheckpoint).toEqual([expect.objectContaining({ classificacao: 'LIGACAO_VISUAL', origem: { latitude: 0, longitude: 0 } })]);
    expect(aoCheckpoint).toEqual([expect.objectContaining({ classificacao: 'LIGACAO_VISUAL', destino: { latitude: 0, longitude: 0.002 } })]);
    env.recursosOperacionais = recursosOriginais;
  });

  it('classifica a fronteira entre páginas com posições repetidas', () => {
    const anterior = evidenciaGeograficaSchema.parse({
      id: 'pagina-anterior', tipo: 'PONTO_PERIODICO', marco: null, origem: null,
      versaoRoteiro: null, paradaId: null, ordemSvoId: null, baixaPrecisao: false, ocorridoEm: null,
      capturadoEm: ponto.capturadoEm, recebidoEm: ponto.capturadoEm,
      lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null,
      coordenadas: ponto.coordenadas, precisaoMetros: 10,
    });
    const atual = evidenciaGeograficaSchema.parse({
      id: 'pagina-seguinte', tipo: 'PONTO_PERIODICO', marco: null, origem: null,
      versaoRoteiro: null, paradaId: null, ordemSvoId: null, baixaPrecisao: false, ocorridoEm: null,
      capturadoEm: '2026-11-29T10:10:00.000Z', recebidoEm: '2026-11-29T10:10:01.000Z',
      lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null,
      coordenadas: ponto.coordenadas, precisaoMetros: 10,
    });
    const recursosOriginais = env.recursosOperacionais;
    const continuidadeOriginal = process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
    env.recursosOperacionais = carregarRecursosOperacionais({ CAPTURA_PERIODICA_GPS_ATIVA: 'true' });
    process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = '120';
    try {
      expect(classificarSegmentosDaPagina([atual], anterior)).toEqual([expect.objectContaining({
        classificacao: 'LACUNA', motivo: 'INTERVALO_EXCEDIDO', inicioEm: ponto.capturadoEm, fimEm: atual.capturadoEm,
      })]);
    } finally {
      env.recursosOperacionais = recursosOriginais;
      if (continuidadeOriginal === undefined) delete process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
      else process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = continuidadeOriginal;
    }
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
