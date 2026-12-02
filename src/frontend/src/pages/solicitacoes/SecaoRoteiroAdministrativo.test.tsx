import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SecaoRoteiroAdministrativo } from './SecaoRoteiroAdministrativo'
import { roteiroAdministrativoApi, type RoteiroAdministrativo } from '../../services/api/roteiroAdministrativoApi'
import { ApiError } from '../../services/api/http'

// O editor tem testes próprios; aqui ele só expõe o que a seção passa e duas ações de edição.
vi.mock('../../components/roteiro/EditorRoteiro', () => ({
  EditorRoteiro: ({ roteiro, onChange, paradasDecididas, desabilitado, origemTravada }: {
    roteiro: { paradas: { chave: string; endereco: string }[]; destino: { endereco: string } }
    onChange: (r: unknown) => void
    paradasDecididas: ReadonlySet<number>
    desabilitado: boolean
    origemTravada: boolean
  }) => (
    <div data-testid="editor">
      <span>{roteiro.paradas.length} paradas no editor</span>
      <span>{roteiro.paradas.map((p) => p.endereco).join(' / ')}</span>
      <span>{[...paradasDecididas].join(',')} decididas</span>
      <span>{desabilitado ? 'editor bloqueado' : 'editor livre'}</span>
      <span>{origemTravada ? 'origem travada' : 'origem livre'}</span>
      <button type="button" disabled={desabilitado} onClick={() => onChange({ ...roteiro, paradas: [...roteiro.paradas, { chave: 'nova', endereco: 'Parada C', coordenadas: null }] })}>
        Adicionar parada de teste
      </button>
    </div>
  ),
}))

const flags = vi.hoisted(() => ({ mapasInternos: false }))
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: (chave: string) => chave === 'mapasInternos' && flags.mapasInternos }))
vi.mock('../../components/mapas/VisualizadorRotaMapa', () => ({
  VisualizadorRotaMapa: ({ titulo, pontos, rotaPlanejada }: { titulo: string; pontos: { rotulo: string }[]; rotaPlanejada: { metodo: string; aproximada: boolean } }) => (
    <div data-testid="mapa">{titulo} · {pontos.map((p) => p.rotulo).join(', ')} · {rotaPlanejada.metodo}{rotaPlanejada.aproximada ? ' aproximada' : ''}</div>
  ),
}))

vi.mock('../../services/api/roteiroAdministrativoApi', async (original) => {
  const real = await original<typeof import('../../services/api/roteiroAdministrativoApi')>()
  return { ...real, roteiroAdministrativoApi: { consultar: vi.fn(), versoes: vi.fn(), revisar: vi.fn() } }
})

const VIGENTE: RoteiroAdministrativo = {
  solicitacaoId: 7,
  versaoRoteiro: 2,
  versaoRoteiroAprovada: null,
  versaoRoteiroInicio: null,
  viagemId: null,
  viagemStatus: null,
  inicioPrevisto: '2026-12-02T11:00:00.000Z',
  fimPrevisto: null,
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

const PENDENTES: RoteiroAdministrativo = {
  ...VIGENTE,
  paradas: VIGENTE.paradas.map((p) => ({ ...p, estado: 'PENDENTE' as const })),
}

async function editarESalvar(user: ReturnType<typeof userEvent.setup>, motivo = 'Inclui a parada C') {
  await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
  await user.click(screen.getByRole('button', { name: 'Adicionar parada de teste' }))
  await user.type(screen.getByLabelText(/Motivo da alteração/), motivo)
  await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
}

describe('SecaoRoteiroAdministrativo (SCRUM-282)', () => {
  beforeEach(() => {
    flags.mapasInternos = false
    vi.mocked(roteiroAdministrativoApi.consultar).mockReset().mockResolvedValue(VIGENTE)
    vi.mocked(roteiroAdministrativoApi.revisar).mockReset()
    vi.mocked(roteiroAdministrativoApi.versoes).mockReset()
  })

  it('mostra a versão vigente, o estado das paradas e o método da distância', async () => {
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    expect(await screen.findByRole('heading', { name: /Roteiro · versão 2/ })).toBeInTheDocument()
    expect(screen.getByText('Parada A')).toBeInTheDocument()
    expect(screen.getByText('Realizada')).toBeInTheDocument()
    expect(screen.getByText('Pendente')).toBeInTheDocument()
    expect(screen.getByText(/estimativa em linha reta × 1,3/)).toBeInTheDocument()
  })

  it('com os mapas ligados, desenha a rota salva da versão vigente, sem nova consulta', async () => {
    flags.mapasInternos = true
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    expect(await screen.findByTestId('mapa')).toHaveTextContent('Roteiro da versão 2 · Origem, Parada 1, Parada 2, Destino · HAVERSINE_APROXIMADO aproximada')
  })

  it('com os mapas desligados, não há mapa', async () => {
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await screen.findByText('Parada A')
    expect(screen.queryByTestId('mapa')).not.toBeInTheDocument()
  })

  it('quem só consulta não vê o botão de revisar', async () => {
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar={false} />)
    await screen.findByText('Parada A')
    expect(screen.queryByRole('button', { name: 'Revisar roteiro' })).not.toBeInTheDocument()
  })

  it('com a chave desligada no servidor, a seção some', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValue(new ApiError('Desativado', 404, [], 'RECURSO_DESATIVADO'))
    const { container } = render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('revisar exige motivo e devolve o período vigente do servidor (sem fim: fim do dia em Brasília)', async () => {
    vi.mocked(roteiroAdministrativoApi.revisar).mockResolvedValue({ ...VIGENTE, versaoRoteiro: 3 })
    const aoRevisar = vi.fn()
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar onRevisado={aoRevisar} />)
    await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
    expect(screen.getByText('31 decididas')).toBeInTheDocument()
    expect(screen.getByText('origem travada')).toBeInTheDocument()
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
      fimPrevisto: '2026-12-03T03:00:00.000Z',
    })
    expect(entrada.roteiro.paradas).toHaveLength(3)
    expect(await screen.findByText('Roteiro salvo na versão 3.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /versão 3/ })).toHaveFocus()
    expect(aoRevisar).toHaveBeenCalledWith(expect.objectContaining({ versaoRoteiro: 3 }))
  })

  it('viagem agendada com horário reprogramado: usa o período da viagem, não o pedido na solicitação', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue({
      ...PENDENTES, viagemId: 9, viagemStatus: 'AGENDADA', inicioPrevisto: '2026-12-05T13:00:00.000Z', fimPrevisto: '2026-12-05T17:00:00.000Z',
    })
    vi.mocked(roteiroAdministrativoApi.revisar).mockResolvedValue({ ...PENDENTES, versaoRoteiro: 3 })
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await editarESalvar(user)
    await waitFor(() => expect(roteiroAdministrativoApi.revisar).toHaveBeenCalled())
    expect(vi.mocked(roteiroAdministrativoApi.revisar).mock.calls[0]![1]).toMatchObject({
      inicioPrevisto: '2026-12-05T13:00:00.000Z', fimPrevisto: '2026-12-05T17:00:00.000Z',
    })
  })

  it('origem livre antes de começar; travada com a viagem em andamento', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(PENDENTES)
    const user = userEvent.setup()
    const { unmount } = render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
    expect(screen.getByText('origem livre')).toBeInTheDocument()
    unmount()
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue({ ...PENDENTES, viagemId: 9, viagemStatus: 'EM_ANDAMENTO' })
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await user.click(await screen.findByRole('button', { name: 'Revisar roteiro' }))
    expect(screen.getByText('origem travada')).toBeInTheDocument()
  })

  it('conflito (outra pessoa mudou uma parada): nada é reenviado; mostra as duas mudanças e exige recomeçar', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(PENDENTES)
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValueOnce(new ApiError('Alterado', 409, [], 'ROTEIRO_DESATUALIZADO'))
    // Gestor B trocou o endereço da parada B e publicou a v3
    const v3 = { ...PENDENTES, versaoRoteiro: 3, paradas: [PENDENTES.paradas[0]!, { ...PENDENTES.paradas[1]!, endereco: 'Parada B nova' }] }
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(v3)
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await editarESalvar(user)

    expect(await screen.findByText(/O roteiro foi alterado por outra pessoa/)).toBeInTheDocument()
    expect(await screen.findByText('Parada 2: Parada B → Parada B nova')).toBeInTheDocument()
    expect(screen.getByText('Parada 3 incluída: Parada C')).toBeInTheDocument()
    // A edição antiga fica bloqueada: nenhum PUT com o conteúdo da v2 e o número da v3
    expect(screen.getByText('editor bloqueado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvar nova versão' })).toBeDisabled()
    expect(roteiroAdministrativoApi.revisar).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Recomeçar a edição sobre a versão 3' }))
    expect(screen.getByText('Parada A / Parada B nova')).toBeInTheDocument()
    expect(screen.getByText('editor livre')).toBeInTheDocument()
    expect(screen.getByLabelText(/Motivo da alteração/)).toHaveValue('Inclui a parada C')

    vi.mocked(roteiroAdministrativoApi.revisar).mockResolvedValueOnce({ ...v3, versaoRoteiro: 4 })
    await user.click(screen.getByRole('button', { name: 'Adicionar parada de teste' }))
    await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
    await waitFor(() => expect(roteiroAdministrativoApi.revisar).toHaveBeenCalledTimes(2))
    const segunda = vi.mocked(roteiroAdministrativoApi.revisar).mock.calls[1]![1]
    expect(segunda.versaoRoteiro).toBe(3)
    // A alteração do gestor B foi preservada
    expect(segunda.roteiro.paradas.map((p) => p.endereco)).toEqual(['Parada A', 'Parada B nova', 'Parada C'])
  })

  it('parada decidida durante a edição: recarrega e mostra o estado novo antes de qualquer reenvio', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(PENDENTES)
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValueOnce(new ApiError('Decidida', 409, [], 'ROTEIRO_PARADA_DECIDIDA'))
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(VIGENTE)
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await editarESalvar(user)
    expect(await screen.findByText(/precisa continuar na mesma posição e no mesmo local/)).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Recomeçar a edição sobre a versão 2' }))
    expect(screen.getByText('31 decididas')).toBeInTheDocument()
    expect(screen.getByText('origem travada')).toBeInTheDocument()
  })

  it('período mudou por reprogramação (A6): explica e recarrega o período novo', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(PENDENTES)
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValueOnce(new ApiError('Período', 409, [], 'ROTEIRO_PERIODO_REQUER_REPROGRAMACAO'))
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce({ ...PENDENTES, viagemId: 9, viagemStatus: 'AGENDADA', inicioPrevisto: '2026-12-04T12:00:00.000Z', fimPrevisto: '2026-12-04T15:00:00.000Z' })
    vi.mocked(roteiroAdministrativoApi.revisar).mockResolvedValueOnce({ ...PENDENTES, versaoRoteiro: 3 })
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await editarESalvar(user)
    expect(await screen.findByText(/use a reprogramação da viagem/)).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Recomeçar a edição sobre a versão 2' }))
    await user.click(screen.getByRole('button', { name: 'Salvar nova versão' }))
    await waitFor(() => expect(roteiroAdministrativoApi.revisar).toHaveBeenCalledTimes(2))
    expect(vi.mocked(roteiroAdministrativoApi.revisar).mock.calls[1]![1]).toMatchObject({
      inicioPrevisto: '2026-12-04T12:00:00.000Z', fimPrevisto: '2026-12-04T15:00:00.000Z',
    })
  })

  it('falha ao recarregar no conflito: o conteúdo antigo continua bloqueado', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(PENDENTES)
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValueOnce(new ApiError('Alterado', 409, [], 'ROTEIRO_DESATUALIZADO'))
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValueOnce(new ApiError('Sem conexão', 0))
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await editarESalvar(user)
    expect(await screen.findByText(/Não foi possível carregar a versão atual/)).toBeInTheDocument()
    expect(screen.getByText('editor bloqueado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvar nova versão' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Recomeçar a edição/ })).not.toBeInTheDocument()

    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce({ ...PENDENTES, versaoRoteiro: 3 })
    await user.click(screen.getByRole('button', { name: 'Tentar carregar de novo' }))
    expect(await screen.findByRole('button', { name: 'Recomeçar a edição sobre a versão 3' })).toBeInTheDocument()
  })

  it('descartar no conflito volta à visualização da versão atual', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(PENDENTES)
    vi.mocked(roteiroAdministrativoApi.revisar).mockRejectedValueOnce(new ApiError('Alterado', 409, [], 'ROTEIRO_DESATUALIZADO'))
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce({ ...PENDENTES, versaoRoteiro: 5 })
    const user = userEvent.setup()
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await editarESalvar(user)
    await user.click(await screen.findByRole('button', { name: 'Descartar minha edição' }))
    expect(screen.getByRole('heading', { name: /versão 5/ })).toBeInTheDocument()
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument()
  })

  it('troca de solicitação: resposta atrasada da anterior não aparece', async () => {
    let resolverAntiga: (r: RoteiroAdministrativo) => void = () => undefined
    vi.mocked(roteiroAdministrativoApi.consultar)
      .mockImplementationOnce(() => new Promise((r) => { resolverAntiga = r }))
      .mockResolvedValueOnce({ ...PENDENTES, solicitacaoId: 8, origem: { endereco: 'Anexo', coordenadas: null } })
    const { rerender } = render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    rerender(<SecaoRoteiroAdministrativo solicitacaoId={8} podeRevisar />)
    expect(await screen.findByText('Anexo')).toBeInTheDocument()
    resolverAntiga(VIGENTE)
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText('Sede FSPH')).not.toBeInTheDocument()
  })

  it('sem o período no servidor, não oferece revisão', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue({ ...VIGENTE, inicioPrevisto: null })
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await screen.findByText('Parada A')
    expect(screen.queryByRole('button', { name: 'Revisar roteiro' })).not.toBeInTheDocument()
  })

  it('viagem concluída ou solicitação encerrada: sem revisão', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue({ ...VIGENTE, viagemId: 9, viagemStatus: 'CONCLUIDA' })
    const { unmount } = render(<SecaoRoteiroAdministrativo solicitacaoId={7} podeRevisar />)
    await screen.findByText('Parada A')
    expect(screen.queryByRole('button', { name: 'Revisar roteiro' })).not.toBeInTheDocument()
    unmount()
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(VIGENTE)
    render(<SecaoRoteiroAdministrativo solicitacaoId={7} statusSolicitacao="RECUSADA" podeRevisar />)
    await screen.findByText('Parada A')
    expect(screen.queryByRole('button', { name: 'Revisar roteiro' })).not.toBeInTheDocument()
  })
})
