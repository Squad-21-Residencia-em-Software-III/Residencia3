import { afterEach, describe, expect, it, vi } from 'vitest'
import { correcaoExternaApi, limparCorrecao, normalizarMotivo } from './correcaoExternaApi'
import { normalizarConsulta } from './solicitacaoExternaApi'

const BASE = { protocolo: 'SVO-20261127-ABCDEF123456', status: 'EM_ANALISE', mensagem_publica: null, atualizada_em: null }
const ACOES = { versao: 3, pode_corrigir: true, pode_pedir_cancelamento: true, pedido_cancelamento: null }

function respostaJson(corpo: unknown) {
  return new Response(JSON.stringify(corpo), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

describe('correcaoExternaApi', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sem os campos novos (back antigo), não há ações', () => {
    expect(normalizarConsulta(BASE)).not.toHaveProperty('acoes')
  })

  it('lê versão, permissões e pedido de cancelamento', () => {
    expect(
      normalizarConsulta({
        ...BASE,
        ...ACOES,
        pode_corrigir: false,
        pedido_cancelamento: { estado: 'NEGADO', solicitado_em: '2026-11-28T10:00:00-03:00', resposta_publica: 'O atendimento já saiu.' },
      }).acoes,
    ).toEqual({
      versao: 3,
      podeCorrigir: false,
      podePedirCancelamento: true,
      pedidoCancelamento: { estado: 'NEGADO', solicitadoEm: '2026-11-28T10:00:00-03:00', respostaPublica: 'O atendimento já saiu.' },
    })
  })

  it('campos novos fora do contrato viram resposta inesperada', () => {
    expect(() => normalizarConsulta({ ...BASE, ...ACOES, versao: '3' })).toThrow('Resposta inesperada')
    expect(() => normalizarConsulta({ ...BASE, ...ACOES, pode_corrigir: 'sim' })).toThrow('Resposta inesperada')
    expect(() => normalizarConsulta({ ...BASE, ...ACOES, pedido_cancelamento: { estado: 'CANCELADO' } })).toThrow('Resposta inesperada')
  })

  it('a consulta com ações não traz campos extras da API', () => {
    const consulta = normalizarConsulta({ ...BASE, ...ACOES, motorista: 'X', telefone_solicitante: '79999999999' })
    expect(Object.keys(consulta).sort()).toEqual(['acoes', 'atualizadoEm', 'estado', 'expiraEm', 'mensagemPublica', 'protocolo'])
  })

  it('envia só o que foi preenchido, sem espaços nas pontas', () => {
    expect(limparCorrecao({ telefone_solicitante: ' 79 9999-0000 ', email_solicitante: '  ', sem_numero_imovel: false })).toEqual({
      telefone_solicitante: '79 9999-0000',
    })
    expect(limparCorrecao({ sem_numero_imovel: true })).toEqual({ sem_numero_imovel: true })
  })

  it('correção: credencial no corpo, chave de idempotência no cabeçalho, chamada pública', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respostaJson({ ...BASE, ...ACOES, versao: 4 }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await correcaoExternaApi.corrigir(
      { protocolo: BASE.protocolo, credencial: 'segredo', versao: 3, chaveIdempotencia: 'chave-1' },
      { local_ocorrencia: ' Rua Nova, 10 ', protocolo: 'OUTRO', credencial: 'OUTRA', versao: 99, estado: 'CANCELADA' } as never,
    )
    const [url, opcoes] = fetchMock.mock.calls[0]!
    expect(String(url)).toMatch(/\/solicitacoes-svo\/externas\/correcao$/)
    expect(String(url)).not.toContain('segredo')
    expect(JSON.parse(opcoes.body)).toEqual({ protocolo: BASE.protocolo, credencial: 'segredo', versao: 3, local_ocorrencia: 'Rua Nova, 10' })
    expect(opcoes.headers['Idempotency-Key']).toBe('chave-1')
    expect(opcoes.headers.Authorization).toBeUndefined()
    expect(opcoes.credentials).toBe('omit')
    expect(opcoes.cache).toBe('no-store')
    expect(r.acoes?.versao).toBe(4)
  })

  it('pedido de cancelamento vai para a rota própria com o motivo', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      respostaJson({ ...BASE, ...ACOES, versao: 4, pode_pedir_cancelamento: false, pedido_cancelamento: { estado: 'PENDENTE', solicitado_em: null, resposta_publica: null } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = await correcaoExternaApi.pedirCancelamento(
      { protocolo: BASE.protocolo, credencial: 'segredo', versao: 3, chaveIdempotencia: 'chave-2' },
      ' Família providenciou ',
    )
    const [url, opcoes] = fetchMock.mock.calls[0]!
    expect(String(url)).toMatch(/\/solicitacoes-svo\/externas\/pedido-cancelamento$/)
    expect(JSON.parse(opcoes.body)).toMatchObject({ motivo: 'Família providenciou', versao: 3 })
    expect(r.acoes?.pedidoCancelamento?.estado).toBe('PENDENTE')
    expect(r.estado).toBe('EM_ANALISE')
  })

  it('normalizarMotivo exige pelo menos 5 caracteres úteis conforme SCRUM-268', () => {
    expect(() => normalizarMotivo('abcd')).toThrow('5 a 500 caracteres')
    expect(() => normalizarMotivo('a   b')).toThrow('5 a 500 caracteres')
    expect(normalizarMotivo('  Motivo   válido  ')).toBe('Motivo válido')
  })
})
