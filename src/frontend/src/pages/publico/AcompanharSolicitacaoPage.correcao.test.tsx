import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AcompanharSolicitacaoPage from './AcompanharSolicitacaoPage'
import { correcaoExternaApi } from '../../services/api/correcaoExternaApi'
import type { ConsultaPublica } from '../../services/api/solicitacaoExternaApi'
import { solicitacaoExternaApi } from '../../services/api/solicitacaoExternaApi'
import { ApiError } from '../../services/api/http'

// SCRUM-269 com a chave ligada: a página usa a consulta com ações e mostra correção e cancelamento.
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: (r: string) => r === 'correcaoExternaSvo' }))
vi.mock('../../services/api/solicitacaoExternaApi', async (original) => ({
  ...(await original<typeof import('../../services/api/solicitacaoExternaApi')>()),
  solicitacaoExternaApi: { consultar: vi.fn() },
}))
vi.mock('../../services/api/correcaoExternaApi', async (original) => ({
  ...(await original<typeof import('../../services/api/correcaoExternaApi')>()),
  correcaoExternaApi: { consultar: vi.fn(), corrigir: vi.fn(), pedirCancelamento: vi.fn() },
}))

const SEGREDO = 'segredo-so-de-teste'
const emAnalise = (versao: number, podeCorrigir = true): ConsultaPublica => ({
  protocolo: 'DEMO-0002',
  estado: 'EM_ANALISE',
  mensagemPublica: '',
  atualizadoEm: null,
  expiraEm: null,
  acoes: { versao, podeCorrigir, podePedirCancelamento: true, pedidoCancelamento: null },
})

async function consultarNaTela(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Protocolo'), 'DEMO-0002')
  await user.type(screen.getByLabelText('Segredo'), SEGREDO)
  await user.click(screen.getByRole('button', { name: 'Consultar' }))
}

describe('AcompanharSolicitacaoPage com correção e cancelamento (SCRUM-269)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('usa a consulta com ações e mostra os dois blocos', async () => {
    vi.mocked(correcaoExternaApi.consultar).mockResolvedValueOnce(emAnalise(1))
    const user = userEvent.setup()
    render(<AcompanharSolicitacaoPage />)
    await consultarNaTela(user)
    expect(await screen.findByRole('heading', { name: 'Corrigir contato ou local' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pedir cancelamento' })).toBeInTheDocument()
    expect(solicitacaoExternaApi.consultar).not.toHaveBeenCalled()
  })

  it('conflito recarrega sem tirar o resultado da tela e fecha a correção se não puder mais', async () => {
    vi.mocked(correcaoExternaApi.consultar).mockResolvedValueOnce(emAnalise(1)).mockResolvedValueOnce(emAnalise(2, false))
    vi.mocked(correcaoExternaApi.corrigir).mockRejectedValueOnce(new ApiError('Mudou', 409, [], 'CORRECAO_NAO_PERMITIDA'))
    const user = userEvent.setup()
    render(<AcompanharSolicitacaoPage />)
    await consultarNaTela(user)
    await user.click(await screen.findByRole('button', { name: 'Corrigir dados' }))
    await user.type(screen.getByLabelText('Telefone novo'), '7999990000')
    await user.click(screen.getByRole('button', { name: 'Enviar correção' }))
    await waitFor(() => expect(correcaoExternaApi.consultar).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/A solicitação mudou enquanto você preenchia/)).toBeInTheDocument()
    expect(screen.getByText('DEMO-0002')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Corrigir contato ou local' })).not.toBeInTheDocument())
  })

  it('credencial recusada ao enviar apaga o resultado e mostra a mensagem genérica', async () => {
    vi.mocked(correcaoExternaApi.consultar).mockResolvedValueOnce(emAnalise(1))
    vi.mocked(correcaoExternaApi.corrigir).mockRejectedValueOnce(new ApiError('Não autorizado', 401))
    const user = userEvent.setup()
    render(<AcompanharSolicitacaoPage />)
    await consultarNaTela(user)
    await user.click(await screen.findByRole('button', { name: 'Corrigir dados' }))
    await user.type(screen.getByLabelText('Telefone novo'), '7999990000')
    await user.click(screen.getByRole('button', { name: 'Enviar correção' }))
    expect(await screen.findByText(/Não foi possível consultar com os dados informados/)).toBeInTheDocument()
    expect(screen.queryByText('DEMO-0002')).not.toBeInTheDocument()
  })
})
