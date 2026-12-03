import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './http';
import {
  dispensaAtivaDoMarco,
  marcoGpsApi,
  normalizarListaEmergenciasGps,
  normalizarPoliticaMarcoGps,
  type PedidoDispensaGps,
} from './marcoGpsApi';

const resposta = (status: number, corpo: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => corpo,
  headers: { get: () => null },
});

describe('marcoGpsApi', () => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('consulta política GPS do marco e normaliza o contrato', async () => {
    fetchMock.mockResolvedValueOnce(
      resposta(200, {
        versao: 2,
        gpsObrigatorio: true,
        deslocamentoId: 45,
        saidaFisicaRegistrada: true,
        ordemReferenciaFinal: 11,
      }),
    );

    const pol = await marcoGpsApi.consultarPolitica('SVO', 11);
    expect(pol).toEqual({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: 45,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: 11,
    });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.pathname).toMatch(/\/viagens\/gps\/politica\/SVO\/11$/);
    expect(init.method).toBe('GET');
  });

  it('rejeita política ou emergências malformadas com ApiError 502', () => {
    expect(() => normalizarPoliticaMarcoGps({ gpsObrigatorio: 'sim' })).toThrow(ApiError);
    expect(() => normalizarListaEmergenciasGps([{ id: 'x' }])).toThrow(ApiError);
  });

  it('solicita dispensa de GPS vinculando excecaoFotoId quando informado', async () => {
    fetchMock.mockResolvedValueOnce(
      resposta(201, {
        id: 33,
        status: 'PENDENTE',
        motivo: 'Sem sinal no subsolo',
        autorizacao_id: null,
        excecao_foto_id: 9,
        revogada_em: null,
        expira_em: null,
      }),
    );

    const pedido = await marcoGpsApi.solicitarDispensa(
      { operacao: 'ADMINISTRATIVA', viagemId: 7, etapa: 'SAIDA', versao: 1 },
      '  Sem sinal no subsolo  ',
      { excecaoFotoId: 9 },
    );
    expect(pedido.id).toBe(33);
    expect(pedido.excecaoFotoId).toBe(9);

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.pathname).toMatch(/\/viagens\/gps\/dispensas$/);
    expect(JSON.parse(String(init.body))).toEqual({
      marco: { operacao: 'ADMINISTRATIVA', viagemId: 7, etapa: 'SAIDA', versao: 1 },
      motivo: 'Sem sinal no subsolo',
      excecaoFotoId: 9,
    });
  });

  it('decide dispensa aprovando com expiraEm futuro e revoga autorização', async () => {
    fetchMock
      .mockResolvedValueOnce(
        resposta(200, {
          id: 33,
          status: 'APROVADA',
          motivo: 'Sem sinal',
          justificativa: 'Aprovado pelo gestor',
          autorizacao_id: 88,
          excecao_foto_id: null,
          revogada_em: null,
          expira_em: '2026-12-03T12:00:00.000Z',
        }),
      )
      .mockResolvedValueOnce(
        resposta(200, {
          id: 33,
          status: 'APROVADA',
          motivo: 'Sem sinal',
          justificativa: 'Cancelado',
          autorizacao_id: 88,
          excecao_foto_id: null,
          revogada_em: '2026-12-02T22:00:00.000Z',
          expira_em: '2026-12-03T12:00:00.000Z',
        }),
      );

    const aprovada = await marcoGpsApi.decidirDispensa(
      33,
      'APROVADA',
      'Aprovado pelo gestor',
      '2026-12-03T12:00:00-03:00',
    );
    expect(aprovada.autorizacaoId).toBe(88);

    const revogada = await marcoGpsApi.revogarDispensa(33, 'Motivo da revogação');
    expect(revogada.revogada).toBe(true);
  });

  it('dispensaAtivaDoMarco respeita validade, revogação e caso ordemSaidaId sem autorizacaoId', () => {
    const agora = Date.parse('2026-12-02T20:00:00.000Z');
    const lista: PedidoDispensaGps[] = [
      {
        id: 1,
        status: 'APROVADA',
        motivo: 'Expirada',
        justificativa: null,
        autorizacaoId: 10,
        excecaoFotoId: null,
        revogada: false,
        expiraEm: '2026-12-02T19:00:00.000Z',
        criadoEm: null,
      },
      {
        id: 2,
        status: 'APROVADA',
        motivo: 'Saída SVO sem deslocamento',
        justificativa: null,
        autorizacaoId: null,
        excecaoFotoId: null,
        revogada: false,
        expiraEm: '2026-12-02T22:00:00.000Z',
        criadoEm: null,
      },
    ];

    expect(dispensaAtivaDoMarco(lista, false, agora)).toBeNull();
    expect(dispensaAtivaDoMarco(lista, true, agora)?.id).toBe(2);
  });
});
