import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors/AppError';
import {
  calcularRoteiroAdministrativo,
  roteiroAdministrativoSchema,
  validarRevisaoRoteiroAdministrativo,
} from '../services/roteiroAdministrativo';
import { montarPlanejamentoAdministrativo } from '../services/roteiroAdministrativoService';
import { criarMapasService } from '../services/mapasService';

const local = (latitude: number, longitude = -37) => ({
  endereco: 'Endereço de teste',
  coordenadas: { latitude, longitude },
});
const dados = {
  origem: local(-10),
  destino: local(-12),
  paradas: [local(-11)],
  retornarOrigem: true,
  inicioPrevisto: '2026-11-27T13:00:00-03:00',
  fimPrevisto: '2026-11-27T14:00:00-03:00',
};
const contexto = { sinal: new AbortController().signal, prazoMs: 2500 };

function codificarPolyline5(pontos: Array<{ latitude: number; longitude: number }>): string {
  let latitudeAnterior = 0;
  let longitudeAnterior = 0;
  let resultado = '';
  const codificar = (delta: number) => {
    let valor = delta < 0 ? -delta * 2 - 1 : delta * 2;
    while (valor >= 0x20) {
      resultado += String.fromCharCode((0x20 | (valor & 0x1f)) + 63);
      valor = Math.floor(valor / 32);
    }
    resultado += String.fromCharCode(valor + 63);
  };
  for (const ponto of pontos) {
    const latitude = Math.round(ponto.latitude * 1e5);
    const longitude = Math.round(ponto.longitude * 1e5);
    codificar(latitude - latitudeAnterior);
    codificar(longitude - longitudeAnterior);
    latitudeAnterior = latitude;
    longitudeAnterior = longitude;
  }
  return resultado;
}

describe('cálculo administrativo de roteiro (SCRUM-281)', () => {
  it('aceita 0 a 8 paradas, rejeita 9, rejeita IDs duplicados e exige período válido', () => {
    const validar = (total: number) =>
      roteiroAdministrativoSchema.safeParse({ ...dados, paradas: Array.from({ length: total }, () => local(-11)) });
    expect(validar(0).success).toBe(true);
    expect(validar(8).success).toBe(true);
    expect(validar(9).success).toBe(false);
    expect(roteiroAdministrativoSchema.safeParse({ ...dados, fimPrevisto: dados.inicioPrevisto }).success).toBe(false);
    expect(
      roteiroAdministrativoSchema.safeParse({
        ...dados,
        paradas: [{ ...local(-11), id: 10 }, { ...local(-11.5), id: 10 }],
      }).success,
    ).toBe(false);
  });

  it('usa sequência manual, normaliza coordenadas para 6 casas e retorna duração do OSRM', async () => {
    const geometry = codificarPolyline5([
      { latitude: -10.000000, longitude: -37.000000 },
      { latitude: -11.123456, longitude: -37.000000 },
      { latitude: -12.000000, longitude: -37.000000 },
      { latitude: -10.000000, longitude: -37.000000 },
    ]);
    const http = vi.fn<typeof fetch>(async () => Response.json({
      code: 'Ok',
      routes: [{ distance: 444000, duration: 720.1, geometry }],
    }));
    const mapas = criarMapasService({ entradas: 10, orcamentoMs: 2500, http, registrar: () => {} });
    const comAltaPrecisao = roteiroAdministrativoSchema.parse({
      ...dados,
      origem: local(-10.0000004, -37.0000004),
      paradas: [local(-11.1234564, -37.0000001)],
    });
    const resultado = await calcularRoteiroAdministrativo(comAltaPrecisao, mapas.rota, contexto);
    expect(String(http.mock.calls[0]?.[0])).toContain('-37,-10;-37,-11.123456;-37,-12;-37,-10');
    expect(resultado).toMatchObject({ metodo: 'OSRM', distanciaMetros: 444000, duracaoSegundos: 720, geometria: geometry });
    expect(montarPlanejamentoAdministrativo(comAltaPrecisao, 'Rota sintética', 7, resultado, null))
      .toMatchObject({
        metodo_calculo_distancia: 'OSRM',
        distancia_estimada_metros: 444000,
        geometria_roteiro: geometry,
      });
    // Segunda chamada com mesma representação canônica reutiliza o cache sem nova chamada HTTP.
    await calcularRoteiroAdministrativo(comAltaPrecisao, mapas.rota, contexto);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('preserva endereço livre sem fabricar cálculo com coordenadas incompletas', async () => {
    const calcular = vi.fn();
    const roteiro = roteiroAdministrativoSchema.parse({ ...dados, paradas: [{ endereco: 'Somente o endereço' }] });
    expect(await calcularRoteiroAdministrativo(roteiro, calcular, contexto))
      .toEqual({ metodo: 'INDISPONIVEL', motivo: 'SEM_COORDENADAS' });
    expect(calcular).not.toHaveBeenCalled();
  });

  it('degrada ROTA_INDISPONIVEL, ROTA_LIMITE_PROVEDOR (TooBig) e erros 503 de mapas (MAPAS_OCUPADOS/MAPAS_ORCAMENTO) para INDISPONIVEL sem engolir outros erros', async () => {
    const roteiro = roteiroAdministrativoSchema.parse(dados);
    for (const [status, codigo] of [
      [422, 'ROTA_INDISPONIVEL'],
      [422, 'ROTA_LIMITE_PROVEDOR'],
      [503, 'MAPAS_OCUPADOS'],
      [503, 'MAPAS_ORCAMENTO'],
    ] as const) {
      const calcular = vi.fn().mockRejectedValue(new AppError('Falha do provedor', status, codigo));
      expect(await calcularRoteiroAdministrativo(roteiro, calcular, contexto))
        .toEqual({ metodo: 'INDISPONIVEL', motivo: 'SEM_ROTA' });
    }
    const erroAuth = vi.fn().mockRejectedValue(new AppError('Sem permissão', 403, 'FORBIDDEN'));
    await expect(calcularRoteiroAdministrativo(roteiro, erroAuth, contexto)).rejects.toMatchObject({
      statusCode: 403,
      codigo: 'FORBIDDEN',
    });
  });

  it('valida revisão com normalização canônica e protege paradas REALIZADA e NAO_REALIZADA, posição, remoção, origem e início', () => {
    const realizada = { endereco: 'Parada 1', coordenadas: { latitude: -10.912345, longitude: -37.054321 }, id: 33 };
    const naoRealizada = { endereco: 'Parada 2', coordenadas: { latitude: -10.922345, longitude: -37.064321 }, id: 34 };
    const pendente = { endereco: 'Parada 3', coordenadas: { latitude: -10.932345, longitude: -37.074321 }, id: 35 };
    const vigente = {
      versao: 9,
      origem: { endereco: '  Origem Vigente  ', coordenadas: { latitude: -10, longitude: -37 } },
      inicioPrevisto: dados.inicioPrevisto,
      paradas: [
        { ...realizada, endereco: '  Parada 1  ', estado: 'REALIZADA' as const },
        { ...naoRealizada, estado: 'NAO_REALIZADA' as const },
        { ...pendente, estado: 'PENDENTE' as const },
      ],
    };
    const propostaBase = {
      versaoRoteiro: 9,
      justificativa: 'Ajuste futuro aprovado',
      roteiro: {
        ...dados,
        origem: { endereco: 'Origem Vigente', coordenadas: { latitude: -10.0000001, longitude: -37.0000001 } },
        paradas: [
          { ...realizada, coordenadas: { latitude: -10.9123451, longitude: -37.0543211 } },
          naoRealizada,
          { ...pendente, endereco: 'Parada 3 ajustada' },
        ],
        retornarOrigem: false,
      },
    };

    // Reenvio canônico equivalente + alteração de trecho futuro e retorno permitido -> aceito.
    expect(validarRevisaoRoteiroAdministrativo(propostaBase, vigente).versaoRoteiro).toBe(9);

    // Versão obsoleta -> 409 ROTEIRO_DESATUALIZADO.
    expect(() => validarRevisaoRoteiroAdministrativo({ ...propostaBase, versaoRoteiro: 8 }, vigente))
      .toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_DESATUALIZADO' }));

    // ID alheio -> 422 ROTEIRO_PARADA_INDEVIDA.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, paradas: [realizada, naoRealizada, { ...pendente, id: 99 }] },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 422, codigo: 'ROTEIRO_PARADA_INDEVIDA' }));

    // Alteração de endereço em REALIZADA -> 409 ROTEIRO_PARADA_DECIDIDA.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, paradas: [{ ...realizada, endereco: 'Outro local' }, naoRealizada, pendente] },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_PARADA_DECIDIDA' }));

    // Alteração real de coordenada em NAO_REALIZADA -> 409 ROTEIRO_PARADA_DECIDIDA.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: {
        ...propostaBase.roteiro,
        paradas: [realizada, { ...naoRealizada, coordenadas: { latitude: -10.92235, longitude: -37.064321 } }, pendente],
      },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_PARADA_DECIDIDA' }));

    // Troca de posição de parada decidida -> 409 ROTEIRO_PARADA_DECIDIDA.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, paradas: [naoRealizada, realizada, pendente] },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_PARADA_DECIDIDA' }));

    // Remoção de parada decidida -> 409 ROTEIRO_PARADA_DECIDIDA.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, paradas: [realizada] },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_PARADA_DECIDIDA' }));

    // Alteração de origem após decisão -> 409 ROTEIRO_ORIGEM_CONSOLIDADA.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, origem: { endereco: 'Outra origem', coordenadas: { latitude: -10, longitude: -37 } } },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_ORIGEM_CONSOLIDADA' }));

    // Alteração de inicioPrevisto após decisão -> 409 ROTEIRO_INICIO_CONSOLIDADO.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, inicioPrevisto: '2026-11-27T13:10:00-03:00' },
    }, vigente)).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_INICIO_CONSOLIDADO' }));

    // Alteração de fimPrevisto durante execução ou antes dela -> 409 ROTEIRO_PERIODO_REQUER_REPROGRAMACAO.
    expect(() => validarRevisaoRoteiroAdministrativo({
      ...propostaBase,
      roteiro: { ...propostaBase.roteiro, fimPrevisto: '2026-11-27T15:30:00-03:00' },
    }, { ...vigente, fimPrevisto: dados.fimPrevisto })).toThrow(
      expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_PERIODO_REQUER_REPROGRAMACAO' }),
    );

    // Alteração de inicioPrevisto antes da execução (sem paradas decididas) -> 409 ROTEIRO_PERIODO_REQUER_REPROGRAMACAO.
    expect(() => validarRevisaoRoteiroAdministrativo({
      versaoRoteiro: 1,
      justificativa: 'Tentativa de mudança temporal fora de A6',
      roteiro: { ...dados, inicioPrevisto: '2026-11-27T13:15:00-03:00', fimPrevisto: '2026-11-27T14:15:00-03:00' },
    }, {
      versao: 1,
      paradas: [],
      inicioPrevisto: dados.inicioPrevisto,
      fimPrevisto: dados.fimPrevisto,
      emExecucao: false,
    })).toThrow(expect.objectContaining({ statusCode: 409, codigo: 'ROTEIRO_PERIODO_REQUER_REPROGRAMACAO' }));
  });
});
