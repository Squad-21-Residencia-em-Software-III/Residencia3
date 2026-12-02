import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  camposRoteiroNovaSolicitacao,
  editavelDoRoteiro,
  diferencasRoteiro,
  fimDoDiaEmBrasilia,
  origemConsolidada,
  periodoParaRevisao,
  normalizarRoteiroAdministrativo,
  normalizarVersoesRoteiro,
  paradasDecididasDe,
  roteiroAdministrativoApi,
} from './roteiroAdministrativoApi'
import type { RoteiroEditavel } from '../../utils/roteiroAdministrativo'

const COORD = { latitude: -10.9, longitude: -37.05 }

const DTO = {
  solicitacaoId: 7,
  versaoRoteiro: 2,
  versaoRoteiroAprovada: 1,
  versaoRoteiroInicio: null,
  viagemId: null,
  viagemStatus: null,
  retornarOrigem: true,
  origem: { endereco: 'Sede FSPH', coordenadas: COORD },
  destino: { endereco: 'HUSE', coordenadas: null },
  distanciaEstimadaMetros: 12500,
  metodoCalculoDistancia: 'OSRM',
  geometriaRoteiro: null,
  paradas: [
    { id: 32, ordem: 2, endereco: 'Parada B', coordenadas: null, estado: 'PENDENTE', decididoEm: null, decididoPor: null, justificativaDecisao: null },
    { id: 31, ordem: 1, endereco: 'Parada A', coordenadas: COORD, estado: 'REALIZADA', decididoEm: '2026-12-01T10:00:00.000Z', decididoPor: 3, justificativaDecisao: null },
  ],
}

function respostaJson(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('roteiroAdministrativoApi (contrato da SCRUM-281)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('lê o roteiro vigente, ordena as paradas e marca as decididas', () => {
    const r = normalizarRoteiroAdministrativo(DTO)
    expect(r.paradas.map((p) => p.id)).toEqual([31, 32])
    expect(r.metodoCalculoDistancia).toBe('OSRM')
    expect([...paradasDecididasDe(r)]).toEqual([31])
  })

  it('resposta fora do contrato vira erro, em vez de mostrar dado errado', () => {
    expect(() => normalizarRoteiroAdministrativo({ ...DTO, paradas: [{ ...DTO.paradas[0], estado: 'CANCELADA' }] })).toThrow('Resposta inesperada')
    expect(() => normalizarRoteiroAdministrativo({ ...DTO, versaoRoteiro: '2' })).toThrow('Resposta inesperada')
    expect(() => normalizarRoteiroAdministrativo({ ...DTO, origem: { endereco: 'X', coordenadas: { latitude: 200, longitude: 0 } } })).toThrow()
  })

  it('o editor recebe as paradas salvas com id e chave estável', () => {
    const editavel = editavelDoRoteiro(normalizarRoteiroAdministrativo(DTO))
    expect(editavel.paradas.map((p) => [p.id, p.chave])).toEqual([[31, 'parada-salva-31'], [32, 'parada-salva-32']])
    expect(editavel.retornarOrigem).toBe(true)
  })

  it('histórico: versão mais recente primeiro, com o número de paradas da foto', () => {
    const versoes = normalizarVersoesRoteiro([
      { versao: 1, justificativa: 'Planejamento inicial', criado_em: '2026-11-30T12:00:00.000Z', snapshot_paradas: [{}], metodo_calculo_distancia: null, distancia_estimada_metros: null },
      { versao: 2, justificativa: 'Inclui a parada B', criado_em: '2026-12-01T12:00:00.000Z', snapshot_paradas: [{}, {}], metodo_calculo_distancia: 'OSRM', distancia_estimada_metros: '12500' },
    ])
    expect(versoes.map((v) => [v.versao, v.quantidadeParadas])).toEqual([[2, 2], [1, 1]])
    expect(versoes[0]!.distanciaEstimadaMetros).toBe(12500)
  })

  it('revisar envia a versão esperada, a justificativa e o roteiro sem as chaves da tela', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respostaJson({ ...DTO, versaoRoteiro: 3 }))
    vi.stubGlobal('fetch', fetchMock)
    const roteiro: RoteiroEditavel = {
      origem: { endereco: ' Sede FSPH ', coordenadas: COORD },
      destino: { endereco: 'HUSE', coordenadas: null },
      paradas: [{ chave: 'parada-salva-31', id: 31, endereco: 'Parada A', coordenadas: COORD }, { chave: 'nova', endereco: 'Parada C', coordenadas: null }],
      retornarOrigem: false,
    }
    const r = await roteiroAdministrativoApi.revisar(7, {
      versaoRoteiro: 2, justificativa: ' Troca da parada B ', roteiro,
      inicioPrevisto: '2026-12-02T11:00:00.000Z', fimPrevisto: '2026-12-02T15:00:00.000Z',
    })
    const [url, opcoes] = fetchMock.mock.calls[0]!
    expect(String(url)).toMatch(/\/solicitacoes-viagem\/7\/roteiro$/)
    expect(opcoes.method).toBe('PUT')
    expect(JSON.parse(opcoes.body)).toEqual({
      versaoRoteiro: 2,
      justificativa: 'Troca da parada B',
      roteiro: {
        origem: { endereco: 'Sede FSPH', coordenadas: COORD },
        destino: { endereco: 'HUSE', coordenadas: null },
        paradas: [{ endereco: 'Parada A', coordenadas: COORD, id: 31 }, { endereco: 'Parada C', coordenadas: null }],
        retornarOrigem: false,
        inicioPrevisto: '2026-12-02T11:00:00.000Z',
        fimPrevisto: '2026-12-02T15:00:00.000Z',
      },
    })
    expect(r.versaoRoteiro).toBe(3)
  })

  it('criação: coordenadas só quando existem e paradas no formato da 281', () => {
    const roteiro: RoteiroEditavel = {
      origem: { endereco: 'Sede', coordenadas: COORD },
      destino: { endereco: 'HUSE', coordenadas: null },
      paradas: [{ chave: 'p1', endereco: ' Parada A ', coordenadas: null }],
      retornarOrigem: true,
    }
    expect(camposRoteiroNovaSolicitacao(roteiro)).toEqual({
      origem: 'Sede',
      destino: 'HUSE',
      origem_lat: COORD.latitude,
      origem_lng: COORD.longitude,
      roteiro: { paradas: [{ endereco: 'Parada A', coordenadas: null }], retornarOrigem: true },
    })
  })

  it('período da revisão: o vigente do servidor; sem fim, o fim do dia em Brasília (regra do servidor)', () => {
    const base = normalizarRoteiroAdministrativo({ ...DTO, inicioPrevisto: '2026-12-02T11:00:00.000Z', fimPrevisto: '2026-12-02T18:00:00.000Z' })
    expect(periodoParaRevisao(base)).toEqual({ inicioPrevisto: '2026-12-02T11:00:00.000Z', fimPrevisto: '2026-12-02T18:00:00.000Z' })
    // Sem fim explícito: a meia-noite seguinte em Brasília (como o servidor), nunca saída + 1h
    const semFim = normalizarRoteiroAdministrativo({ ...DTO, inicioPrevisto: '2026-12-02T11:00:00.000Z', fimPrevisto: null })
    expect(periodoParaRevisao(semFim)).toEqual({ inicioPrevisto: '2026-12-02T11:00:00.000Z', fimPrevisto: '2026-12-03T03:00:00.000Z' })
    // Saída às 22h de Brasília (01h UTC do dia seguinte) continua no mesmo dia de Brasília
    expect(fimDoDiaEmBrasilia('2026-12-03T01:00:00.000Z')).toBe('2026-12-03T03:00:00.000Z')
    expect(periodoParaRevisao(normalizarRoteiroAdministrativo({ ...DTO, inicioPrevisto: null }))).toBeNull()
  })

  it('origem consolidada com a viagem em andamento ou com parada decidida', () => {
    const r = normalizarRoteiroAdministrativo(DTO)
    expect(origemConsolidada({ ...r, viagemStatus: 'AGENDADA', paradas: r.paradas.map((p) => ({ ...p, estado: 'PENDENTE' as const })) })).toBe(false)
    expect(origemConsolidada({ ...r, viagemStatus: 'EM_ANDAMENTO', paradas: [] })).toBe(true)
    expect(origemConsolidada({ ...r, viagemStatus: null, paradas: [{ ...r.paradas[0]!, estado: 'NAO_REALIZADA' }] })).toBe(true)
  })

  it('diferenças entre versões: locais, inclusão e remoção de paradas, ordem e retorno', () => {
    const local = (endereco: string) => ({ endereco, coordenadas: null })
    const antes = { origem: local('Sede'), destino: local('HUSE'), paradas: [local('A'), local('B')], retornarOrigem: false }
    expect(diferencasRoteiro(antes, antes)).toEqual([])
    expect(diferencasRoteiro(antes, { ...antes, paradas: [local('B'), local('A'), local('C')], retornarOrigem: true })).toEqual([
      'Parada 1: A → B',
      'Parada 2: B → A',
      'Parada 3 incluída: C',
      'Passou a retornar à origem no fim',
    ])
    expect(diferencasRoteiro(antes, { ...antes, origem: local('Anexo'), paradas: [local('A')] })).toEqual([
      'Origem: Sede → Anexo',
      'Parada 2 removida: B',
    ])
  })
})
