import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  capturarPosicaoAtual,
  dispensaValida,
  normalizarResultadoDecisao,
  paradasAdministrativasApi,
} from './paradasAdministrativasApi';

const resposta = (corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status: 200, headers: { 'Content-Type': 'application/json' } });

const RECIBO_REALIZADA = { paradaId: 32, estado: 'REALIZADA', origemDecisao: 'MANUAL', decididoEm: '2026-12-01T13:00:00.000Z', checkpointId: 9 };
const RECIBO_NAO = { paradaId: 32, estado: 'NAO_REALIZADA', origemDecisao: 'MANUAL', decididoEm: '2026-12-01T13:00:00.000Z', checkpointId: null, sinalOperacionalGestor: true };

describe('paradasAdministrativasApi (contrato da SCRUM-285)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('consulta proximidade, registra apresentação e só aceita confirmação automática coerente', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(resposta({ paradaId: 32, versaoRoteiro: 3, proximidade: true, apresentado: false, vigente: true }))
      .mockResolvedValueOnce(resposta({ viagem_frota_id: 40, parada_id: 32, versao_roteiro: 3, apresentado_em: '2026-12-01T13:00:00.000Z', respondido_em: null, invalidado_em: null }))
      .mockResolvedValueOnce(resposta({ confirmada: true, paradaId: 32, estado: 'REALIZADA', origemDecisao: 'AUTOMATICA', checkpointId: 9 }))
      .mockResolvedValueOnce(resposta({ confirmada: true, paradaId: 33, estado: 'REALIZADA', origemDecisao: 'AUTOMATICA', checkpointId: 9 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await paradasAdministrativasApi.consultarProximidade(40, 32, 3)).toEqual({ proximidade: true, apresentado: false, vigente: true });
    await paradasAdministrativasApi.solicitarConfirmacao(40, 32, 3);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({ versaoRoteiro: 3 });
    expect(await paradasAdministrativasApi.avaliarPermanencia(40, 32)).toEqual({ confirmada: true });
    await expect(paradasAdministrativasApi.avaliarPermanencia(40, 32)).rejects.toThrow('Resposta inesperada');
    expect(JSON.parse(fetchMock.mock.calls[2]![1].body)).toEqual({});
  });

  it('REALIZADA leva a evidência GPS no formato da 288', async () => {
    const fetchMock = vi.fn().mockResolvedValue(resposta(RECIBO_REALIZADA));
    vi.stubGlobal('fetch', fetchMock);
    const gps = { latitude: -10.9, longitude: -37, precisaoMetros: 15, capturadoEm: '2026-12-01T13:00:00.000Z' };
    const r = await paradasAdministrativasApi.decidir(40, 32, { versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'REALIZADA', evidencia: { origem: 'GPS', gps } });
    const [url, opcoes] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/viagens\/administrativas\/40\/paradas\/32\/decidir$/);
    expect(JSON.parse(opcoes.body)).toEqual({ versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'REALIZADA', evidencia: { origem: 'GPS', gps } });
    expect(r).toMatchObject({ estado: 'REALIZADA', checkpointId: 9, origemDecisao: 'MANUAL' });
  });

  it('REALIZADA com dispensa aprovada leva só a autorização', async () => {
    const fetchMock = vi.fn().mockResolvedValue(resposta(RECIBO_REALIZADA));
    vi.stubGlobal('fetch', fetchMock);
    await paradasAdministrativasApi.decidir(40, 32, { versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'REALIZADA', evidencia: { origem: 'DISPENSA', autorizacaoId: 77 } });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).evidencia).toEqual({ origem: 'DISPENSA', autorizacaoId: 77 });
  });

  it('NAO_REALIZADA leva só o motivo, sem espaços nas pontas', async () => {
    const fetchMock = vi.fn().mockResolvedValue(resposta(RECIBO_NAO));
    vi.stubGlobal('fetch', fetchMock);
    await paradasAdministrativasApi.decidir(40, 32, { versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'NAO_REALIZADA', motivo: ' Local fechado ' });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ versaoRoteiro: 3, chaveIdempotencia: 'k', decisao: 'NAO_REALIZADA', motivo: 'Local fechado' });
  });

  it.each([
    ['outra parada', { ...RECIBO_REALIZADA, paradaId: 33 }],
    ['estado diferente do pedido', { ...RECIBO_REALIZADA, estado: 'NAO_REALIZADA', checkpointId: null }],
    ['origem ausente', { ...RECIBO_REALIZADA, origemDecisao: undefined }],
    ['origem fora do contrato', { ...RECIBO_REALIZADA, origemDecisao: 'GESTOR' }],
    ['sem horário', { ...RECIBO_REALIZADA, decididoEm: null }],
    ['horário inválido', { ...RECIBO_REALIZADA, decididoEm: 'ontem' }],
    ['realizada sem checkpoint', { ...RECIBO_REALIZADA, checkpointId: null }],
    ['corpo vazio', {}],
  ])('recibo incoerente (%s) vira erro, não confirmação', (_caso, corpo) => {
    expect(() => normalizarResultadoDecisao(corpo, { paradaId: 32, decisao: 'REALIZADA' })).toThrow('Resposta inesperada');
  });

  it('não realizada com checkpoint também é incoerente', () => {
    expect(() => normalizarResultadoDecisao({ ...RECIBO_NAO, checkpointId: 5 }, { paradaId: 32, decisao: 'NAO_REALIZADA' })).toThrow();
    expect(normalizarResultadoDecisao(RECIBO_NAO, { paradaId: 32, decisao: 'NAO_REALIZADA' })).toMatchObject({ checkpointId: null });
    expect(normalizarResultadoDecisao({ ...RECIBO_REALIZADA, origemDecisao: 'AUTOMATICA' }, { paradaId: 32, decisao: 'REALIZADA' }).origemDecisao).toBe('AUTOMATICA');
  });

  it('dispensas: consulta e pedido no marco da parada; só vale aprovada, com autorização, não revogada e não vencida', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(resposta([
        { id: 4, status: 'APROVADA', autorizacao_id: 69, revogada_em: null, expira_em: '2020-01-01T00:00:00Z' },
        { id: 3, status: 'APROVADA', autorizacao_id: 70, revogada_em: '2026-12-01T10:00:00Z', expira_em: '2099-01-01T00:00:00Z' },
        { id: 2, status: 'APROVADA', autorizacao_id: 71, revogada_em: null, expira_em: '2099-01-01T00:00:00Z' },
        { id: 1, status: 'RECUSADA', autorizacao_id: null, revogada_em: null },
      ]))
      .mockResolvedValueOnce(resposta({ id: 4 }));
    vi.stubGlobal('fetch', fetchMock);
    const lista = await paradasAdministrativasApi.consultarDispensas(40, 32, 3);
    expect(dispensaValida(lista)).toMatchObject({ id: 2, autorizacaoId: 71 });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ marco: { operacao: 'ADMINISTRATIVA', viagemId: 40, etapa: 'PARADA', paradaId: 32, versao: 3 } });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/viagens\/gps\/dispensas\/consultar$/);
    await paradasAdministrativasApi.pedirDispensa(40, 32, 3, ' GPS não liga ');
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toMatchObject({ motivo: 'GPS não liga' });
    expect(dispensaValida([{ id: 1, status: 'PENDENTE', autorizacaoId: null, revogada: false, expiraEm: null }])).toBeNull();
  });
});

describe('captura de GPS (SCRUM-288/289)', () => {
  const posicao = (extra: Partial<GeolocationPosition> = {}) =>
    ({ coords: { latitude: -10.9, longitude: -37, accuracy: 18 }, timestamp: Date.parse('2026-12-01T13:00:00.000Z'), ...extra }) as GeolocationPosition;

  it('leitura nova e precisa, primeiro com 5 s', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback, _erro?: PositionErrorCallback, _opcoes?: PositionOptions) => ok(posicao()));
    await expect(capturarPosicaoAtual({ getCurrentPosition } as unknown as Geolocation)).resolves.toEqual({
      latitude: -10.9, longitude: -37, precisaoMetros: 18, capturadoEm: '2026-12-01T13:00:00.000Z',
    });
    expect(getCurrentPosition.mock.calls[0]![2]).toMatchObject({ enableHighAccuracy: true, maximumAge: 0, timeout: 5000 });
  });

  it('tempo esgotado na primeira: tenta de novo com 15 s', async () => {
    const getCurrentPosition = vi.fn()
      .mockImplementationOnce((_ok: PositionCallback, erro: PositionErrorCallback) => erro({ code: 3 } as GeolocationPositionError))
      .mockImplementationOnce((ok: PositionCallback) => ok(posicao()));
    await expect(capturarPosicaoAtual({ getCurrentPosition } as unknown as Geolocation)).resolves.toMatchObject({ precisaoMetros: 18 });
    expect(getCurrentPosition.mock.calls.map((c) => ((c as unknown[])[2] as PositionOptions).timeout)).toEqual([5000, 15000]);
  });

  it('permissão negada não insiste; duas falhas explicam; sem horário válido não há evidência', async () => {
    const negado = vi.fn((_ok: PositionCallback, erro: PositionErrorCallback) => erro({ code: 1 } as GeolocationPositionError));
    await expect(capturarPosicaoAtual({ getCurrentPosition: negado } as unknown as Geolocation)).rejects.toThrow(/bloqueada/);
    expect(negado).toHaveBeenCalledTimes(1);

    const lento = vi.fn((_ok: PositionCallback, erro: PositionErrorCallback) => erro({ code: 3 } as GeolocationPositionError));
    await expect(capturarPosicaoAtual({ getCurrentPosition: lento } as unknown as Geolocation)).rejects.toThrow(/demorou demais/);
    expect(lento).toHaveBeenCalledTimes(2);

    const semHorario = vi.fn((ok: PositionCallback) => ok(posicao({ timestamp: 0 })));
    await expect(capturarPosicaoAtual({ getCurrentPosition: semHorario } as unknown as Geolocation)).rejects.toThrow(/Não foi possível obter/);
    await expect(capturarPosicaoAtual(undefined)).rejects.toThrow(/não informa a localização/);
  });
});
