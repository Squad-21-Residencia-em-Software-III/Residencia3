import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SecaoRoteiroAdministrativo } from './SecaoRoteiroAdministrativo'
import { roteiroAdministrativoApi, type RoteiroAdministrativo } from '../../services/api/roteiroAdministrativoApi'
import { ApiError } from '../../services/api/http'
import type { SolicitacaoViagem } from '../../types/solicitacao'

// O editor tem testes próprios; aqui ele só expõe o que a seção passa e uma ação de edição.
vi.mock('../../components/roteiro/EditorRoteiro', () => ({
  EditorRoteiro: ({ roteiro, onChange, paradasDecididas }: {
    roteiro: { paradas: { chave: string; endereco: string }[] }
    onChange: (r: unknown) => void
    paradasDecididas: ReadonlySet<number>
  }) => (
    <div data-testid="editor">
      <span>{roteiro.paradas.length} paradas no editor</span>
      <span>{[...paradasDecididas].join(',')} decididas</span>
      <button type="button" onClick={() => onChange({ ...roteiro, paradas: [...roteiro.paradas, { chave: 'nova', endereco: 'Parada C', coordenadas: null }] })}>
        Adicionar parada de teste
      </button>
    </div>
  ),
}))

vi.mock('../../services/api/roteiroAdministrativoApi', async (original) => {
  const real = await original<typeof import('../../services/api/roteiroAdministrativoApi')>()
  return { ...real, roteiroAdministrativoApi: { consultar: vi.fn(), versoes: vi.fn(), revisar: vi.fn() } }
})

const SOLICITACAO = {
  id: 7,
  status: 'APROVADA',
  origem: 'Sede FSPH',
  destino: 'HUSE',
  data_saida_desejada: '2026-12-02T11:00:00.000Z',
  data_chegada_desejada: null,
} as unknown as SolicitacaoViagem

const VIGENTE: RoteiroAdministrativo = {
  solicitacaoId: 7,
  versaoRoteiro: 2,
  versaoRoteiroAprovada: null,
  versaoRoteiroInicio: null,
  viagemId: null,
  viagemStatus: null,
  retornarOrigem: false,
  origem: { endereco: 'Sede FSPH', coordenadas: null },
  destino: { endereco: 'HUSE', coordenadas: null },
  paradas: [
    { id: 31, ordem: 1, endereco: 'Parada A', coordenadas: null, estado: 'REALIZADA', decididoEm: null, justificativaDecisao: null },
    { id: 32, ordem: 2, endereco: 'Parada B', coordenadas: null, estado: 'PENDENTE', decididoEm: null, justificativaDecisao: null },
  ],
  distanciaEstimadaMetros: 12500,
  metodoCalculoDistancia: 'HAVERSINE_APROXIMADO',
  geometriaRoteiro: null,
}

describe('SecaoRoteiroAdministrativo (SCRUM-282)', () => {
  beforeEach(() => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockReset().mockResolvedValue(VIGENTE)
    vi.mocked(roteiroAdministrativoApi.revisar).mockReset()
    vi.mocked(roteiroAdministrativoApi.versoes).mockReset()
  })

  it('mostra a versão vigente, o estado das paradas e o método da distância', async () => {
    render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar />)
    expect(await screen.findByRole('heading', { name: /Roteiro · versão 2/ })).toBeInTheDocument()
    expect(screen.getByText('Parada A')).toBeInTheDocument()
    expect(screen.getByText('Realizada')).toBeInTheDocument()
    expect(screen.getByText('Pendente')).toBeInTheDocument()
    expect(screen.getByText(/estimativa em linha reta × 1,3/)).toBeInTheDocument()
  })

  it('quem só consulta não vê o botão de revisar', async () => {
    render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar={false} />)
    await screen.findByText('Parada A')
    expect(screen.queryByRole('button', { name: 'Revisar roteiro' })).not.toBeInTheDocument()
  })

  it('com a chave desligada no servidor, a seção some', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValue(new ApiError('Desativado', 404, [], 'RECURSO_DESATIVADO'))
    const { container } = render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar />)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('revisar exige motivo e envia a versão esperada, com as paradas decididas travadas no editor', async () => {
    vi.mocked(roteiroAdministrativoApi.revisar).mockResolvedValue({ ...VIGENTE, versaoRoteiro: 3 })
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar />)
    await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
    expect(screen.getByText('31 decididas')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Adicionar parada de teste' }))
    await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
    expect(screen.getByText('Explique o motivo da alteração do roteiro.')).toBeInTheDocument()
    expect(roteiroAdministrativoApi.revisar).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText(/Motivo da alteração/), 'Inclui a parada C')
    await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
    await waitFor(() => expect(roteiroAdministrativoApi.revisar).toHaveBeenCalledTimes(1))
    const [id, entrada] = vi.mocked(roteiroAdministrativoApi.revisar).mock.calls[0]!
    expect(id).toBe(7)
    expect(entrada).toMatchObject({
      versaoRoteiro: 2,
      justificativa: 'Inclui a parada C',
      inicioPrevisto: '2026-12-02T11:00:00.000Z',
      fimPrevisto: '2026-12-02T12:00:00.000Z',
    })
    expect(entrada.roteiro.paradas).toHaveLength(3)
    expect(await screen.findByText('Roteiro salvo na versão 3.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /versão 3/ })).toHaveFocus()
  })

  it('conflito de versão: mantém a edição e oferece recarregar a versão atual', async () => {
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValue(new ApiError('Alterado', 409, [], 'ROTEIRO_DESATUALIZADO'))
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar />)
    await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
    await user.click(screen.getByRole('button', { name: 'Adicionar parada de teste' }))
    await user.type(screen.getByLabelText(/Motivo da alteração/), 'Inclui a parada C')
    await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
    expect(await screen.findByText(/O roteiro foi alterado por outra pessoa/)).toBeInTheDocument()
    expect(screen.getByText('3 paradas no editor')).toBeInTheDocument()

    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue({ ...VIGENTE, versaoRoteiro: 4 })
    await user.click(screen.getByRole('button', { name: 'Recarregar versão atual' }))
    await waitFor(() => expect(roteiroAdministrativoApi.consultar).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('heading', { name: /versão 4/ })).toBeInTheDocument()
    expect(screen.getByText('3 paradas no editor')).toBeInTheDocument()
  })

  it('parada decidida fora do lugar: mostra a regra, sem oferecer recarga', async () => {
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValue(new ApiError('Decidida', 409, [], 'ROTEIRO_PARADA_DECIDIDA'))
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar />)
    await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
    await user.type(screen.getByLabelText(/Motivo da alteração/), 'Reordena')
    await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
    expect(await screen.findByText(/precisa continuar na mesma posição e no mesmo local/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Recarregar versão atual' })).not.toBeInTheDocument()
  })

  it('viagem concluída: sem revisão', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue({ ...VIGENTE, viagemId: 9, viagemStatus: 'CONCLUIDA' })
    render(<SecaoRoteiroAdministrativo solicitacao={SOLICITACAO} podeRevisar />)
    await screen.findByText('Parada A')
    expect(screen.queryByRole('button', { name: 'Revisar roteiro' })).not.toBeInTheDocument()
  })
})
